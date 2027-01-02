"""Reconcile the two sets independently. No heuristic match is a write instruction."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ...models import Reconciliation, ReconciliationLink
from .statement import digest, fail, period


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source: str = Field(max_length=64)
    action: Literal["link", "create", "defer", "remove", "aux", "exclude"]
    leg: str = Field(default="", max_length=64)
    category: str = Field(default="", max_length=255)
    note: str = Field(default="", max_length=100)
    reason: Literal[
        "", "duplicate", "account", "transfer", "amount", "transit", "other_card", "unrelated"
    ] = ""


def delta(data: dict) -> int:
    return sum(
        r["amount"]
        for r in data["bank"]["rows"]
        if data["choices"].get(r["source"], {}).get("action") == "create"
    )


def valid_target(snap: dict, target: str) -> bool:
    return any(b["id"] == target and b["writable"] for b in snap["books"])


def check_aux(r: dict, bank: dict) -> bool:
    return r["amount"] == bank["amount"] and (
        not r.get("bank_source") or r["bank_source"] == bank["source"]
    )


def choose(data: dict, snap: dict, cats: dict, changes: list[Decision]) -> None:
    primary = {r["source"]: r for r in data["bank"]["rows"]}
    aux = {r["source"]: r for r in data["aux"]["rows"]}
    current = snap["transactions"]
    options = data["choices"]
    for change in changes:
        key = change.source
        if key not in primary and key not in aux and key not in current:
            fail("ITEM")
        action = change.action
        if action == "remove":
            options.pop(key, None)
            continue
        if action == "defer" and change.reason:
            options[key] = {"action": action, "reason": change.reason}
            continue
        if key in aux:
            if action == "exclude" and change.reason in ("unrelated", "other_card"):
                options[key] = {"action": action, "reason": change.reason}
                continue
            if (
                action != "aux"
                or change.leg not in primary
                or not check_aux(aux[key], primary[change.leg])
            ):
                fail("AUX")
            options[key] = {"action": "aux", "leg": change.leg}
            continue
        if key not in primary:
            fail("ITEM")
        value = primary[key]["amount"]
        if action == "link":
            tx = current.get(change.leg)
            if not tx or tx["amount"] != value:
                fail("MATCH")
            options[key] = {"action": "link", "leg": change.leg, "revision": tx["revision"]}
        elif action == "create":
            if primary[key]["restricted"]:
                fail("TRANSFER")
            if not valid_target(snap, data["target"]):
                fail("TARGET", 409)
            cat = cats.get(change.category)
            if not cat or cat["kind"] != ("income" if value > 0 else "expense"):
                fail("CATEGORY")
            options[key] = {
                "action": "create",
                "category": change.category,
                "note": change.note,
                "category_name": cat["name"],
                "category_revision": digest(cat),
            }
        else:
            fail("ITEM")
    legs = [x["leg"] for x in options.values() if x["action"] == "link"]
    if len(set(legs)) != len(legs):
        fail("OCCUPIED", 409)
    for leg in legs:
        options.pop(leg, None)


def refresh(data: dict, snap: dict, cats: dict) -> list[str]:
    """Drop only stale decisions. A new equal-valued posting invalidates an old create."""
    current = snap["transactions"]
    prior = data["legs"]
    changed_amounts = {v["amount"] for k, v in current.items() if prior.get(k) != v["revision"]}
    bank = {r["source"]: r for r in data["bank"]["rows"]}
    removed = []
    for key, choice in list(data["choices"].items()):
        action = choice["action"]
        if (
            action == "link"
            and current.get(choice["leg"], {}).get("revision") != choice["revision"]
            or (
                action == "create"
                and (
                    bank[key]["amount"] in changed_amounts
                    or digest(cats.get(choice["category"])) != choice["category_revision"]
                    or not valid_target(snap, data["target"])
                )
            )
            or (action == "defer" and key in prior and key not in current)
        ):
            del data["choices"][key]
            removed.append(key)
    data["legs"] = {k: v["revision"] for k, v in current.items()}
    data["revision"] = snap["revision"]
    return removed


def blockers(db: Session, session: Reconciliation, data: dict, snap: dict, cats: dict) -> list[str]:
    problems = []
    if data["revision"] != snap["revision"]:
        problems.append("STALE")
    if data["opening"] != snap["opening"]:
        problems.append("OPENING")
    bank = data["bank"]["rows"]
    if data["opening"] + sum(r["amount"] for r in bank) != data["closing"]:
        problems.append("COVERAGE")
    choices = data["choices"]
    if any(choices.get(r["source"], {}).get("action") not in ("link", "create") for r in bank):
        problems.append("PENDING")
    links = [v for v in choices.values() if v["action"] == "link"]
    if len(links) != len(snap["transactions"]) or {v["leg"] for v in links} != set(
        snap["transactions"]
    ):
        problems.append("UNMATCHED")
    if any(
        choices.get(r["source"], {}).get("action") not in ("aux", "exclude")
        for r in data["aux"]["rows"]
    ):
        problems.append("AUX")
    creates = [c for c in choices.values() if c["action"] == "create"]
    if len(creates) > 50:
        problems.append("BATCH_LIMIT")
    if creates and not valid_target(snap, data["target"]):
        problems.append("TARGET")
    if any(digest(cats.get(c["category"])) != c["category_revision"] for c in creates):
        problems.append("CATEGORY")
    if data["closing"] - snap["closing"] != delta(data):
        problems.append("DIFFERENCE")
    if not problems:
        # Check before presenting a review. Constraints also enforce exclusivity at commit.
        linked_sources = [k for k, v in choices.items() if v["action"] in ("link", "create", "aux")]
        conflict = (
            select(ReconciliationLink.report_id)
            .where(
                ReconciliationLink.user_id == session.user_id,
                ReconciliationLink.report_id != data.get("parent"),
                or_(
                    ReconciliationLink.source.in_(linked_sources),
                    ReconciliationLink.primary_leg.in_(snap["transactions"].keys()),
                ),
            )
            .limit(1)
        )
        if db.scalar(conflict):
            problems.append("OCCUPIED")
    return problems


def check_period(
    db: Session,
    uid: str,
    aid: str,
    month: str,
    zone: str,
    previous: str | None,
    opening: int,
    closing: int,
) -> None:
    start, end, _ = period(month, zone)
    for report in db.scalars(
        select(Reconciliation).where(
            Reconciliation.user_id == uid,
            Reconciliation.account_id == aid,
            Reconciliation.slot == "active",
        )
    ):
        if report.id == previous:
            continue
        a, b, _ = period(report.month, report.data["zone"])
        if a < end and b > start:
            fail("OVERLAP", 409)
        if (
            b == start
            and report.data["closing"] != opening
            or end == a
            and closing != report.data["opening"]
        ):
            fail("OPENING", 409)


def reservations(
    db: Session, session: Reconciliation, links: dict[str, str], parent: str | None
) -> None:
    uid = session.user_id
    bank = {r["source"] for r in session.data["bank"]["rows"]}
    if parent:
        old = db.scalar(
            select(Reconciliation).where(
                Reconciliation.user_id == uid,
                Reconciliation.id == parent,
                Reconciliation.slot == "active",
            )
        )
        if not old:
            fail("STALE", 409)
        old.slot = None
        old.state = "superseded"
        old.version += 1
        for row in db.scalars(
            select(ReconciliationLink).where(
                ReconciliationLink.user_id == uid, ReconciliationLink.report_id == parent
            )
        ):
            db.delete(row)
        db.flush()
    for source, leg in links.items():
        db.add(
            ReconciliationLink(
                user_id=uid,
                report_id=session.id,
                source=source,
                leg=leg,
                primary_leg=leg if source in bank else None,
            )
        )
    db.flush()


def public_snapshot(snap: dict) -> dict:
    return {k: v for k, v in snap.items() if k not in ("transactions", "nearby")}


def report_summary(row: Reconciliation) -> dict:
    data = row.data
    return {
        "id": row.id,
        "account": row.account_id,
        "month": row.month,
        "state": row.state,
        "version": row.version,
        "updated_at": row.updated_at,
        "closing": data["closing"],
        "zone": data["zone"],
        "book": data["book"],
        "parent": data.get("parent"),
        "number": data.get("number", 1),
        "count": len(data.get("bank", {}).get("rows", [])),
        "created": len(data.get("created", {})),
    }
