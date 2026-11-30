"""One membership predicate for gallery pages, counts, groups and bulk actions."""

import json

from sqlalchemy import and_, func, literal, or_, select, true
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from ..models import Favorite, Generation, UserPreference
from ..schemas import GalleryFilters


def source_group_expression() -> ColumnElement[str]:
    """The gallery source group one generation belongs to.

    A generation records the stable key of the published source that produced it, which survives
    republishing, so one workflow keeps one group. Generations accepted before publication
    integration recorded a key fall back to the workflow name they retained, keyed apart so two
    legacy workflows never merge into one another. The By-source layout's membership filter and its
    per-source count aggregate both read this one expression, so a section a browser renders is
    always a section it can name back to the server.
    """

    recorded = func.nullif(
        func.json_extract(Generation.generation_source_json, "$.source_key"), literal("")
    )
    return func.coalesce(recorded, literal("name:") + Generation.workflow_display_name)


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
    if filters.source_key:
        # One source of the By-source layout. A view narrowed this way lists generation cards only,
        # because a folder tile would offer a subtree whose contents ignore that source.
        predicates.append(source_group_expression() == filters.source_key)
    return and_(*predicates) if predicates else true()


def _ranks(tiers: dict[str, list[str]]) -> dict[str, str]:
    ranks: dict[str, str] = {}
    for grade in ("A", "B", "C", "D", "F"):
        for identity in tiers.get(grade, []):
            ranks.setdefault(identity, grade)
    return ranks
