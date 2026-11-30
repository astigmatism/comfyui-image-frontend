"""One membership predicate for gallery pages, counts, groups and bulk actions."""

import json

from sqlalchemy import and_, func, literal, or_, select, true
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from ..models import Favorite, Generation, UserPreference
from ..schemas import GalleryFilters


def checkpoint_group_expression() -> ColumnElement[str]:
    """The gallery checkpoint group one generation belongs to.

    A generation records the opaque identity of the checkpoint it ran on, resolved from the
    workflow's private checkpoint binding, so the same model keeps one group across every published
    workflow that offered it and whatever name the workflow labelled it with. Generations accepted
    before checkpoint identity existed share the `unkeyed` group, which says plainly that no
    checkpoint is recorded rather than guessing one from a name. The By-checkpoint layout's
    membership filter and its per-checkpoint count aggregate both read this one expression, so a
    section a browser renders is always a section it can name back to the server.
    """

    return func.coalesce(func.nullif(Generation.checkpoint_id, literal("")), literal("unkeyed"))


def gallery_filter_predicate(
    session: Session, owner_id: str, filters: GalleryFilters
) -> ColumnElement[bool]:
    predicates: list[ColumnElement[bool]] = []
    if filters.favorites_only or filters.unfavorited_only:
        favorite = (
            select(Favorite.id)
            .where(Favorite.owner_id == owner_id, Favorite.generation_id == Generation.id)
            .correlate(Generation)
            .exists()
        )
        predicates.append(favorite if filters.favorites_only else ~favorite)
    preference = (
        session.get(UserPreference, owner_id) if filters.excluded_checkpoint_ranks else None
    )
    excluded = set(filters.excluded_checkpoint_ranks)
    if excluded:
        ranks = _ranks(preference.checkpoint_tiers_json if preference else {})
        # C includes unassigned checkpoints and legacy rows without an identity.
        # A JSON table uses one bind even with the maximum 25,000 ranked models.
        identities = [
            identity
            for identity, grade in ranks.items()
            if (grade not in excluded if "C" in excluded else grade in excluded)
        ]
        values = func.json_each(json.dumps(identities)).table_valued("value")
        matches = Generation.checkpoint_id.in_(select(values.c.value))
        predicates.append(
            matches if "C" in excluded else or_(Generation.checkpoint_id.is_(None), ~matches)
        )
    if filters.checkpoint_key:
        # One checkpoint of the By-checkpoint layout. A view narrowed this way lists generation
        # cards only, because a folder tile would offer a subtree whose contents ignore it.
        predicates.append(checkpoint_group_expression() == filters.checkpoint_key)
    return and_(*predicates) if predicates else true()


def _ranks(tiers: dict[str, list[str]]) -> dict[str, str]:
    ranks: dict[str, str] = {}
    for grade in ("A", "B", "C", "D", "F"):
        for identity in tiers.get(grade, []):
            ranks.setdefault(identity, grade)
    return ranks
