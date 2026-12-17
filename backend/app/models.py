from __future__ import annotations

import enum
import hashlib
import uuid
from datetime import UTC, datetime
from typing import Any, ClassVar

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Enum,
    Float,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def utcnow() -> datetime:
    return datetime.now(UTC)


def uuid_str() -> str:
    return str(uuid.uuid4())


class Base(DeclarativeBase):
    type_annotation_map: ClassVar[dict[Any, Any]] = {dict[str, Any]: JSON, list[Any]: JSON}


class GenerationSubmission(Base):
    __tablename__ = "generation_submissions"
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    key: Mapped[str] = mapped_column(String(36), primary_key=True)
    endpoint: Mapped[str] = mapped_column(String(16))
    request_digest: Mapped[str] = mapped_column(String(64))
    outcomes: Mapped[list[Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC)
    )


class UserRole(enum.StrEnum):
    ADMIN = "admin"
    USER = "user"


class UserState(enum.StrEnum):
    ACTIVE = "active"
    DELETING = "deleting"


class WorkflowState(enum.StrEnum):
    VALID = "valid"
    INVALID = "invalid"
    STALE = "stale"


class UploadKind(enum.StrEnum):
    IMAGE = "image"
    MASK = "mask"


class GenerationStatus(enum.StrEnum):
    QUEUED = "queued"
    DISPATCHING = "dispatching"
    RUNNING = "running"
    CANCEL_REQUESTED = "cancel_requested"
    SUCCEEDED = "succeeded"
    CANCELLED_WITH_ARTIFACTS = "cancelled_with_artifacts"
    CANCELLED_WITHOUT_ARTIFACTS = "cancelled_without_artifacts"
    FAILED_WITH_ARTIFACTS = "failed_with_artifacts"
    FAILED_WITHOUT_ARTIFACTS = "failed_without_artifacts"
    INTERRUPTED = "interrupted"


TERMINAL_STATUSES: set[GenerationStatus] = {
    GenerationStatus.SUCCEEDED,
    GenerationStatus.CANCELLED_WITH_ARTIFACTS,
    GenerationStatus.CANCELLED_WITHOUT_ARTIFACTS,
    GenerationStatus.FAILED_WITH_ARTIFACTS,
    GenerationStatus.FAILED_WITHOUT_ARTIFACTS,
    GenerationStatus.INTERRUPTED,
}

ACTIVE_STATUSES: set[GenerationStatus] = {
    GenerationStatus.QUEUED,
    GenerationStatus.DISPATCHING,
    GenerationStatus.RUNNING,
    GenerationStatus.CANCEL_REQUESTED,
}


class ArtifactState(enum.StrEnum):
    PROVISIONAL = "provisional"
    SUPERSEDED = "superseded"
    BEST_AVAILABLE = "best_available"
    FINAL = "final"
    PARTIAL = "partial"


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    username: Mapped[str] = mapped_column(String(64), nullable=False)
    username_normalized: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    role: Mapped[UserRole] = mapped_column(Enum(UserRole), nullable=False, default=UserRole.USER)
    state: Mapped[UserState] = mapped_column(
        Enum(UserState), nullable=False, default=UserState.ACTIVE
    )
    must_change_password: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    is_bootstrap: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_system: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    session_epoch: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class Session(Base):
    __tablename__ = "sessions"

    id_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    csrf_token: Mapped[str] = mapped_column(String(64), nullable=False)
    session_epoch: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ip_hash: Mapped[str | None] = mapped_column(String(64))
    user_agent: Mapped[str | None] = mapped_column(String(300))


class LoginThrottle(Base):
    __tablename__ = "login_throttles"

    key_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    window_started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    blocked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class UserPreference(Base):
    __tablename__ = "user_preferences"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    gallery_scale: Mapped[int] = mapped_column(Integer, nullable=False, default=45)
    source_ratings_json: Mapped[dict[str, int]] = mapped_column(JSON, nullable=False, default=dict)
    source_colors_json: Mapped[dict[str, str]] = mapped_column(JSON, nullable=False, default=dict)
    checkpoint_tiers_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict
    )
    settings_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    settings_initialized: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class AutoGeneration(Base):
    __tablename__ = "auto_generations"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="off")
    snapshot_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    profile_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("workflow_profiles.id", ondelete="RESTRICT")
    )
    accepted_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    latest_prompt: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(String(100))
    message: Mapped[str | None] = mapped_column(Text)
    failures: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_retry_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class AutoGenerationCycle(Base):
    __tablename__ = "auto_generation_cycles"
    __table_args__ = (
        Index("ix_auto_cycles_owner", "user_id", "created_at"),
        Index("ix_auto_cycles_state", "user_id", "state", "revision"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("auto_generations.user_id", ondelete="CASCADE"), nullable=False
    )
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    state: Mapped[str] = mapped_column(String(32), nullable=False, default="preparing")
    claim: Mapped[str | None] = mapped_column(String(36))
    prompt_run_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("prompt_assistant_runs.id", ondelete="SET NULL")
    )
    prompt: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class WorkflowProfile(Base):
    __tablename__ = "workflow_profiles"
    __table_args__ = (
        UniqueConstraint("identity_key", name="uq_workflow_identity"),
        Index("ix_workflow_profiles_current", "is_current", "state"),
        # Resolves "does this worker carry that source?" during a pooled claim.
        Index("ix_workflow_profiles_instance_source", "instance_id", "is_current", "source_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    identity_key: Mapped[str] = mapped_column(String(500), nullable=False)
    basename: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    workflow_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    display_name: Mapped[str] = mapped_column(String(255), nullable=False)
    workflow_version: Mapped[str] = mapped_column(String(64), nullable=False)
    contract_schema_version: Mapped[str] = mapped_column(String(64), nullable=False)
    adapter_version: Mapped[str] = mapped_column(String(64), nullable=False, default="1.0.0")
    ui_graph_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    api_graph_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    contract_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    source_ui_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    source_api_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    manifest_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    resolved_contract_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    runtime_snapshot_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict
    )
    instance_id: Mapped[str | None] = mapped_column(String(64), index=True)
    source_key: Mapped[str | None] = mapped_column(String(64), index=True)
    source_id: Mapped[str | None] = mapped_column(String(1024))
    publication_id: Mapped[str | None] = mapped_column(String(36), index=True)
    publication_schema: Mapped[str | None] = mapped_column(String(64))
    manifest_sha256: Mapped[str | None] = mapped_column(String(64))
    published_at: Mapped[str | None] = mapped_column(String(100))
    warnings_json: Mapped[list[Any]] = mapped_column(JSON, nullable=False, default=list)
    readiness: Mapped[str] = mapped_column(String(40), nullable=False, default="ready")
    state: Mapped[WorkflowState] = mapped_column(
        Enum(WorkflowState), nullable=False, default=WorkflowState.VALID
    )
    is_current: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    validated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class LoraGroupingRevision(Base):
    __tablename__ = "lora_grouping_revisions"

    library_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    group_order_json: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)


class LoraGroup(Base):
    __tablename__ = "lora_groups"
    __table_args__ = (
        UniqueConstraint("library_key", "name_normalized", name="uq_lora_group_name"),
        UniqueConstraint("library_key", "id", name="uq_lora_group_library_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    library_key: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    name_normalized: Mapped[str] = mapped_column(String(240), nullable=False)


class LoraGroupMembership(Base):
    __tablename__ = "lora_group_memberships"
    __table_args__ = (
        ForeignKeyConstraint(
            ["library_key", "group_id"],
            ["lora_groups.library_key", "lora_groups.id"],
            ondelete="CASCADE",
        ),
    )

    library_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    lora_identity: Mapped[str] = mapped_column(String(68), primary_key=True)
    group_id: Mapped[str] = mapped_column(String(36), nullable=False)


class CheckpointTagRevision(Base):
    """One global row; every tag write checks and increments it (lora-group pattern)."""

    __tablename__ = "checkpoint_tag_revisions"

    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class CheckpointTag(Base):
    __tablename__ = "checkpoint_tags"
    __table_args__ = (UniqueConstraint("name_normalized", name="uq_checkpoint_tag_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(24), nullable=False)
    name_normalized: Mapped[str] = mapped_column(String(24), nullable=False)


class CheckpointTagMembership(Base):
    """One checkpoint identity under one tag; a tag with no rows stops existing."""

    __tablename__ = "checkpoint_tag_memberships"
    __table_args__ = (ForeignKeyConstraint(["tag_id"], ["checkpoint_tags.id"], ondelete="CASCADE"),)

    tag_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    checkpoint_identity: Mapped[str] = mapped_column(String(68), primary_key=True)


class LoraLibraryImage(Base):
    """One display image per shared LoRA identity, derived from that LoRA's Demo Reel.

    The row caches the image the reel's first slot supplies: the earliest favorited
    one, or that slot's image of the checkpoint named in the Demo Reel configuration,
    or the first image in the reel's own display order when neither applies.
    ``derived_generation_id``/``derived_artifact_id`` are a derivation marker only.
    Reconciliation resolves the current source image again and replaces the row
    whenever the marker no longer matches, so a source image that is deleted or
    invalidated needs no database reference of its own.
    """

    __tablename__ = "lora_library_images"

    lora_identity: Mapped[str] = mapped_column(String(68), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    storage_path: Mapped[str | None] = mapped_column(String(500), unique=True)
    derived_generation_id: Mapped[str | None] = mapped_column(String(36))
    derived_artifact_id: Mapped[str | None] = mapped_column(String(36))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class LoraImage(Base):
    """Legacy per-workflow thumbnail rows (read-only since the shared LoRA library)."""

    __tablename__ = "lora_images"

    workflow_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    control_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    item_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    binding_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    storage_path: Mapped[str | None] = mapped_column(String(500), unique=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class LoraOperation(Base):
    """Durable coordination record; ComfyUI owns the publication and weight journal."""

    __tablename__ = "lora_operations"
    __table_args__ = (
        UniqueConstraint("actor_id", "idempotency_key", name="uq_lora_operation_actor_key"),
        Index("ix_lora_operations_source_status", "source_id", "status"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    # Keep the coordination journal if an administrator account is removed mid-operation.
    actor_id: Mapped[str] = mapped_column(String(36), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(36), nullable=False)
    request_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    # The first target, for single-source records and older readers.
    source_key: Mapped[str] = mapped_column(String(64), nullable=False)
    source_id: Mapped[str] = mapped_column(String(1024), nullable=False)
    # "source" (one publication, before the shared library) or "library".
    scope: Mapped[str] = mapped_column(String(16), nullable=False, default="source")
    action: Mapped[str] = mapped_column(String(16), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    expected_revision_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    request_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    internal_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    message: Mapped[str | None] = mapped_column(Text)
    result_json: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    blockers_json: Mapped[list[Any]] = mapped_column(JSON, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class LoraOperationTarget(Base):
    """One publication changed by a library-wide LoRA operation."""

    __tablename__ = "lora_operation_targets"
    __table_args__ = (Index("ix_lora_operation_targets_source", "source_id"),)

    operation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("lora_operations.id", ondelete="CASCADE"), primary_key=True
    )
    source_id: Mapped[str] = mapped_column(String(1024), primary_key=True)
    source_key: Mapped[str] = mapped_column(String(64), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    expected_revision_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    candidate_revision_json: Mapped[dict[str, Any] | None] = mapped_column(JSON)


class WorkflowDiagnostic(Base):
    __tablename__ = "workflow_diagnostics"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    instance_id: Mapped[str | None] = mapped_column(String(64), index=True)
    basename: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    accepted: Mapped[bool] = mapped_column(Boolean, nullable=False)
    workflow_id: Mapped[str | None] = mapped_column(String(255))
    workflow_version: Mapped[str | None] = mapped_column(String(64))
    code: Mapped[str] = mapped_column(String(100), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    details_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ServiceHealth(Base):
    __tablename__ = "service_health"

    service: Mapped[str] = mapped_column(String(32), primary_key=True)
    available: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    capabilities_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    message: Mapped[str | None] = mapped_column(Text)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class WorkflowCatalogHealth(Base):
    __tablename__ = "workflow_catalog_health"

    instance_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    available: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    capabilities_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    message: Mapped[str | None] = mapped_column(Text)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ComfyUIInstanceHealth(Base):
    __tablename__ = "comfyui_instance_health"

    instance_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    available: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    message: Mapped[str | None] = mapped_column(Text)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Upload(Base):
    __tablename__ = "uploads"
    __table_args__ = (Index("ix_upload_owner_created", "owner_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[UploadKind] = mapped_column(Enum(UploadKind), nullable=False)
    storage_path: Mapped[str] = mapped_column(String(500), nullable=False, unique=True)
    original_name: Mapped[str] = mapped_column(String(255), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(100), nullable=False)
    byte_size: Mapped[int] = mapped_column(Integer, nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class PromptAssistantRun(Base):
    __tablename__ = "prompt_assistant_runs"
    __table_args__ = (Index("ix_prompt_run_owner_created", "owner_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    generation_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("generations.id", ondelete="SET NULL"), index=True
    )
    mode: Mapped[str] = mapped_column(String(40), nullable=False)
    thinking_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    prompt_before: Mapped[str] = mapped_column(Text, nullable=False, default="")
    creative_direction: Mapped[str] = mapped_column(Text, nullable=False, default="")
    model_name: Mapped[str | None] = mapped_column(String(255))
    template_version: Mapped[str] = mapped_column(String(64), nullable=False)
    ollama_output: Mapped[str | None] = mapped_column(Text)
    raw_response_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    instructions: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(String(100))
    error_message: Mapped[str | None] = mapped_column(Text)
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Collection(Base):
    __tablename__ = "collections"
    __table_args__ = (Index("ix_collections_owner_parent", "owner_id", "parent_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    parent_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("collections.id", ondelete="RESTRICT")
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    previews_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Owner-chosen review bookmark: the folder waits for a favorites pass later. It is
    # independent per folder, never propagates to descendants, and clears by owner choice.
    for_review: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Owner-chosen order among siblings sharing one parent. Newly created, moved, and
    # copied folders append after the existing siblings.
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class GenerationRun(Base):
    __tablename__ = "generation_runs"
    __table_args__ = (Index("ix_generation_runs_owner_created", "owner_id", "created_at", "id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    total_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    submission_failed_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    deleted_succeeded_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    deleted_failed_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    deleted_cancelled_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class GenerationRunMember(Base):
    __tablename__ = "generation_run_members"

    generation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("generations.id", ondelete="CASCADE"), primary_key=True
    )
    run_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("generation_runs.id", ondelete="CASCADE"), nullable=False, index=True
    )


class Generation(Base):
    __tablename__ = "generations"
    __table_args__ = (
        Index("ix_generations_owner_created", "owner_id", "accepted_at", "id"),
        Index("ix_generations_queue", "status", "queue_seq"),
        Index(
            "ix_generations_owner_activity", "owner_id", "status", "collection_id", "pending_delete"
        ),
        Index(
            "ix_generations_instance_queue",
            "comfyui_instance_id",
            "status",
            "queue_seq",
        ),
        Index("ix_generations_timing_audit", "status", "completed_at", "id"),
        Index("ix_generations_prompt_id", "comfyui_prompt_id"),
        Index(
            "ix_generations_owner_collection_accepted",
            "owner_id",
            "collection_id",
            "accepted_at",
            "id",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    collection_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("collections.id", ondelete="SET NULL")
    )
    status: Mapped[GenerationStatus] = mapped_column(
        Enum(GenerationStatus), nullable=False, default=GenerationStatus.QUEUED
    )
    queue_seq: Mapped[int] = mapped_column(Integer, nullable=False)
    auto_cycle_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("auto_generation_cycles.id", ondelete="SET NULL"), index=True
    )
    correlation_id: Mapped[str] = mapped_column(String(36), nullable=False, default=uuid_str)
    comfyui_client_id: Mapped[str] = mapped_column(String(64), nullable=False, default=uuid_str)
    comfyui_prompt_id: Mapped[str | None] = mapped_column(String(100))
    # Null until the dispatcher claims the job for one image worker. Image
    # execution is bound late so any idle pool member can take the next job.
    comfyui_instance_id: Mapped[str | None] = mapped_column(String(64))
    comfyui_instance_label: Mapped[str | None] = mapped_column(String(120))

    workflow_profile_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workflow_profiles.id", ondelete="RESTRICT"), nullable=False
    )
    workflow_id: Mapped[str] = mapped_column(String(255), nullable=False)
    workflow_display_name: Mapped[str] = mapped_column(String(255), nullable=False)
    checkpoint_id: Mapped[str | None] = mapped_column(String(68))
    workflow_version: Mapped[str] = mapped_column(String(64), nullable=False)
    contract_schema_version: Mapped[str] = mapped_column(String(64), nullable=False)
    adapter_version: Mapped[str] = mapped_column(String(64), nullable=False)
    ui_graph_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    api_graph_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    contract_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    resolved_contract_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)

    requested_controls_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    effective_controls_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    resolved_seeds_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    selected_preset: Mapped[str | None] = mapped_column(String(100))
    requested_outputs_json: Mapped[list[Any]] = mapped_column(JSON, nullable=False, default=list)
    final_prompt: Mapped[str] = mapped_column(Text, nullable=False)
    prompt_fingerprint: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        default=lambda context: hashlib.sha256(
            context.get_current_parameters()["final_prompt"].encode("utf-8")
        ).hexdigest(),
    )
    # Assistant inputs in force when this generation was accepted, so recall can
    # restore the Creative Direction section for every generation (manual,
    # composed, and any batch item). Null for rows accepted before the snapshot
    # existed; those keep run-based recall when a run is linked.
    prompt_assistant_json: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    compiled_graph_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    compiled_graph_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    submitted_graph_json: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    submitted_graph_sha256: Mapped[str | None] = mapped_column(String(64))

    current_stage_id: Mapped[str | None] = mapped_column(String(100))
    current_stage_label: Mapped[str | None] = mapped_column(String(255))
    current_stage_sequence: Mapped[int | None] = mapped_column(Integer)
    timing_batch_id: Mapped[str | None] = mapped_column(String(36), index=True)
    execution_timing_json: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    progress_json: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    best_available_artifact_id: Mapped[str | None] = mapped_column(String(36))
    canonical_artifact_id: Mapped[str | None] = mapped_column(String(36))
    artifact_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    final_artifact_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    error_code: Mapped[str | None] = mapped_column(String(100))
    error_message: Mapped[str | None] = mapped_column(Text)
    internal_diagnostics_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict
    )
    generation_source_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict
    )
    raw_history_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    declared_outputs_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict
    )
    unmapped_outputs_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict
    )
    result_warnings_json: Mapped[list[Any]] = mapped_column(JSON, nullable=False, default=list)
    result_errors_json: Mapped[list[Any]] = mapped_column(JSON, nullable=False, default=list)
    comfyui_status_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)

    cancel_requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    pending_delete: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    accepted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    dispatched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class Favorite(Base):
    __tablename__ = "favorites"
    __table_args__ = (
        UniqueConstraint("owner_id", "generation_id", name="uq_favorite_owner_generation"),
        Index("ix_favorites_owner_created", "owner_id", "created_at", "id"),
        Index("ix_favorites_generation", "generation_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    generation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("generations.id", ondelete="CASCADE"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class CollectionFavorite(Base):
    __tablename__ = "collection_favorites"
    __table_args__ = (
        UniqueConstraint(
            "owner_id", "collection_id", name="uq_collection_favorite_owner_collection"
        ),
        Index("ix_collection_favorites_owner_created", "owner_id", "created_at", "id"),
        Index("ix_collection_favorites_collection", "collection_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    collection_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("collections.id", ondelete="CASCADE"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class GenerationUpload(Base):
    __tablename__ = "generation_uploads"
    __table_args__ = (UniqueConstraint("generation_id", "control_id", name="uq_generation_upload"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    generation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("generations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    upload_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("uploads.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    control_id: Mapped[str] = mapped_column(String(255), nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)


class Artifact(Base):
    __tablename__ = "artifacts"
    __table_args__ = (
        Index("ix_artifact_generation_sequence", "generation_id", "sequence", "batch_index"),
        Index("ix_artifact_owner", "owner_id", "id"),
        UniqueConstraint(
            "generation_id",
            "output_id",
            "sequence",
            "batch_index",
            "sha256",
            name="uq_artifact_generation_output_hash",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    generation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("generations.id", ondelete="CASCADE"), nullable=False
    )
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    output_id: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(100), nullable=False)
    kind: Mapped[str] = mapped_column(String(30), nullable=False)
    state: Mapped[ArtifactState] = mapped_column(Enum(ArtifactState), nullable=False)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    batch_index: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    parent_artifact_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("artifacts.id", ondelete="SET NULL")
    )
    storage_path: Mapped[str] = mapped_column(String(500), nullable=False, unique=True)
    thumbnail_path: Mapped[str | None] = mapped_column(String(500), unique=True)
    mime_type: Mapped[str] = mapped_column(String(100), nullable=False)
    byte_size: Mapped[int] = mapped_column(Integer, nullable=False)
    width: Mapped[int | None] = mapped_column(Integer)
    height: Mapped[int | None] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    source_node_id: Mapped[str | None] = mapped_column(String(100))
    source_filename: Mapped[str | None] = mapped_column(String(500))
    source_subfolder: Mapped[str | None] = mapped_column(String(500))
    source_type: Mapped[str | None] = mapped_column(String(50))
    usable_on_cancel: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    usable_on_failure: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    canonical: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    best_available: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    emitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    available_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class GenerationEvent(Base):
    __tablename__ = "generation_events"
    __table_args__ = (
        Index("ix_generation_events_owner_id", "owner_id", "id"),
        Index("ix_generation_events_generation_id", "generation_id", "id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    generation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("generations.id", ondelete="CASCADE"), nullable=False
    )
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    event_type: Mapped[str] = mapped_column(String(100), nullable=False)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class GenerationTimingProfile(Base):
    """Bounded, content-free timing statistics used for generation ETA lookup."""

    __tablename__ = "generation_timing_profiles"
    __table_args__ = (
        UniqueConstraint(
            "feature_version",
            "scope",
            "scope_key",
            name="uq_generation_timing_profile_scope",
        ),
        Index("ix_generation_timing_profiles_lookup", "feature_version", "scope", "scope_key"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    feature_version: Mapped[int] = mapped_column(Integer, nullable=False)
    scope: Mapped[str] = mapped_column(String(40), nullable=False)
    scope_key: Mapped[str] = mapped_column(String(64), nullable=False)
    sample_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    samples_json: Mapped[list[Any]] = mapped_column(JSON, nullable=False, default=list)
    median_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    lower_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    upper_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class GenerationTimingAuditState(Base):
    """Single bounded cursor for idle timing-profile maintenance."""

    __tablename__ = "generation_timing_audit_state"

    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    feature_version: Mapped[int] = mapped_column(Integer, nullable=False)
    cursor_completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cursor_generation_id: Mapped[str | None] = mapped_column(String(36))
    backfill_complete: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class SchedulerState(Base):
    __tablename__ = "scheduler_state"

    key: Mapped[str] = mapped_column(String(50), primary_key=True)
    last_user_id: Mapped[str | None] = mapped_column(String(36))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    actor_user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    target_type: Mapped[str] = mapped_column(String(50), nullable=False)
    target_id: Mapped[str] = mapped_column(String(100), nullable=False)
    action: Mapped[str] = mapped_column(String(100), nullable=False)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class AppLock(Base):
    """Small database-backed lock/sequence row for SQLite-safe coordination."""

    __tablename__ = "app_locks"

    key: Mapped[str] = mapped_column(String(50), primary_key=True)
    integer_value: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    token: Mapped[bytes | None] = mapped_column(LargeBinary)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class PromptGenerationRun(Base):
    __tablename__ = "prompt_generation_runs"
    __table_args__ = (Index("ix_prompt_runs_queue", "status", "instance_id", "queue_seq"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    owner_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id", ondelete="CASCADE"))
    profile_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workflow_profiles.id", ondelete="RESTRICT")
    )
    instance_id: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(32), default="queued")
    queue_seq: Mapped[int] = mapped_column(Integer)
    automatic: Mapped[bool] = mapped_column(Boolean, default=False)
    request_json: Mapped[dict[str, Any]] = mapped_column(JSON)
    contract_json: Mapped[dict[str, Any]] = mapped_column(JSON)
    compiled_graph_json: Mapped[dict[str, Any]] = mapped_column(JSON)
    compiled_graph_sha256: Mapped[str] = mapped_column(String(64))
    resolved_seeds_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    comfyui_prompt_id: Mapped[str | None] = mapped_column(String(255))
    prompt: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(String(100))
    error_message: Mapped[str | None] = mapped_column(Text)
    internal_diagnostics_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class PromptRerunRun(Base):
    __tablename__ = "prompt_rerun_runs"
    __table_args__ = (Index("ix_rerun_owner_collection", "owner_id", "collection_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    owner_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id", ondelete="CASCADE"))
    collection_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("collections.id", ondelete="SET NULL")
    )
    stopped: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ExpectationCheck(Base):
    """A Creative Direction composition verified against expectations with vision."""

    __tablename__ = "expectation_checks"
    __table_args__ = (Index("ix_expectation_checks_owner_status", "owner_id", "status"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="composing")
    purpose: Mapped[str] = mapped_column(String(16), nullable=False)
    request_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    collection_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("collections.id", ondelete="SET NULL")
    )
    best_attempt: Mapped[int | None] = mapped_column(Integer)
    final_prompt: Mapped[str | None] = mapped_column(Text)
    final_composition_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("prompt_assistant_runs.id", ondelete="SET NULL")
    )
    queued_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    error_code: Mapped[str | None] = mapped_column(String(100))
    error_message: Mapped[str | None] = mapped_column(Text)
    failures: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_retry_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ExpectationCheckAttempt(Base):
    __tablename__ = "expectation_check_attempts"
    __table_args__ = (
        UniqueConstraint("check_id", "number", name="uq_expectation_attempt_number"),
        Index("ix_expectation_attempts_generation", "generation_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    check_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("expectation_checks.id", ondelete="CASCADE"), nullable=False
    )
    number: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="composing")
    prompt: Mapped[str | None] = mapped_column(Text)
    composition_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("prompt_assistant_runs.id", ondelete="SET NULL")
    )
    generation_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("generations.id", ondelete="SET NULL")
    )
    evaluation_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    score: Mapped[int | None] = mapped_column(Integer)
    error_code: Mapped[str | None] = mapped_column(String(100))
    error_message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class GenerationPreparation(Base):
    __tablename__ = "generation_preparations"
    __table_args__ = (
        Index("ix_preparation_owner_group", "owner_id", "group_id"),
        Index("ix_preparation_status", "status"),
        Index("ix_preparation_rerun_position", "rerun_id", "position"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uuid_str)
    group_id: Mapped[str] = mapped_column(String(36))
    owner_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id", ondelete="CASCADE"))
    profile_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workflow_profiles.id", ondelete="RESTRICT")
    )
    prompt_run_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("prompt_generation_runs.id", ondelete="CASCADE")
    )
    rerun_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("prompt_rerun_runs.id", ondelete="CASCADE")
    )
    auto_cycle_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("auto_generation_cycles.id", ondelete="SET NULL")
    )
    activity_run_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("generation_runs.id", ondelete="CASCADE")
    )
    position: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(32), default="preparing")
    request_json: Mapped[dict[str, Any]] = mapped_column(JSON)
    assistant_run_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("prompt_assistant_runs.id", ondelete="SET NULL")
    )
    generation_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("generations.id", ondelete="SET NULL")
    )
    prompt: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(String(100))
    error_message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
