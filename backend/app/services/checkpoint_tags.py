"""Household-shared checkpoint tags; the checkpoint catalog itself stays in ComfyUI.

Tags are presentation-only curation over opaque checkpoint identities, so a tag
follows a model into every workflow that offers it. The vocabulary is exactly
the tags in use: untagging a checkpoint's last member deletes the tag. One
global revision row guards concurrent writers, mirroring services/lora_groups.
"""

from __future__ import annotations

import re
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..errors import AppError
from ..models import CheckpointTag, CheckpointTagMembership, CheckpointTagRevision

GLOBAL_REVISION_ID = "global"
IDENTITY_PATTERN = re.compile(r"cp1_[0-9a-f]{64}")
MAX_NAME_LENGTH = 24
MAX_TAGS = 100
MAX_TAGS_PER_IDENTITY = 12
MAX_MEMBERSHIPS = 25_000


def grouping(session: Session) -> dict[str, Any]:
    tags = sorted(
        session.scalars(select(CheckpointTag)),
        key=lambda tag: (tag.name.casefold(), tag.id),
    )
    by_tag: dict[str, list[str]] = {}
    for row in session.scalars(select(CheckpointTagMembership)):
        by_tag.setdefault(row.tag_id, []).append(row.checkpoint_identity)
    version = session.get(CheckpointTagRevision, GLOBAL_REVISION_ID)
    return {
        "revision": version.revision if version else 0,
        "tags": [
            {
                "id": tag.id,
                "name": tag.name,
                "identities": sorted(by_tag.get(tag.id, [])),
            }
            for tag in tags
        ],
    }


def check_revision(session: Session, expected: int) -> None:
    # Call after BEGIN IMMEDIATE: the revision check and the complete edit are atomic.
    row = session.get(CheckpointTagRevision, GLOBAL_REVISION_ID)
    if expected != (row.revision if row else 0):
        raise AppError(
            "checkpoint_tag_conflict",
            "Tags changed elsewhere. Review the latest tags and try again.",
            status_code=409,
        )
    if row is None:
        row = CheckpointTagRevision(id=GLOBAL_REVISION_ID, revision=0)
        session.add(row)
    row.revision += 1


def named_tag(session: Session, tag_id: str) -> CheckpointTag:
    tag = session.get(CheckpointTag, tag_id)
    if tag is None:
        raise AppError("checkpoint_tag_not_found", "Tag was not found.", status_code=404)
    return tag


def validate_identity(identity: str) -> str:
    if not IDENTITY_PATTERN.fullmatch(identity or ""):
        raise AppError(
            "checkpoint_identity_invalid",
            "Checkpoint tags require opaque checkpoint identities.",
            status_code=422,
        )
    return identity


def save_name(session: Session, name: str, tag_id: str | None) -> CheckpointTag:
    name = name.strip()
    normalized = name.casefold()
    if not name or len(name) > MAX_NAME_LENGTH:
        raise AppError(
            "checkpoint_tag_name_invalid",
            f"Use a tag name of 1-{MAX_NAME_LENGTH} characters.",
            status_code=422,
        )
    duplicate = session.scalar(
        select(CheckpointTag).where(CheckpointTag.name_normalized == normalized)
    )
    if duplicate is not None and duplicate.id != tag_id:
        raise AppError(
            "checkpoint_tag_name_taken",
            "That tag name is already used.",
            status_code=409,
        )
    if tag_id is None:
        total = session.scalar(select(func.count()).select_from(CheckpointTag)) or 0
        if total >= MAX_TAGS:
            raise AppError(
                "checkpoint_tag_limit",
                f"Keep at most {MAX_TAGS} tags.",
                status_code=422,
            )
        tag = CheckpointTag(name=name, name_normalized=normalized)
        session.add(tag)
        return tag
    tag = named_tag(session, tag_id)
    tag.name, tag.name_normalized = name, normalized
    return tag


def delete_tag(session: Session, tag_id: str) -> None:
    session.delete(named_tag(session, tag_id))


def set_identities(session: Session, identity: str, tag_ids: list[str]) -> None:
    """Replace one checkpoint's membership set; an empty list untags it."""
    validate_identity(identity)
    wanted = set(dict.fromkeys(tag_ids))
    if len(wanted) > MAX_TAGS_PER_IDENTITY:
        raise AppError(
            "checkpoint_tag_limit",
            f"Keep at most {MAX_TAGS_PER_IDENTITY} tags on one checkpoint.",
            status_code=422,
        )
    existing = {
        row.tag_id
        for row in session.scalars(
            select(CheckpointTagMembership).where(
                CheckpointTagMembership.checkpoint_identity == identity
            )
        )
    }
    added = wanted - existing
    removed = existing - wanted
    total = session.scalar(select(func.count()).select_from(CheckpointTagMembership)) or 0
    if total + len(added) - len(removed) > MAX_MEMBERSHIPS:
        raise AppError(
            "checkpoint_tag_limit",
            f"Keep at most {MAX_MEMBERSHIPS} tag memberships.",
            status_code=422,
        )
    for tag_id in added:
        named_tag(session, tag_id)
    for row in session.scalars(
        select(CheckpointTagMembership).where(
            CheckpointTagMembership.checkpoint_identity == identity
        )
    ):
        if row.tag_id not in wanted:
            session.delete(row)
    for tag_id in sorted(added):
        session.add(CheckpointTagMembership(tag_id=tag_id, checkpoint_identity=identity))
    session.flush()
    # A tag that just lost its last member stops existing; a tag created empty
    # keeps its place in the vocabulary until it is deleted or filled.
    for tag_id in sorted(removed):
        remaining = session.scalar(
            select(func.count())
            .select_from(CheckpointTagMembership)
            .where(CheckpointTagMembership.tag_id == tag_id)
        )
        if not remaining:
            session.delete(named_tag(session, tag_id))
