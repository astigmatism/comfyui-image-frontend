"""Household-shared checkpoint tags: read the vocabulary, compose and remove it.

Any authenticated, ready account reads and writes — tags are household-wide
curation, not administrator library management — but every write carries the
grouping revision so concurrent browsers cannot lose edits.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from pydantic import Field, StrictInt
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..dependencies import (
    AuthContext,
    database_handler,
    get_db,
    require_ready_csrf,
    require_ready_user,
)
from ..schemas import APIModel
from ..services import checkpoint_tags as tags

router = APIRouter(prefix="/api/checkpoint-tags", tags=["checkpoint-tags"])


class TagRevision(APIModel):
    revision: StrictInt = Field(ge=0)


class TagName(TagRevision):
    name: str = Field(min_length=1, max_length=24)


class TagIdentities(TagRevision):
    tag_ids: list[str] = Field(default_factory=list)


def _begin(session: Session, expected: int) -> None:
    session.execute(text("BEGIN IMMEDIATE"))
    tags.check_revision(session, expected)


def _finish(session: Session) -> dict[str, Any]:
    session.flush()
    result = tags.grouping(session)
    session.commit()
    return result


@router.get("")
@database_handler
def get_checkpoint_tags(
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    _: Annotated[AuthContext, Depends(require_ready_user)],
) -> dict[str, Any]:
    return tags.grouping(session)


@router.post("", status_code=201)
@database_handler
def create_tag(
    payload: TagName,
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    _: Annotated[AuthContext, Depends(require_ready_csrf)],
) -> dict[str, Any]:
    _begin(session, payload.revision)
    tags.save_name(session, payload.name, None)
    return _finish(session)


@router.patch("/{tag_id}")
@database_handler
def rename_tag(
    tag_id: str,
    payload: TagName,
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    _: Annotated[AuthContext, Depends(require_ready_csrf)],
) -> dict[str, Any]:
    _begin(session, payload.revision)
    tags.save_name(session, payload.name, tag_id)
    return _finish(session)


@router.delete("/{tag_id}")
@database_handler
def delete_tag(
    tag_id: str,
    payload: TagRevision,
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    _: Annotated[AuthContext, Depends(require_ready_csrf)],
) -> dict[str, Any]:
    _begin(session, payload.revision)
    tags.delete_tag(session, tag_id)
    return _finish(session)


@router.put("/memberships/{identity}")
@database_handler
def set_identities(
    identity: str,
    payload: TagIdentities,
    request: Request,
    session: Annotated[Session, Depends(get_db, scope="function")],
    _: Annotated[AuthContext, Depends(require_ready_csrf)],
) -> dict[str, Any]:
    _begin(session, payload.revision)
    tags.set_identities(session, identity, payload.tag_ids)
    return _finish(session)
