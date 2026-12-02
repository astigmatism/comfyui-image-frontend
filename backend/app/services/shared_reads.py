"""Read access to the collections the appliance shares with every account.

A Demo Reel belongs to the system account rather than to whoever is looking at it, so an
account browsing a reel reads rows it does not own. Two questions follow every gallery read,
and this module owns both: whose rows may this response describe (`resolve_read_owner`, which
says whose collection is being read) and is this one row mine to see (`generation_visible`,
`generation_readable`, `artifact_readable`, for the endpoints that name a row directly).

Nothing here writes. Changing shared content stays the Demo Reel API's business, so a personal
action against a shared row is only ever allowed where it makes a personal result: a favorite,
a download, or a copy into the account's own collection.
"""

from __future__ import annotations

from sqlalchemy import ColumnElement, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.selectable import Select

from ..demo_reel_models import DemoReel
from ..errors import AppError
from ..models import Artifact, Collection, Generation
from .demo_reel_activity import SYSTEM_OWNER_ID


def reel_collection_ids() -> Select[tuple[str]]:
    """The ID of every collection that is some LoRA's Demo Reel.

    ``demo_reels`` stays the only statement of what is shared, so a reel that is retired loses
    its read access the moment its record goes, with nothing else to update.
    """

    return select(DemoReel.collection_id)


def shared_collection(session: Session, collection_id: str | None) -> Collection | None:
    """The collection when it is a Demo Reel rather than somebody's folder."""

    if not collection_id:
        return None
    return session.scalar(
        select(Collection)
        .where(
            Collection.id == collection_id,
            Collection.owner_id == SYSTEM_OWNER_ID,
            Collection.id.in_(reel_collection_ids()),
        )
        .limit(1)
    )


def resolve_read_owner(session: Session, viewer_id: str, collection_id: str | None) -> str:
    """Whose rows a collection view reads: the viewer's own, or a shared reel's owner.

    The 404 is deliberately the same one a personal account gets for a stranger's folder, so
    a browser cannot tell a hidden reel collection from a collection that does not exist.
    """

    if collection_id is None:
        return viewer_id
    owned = session.scalar(
        select(Collection.id).where(
            Collection.id == collection_id, Collection.owner_id == viewer_id
        )
    )
    if owned is not None:
        return viewer_id
    if shared_collection(session, collection_id) is not None:
        return SYSTEM_OWNER_ID
    raise AppError("not_found", "Collection was not found.", status_code=404)


def generation_visible(viewer_id: str) -> ColumnElement[bool]:
    """Generations this account may read: its own, plus every Demo Reel's."""

    return or_(
        Generation.owner_id == viewer_id,
        Generation.collection_id.in_(reel_collection_ids()),
    )


def artifact_visible(viewer_id: str) -> ColumnElement[bool]:
    """Artifacts this account may read, following their generation's collection."""

    return or_(
        Artifact.owner_id == viewer_id,
        Artifact.generation_id.in_(select(Generation.id).where(generation_visible(viewer_id))),
    )


def generation_readable(session: Session, viewer_id: str, generation_id: str) -> Generation:
    generation = session.scalar(
        select(Generation).where(Generation.id == generation_id, generation_visible(viewer_id))
    )
    if generation is None:
        raise AppError("not_found", "Generation was not found.", status_code=404)
    return generation


def artifact_readable(session: Session, viewer_id: str, artifact_id: str) -> Artifact:
    artifact = session.scalar(
        select(Artifact).where(Artifact.id == artifact_id, artifact_visible(viewer_id))
    )
    if artifact is None:
        raise AppError("not_found", "Artifact was not found.", status_code=404)
    return artifact
