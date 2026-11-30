from __future__ import annotations

from unittest.mock import Mock

import pytest
from app.errors import AppError
from app.models import Base, Collection, Generation, GenerationStatus, User
from app.schemas import CollectionCreate, CollectionOrder, CollectionUpdate
from app.services.collections import MAX_COLLECTION_DEPTH, CollectionService
from app.services.generations import GenerationService
from sqlalchemy import create_engine, update
from sqlalchemy.orm import Session


@pytest.fixture
def collection_session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    session = Session(engine, expire_on_commit=False)
    user = User(
        username="collection.owner",
        username_normalized="collection.owner",
        password_hash="test-hash",
        must_change_password=False,
    )
    session.add(user)
    session.commit()
    session.info["owner_id"] = user.id
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


def _service() -> CollectionService:
    return CollectionService(Mock(spec=GenerationService))


def _create(
    service: CollectionService,
    session: Session,
    name: str,
    parent_id: str | None = None,
) -> str:
    result = service.create(
        session,
        owner_id=str(session.info["owner_id"]),
        payload=CollectionCreate(name=name, parent_id=parent_id),
    )
    return result.id


def _chain(
    service: CollectionService,
    session: Session,
    levels: int,
    name: str = "Level",
    parent_id: str | None = None,
) -> str:
    """File ``levels`` nested folders below ``parent_id`` and return the deepest one."""
    for level in range(1, levels + 1):
        parent_id = _create(service, session, f"{name} {level}", parent_id)
    assert parent_id is not None
    return parent_id


def _level_of(service: CollectionService, session: Session, collection_id: str) -> int:
    owner_id = str(session.info["owner_id"])
    return service._level(
        session,
        owner_id=owner_id,
        collection=session.get(Collection, collection_id),
    )


def test_six_nested_levels_are_allowed(collection_session: Session) -> None:
    service = _service()
    deepest = _chain(service, collection_session, 6)

    assert _level_of(service, collection_session, deepest) == 6


def test_the_deepest_folder_is_the_maximum_level(collection_session: Session) -> None:
    service = _service()
    deepest = _chain(service, collection_session, MAX_COLLECTION_DEPTH)

    assert _level_of(service, collection_session, deepest) == MAX_COLLECTION_DEPTH

    with pytest.raises(AppError) as exc:
        _create(service, collection_session, "One level too far", deepest)

    assert exc.value.code == "collection_depth"
    assert exc.value.status_code == 409
    assert str(MAX_COLLECTION_DEPTH) in exc.value.message


def test_move_revalidates_deepest_descendant_level(collection_session: Session) -> None:
    service = _service()
    owner_id = str(collection_session.info["owner_id"])
    subtree = _create(service, collection_session, "Subtree")
    _create(service, collection_session, "Subtree child", subtree)

    fits = _chain(service, collection_session, MAX_COLLECTION_DEPTH - 2, name="Fits")
    service.update(
        collection_session,
        owner_id=owner_id,
        collection_id=subtree,
        payload=CollectionUpdate(parent_id=fits),
    )
    assert _level_of(service, collection_session, subtree) == MAX_COLLECTION_DEPTH - 1

    too_deep = _chain(service, collection_session, MAX_COLLECTION_DEPTH - 1, name="Deep")
    with pytest.raises(AppError) as exc:
        service.update(
            collection_session,
            owner_id=owner_id,
            collection_id=subtree,
            payload=CollectionUpdate(parent_id=too_deep),
        )

    assert exc.value.code == "collection_depth"


def test_move_rejects_self_and_descendant_cycles(collection_session: Session) -> None:
    service = _service()
    owner_id = str(collection_session.info["owner_id"])
    parent_id = _create(service, collection_session, "Parent")
    child_id = _create(service, collection_session, "Child", parent_id)

    for target_id in (parent_id, child_id):
        with pytest.raises(AppError) as exc:
            service.update(
                collection_session,
                owner_id=owner_id,
                collection_id=parent_id,
                payload=CollectionUpdate(parent_id=target_id),
            )
        assert exc.value.code == "collection_cycle"


def test_a_corrupt_parent_cycle_measures_without_a_depth_error(
    collection_session: Session,
) -> None:
    """A cycle only a direct database edit can create is still measured, not misread.

    The folder traversal used to stop counting at the depth limit, which turned such
    a cycle into a misleading depth conflict; it now reports the cycle it is.
    """
    service = _service()
    owner_id = str(collection_session.info["owner_id"])
    root = _create(service, collection_session, "Root")
    child = _create(service, collection_session, "Child", root)
    grandchild = _create(service, collection_session, "Grandchild", child)
    collection_session.execute(
        update(Collection).where(Collection.id == root).values(parent_id=grandchild)
    )
    collection_session.commit()

    levels = CollectionService._subtree_levels(
        collection_session, owner_id=owner_id, root_id=grandchild
    )
    assert sorted(item for level in levels for item in level) == sorted([root, child, grandchild])

    with pytest.raises(AppError) as level_error:
        _level_of(service, collection_session, child)
    assert level_error.value.code == "collection_cycle"

    with pytest.raises(AppError) as move_error:
        service.update(
            collection_session,
            owner_id=owner_id,
            collection_id=grandchild,
            payload=CollectionUpdate(parent_id=child),
        )
    assert move_error.value.code == "collection_cycle"


def test_an_over_deep_existing_subtree_is_still_measured(collection_session: Session) -> None:
    """The depth limit gates placement, never how far an existing tree may be read."""
    service = _service()
    owner_id = str(collection_session.info["owner_id"])
    root = _create(service, collection_session, "Root")
    deepest = _chain(service, collection_session, MAX_COLLECTION_DEPTH - 1, parent_id=root)

    # Deeper than the limit allows, which is what a folder subtree looks like if the
    # limit was ever raised, or after a direct database edit.
    for _ in range(3):
        beyond = Collection(owner_id=owner_id, parent_id=deepest, name="Beyond", position=0)
        collection_session.add(beyond)
        collection_session.flush()
        deepest = beyond.id
    collection_session.commit()

    levels = CollectionService._subtree_levels(collection_session, owner_id=owner_id, root_id=root)

    assert len(levels) == MAX_COLLECTION_DEPTH + 3
    assert len(service.list(collection_session, owner_id=owner_id)) == MAX_COLLECTION_DEPTH + 3


def test_new_folders_append_after_their_siblings_per_parent(
    collection_session: Session,
) -> None:
    service = _service()
    owner_id = str(collection_session.info["owner_id"])
    first = _create(service, collection_session, "First")
    second = _create(service, collection_session, "Second")
    nested_first = _create(service, collection_session, "Nested first", first)
    nested_second = _create(service, collection_session, "Nested second", first)

    listed = {item.id: item for item in service.list(collection_session, owner_id=owner_id)}
    assert [listed[first].position, listed[second].position] == [0, 1]
    assert [listed[nested_first].position, listed[nested_second].position] == [0, 1]


def test_reorder_rewrites_one_parents_order_and_leaves_other_parents_alone(
    collection_session: Session,
) -> None:
    service = _service()
    owner_id = str(collection_session.info["owner_id"])
    first = _create(service, collection_session, "First")
    second = _create(service, collection_session, "Second")
    third = _create(service, collection_session, "Third")
    nested = _create(service, collection_session, "Nested", first)

    result = service.reorder(
        collection_session,
        owner_id=owner_id,
        payload=CollectionOrder(parent_id=None, collection_ids=[third, first, second]),
    )

    assert [item.id for item in result if item.parent_id is None] == [third, first, second]
    assert [item.position for item in result if item.parent_id is None] == [0, 1, 2]
    assert [(item.id, item.position) for item in result if item.parent_id == first] == [(nested, 0)]
    # The stored order, not just this response, is what later listings return.
    listed = service.list(collection_session, owner_id=owner_id)
    assert [item.id for item in listed if item.parent_id is None] == [third, first, second]


def test_reorder_rejects_partial_unknown_and_other_owners_folders(
    collection_session: Session,
) -> None:
    service = _service()
    owner_id = str(collection_session.info["owner_id"])
    first = _create(service, collection_session, "First")
    second = _create(service, collection_session, "Second")
    other = User(
        username="collection.other",
        username_normalized="collection.other",
        password_hash="test-hash",
        must_change_password=False,
    )
    collection_session.add(other)
    collection_session.commit()
    foreign = service.create(
        collection_session,
        owner_id=other.id,
        payload=CollectionCreate(name="Foreign"),
    ).id

    for collection_ids in ([first], [first, second, "missing"], [first, foreign]):
        with pytest.raises(AppError) as exc:
            service.reorder(
                collection_session,
                owner_id=owner_id,
                payload=CollectionOrder(parent_id=None, collection_ids=collection_ids),
            )
        assert exc.value.code == "collection_order_stale"
        assert exc.value.status_code == 409

    with pytest.raises(AppError) as missing_parent:
        service.reorder(
            collection_session,
            owner_id=owner_id,
            payload=CollectionOrder(parent_id=foreign, collection_ids=[first]),
        )
    assert missing_parent.value.code == "not_found"
    # A refused reorder changes nothing.
    listed = service.list(collection_session, owner_id=owner_id)
    assert [item.id for item in listed if item.parent_id is None] == [first, second]


def test_a_folder_that_changes_parent_joins_its_new_siblings_last(
    collection_session: Session,
) -> None:
    service = _service()
    owner_id = str(collection_session.info["owner_id"])
    destination = _create(service, collection_session, "Destination")
    resident = _create(service, collection_session, "Resident", destination)
    moved = _create(service, collection_session, "Moved")

    updated = service.update(
        collection_session,
        owner_id=owner_id,
        collection_id=moved,
        payload=CollectionUpdate(parent_id=destination),
    )
    assert updated.position == 1

    # Renaming in place keeps the position it already held.
    renamed = service.update(
        collection_session,
        owner_id=owner_id,
        collection_id=moved,
        payload=CollectionUpdate(name="Moved and renamed"),
    )
    assert renamed.position == 1
    listed = service.list(collection_session, owner_id=owner_id)
    assert [item.id for item in listed if item.parent_id == destination] == [resident, moved]


def test_flat_list_count_excludes_pending_delete_generations(
    collection_session: Session,
) -> None:
    service = _service()
    owner_id = str(collection_session.info["owner_id"])
    collection_id = _create(service, collection_session, "Counted")
    common = {
        "owner_id": owner_id,
        "collection_id": collection_id,
        "status": GenerationStatus.SUCCEEDED,
        "comfyui_instance_id": "default",
        "comfyui_instance_label": "Default",
        "workflow_profile_id": "profile",
        "workflow_id": "workflow",
        "workflow_display_name": "Workflow",
        "workflow_version": "1",
        "contract_schema_version": "1",
        "adapter_version": "1",
        "ui_graph_sha256": "a" * 64,
        "api_graph_sha256": "b" * 64,
        "contract_sha256": "c" * 64,
        "resolved_contract_json": {},
        "requested_controls_json": {},
        "effective_controls_json": {},
        "final_prompt": "prompt",
        "compiled_graph_json": {},
        "compiled_graph_sha256": "d" * 64,
    }
    collection_session.add_all(
        [
            Generation(queue_seq=1, pending_delete=False, **common),
            Generation(queue_seq=2, pending_delete=True, **common),
        ]
    )
    collection_session.commit()

    result = service.list(collection_session, owner_id=owner_id)

    assert len(result) == 1
    assert result[0].generation_count == 1
    assert result[0].previews == []
