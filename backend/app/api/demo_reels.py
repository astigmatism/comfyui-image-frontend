"""Explicit shared-reel capabilities; ordinary personal APIs remain owner-scoped.

Browsing a reel is not here. A reel's images live in a collection the gallery reads like any
other (see ``services/shared_reads.py``), so what is left is the configuration an administrator
owns, the index and status that make the reel reachable in the main gallery, the entry actions
only this feature can perform, and the Prompt Re-run preview that reads through the reel.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..demo_reel_models import DemoReel, DemoReelEntry
from ..demo_reel_schemas import DemoReelAction, DemoReelEnabled, DemoReelUpdate
from ..dependencies import (
    AuthContext,
    database_handler,
    get_container,
    get_db,
    require_admin,
    require_ready_csrf,
    require_ready_user,
)
from ..errors import AppError
from ..models import UserRole
from ..schemas import GallerySelection
from ..services.demo_reel_activity import SYSTEM_OWNER_ID
from ..services.prompt_rerun import preview
from ..services.user_state import lock_user_state

router = APIRouter(prefix="/api", tags=["demo-reels"])


@router.get("/admin/demo-reels")
@database_handler
def settings(
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    _: Annotated[AuthContext, Depends(require_admin)],
) -> dict[str, Any]:
    return get_container(request).demo_reels.settings(session)


@router.put("/admin/demo-reels")
@database_handler
def save_settings(
    payload: DemoReelUpdate,
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    context: Annotated[AuthContext, Depends(require_ready_csrf)],
) -> dict[str, Any]:
    if context.user.role != UserRole.ADMIN:
        raise AppError("forbidden", "Administrator access is required.", status_code=403)
    return get_container(request).demo_reels.save(session, context.user.id, payload)


@router.put("/admin/lora-library/{library_key}/demo-reel/{identity}")
@database_handler
def set_lora_demo_reel(
    library_key: str,
    identity: str,
    payload: DemoReelEnabled,
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    context: Annotated[AuthContext, Depends(require_ready_csrf)],
) -> dict[str, Any]:
    """Take one LoRA out of the Demo Reel, erasing what it produced, or put it back."""

    if context.user.role != UserRole.ADMIN:
        raise AppError("forbidden", "Administrator access is required.", status_code=403)
    return get_container(request).demo_reels.set_enabled(
        session, library_key, identity, enabled=payload.enabled
    )


@router.post("/activity", status_code=204)
async def activity(_: Annotated[AuthContext, Depends(require_ready_csrf)]) -> None:
    # The dependency records activity before yielding, including immediate preemption -- unless
    # "generate now" is set, in which case the report only refreshes the durable timer, because
    # the appliance was told to keep making images while the user is around.
    return None


@router.get("/demo-reels")
@database_handler
def reels(
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    context: Annotated[AuthContext, Depends(require_ready_user)],
) -> list[dict[str, Any]]:
    """Every LoRA with a Demo Reel: what to call it, its picture, and the collection to read."""

    return get_container(request).demo_reels.index(session, context.user.id)


@router.get("/demo-reels/{library_key}/{identity}/status")
@database_handler
def reel_status(
    library_key: str,
    identity: str,
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    context: Annotated[AuthContext, Depends(require_ready_user)],
) -> dict[str, Any]:
    """What the reel is producing, beside the images it has already produced."""

    return get_container(request).demo_reels.status(session, context.user.id, library_key, identity)


@router.post("/demo-reels/{library_key}/{identity}/actions")
@database_handler
def action(
    library_key: str,
    identity: str,
    payload: DemoReelAction,
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    context: Annotated[AuthContext, Depends(require_ready_csrf)],
) -> dict[str, Any]:
    """An administrator's work on the reel's own entries, never on a viewer's own images.

    Favoriting, downloading, copying, and Prompt Re-run all happen through the gallery's own
    endpoints, because browsing a reel is browsing a gallery. Removing an image here removes it
    from the reel for everyone and asks for a replacement, which no personal endpoint can promise.
    ``delete`` and ``regenerate`` take a selection's worth of ids at once, so an administrator
    can clear a reel out in one act and let the idle worker fill every emptied slot again.

    ``pause``/``resume`` govern the appliance's one idle worker, while ``generate_now``/
    ``back_to_auto`` govern the request this reel made to be generated without the quiet period.
    They are presented as three mutually exclusive positions — off, automatic, now — so the state
    two appliance-wide switches used to be able to reach, in which the worker generated nothing
    at all, is no longer expressible. All four are revision-checked like the settings.
    """

    lock_user_state(session)
    container = get_container(request)
    service = container.demo_reels
    if context.user.role != UserRole.ADMIN:
        raise AppError("forbidden", "Administrator access is required.", status_code=403)
    if payload.action in {"pause", "resume", "generate_now", "back_to_auto"}:
        config = service.config(session)
        if payload.revision != config.revision:
            raise AppError(
                "demo_reel_conflict",
                "Demo Reel settings changed elsewhere. Refresh before trying again.",
                status_code=409,
            )
        # "Generate now" and "back to automatic" belong to the reel this route names: the first
        # makes this collection the one generated first, the second takes the request back off it.
        # The reel has to exist for either to mean anything, so a missing one is a 404 rather than
        # an act on nothing.
        if payload.action == "pause":
            config.paused = True
        elif payload.action == "resume":
            config.paused = False
        elif payload.action in {"generate_now", "back_to_auto"}:
            reel = session.scalar(
                select(DemoReel).where(
                    DemoReel.library_key == library_key, DemoReel.lora_identity == identity
                )
            )
            if reel is None:
                raise AppError("not_found", "Demo Reel was not found.", status_code=404)
            if payload.action == "generate_now":
                # "Show me progress" is one intent: this reel is generated now, and the appliance
                # is not paused underneath the request.
                config.paused = False
                reel.on_demand = True
            else:
                # Back to the automatic routine, for this reel. This request's own activity has
                # already retired any in-progress attempt and reset the quiet period, so a full
                # five minutes are required again before the idle worker takes over on its own.
                reel.on_demand = False
        config.revision += 1
        session.commit()
        return {"generation_ids": []}
    reel = session.scalar(
        select(DemoReel).where(
            DemoReel.library_key == library_key, DemoReel.lora_identity == identity
        )
    )
    if reel is None:
        raise AppError("not_found", "Demo Reel was not found.", status_code=404)
    if payload.action == "retry":
        for entry in session.scalars(
            select(DemoReelEntry).where(
                DemoReelEntry.reel_id == reel.id, DemoReelEntry.state.in_(["failed", "blocked"])
            )
        ):
            entry.failures, entry.next_retry_at, entry.error, entry.state = 0, None, None, "missing"
        session.commit()
        return {"generation_ids": []}
    # The selection can hold several of the reel's images at once, and an entry that is still
    # running is retired like any other: _discard cancels its generation, and the slot asks for
    # a fresh random replacement. The lookup is the reel's own entries and nothing else, so an
    # image from another reel is not found here either.
    for generation_id in dict.fromkeys(payload.generation_ids):
        selected_entry = session.scalar(
            select(DemoReelEntry).where(
                DemoReelEntry.reel_id == reel.id,
                DemoReelEntry.generation_id == generation_id,
            )
        )
        if selected_entry is None:
            raise AppError("not_found", "Demo Reel image was not found.", status_code=404)
        service._discard(session, selected_entry)
        # The image leaves the reel for everyone, and the slot asks for a fresh random
        # replacement the next time the idle worker runs. "regenerate" is the same act with a
        # different reason: both retire this attempt and want another.
        (
            selected_entry.state,
            selected_entry.failures,
            selected_entry.next_retry_at,
            selected_entry.error,
        ) = ("missing", 0, None, None)
    session.commit()
    return {"generation_ids": []}


@router.post("/demo-reels/{library_key}/{identity}/prompt-rerun/preview")
@database_handler
def rerun_preview(
    library_key: str,
    identity: str,
    payload: GallerySelection,
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    _: Annotated[AuthContext, Depends(require_ready_csrf)],
) -> dict[str, Any]:
    if payload.collection_ids or payload.scope is not None:
        raise AppError("selection_invalid", "Select Demo Reel images explicitly.", status_code=422)
    container = get_container(request)
    for generation_id in payload.generation_ids:
        container.demo_reels.readable(session, library_key, identity, generation_id)
    return preview(
        session, container.generations, container.collections, SYSTEM_OWNER_ID, payload
    ).model_dump(mode="json")
