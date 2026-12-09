from __future__ import annotations

import builtins
from collections import deque
from typing import TYPE_CHECKING, Any

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..blocking import run_blocking
from ..errors import AppError
from ..models import Artifact, AuditLog, AutoGeneration, Collection, CollectionFavorite, Generation
from ..schemas import Collection as CollectionResponse
from ..schemas import CollectionCreate, CollectionOrder, CollectionPreview, CollectionUpdate

if TYPE_CHECKING:
    from .generations import GenerationService

# Deepest level a folder may occupy, counted from Home as 1. It gates placement
# only: create, move, and transfer reject a subtree that would grow past it, while
# reading, downloading, and deleting an existing tree never consults it. Nothing
# in the schema enforces it. The client mirrors the value in
# frontend/src/lib.mjs (MAX_COLLECTION_DEPTH) and derives both of its messages
# from that single copy.
MAX_COLLECTION_DEPTH = 25


class CollectionService:
    def __init__(self, generations: GenerationService) -> None:
        self.generations = generations

    @staticmethod
    def get_owned(session: Session, owner_id: str, collection_id: str) -> Collection:
        collection = session.scalar(
            select(Collection).where(
                Collection.id == collection_id,
                Collection.owner_id == owner_id,
            )
        )
        if collection is None:
            raise AppError("not_found", "Collection was not found.", status_code=404)
        return collection

    def list(self, session: Session, *, owner_id: str) -> builtins.list[CollectionResponse]:
        return self.project(session, owner_id=owner_id)

    @staticmethod
    def project(
        session: Session,
        *,
        owner_id: str,
        collection_ids: builtins.list[str] | None = None,
        known_favorite_ids: frozenset[str] | None = None,
    ) -> builtins.list[CollectionResponse]:
        if collection_ids == []:
            return []
        statement = select(Collection).where(Collection.owner_id == owner_id)
        if collection_ids is not None:
            statement = statement.where(Collection.id.in_(collection_ids))
        collections = list(
            session.scalars(
                statement.order_by(Collection.position, Collection.created_at, Collection.id)
            )
        )
        collection_ids = [collection.id for collection in collections]
        if not collection_ids:
            return []

        generation_counts = {
            str(collection_id): int(count)
            for collection_id, count in session.execute(
                select(Generation.collection_id, func.count())
                .where(
                    Generation.owner_id == owner_id,
                    Generation.collection_id.in_(collection_ids),
                    Generation.pending_delete.is_(False),
                )
                .group_by(Generation.collection_id)
            )
        }
        previews = CollectionService._collection_previews(
            session,
            owner_id=owner_id,
            collection_ids=collection_ids,
        )
        favorite_ids = known_favorite_ids
        if favorite_ids is None:
            favorite_ids = frozenset(
                session.scalars(
                    select(CollectionFavorite.collection_id).where(
                        CollectionFavorite.owner_id == owner_id,
                        CollectionFavorite.collection_id.in_(collection_ids),
                    )
                )
            )
        return [
            CollectionResponse(
                id=collection.id,
                parent_id=collection.parent_id,
                name=collection.name,
                created_at=collection.created_at,
                updated_at=collection.updated_at,
                generation_count=generation_counts.get(collection.id, 0),
                previews_enabled=collection.previews_enabled,
                for_review=collection.for_review,
                position=collection.position,
                is_favorite=collection.id in favorite_ids,
                previews=previews.get(collection.id, []),
            )
            for collection in collections
        ]

    @staticmethod
    def _collection_previews(
        session: Session,
        *,
        owner_id: str,
        collection_ids: builtins.list[str],
    ) -> dict[str, builtins.list[CollectionPreview]]:
        ranked = (
            select(
                Generation.collection_id.label("collection_id"),
                Generation.id.label("generation_id"),
                Artifact.id.label("artifact_id"),
                func.row_number()
                .over(
                    partition_by=Generation.collection_id,
                    order_by=(
                        Generation.accepted_at.desc(),
                        Generation.id.desc(),
                        Artifact.available_at.desc(),
                        Artifact.sequence.desc(),
                        Artifact.batch_index,
                        Artifact.id.desc(),
                    ),
                )
                .label("preview_rank"),
            )
            .join(Artifact, Artifact.generation_id == Generation.id)
            .where(
                Generation.owner_id == owner_id,
                Artifact.owner_id == owner_id,
                Generation.collection_id.in_(collection_ids),
                Generation.pending_delete.is_(False),
                Artifact.kind == "image",
                Artifact.thumbnail_path.is_not(None),
            )
            .subquery()
        )
        result: dict[str, builtins.list[CollectionPreview]] = {}
        rows = session.execute(
            select(ranked)
            .where(ranked.c.preview_rank <= 4)
            .order_by(ranked.c.collection_id, ranked.c.preview_rank)
        )
        for row in rows:
            collection_id = str(row.collection_id)
            result.setdefault(collection_id, []).append(
                CollectionPreview(
                    generation_id=str(row.generation_id),
                    artifact_id=str(row.artifact_id),
                    thumbnail_url=f"/api/artifacts/{row.artifact_id}/thumbnail",
                )
            )
        return result

    @staticmethod
    def _next_position(
        session: Session,
        *,
        owner_id: str,
        parent_id: str | None,
    ) -> int:
        """Return the position that appends one folder after its future siblings."""
        highest = session.scalar(
            select(func.max(Collection.position)).where(
                Collection.owner_id == owner_id,
                Collection.parent_id == parent_id,
            )
        )
        return 0 if highest is None else int(highest) + 1

    def create(
        self,
        session: Session,
        *,
        owner_id: str,
        payload: CollectionCreate,
    ) -> CollectionResponse:
        collection = self.create_in_session(session, owner_id=owner_id, payload=payload)
        session.commit()
        return self._response(session, owner_id=owner_id, collection_id=collection.id)

    def create_in_session(
        self,
        session: Session,
        *,
        owner_id: str,
        payload: CollectionCreate,
    ) -> Collection:
        """Add a folder in the caller's transaction without committing it."""
        if payload.parent_id is not None:
            parent = self.get_owned(session, owner_id, payload.parent_id)
            # The new folder occupies one level below its parent.
            if self._level(session, owner_id=owner_id, collection=parent) >= MAX_COLLECTION_DEPTH:
                self._raise_depth()
        collection = Collection(
            owner_id=owner_id,
            parent_id=payload.parent_id,
            name=payload.name,
            position=self._next_position(session, owner_id=owner_id, parent_id=payload.parent_id),
        )
        session.add(collection)
        session.flush()
        return collection

    def update(
        self,
        session: Session,
        *,
        owner_id: str,
        collection_id: str,
        payload: CollectionUpdate,
    ) -> CollectionResponse:
        collection = self.get_owned(session, owner_id, collection_id)
        if payload.name is not None:
            collection.name = payload.name
        if payload.previews_enabled is not None:
            collection.previews_enabled = payload.previews_enabled
        if payload.for_review is not None:
            collection.for_review = payload.for_review

        if "parent_id" in payload.model_fields_set:
            new_parent_id = payload.parent_id
            levels = self._subtree_levels(session, owner_id=owner_id, root_id=collection.id)
            descendants = {item_id for level in levels[1:] for item_id in level}
            if new_parent_id == collection.id or new_parent_id in descendants:
                raise AppError(
                    "collection_cycle",
                    "A collection cannot be moved inside itself or one of its descendants.",
                    status_code=409,
                )
            new_level = 1
            if new_parent_id is not None:
                parent = self.get_owned(session, owner_id, new_parent_id)
                new_level = self._level(session, owner_id=owner_id, collection=parent) + 1
            deepest_relative_level = len(levels) - 1
            if new_level + deepest_relative_level > MAX_COLLECTION_DEPTH:
                self._raise_depth()
            if new_parent_id != collection.parent_id:
                # A folder that changes parent joins its new siblings at the end;
                # its old position belonged to a different order.
                collection.position = self._next_position(
                    session, owner_id=owner_id, parent_id=new_parent_id
                )
            collection.parent_id = new_parent_id

        session.commit()
        return self._response(session, owner_id=owner_id, collection_id=collection.id)

    def reorder(
        self,
        session: Session,
        *,
        owner_id: str,
        payload: CollectionOrder,
    ) -> builtins.list[CollectionResponse]:
        """Rewrite the order of one parent's direct children from a complete permutation.

        Unknown and other owners' identifiers report the same stale-order conflict as a
        missing sibling, so the response never reveals whether an identifier exists.
        """
        if payload.parent_id is not None:
            self.get_owned(session, owner_id, payload.parent_id)
        siblings = {
            collection.id: collection
            for collection in session.scalars(
                select(Collection).where(
                    Collection.owner_id == owner_id,
                    Collection.parent_id == payload.parent_id,
                )
            )
        }
        if len(payload.collection_ids) != len(siblings) or any(
            collection_id not in siblings for collection_id in payload.collection_ids
        ):
            raise AppError(
                "collection_order_stale",
                "Folders changed while you were reordering them. Reload and try again.",
                status_code=409,
            )
        for position, collection_id in enumerate(payload.collection_ids):
            siblings[collection_id].position = position
        session.commit()
        return self.project(session, owner_id=owner_id)

    def add_favorite(
        self, session: Session, *, owner_id: str, collection_id: str
    ) -> CollectionResponse:
        self.get_owned(session, owner_id, collection_id)
        statement = select(CollectionFavorite).where(
            CollectionFavorite.owner_id == owner_id,
            CollectionFavorite.collection_id == collection_id,
        )
        if session.scalar(statement) is None:
            session.add(CollectionFavorite(owner_id=owner_id, collection_id=collection_id))
            try:
                session.commit()
            except IntegrityError:
                session.rollback()
                if session.scalar(statement) is None:
                    raise
        return self._response(session, owner_id=owner_id, collection_id=collection_id)

    def remove_favorite(self, session: Session, *, owner_id: str, collection_id: str) -> None:
        self.get_owned(session, owner_id, collection_id)
        session.execute(
            delete(CollectionFavorite).where(
                CollectionFavorite.owner_id == owner_id,
                CollectionFavorite.collection_id == collection_id,
            )
        )
        session.commit()

    async def delete(
        self,
        *,
        owner_id: str,
        collection_id: str,
    ) -> bool:
        def prepare() -> tuple[Any, Any, Any, list[str]]:
            from ..models import PromptRerunRun
            from .prompt_rerun import stop_in_session
            from .user_state import lock_user_state

            with self.generations.session_factory() as session:
                lock_user_state(session)
                root = self.get_owned(session, owner_id, collection_id)
                levels = self._subtree_levels(session, owner_id=owner_id, root_id=root.id)
                subtree_ids = [item_id for level in levels for item_id in level]
                for rerun in session.scalars(
                    select(PromptRerunRun).where(
                        PromptRerunRun.owner_id == owner_id,
                        PromptRerunRun.collection_id.in_(subtree_ids),
                    )
                ):
                    stop_in_session(session, rerun, "The destination folder was deleted.")
                collection_metadata = {
                    item.id: (item.name, item.parent_id)
                    for item in session.scalars(
                        select(Collection).where(
                            Collection.owner_id == owner_id,
                            Collection.id.in_(subtree_ids),
                        )
                    )
                }
                generations = list(
                    session.scalars(
                        select(Generation).where(
                            Generation.owner_id == owner_id,
                            Generation.collection_id.in_(subtree_ids),
                        )
                    )
                )
                for automation in session.scalars(
                    select(AutoGeneration).where(AutoGeneration.user_id == owner_id)
                ):
                    if (
                        automation.snapshot_json.get("generation", {}).get("collection_id")
                        in subtree_ids
                    ):
                        automation.status = "blocked"
                        automation.error_code = "collection_deleted"
                        automation.message = (
                            "The destination folder was deleted. Turn off auto generation, "
                            "open another folder, and turn it on again."
                        )
                        automation.revision += 1
                session.commit()
                return levels, subtree_ids, collection_metadata, [g.id for g in generations]

        levels, subtree_ids, collection_metadata, generation_ids = await run_blocking(prepare)
        deleted_immediately = True
        for generation_id in generation_ids:
            if not await self.generations.delete_owned(owner_id, generation_id):
                deleted_immediately = False

        def finish() -> None:
            with self.generations.session_factory() as session:
                for item_id in subtree_ids:
                    name, parent_id = collection_metadata[item_id]
                    session.add(
                        AuditLog(
                            actor_user_id=owner_id,
                            target_type="collection",
                            target_id=item_id,
                            action="collection_deleted",
                            metadata_json={"name": name, "parent_id": parent_id},
                        )
                    )
                for level in reversed(levels):
                    session.execute(
                        delete(Collection).where(
                            Collection.owner_id == owner_id,
                            Collection.id.in_(level),
                        )
                    )
                    session.flush()
                session.commit()

        await run_blocking(finish)
        return deleted_immediately

    def _response(
        self,
        session: Session,
        *,
        owner_id: str,
        collection_id: str,
    ) -> CollectionResponse:
        return self.project(session, owner_id=owner_id, collection_ids=[collection_id])[0]

    def _level(self, session: Session, *, owner_id: str, collection: Collection) -> int:
        """Return this folder's 1-based depth. Measures only; callers decide.

        Walking stops at the root, or on the first repeated ancestor, so an
        existing tree is always measurable however deep it is.
        """
        level = 1
        current = collection
        seen = {current.id}
        while current.parent_id is not None:
            current = self.get_owned(session, owner_id, current.parent_id)
            if current.id in seen:
                raise AppError(
                    "collection_cycle",
                    "A collection cannot be moved inside itself or one of its descendants.",
                    status_code=409,
                )
            seen.add(current.id)
            level += 1
        return level

    @staticmethod
    def _subtree_levels(
        session: Session,
        *,
        owner_id: str,
        root_id: str,
    ) -> builtins.list[builtins.list[str]]:
        """Return the subtree as one list of IDs per relative level, root first.

        The walk is bounded by the owner's own folder count, never by
        ``MAX_COLLECTION_DEPTH``: that limit gates where a subtree may be
        *placed*, so reading, transferring, and deleting an existing tree works
        whatever its depth. A folder reached twice is reported once, which is what
        makes the walk terminate on a parent cycle that validation should have made
        impossible. Callers that validate a placement measure ``len(levels)`` here
        and raise :meth:`_raise_depth` themselves.
        """
        levels: builtins.list[builtins.list[str]] = [[root_id]]
        seen = {root_id}
        frontier = deque([root_id])
        while frontier:
            parent_ids = list(frontier)
            frontier.clear()
            child_ids = [
                child_id
                for child_id in session.scalars(
                    select(Collection.id).where(
                        Collection.owner_id == owner_id,
                        Collection.parent_id.in_(parent_ids),
                    )
                )
                if child_id not in seen
            ]
            if not child_ids:
                break
            seen.update(child_ids)
            levels.append(child_ids)
            frontier.extend(child_ids)
        return levels

    @staticmethod
    def _raise_depth() -> None:
        raise AppError(
            "collection_depth",
            f"Collections cannot be nested more than {MAX_COLLECTION_DEPTH} levels deep.",
            status_code=409,
        )
