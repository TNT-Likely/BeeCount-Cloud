"""Owner-scoped tag resolution shared by push, Web, and rule maintenance."""

from __future__ import annotations

import hashlib
import json
from collections import defaultdict

from sqlalchemy import delete, select

from .models import Ledger, MCPStateRecord, ReadTxProjection, RetiredTag, TagPin, UserTagProjection


class TagConflict(ValueError):
    """Stable reason only. Never put an untrusted tag name in the response."""


def fingerprint(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def dictionary(db, owner):
    return dict(
        db.execute(
            select(UserTagProjection.sync_id, UserTagProjection.name).where(
                UserTagProjection.user_id == owner
            )
        ).all()
    )


def resolve_ids(db, owner, ids, names):
    if not isinstance(ids, list) or any(not isinstance(i, str) or not i for i in ids):
        raise TagConflict("tag_invalid")
    result = []
    for key in dict.fromkeys(ids):
        seen = set()
        while key not in names:
            if key in seen:
                raise TagConflict("tag_unavailable")
            seen.add(key)
            retired = db.get(RetiredTag, (owner, key))
            if not retired or not retired.target_id:
                raise TagConflict("tag_unavailable")
            key = retired.target_id
        if key not in result:
            result.append(key)
    return result


def legacy_ids(text, names):
    if not text:
        return []
    lookup = defaultdict(list)
    for key, name in names.items():
        if name:
            lookup[name.strip().casefold()].append(key)
    if isinstance(text, str):
        # Old files have no escaping. Do not guess if a separator could be
        # part of a name, including one embedded in a longer list.
        if any("," in name and name in text.casefold() for name in lookup):
            raise TagConflict("ambiguous_tag_name")
        text = text.split(",")
    if not isinstance(text, list):
        raise TagConflict("tag_invalid")
    result = []
    for item in text:
        found = lookup.get(str(item).strip().casefold(), [])
        if len(found) != 1:
            raise TagConflict("tag_unavailable")
        result.append(found[0])
    return list(dict.fromkeys(result))


def row_ids(row, names):
    if row.tag_sync_ids_json:
        try:
            ids = json.loads(row.tag_sync_ids_json)
        except ValueError as exc:
            raise TagConflict("tag_invalid") from exc
        if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
            raise TagConflict("tag_invalid")
        return ids
    return legacy_ids(row.tags_csv, names)


def canonicalize(db, ledger, key, payload, edit, *, legacy=False):
    names = dictionary(db, ledger.user_id)
    requested = (
        resolve_ids(db, ledger.user_id, payload["tagIds"], names)
        if payload.get("tagIds") is not None
        else legacy_ids(payload.get("tags"), names)
    )
    row = db.scalar(
        select(ReadTxProjection)
        .where(ReadTxProjection.ledger_id == ledger.id, ReadTxProjection.sync_id == key)
        .execution_options(populate_existing=True)
    )
    before = row_ids(row, names) if row else []
    if edit is not None:
        if not isinstance(edit, dict) or edit.get("op") not in (
            "append",
            "remove",
            "replace",
            "clear",
        ):
            raise TagConflict("tag_invalid")
        base = resolve_ids(db, ledger.user_id, edit.get("base"), names)
        op = edit["op"]
        if not row:
            raise TagConflict("tag_base_missing")
        if op == "append" and set(base) <= set(requested):
            requested = list(dict.fromkeys(before + [i for i in requested if i not in base]))
        elif op == "remove" and set(requested) <= set(base):
            requested = [i for i in before if i not in set(base) - set(requested)]
        elif op not in ("replace", "clear") or (op == "clear" and requested):
            raise TagConflict("tag_invalid")
        elif set(before) != set(base) and set(before) != set(requested):
            raise TagConflict("tag_conflict")
    elif legacy and row and set(before) - set(requested):
        # A whole-list update cannot distinguish a stale overwrite from an
        # intentional removal. Require a base for destructive mobile edits.
        raise TagConflict("tag_conflict")
    payload["tagIds"] = requested
    payload["tags"] = ",".join(names[i] or "" for i in requested)
    payload.pop("tagEdit", None)


def rule_refs(db, owner, names, *, lock=False):
    stmt = (
        select(MCPStateRecord)
        .join(Ledger, Ledger.id == MCPStateRecord.ledger_id)
        .where(
            Ledger.user_id == owner,
            MCPStateRecord.kind == "recurring_rule",
            MCPStateRecord.status != "deleted",
        )
        .order_by(MCPStateRecord.id)
    )
    if lock:
        stmt = stmt.with_for_update()
    for rule in db.scalars(stmt):
        tx = rule.data_json.get("rule", {}).get("transaction", {})
        ids = tx.get("tag_ids")
        if ids is None:
            try:
                ids = legacy_ids(tx.get("tags"), names)
            except TagConflict:
                # Name-only rules may also contain free-form tags that have
                # never been added to the owner's dictionary. Protect matches.
                raw = tx.get("tags") or []
                ids = [k for k, v in names.items() if v and v in raw]
        if ids:
            yield rule, ids


def references(db, owner, ids, names):
    selected = set(ids)
    affected = []
    labels = [names[i] for i in selected if names.get(i)]
    stmt = (
        select(ReadTxProjection)
        .where(
            ReadTxProjection.user_id == owner,
            (
                ReadTxProjection.tag_sync_ids_json.is_not(None)
                | ReadTxProjection.tags_csv.is_not(None)
            ),
        )
        .order_by(ReadTxProjection.ledger_id, ReadTxProjection.sync_id)
    )
    for row in db.scalars(stmt.execution_options(populate_existing=True, yield_per=500)):
        if not row.tag_sync_ids_json and not any(
            name.casefold() in (row.tags_csv or "").casefold() for name in labels
        ):
            continue
        current = row_ids(row, names)
        if selected.intersection(current):
            affected.append((row, current))
    rules = [
        (rule, current)
        for rule, current in rule_refs(db, owner, names, lock=True)
        if selected.intersection(current)
    ]
    return affected, rules


def protect_delete(db, owner, key):
    names = dictionary(db, owner)
    if any(references(db, owner, [key], names)):
        raise TagConflict("tag_linked")


def retire(db, owner, key, target=None):
    db.execute(delete(TagPin).where(TagPin.owner_id == owner, TagPin.tag_id == key))
    db.merge(RetiredTag(owner_id=owner, tag_id=key, target_id=target))
    db.flush()
