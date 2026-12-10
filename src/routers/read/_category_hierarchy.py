"""Owner-scoped category hierarchy helpers for read/analytics/MCP endpoints.

Categories are user-global and owned by each ledger's owner (`ledger.user_id`),
never the caller when viewing a shared ledger. All read filtering
(`include_children` / `direct_only`) and L1 rollup aggregation share this logic
so transactions, CSV exports, attachments, analytics, and MCP stay consistent.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import Iterable

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from ...models import Ledger, ReadTxProjection, UserCategoryProjection


@dataclass(frozen=True)
class OwnerCategoryHierarchy:
    """Resolved category lookup index for a single owner user."""

    rows: tuple[UserCategoryProjection, ...]
    by_sync_id: dict[str, UserCategoryProjection]
    by_name_kind: dict[tuple[str, str], UserCategoryProjection]
    by_name: dict[str, list[UserCategoryProjection]]
    parent_by_sync_id: dict[str, UserCategoryProjection]
    children_by_parent_sync_id: dict[str, list[UserCategoryProjection]]

    def resolve_tx_category(
        self,
        *,
        category_sync_id: str | None,
        category_name: str | None,
        category_kind: str | None,
    ) -> tuple[UserCategoryProjection | None, UserCategoryProjection | None]:
        """Return `(category, parent_category)` for a transaction row.

        `parent_category` is non-None only when `category` is an L2 subcategory
        whose L1 parent exists in this owner's category tree.
        """
        cat: UserCategoryProjection | None = None
        sid = (category_sync_id or "").strip()
        if sid:
            cat = self.by_sync_id.get(sid)
        else:
            name = (category_name or "").strip()
            kind = (category_kind or "").strip()
            if name and kind:
                cat = self.by_name_kind.get((name, kind))
            if cat is None and name:
                matches = self.by_name.get(name) or []
                if len(matches) == 1:
                    cat = matches[0]
        if cat is None:
            return None, None
        return cat, self.parent_by_sync_id.get(cat.sync_id)

    def children_of(self, parent_sync_id: str) -> list[UserCategoryProjection]:
        return self.children_by_parent_sync_id.get(parent_sync_id, [])


def build_owner_hierarchy(rows: Iterable[UserCategoryProjection]) -> OwnerCategoryHierarchy:
    row_tuple = tuple(rows)
    by_sync_id: dict[str, UserCategoryProjection] = {}
    by_name_kind: dict[tuple[str, str], UserCategoryProjection] = {}
    by_name: dict[str, list[UserCategoryProjection]] = defaultdict(list)
    roots_by_name_kind: dict[tuple[str, str], list[UserCategoryProjection]] = defaultdict(list)

    for row in row_tuple:
        if row.sync_id:
            by_sync_id[row.sync_id] = row
        name = (row.name or "").strip()
        kind = (row.kind or "").strip()
        if name:
            if kind:
                by_name_kind.setdefault((name, kind), row)
                if (row.level or 1) == 1 and not (row.parent_sync_id or "").strip():
                    roots_by_name_kind[(name, kind)].append(row)
            by_name[name].append(row)

    parent_by_sync_id: dict[str, UserCategoryProjection] = {}
    children_by_parent_sync_id: dict[str, list[UserCategoryProjection]] = defaultdict(list)
    for row in row_tuple:
        if not row.sync_id or row.level != 2:
            continue
        parent: UserCategoryProjection | None = None
        psid = (row.parent_sync_id or "").strip()
        if psid and psid != row.sync_id:
            candidate = by_sync_id.get(psid)
            if (candidate is not None and (candidate.level or 1) == 1
                    and candidate.kind == row.kind):
                parent = candidate
        if parent is None:
            pname = (row.parent_name or "").strip()
            kind = (row.kind or "").strip()
            if pname and kind:
                matches = [
                    r for r in roots_by_name_kind.get((pname, kind), [])
                    if r.sync_id != row.sync_id
                ]
                if len(matches) == 1:
                    parent = matches[0]
        if parent is not None:
            parent_by_sync_id[row.sync_id] = parent
            children_by_parent_sync_id[parent.sync_id].append(row)

    return OwnerCategoryHierarchy(
        rows=row_tuple,
        by_sync_id=by_sync_id,
        by_name_kind=by_name_kind,
        by_name=dict(by_name),
        parent_by_sync_id=parent_by_sync_id,
        children_by_parent_sync_id=dict(children_by_parent_sync_id),
    )


def load_owner_hierarchies(
    db: Session, owner_ids: Iterable[str]
) -> dict[str, OwnerCategoryHierarchy]:
    unique_owners = sorted({uid for uid in owner_ids if uid})
    if not unique_owners:
        return {}
    rows = db.scalars(
        select(UserCategoryProjection).where(
            UserCategoryProjection.user_id.in_(unique_owners)
        )
    ).all()
    grouped: dict[str, list[UserCategoryProjection]] = defaultdict(list)
    for row in rows:
        grouped[row.user_id].append(row)
    return {uid: build_owner_hierarchy(grouped.get(uid, ())) for uid in unique_owners}


def expand_category_sync_ids(
    hierarchies: dict[str, OwnerCategoryHierarchy],
    category_sync_ids: Iterable[str],
    *,
    include_children: bool = True,
    direct_only: bool = False,
) -> tuple[set[str], set[tuple[str, str]]]:
    """Expand requested category sync IDs across owner hierarchies.

    Returns `(matched_sync_ids, legacy_name_kind_pairs)` where
    `legacy_name_kind_pairs` is used as a fallback ONLY for legacy rows where
    `category_sync_id IS NULL`.
    """
    requested = [sid.strip() for sid in category_sync_ids if sid and sid.strip()]
    matched_sync_ids: set[str] = set(requested)
    legacy_pairs: set[tuple[str, str]] = set()
    expand = include_children and not direct_only

    for h in hierarchies.values():
        for sid in requested:
            cat = h.by_sync_id.get(sid)
            if cat is None:
                continue
            if cat.name and cat.kind:
                legacy_pairs.add((cat.name, cat.kind))
            if expand:
                for child in h.children_of(sid):
                    if child.sync_id:
                        matched_sync_ids.add(child.sync_id)
                    if child.name and child.kind:
                        legacy_pairs.add((child.name, child.kind))

    return matched_sync_ids, legacy_pairs


def build_category_filter_clause(
    *,
    sync_id_col,
    name_col,
    kind_col,
    matched_sync_ids: set[str],
    legacy_pairs: set[tuple[str, str]],
):
    """Build SQLAlchemy WHERE expression matching sync IDs + legacy NULL fallback."""
    clauses = []
    if matched_sync_ids:
        clauses.append(sync_id_col.in_(sorted(matched_sync_ids)))
    if legacy_pairs:
        legacy_matches = [
            and_(name_col == name, kind_col == kind)
            for name, kind in sorted(legacy_pairs)
        ]
        clauses.append(and_(sync_id_col.is_(None), or_(*legacy_matches)))
    if not clauses:
        return sync_id_col.in_(())
    return clauses[0] if len(clauses) == 1 else or_(*clauses)


def workspace_category_filter_clause(
    db: Session,
    ledgers: Iterable[Ledger],
    category_sync_id: str,
    *,
    include_children: bool,
    direct_only: bool,
):
    """Keep legacy name matching and descendants inside each owner's ledgers."""
    ledger_ids_by_owner: dict[str, list[str]] = defaultdict(list)
    for ledger in ledgers:
        ledger_ids_by_owner[ledger.user_id].append(ledger.id)
    hierarchies = load_owner_hierarchies(db, ledger_ids_by_owner)
    statement = ReadTxProjection
    clauses = []
    for owner, ledger_ids in ledger_ids_by_owner.items():
        hierarchy = hierarchies[owner]
        if category_sync_id not in hierarchy.by_sync_id:
            continue
        ids, legacy_pairs = expand_category_sync_ids(
            {owner: hierarchy}, [category_sync_id],
            include_children=include_children, direct_only=direct_only,
        )
        clauses.append(and_(
            statement.ledger_id.in_(ledger_ids),
            build_category_filter_clause(
                sync_id_col=statement.category_sync_id,
                name_col=statement.category_name,
                kind_col=func.coalesce(statement.category_kind, statement.tx_type),
                matched_sync_ids=ids,
                legacy_pairs=legacy_pairs,
            ),
        ))
    # Retain exact matching for IDs that are absent from the current dictionary.
    if not clauses:
        return statement.category_sync_id == category_sync_id
    return or_(*clauses)
