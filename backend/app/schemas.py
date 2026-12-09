from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)

from .config import COMFYUI_INSTANCE_ID_PATTERN
from .domain import expectations as expectation_rules
from .domain.lora_stack import MAX_TRIGGER_WORD
from .domain.model_choice import normalize_assistant_model
from .domain.prompt_instructions import DEFAULT_PROMPT_INSTRUCTIONS
from .domain.source_metadata import GenerationSourceMetadata, TechnicalInventoryMetadata

# The ceiling on one submission. Batch items, prepared items, an automatic cycle, and a
# Prompt Re-run plan (prompts x checkpoints x quantity) all expand through the same
# acceptance path and commit in one transaction, so they share one bound. ComfyUI itself
# is not the constraint: every accepted generation is submitted on its own POST /prompt.
# The browser mirrors this value as MAX_BATCH_GENERATION_ITEMS in frontend/src/lib.mjs.
MAX_BATCH_GENERATION_ITEMS = 1024


class APIModel(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="forbid")


class ErrorBody(APIModel):
    code: str
    message: str
    fields: dict[str, str] = Field(default_factory=dict)
    details: dict[str, Any] = Field(default_factory=dict)
    request_id: str | None = None


class ErrorResponse(APIModel):
    error: ErrorBody


class UserPublic(APIModel):
    id: str
    username: str
    role: str
    must_change_password: bool
    created_at: datetime


class SessionInfo(APIModel):
    authenticated: bool
    user: UserPublic | None = None
    csrf_token: str | None = None
    app_title: str


class LoginRequest(APIModel):
    username: str
    password: str


class ChangePasswordRequest(APIModel):
    current_password: str | None = None
    new_password: str


class CreateUserRequest(APIModel):
    username: str
    temporary_password: str


class ResetPasswordRequest(APIModel):
    temporary_password: str


class SourceSettings(APIModel):
    values: dict[str, Any] = Field(default_factory=dict)
    explicitInputIds: list[str] = Field(default_factory=list)
    selectedPreset: str | None = None
    revision: dict[str, Any] | None = None
    interface: dict[str, Any] | None = None
    lora_strength_memory: dict[str, dict[str, float]] = Field(default_factory=dict)


class PromptGenerationSettings(APIModel):
    @model_validator(mode="before")
    @classmethod
    def discard_runtime_preference(cls, value: Any) -> Any:
        if isinstance(value, dict):
            return {key: item for key, item in value.items() if key != "runtime_id"}
        return value

    previous_assistant_mode: Literal["create", "refine"] | None = None
    enabled: bool = False
    active_source: str | None = None
    sources: dict[str, SourceSettings] = Field(default_factory=dict)


class ExpectationSettings(APIModel):
    """Creative Direction expectations as edited in the panel (raw text, one per line)."""

    enabled: bool = False
    text: str = Field(default="", max_length=expectation_rules.MAX_EXPECTATIONS_TEXT_LENGTH)
    threshold: int = Field(default=expectation_rules.DEFAULT_THRESHOLD, ge=1, le=100)
    max_attempts: int = Field(
        default=expectation_rules.DEFAULT_MAX_ATTEMPTS, ge=1, le=expectation_rules.MAX_ATTEMPTS
    )


class SharedSettings(APIModel):
    # `grouped` sections the view by prompt, `classic` lists every generation in one grid, and
    # `checkpoints` sections it by the checkpoint that made each image. A browser keeps its own
    # choice and the account value only seeds a browser that has never chosen, so one browser never
    # restyles another.
    gallery_layout: Literal["grouped", "classic", "checkpoints"] = "grouped"
    prompt_generation: PromptGenerationSettings = Field(default_factory=PromptGenerationSettings)
    active_source: str | None = None
    sources: dict[str, SourceSettings] = Field(default_factory=dict)
    model_selections: dict[str, dict[str, list[str]]] = Field(default_factory=dict)
    quantity: int = Field(default=1, ge=1, le=16)
    control_sections: dict[str, bool] = Field(default_factory=dict)
    recent_resolutions: dict[str, list[dict[str, int]]] = Field(default_factory=dict)
    creative_direction: str = ""
    assistant_mode: Literal["create", "refine"] = "refine"
    assistant_think: bool = True
    assistant_instructions: dict[str, str] = Field(default_factory=dict)
    # The Creative Direction model this account chose, as the LLM Router names it. None means let
    # this application choose, which is what it did before the choice existed. A model the router
    # no longer publishes is kept: it answers again when the router publishes it again.
    assistant_model: str | None = None
    use_creative_direction: bool = False
    creative_direction_expectations: ExpectationSettings = Field(
        default_factory=ExpectationSettings
    )
    max_generations: int | None = Field(default=200, ge=1, le=1_000_000)

    @field_validator("gallery_layout", mode="before")
    @classmethod
    def upgrade_gallery_layout_name(cls, value: Any) -> Any:
        # The third layout grouped by published source before it grouped by checkpoint. A browser
        # that chose it stores the old name, and a tab still running the previous bundle keeps
        # sending it, so the value upgrades on read rather than being rejected or dropped.
        return "checkpoints" if value == "sources" else value

    @field_validator("assistant_model", mode="before")
    @classmethod
    def normalize_assistant_model(cls, value: Any) -> str | None:
        return normalize_assistant_model(value)

    @model_validator(mode="before")
    @classmethod
    def discard_runtime_preference(cls, value: Any) -> Any:
        if isinstance(value, dict):
            return {key: item for key, item in value.items() if key != "runtime_id"}
        return value

    @model_validator(mode="after")
    def bounded(self) -> SharedSettings:
        if len(self.model_dump_json()) > 2_000_000:
            raise ValueError("Saved settings exceed the size limit")
        if any(len(value) > 8000 for value in self.assistant_instructions.values()):
            raise ValueError("Prompt instructions exceed the size limit")
        return self


class PreferenceResponse(APIModel):
    revision: int = 0
    settings_initialized: bool = False
    settings: SharedSettings = Field(default_factory=SharedSettings)
    gallery_scale: int
    source_ratings: dict[str, int] = Field(default_factory=dict)
    source_colors: dict[str, str] = Field(default_factory=dict)
    checkpoint_tiers: dict[str, list[str]] = Field(default_factory=dict)


class PreferenceUpdate(APIModel):
    expected_revision: int | None = Field(default=None, ge=0)
    import_if_empty: bool = False
    settings: SharedSettings | None = None
    gallery_scale: int | None = Field(default=None, ge=0, le=100)
    source_ratings: dict[str, StrictInt] | None = None
    source_colors: dict[str, str] | None = None
    checkpoint_tiers: dict[StrictStr, list[StrictStr]] | None = None

    @field_validator("source_ratings")
    @classmethod
    def validate_source_ratings(cls, value: dict[str, int] | None) -> dict[str, int] | None:
        if value is None:
            return value
        if len(value) > 500:
            raise ValueError("source_ratings cannot contain more than 500 entries")
        for key, rating in value.items():
            if not key or key != key.strip() or len(key) > 256:
                raise ValueError("source rating keys must be 1 to 256 non-whitespace characters")
            if isinstance(rating, bool) or rating < 1 or rating > 5:
                raise ValueError("source ratings must be integers from 1 to 5")
        return value

    @field_validator("source_colors")
    @classmethod
    def validate_source_colors(cls, value: dict[str, str] | None) -> dict[str, str] | None:
        if value is None:
            return value
        if len(value) > 500:
            raise ValueError("source_colors cannot contain more than 500 entries")
        for key, color in value.items():
            if not key or key != key.strip() or len(key) > 256:
                raise ValueError("source color keys must be 1 to 256 non-whitespace characters")
            normalized = str(color or "").strip()
            if not normalized or normalized.lower() == "none":
                value[key] = ""
                continue
            if not re.fullmatch(r"#[0-9a-fA-F]{6}", normalized):
                raise ValueError("source colors must be #rrggbb hex values or empty")
            value[key] = normalized.lower()
        return value

    @field_validator("checkpoint_tiers")
    @classmethod
    def validate_checkpoint_tiers(
        cls, value: dict[str, list[str]] | None
    ) -> dict[str, list[str]] | None:
        if value is None:
            return None
        if set(value) - {"A", "B", "C", "D", "F"}:
            raise ValueError("checkpoint tier names must be A, B, C, D, or F")
        seen: set[str] = set()
        for choices in value.values():
            for identity in choices:
                if not re.fullmatch(r"cp1_[0-9a-f]{64}", identity):
                    raise ValueError("checkpoint tiers require opaque checkpoint identities")
                if identity in seen:
                    raise ValueError("a checkpoint cannot appear in more than one tier")
                seen.add(identity)
        if len(seen) > 25_000:
            raise ValueError("checkpoint_tiers cannot contain more than 25000 checkpoints")
        return value

    @model_validator(mode="after")
    def validate_update_fields(self) -> PreferenceUpdate:
        if (
            self.gallery_scale is None
            and self.source_ratings is None
            and self.source_colors is None
            and self.checkpoint_tiers is None
            and self.settings is None
        ):
            raise ValueError("at least one preference field is required")
        return self


class WorkflowIdentity(APIModel):
    workflow_id: str
    workflow_version: str
    ui_graph_sha256: str
    api_graph_sha256: str
    contract_sha256: str


class SourceRevision(APIModel):
    publication_id: str
    workflow_sha256: str
    api_sha256: str
    manifest_sha256: str


class AdminLoraItem(APIModel):
    id: str
    label: str
    description: str | None = None
    trigger_word: str | None = None
    lora_identity: str | None = None
    demo_reel_enabled: bool = True


class LibraryMemberRevision(APIModel):
    source_key: str = Field(min_length=64, max_length=64, pattern=r"^[a-f0-9]{64}$")
    revision: SourceRevision


class AdminLoraLibraryMember(APIModel):
    source_key: str
    display_name: str
    revision: SourceRevision
    in_sync: bool
    missing_count: int = 0
    item_count: int = 0


class AdminLoraLibrary(APIModel):
    key: str
    label: str
    members: list[AdminLoraLibraryMember] = Field(default_factory=list)
    items: list[AdminLoraItem] = Field(default_factory=list)
    in_sync: bool
    conflicts: list[str] = Field(default_factory=list)
    eligible: bool
    reason: str | None = None
    can_sync: bool = False
    expected_library: list[LibraryMemberRevision] = Field(default_factory=list)


class AdminLoraLibraries(APIModel):
    libraries: list[AdminLoraLibrary] = Field(default_factory=list)
    active_operation: str | None = None


class LoraOperationCreate(APIModel):
    kind: Literal["install", "remove", "edit", "sync"]
    library: str = Field(min_length=1, max_length=64, pattern=r"^[a-z0-9][a-z0-9_.-]{0,63}$")
    expected_library: list[LibraryMemberRevision] = Field(min_length=1, max_length=50)
    idempotency_key: str = Field(pattern=r"^[a-f0-9-]{36}$")
    filename: str | None = Field(default=None, max_length=255)
    display_name: str | None = Field(default=None, max_length=120)
    trigger_word: str | None = Field(default=None, max_length=MAX_TRIGGER_WORD)
    lora_id: str | None = Field(default=None, pattern=r"^[a-z][a-z0-9_]{0,63}$")

    @model_validator(mode="after")
    def validate_action(self) -> LoraOperationCreate:
        if self.kind == "install":
            if (
                not self.filename
                or self.filename != self.filename.split("/")[-1]
                or "\\" in self.filename
                or self.filename in {".", ".."}
                or not self.filename.lower().endswith(".safetensors")
                or not self.display_name
                or not self.display_name.strip()
                or not self.trigger_word
                or not self.trigger_word.strip()
                or self.lora_id is not None
            ):
                raise ValueError(
                    "Installation requires one .safetensors filename, title, and trigger word."
                )
            self.display_name = self.display_name.strip()
            self.trigger_word = self.trigger_word.strip()
        elif self.kind == "edit":
            if (
                self.lora_id is None
                or self.filename is not None
                or self.display_name is None
                or not self.display_name.strip()
                or self.trigger_word is None
            ):
                raise ValueError("Editing requires a published LoRA ID, title, and trigger word.")
            self.display_name = self.display_name.strip()
            self.trigger_word = self.trigger_word.strip()
        elif self.kind == "sync":
            if any(
                value is not None
                for value in (self.lora_id, self.filename, self.display_name, self.trigger_word)
            ):
                raise ValueError("Library sync takes no LoRA fields.")
        elif self.lora_id is None or any(
            value is not None for value in (self.filename, self.display_name, self.trigger_word)
        ):
            raise ValueError("Removal requires only a published LoRA ID.")
        keys = [member.source_key for member in self.expected_library]
        if len(set(keys)) != len(keys):
            raise ValueError("Each library member appears once.")
        return self


class LoraOperationPublic(APIModel):
    id: str
    status: Literal["awaiting_upload", "running", "succeeded", "failed", "repair_required"]
    message: str | None = None
    result: dict[str, Any] | None = None
    blockers: list[str] = Field(default_factory=list)


class ModelSelectorChoice(APIModel):
    checkpoint_id: str | None = None
    value: str
    label: str
    released_month: str | None = Field(
        default=None,
        pattern=r"^(19|20|21)\d{2}-(0[1-9]|1[0-2])$",
    )


class ModelSelector(APIModel):
    parameter_id: str
    label: str
    description: str
    default: str
    choices: list[ModelSelectorChoice]


class WorkflowReplica(APIModel):
    instance_id: str
    source_key: str
    revision: SourceRevision
    readiness: str
    available: bool
    cached: bool


class WorkflowSummary(APIModel):
    replicas: list[WorkflowReplica] = Field(default_factory=list)
    output_kind: Literal["image", "text"] = "image"
    source_key: str
    display_name: str
    instance_id: str
    readiness: str
    available: bool
    cached: bool
    message: str | None = None
    warnings: list[str] = Field(default_factory=list)
    revision: SourceRevision
    generation_source: GenerationSourceMetadata | None = None
    technical_inventory: TechnicalInventoryMetadata | None = None
    model_selectors: list[ModelSelector] = Field(default_factory=list)
    profile_id: str | None = None
    workflow_id: str | None = None
    workflow_version: str | None = None
    ui_graph_sha256: str | None = None
    api_graph_sha256: str | None = None
    contract_sha256: str | None = None
    contract_schema_version: str | None = None
    adapter_version: str | None = None


class WorkflowDetail(WorkflowSummary):
    interface: dict[str, Any]


class ComfyUIInstanceStatus(APIModel):
    id: str
    label: str
    description: str | None = None
    is_default: bool
    available: bool
    message: str | None = None
    checked_at: datetime | None = None
    # Stage this instance serves, and whether it currently executes image work.
    role: Literal["image", "text", "unused"] = "unused"
    in_image_pool: bool = False
    busy: bool = False


class ImageWorkerPoolStatus(APIModel):
    """Aggregate image-pool occupancy.

    Per-entry concurrency stays private; these aggregates exist so the browser
    can report how many workers are free without exposing routing controls.
    """

    worker_count: int = 0
    available_count: int = 0
    idle_count: int = 0
    busy_count: int = 0
    free_slot_count: int = 0
    unassigned_queued_count: int = 0


class ComfyUIInstanceList(APIModel):
    default_instance_id: str
    text_instance_id: str | None = None
    configuration_mode: Literal["explicit", "legacy"]
    image_pool: ImageWorkerPoolStatus = Field(default_factory=ImageWorkerPoolStatus)
    image_pool_instance_ids: list[str] = Field(default_factory=list)
    items: list[ComfyUIInstanceStatus]


def _normalized_expectations(value: list[str]) -> list[str]:
    try:
        return expectation_rules.normalize_expectations(value)
    except ValueError as exc:
        raise ValueError(str(exc)) from exc


class ExpectationSnapshot(APIModel):
    """Expectations in force when a generation was accepted, for recall."""

    enabled: bool = False
    items: list[str] = Field(default_factory=list, max_length=expectation_rules.MAX_EXPECTATIONS)
    threshold: int = Field(default=expectation_rules.DEFAULT_THRESHOLD, ge=1, le=100)
    max_attempts: int = Field(
        default=expectation_rules.DEFAULT_MAX_ATTEMPTS, ge=1, le=expectation_rules.MAX_ATTEMPTS
    )

    @field_validator("items")
    @classmethod
    def normalize_items(cls, value: list[str]) -> list[str]:
        return _normalized_expectations(value) if value else []


class PromptAssistantSnapshot(APIModel):
    """Assistant inputs in force when a generation was submitted.

    The browser sends this with every generation request (single and every
    batch item) so recall can restore the Creative Direction section even for
    manual generations and for batch items whose prompt was composed by a run
    linked to a different item.
    """

    mode: Literal["refine", "create"]
    creative_direction: str = ""
    instructions: str | None = Field(default=None, max_length=8000)
    thinking_enabled: bool = True
    expectations: ExpectationSnapshot | None = None

    @field_validator("instructions")
    @classmethod
    def normalize_instructions(cls, value: str | None) -> str | None:
        # Unlike PromptComposeRequest, empty instructions are legal here: the
        # snapshot records what the panel had, and an empty value means "no
        # instructions in force" (assistant unavailable or cleared).
        return value.strip() if value is not None and value.strip() else None


class GenerationCreate(APIModel):
    source_key: str | None = None
    parameters: dict[str, Any] | None = None
    revision: SourceRevision | None = None
    prompt_assistant_run_id: str | None = None
    prompt_assistant: PromptAssistantSnapshot | None = None
    collection_id: str | None = None
    comfyui_instance_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        pattern=COMFYUI_INSTANCE_ID_PATTERN,
        json_schema_extra={"deprecated": True},
    )

    # Temporary compatibility envelope for the pre-publication browser/API. It resolves only to
    # a current validated publication and never revives embedded-contract discovery.
    profile_id: str | None = None
    controls: dict[str, Any] | None = None
    preset_id: str | None = None
    requested_outputs: list[str] = Field(default_factory=list)
    expected_identity: WorkflowIdentity | None = None

    @model_validator(mode="after")
    def validate_request_shape(self) -> GenerationCreate:
        if not self.source_key and not self.profile_id:
            raise ValueError("source_key is required")
        if self.source_key and self.profile_id:
            raise ValueError("send source_key, not both source_key and legacy profile_id")
        if self.parameters is not None and self.controls is not None:
            raise ValueError("send parameters, not both parameters and legacy controls")
        return self

    @property
    def public_parameters(self) -> dict[str, Any]:
        return self.parameters if self.parameters is not None else (self.controls or {})


class ValidationResult(APIModel):
    valid: bool
    effective_parameters: dict[str, Any] = Field(default_factory=dict)
    resolved_seeds: dict[str, str] = Field(default_factory=dict)
    errors: dict[str, str] = Field(default_factory=dict)
    compiled_graph_sha256: str | None = None


class ArtifactSummary(APIModel):
    id: str
    output_id: str
    role: str
    kind: str
    state: str
    sequence: int
    batch_index: int
    width: int | None = None
    height: int | None = None
    canonical: bool
    best_available: bool
    content_url: str
    thumbnail_url: str | None = None
    available_at: datetime


class DeclaredArtifactReference(APIModel):
    batch_index: int = Field(ge=0)
    filename: str | None = None
    subfolder: str = ""
    type: Literal["input", "output", "temp"] = "output"
    artifact: ArtifactSummary | None = None


class DeclaredOutputSummary(APIModel):
    schema_version: str | None = None
    id: str
    output_id: str
    # Stored pre-publication rows may contain historical role/kind values; new discovery emits
    # only the strict image-role vocabulary enforced by publication validation.
    role: str
    kind: str
    label: str | None = None
    cardinality: str
    description: str
    artifacts: list[DeclaredArtifactReference] = Field(default_factory=list)


class GenerationEta(APIModel):
    sample_count: int = Field(default=0, ge=0)
    model_version: int = 0
    remaining_seconds: float = Field(ge=0)
    completion_at: datetime
    lower_seconds: float = Field(ge=0)
    upper_seconds: float = Field(ge=0)
    confidence: Literal["low", "medium", "high"]
    basis: str = Field(min_length=1, max_length=100)
    updated_at: datetime

    @model_validator(mode="after")
    def validate_interval(self) -> GenerationEta:
        if not self.lower_seconds <= self.remaining_seconds <= self.upper_seconds:
            raise ValueError("ETA interval must contain the point estimate")
        return self


class GenerationProgress(APIModel):
    kind: Literal["indeterminate", "node"]
    node_id: str | None = None
    display_node_id: str | None = None
    real_node_id: str | None = None
    parent_node_id: str | None = None
    label: str
    value: int | float | None = None
    maximum: int | float | None = None
    fraction: float | None = Field(default=None, ge=0, le=1)
    eta: GenerationEta | None = None
    updated_at: datetime


class GenerationSummary(APIModel):
    id: str
    prompt_fingerprint: str | None = None
    status: str
    workflow_display_name: str
    checkpoint_label: str | None = None
    checkpoint_id: str | None = None
    # Null until an image worker claims the generation.
    comfyui_instance_id: str | None = None
    comfyui_instance_label: str | None = None
    accepted_at: datetime
    generation_duration_seconds: float | None = None
    current_stage_id: str | None = None
    current_stage_label: str | None = None
    progress: GenerationProgress | None = None
    artifact_count: int
    image_count: int
    final_artifact_count: int
    best_available_artifact_id: str | None = None
    canonical_artifact_id: str | None = None
    display_artifact: ArtifactSummary | None = None
    expected_width: int | None = None
    expected_height: int | None = None
    error_message: str | None = None
    recall_available: bool = False
    recall_source_available: bool = False
    recall_warning: str | None = None
    recall_unavailable_reason: str | None = None
    is_favorite: bool = False
    cancel_allowed: bool = False
    prompt_id: str | None = None
    source_key: str | None = None
    publication_id: str | None = None
    collection_id: str | None = None

    @field_validator("accepted_at")
    @classmethod
    def normalize_accepted_at(cls, value: datetime) -> datetime:
        # SQLite reloads stored UTC timestamps without tzinfo. Keep acceptance
        # responses and later reads on the same unambiguous timeline.
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)


class GenerationPage(APIModel):
    items: list[GenerationSummary]
    next_cursor: str | None = None


CheckpointRank = Literal["A", "B", "C", "D", "F"]


# One checkpoint of the By-checkpoint gallery layout: the opaque checkpoint identity recorded when a
# generation was accepted, or `unkeyed` for the generations that were accepted before checkpoint
# identity existed. Both spellings are opaque on the wire, and
# `gallery_filters.checkpoint_group_expression()` produces exactly these values, so every group a
# browser renders can be named back to the server.
CHECKPOINT_GROUP_KEY_PATTERN = r"^(?:cp1_[a-f0-9]{64}|unkeyed)$"


class GalleryFilters(APIModel):
    favorites_only: bool = False
    unfavorited_only: bool = False
    excluded_checkpoint_ranks: list[CheckpointRank] = Field(default_factory=list)
    # Restricts a view to one checkpoint, which is how a By-checkpoint section resolves its complete
    # membership and its whole-checkpoint selection.
    checkpoint_key: str | None = Field(default=None, pattern=CHECKPOINT_GROUP_KEY_PATTERN)

    @model_validator(mode="after")
    def validate_filters(self) -> GalleryFilters:
        if self.favorites_only and self.unfavorited_only:
            raise ValueError("A view is filtered to favorites or to unfavorited items, not both.")
        self.excluded_checkpoint_ranks = list(dict.fromkeys(self.excluded_checkpoint_ranks))
        return self

    @property
    def filtered(self) -> bool:
        return bool(
            self.favorites_only
            or self.unfavorited_only
            or self.excluded_checkpoint_ranks
            or self.checkpoint_key
        )


class GalleryCheckpointCount(APIModel):
    """One checkpoint present in a gallery view, newest activity first."""

    checkpoint_key: str = Field(pattern=CHECKPOINT_GROUP_KEY_PATTERN)
    generation_count: int


class PromptGroupLookup(GalleryFilters):
    collection_id: str | None = None
    generation_ids: list[str] = Field(min_length=1, max_length=500)


class PromptGroupSummary(APIModel):
    id: str
    generation_count: int
    previous_generation_id: str | None
    after_cursor: str
    # A Demo Reel's prompt runs are its prompt slots, so the lookup carries the slot's own title
    # (or its "Prompt N" fallback) for the section a reel's gallery heads. Null everywhere else.
    slot_title: str | None = None


class PromptGroupMembership(APIModel):
    generation_id: str
    group: PromptGroupSummary


class PromptChangePart(APIModel):
    kind: Literal["context", "removed", "added"]
    text: str


class PromptChanges(APIModel):
    first_prompt: bool = False
    edit_count: int = 0
    snippets: list[list[PromptChangePart]] = Field(default_factory=list)
    omitted_edits: int = 0


class GenerationBatchCreate(APIModel):
    items: list[GenerationCreate] = Field(min_length=1, max_length=MAX_BATCH_GENERATION_ITEMS)


class GenerationBatchItem(APIModel):
    generation: GenerationSummary | None = None
    error: dict[str, Any] | None = None


class GenerationBatchResult(APIModel):
    items: list[GenerationBatchItem]


class GenerationRunProgress(APIModel):
    id: str
    total_count: int
    resolved_count: int
    remaining_count: int
    succeeded_count: int
    failed_count: int
    cancelled_count: int
    completed_at: datetime | None = None
    # ETA-derived continuous progress in [0, 1]; None when no run member carries an ETA.
    completed_fraction: float | None = Field(default=None, ge=0, le=1)


class GenerationActivity(APIModel):
    worker_pool: ImageWorkerPoolStatus | None = None
    current_eta: GenerationEta | None = None
    queue_eta: GenerationEta | None = None
    current_generation_id: str | None = None
    current_state: str = "waiting"
    running_count: int = 0
    queued_count: int = 0
    snapshot_at: datetime | None = None
    run: GenerationRunProgress | None = None
    remaining_count: int = 0
    collection_remaining_counts: dict[str, int] = Field(default_factory=dict)
    collection_generation_counts: dict[str, int] = Field(default_factory=dict)


class CollectionCreate(APIModel):
    name: str = Field(min_length=1, max_length=100)
    parent_id: str | None = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("collection name is required")
        if len(normalized) > 100:
            raise ValueError("collection name must be at most 100 characters")
        return normalized


class CollectionUpdate(APIModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    parent_id: str | None = None
    previews_enabled: bool | None = None
    for_review: bool | None = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        if not normalized:
            raise ValueError("collection name is required")
        if len(normalized) > 100:
            raise ValueError("collection name must be at most 100 characters")
        return normalized

    @model_validator(mode="after")
    def validate_update_fields(self) -> CollectionUpdate:
        if (
            self.name is None
            and "parent_id" not in self.model_fields_set
            and self.previews_enabled is None
            and self.for_review is None
        ):
            raise ValueError("at least one collection field is required")
        return self


class CollectionOrder(APIModel):
    parent_id: str | None = None
    collection_ids: list[str] = Field(min_length=1, max_length=500)

    @field_validator("collection_ids")
    @classmethod
    def validate_collection_ids(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("a folder order lists each folder once")
        return value


class CollectionPreview(APIModel):
    generation_id: str
    artifact_id: str
    thumbnail_url: str


class Collection(APIModel):
    id: str
    parent_id: str | None
    name: str
    created_at: datetime
    updated_at: datetime
    generation_count: int
    previews_enabled: bool = True
    for_review: bool = False
    position: int = 0
    is_favorite: bool = False
    previews: list[CollectionPreview] = Field(default_factory=list)


class GenerationMove(APIModel):
    collection_id: str | None = None


class GallerySelectionScope(GalleryFilters):
    collection_id: str | None = None


class GallerySelectionGeneration(APIModel):
    id: str
    checkpoint_id: str | None = None
    collection_id: str | None
    status: str
    image_count: int
    is_favorite: bool


class GalleryViewItems(APIModel):
    generations: list[GallerySelectionGeneration]
    collection_ids: list[str]


class GallerySelection(APIModel):
    # Whole-view selections carry an explicit snapshot of IDs. Removing an ID
    # excludes it; later arrivals can never be picked up by a bulk operation.
    scope: GallerySelectionScope | None = None
    generation_ids: list[str] = Field(default_factory=list)
    collection_ids: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_selection(self) -> GallerySelection:
        self.generation_ids = list(dict.fromkeys(self.generation_ids))
        self.collection_ids = list(dict.fromkeys(self.collection_ids))
        if not self.generation_ids and not self.collection_ids:
            raise ValueError("Select at least one image card or collection.")
        if self.scope is None and len(self.generation_ids) + len(self.collection_ids) > 500:
            raise ValueError("Select at most 500 items at a time.")
        return self


class GalleryTransfer(GallerySelection):
    operation: Literal["move", "copy"]
    collection_id: str | None = None


class GalleryTransferResult(APIModel):
    operation: Literal["move", "copy"]
    generation_ids: list[str]
    collection_ids: list[str]


class GalleryDeleteItem(APIModel):
    kind: Literal["generation", "collection"]
    id: str
    status: Literal["deleted", "pending", "failed"]
    message: str | None = None


class GalleryDeleteResult(APIModel):
    items: list[GalleryDeleteItem]


PROMPT_RERUN_MAX_QUANTITY = 16


def _single_variant() -> list[dict[str, str]]:
    return [{}]


class PromptRerunPromptPreview(APIModel):
    generation_id: str
    excerpt: str
    width: int | None = None
    height: int | None = None
    has_seed: bool = False


class PromptRerunPreview(APIModel):
    """The prompts a Prompt Re-run would reuse, before any settings are chosen."""

    generation_count: int
    prompt_count: int
    duplicate_count: int
    skipped_count: int
    unique_prompt_count: int
    prompts: list[PromptRerunPromptPreview] = Field(default_factory=list)


class PromptRerunRefinement(APIModel):
    creative_direction: str = Field(min_length=1)
    instructions: str | None = Field(default=None, min_length=1, max_length=8000)
    think: bool = True

    @field_validator("creative_direction", "instructions")
    @classmethod
    def nonblank(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("Enter text or reset to the default.")
        return value.strip() if value is not None else None


class DemoReelScope(APIModel):
    library_key: str = Field(min_length=1, max_length=64, pattern=r"^[a-z0-9][a-z0-9_.-]{0,63}$")
    lora_identity: str = Field(pattern=r"^lr1_[a-f0-9]{64}$")


class PromptRerunCreate(GallerySelection):
    """Queue retained prompts with new settings and optional per-prompt refinement.

    Only the positive prompt (and optionally the original resolution and seed)
    come from the selected generations. Every other public parameter comes from
    this request. Refinement is explicit; the prompt generator never applies.
    """

    folder_name: str = Field(min_length=1, max_length=100)
    parent_collection_id: str | None = None
    source_key: str = Field(min_length=1)
    revision: SourceRevision
    parameters: dict[str, Any] = Field(default_factory=dict)
    model_variants: list[dict[str, str]] = Field(
        default_factory=_single_variant, min_length=1, max_length=64
    )
    quantity: int = Field(default=1, ge=1, le=PROMPT_RERUN_MAX_QUANTITY)
    keep_original_resolution: bool = False
    seed_mode: Literal["random", "original"] = "random"
    skip_duplicates: bool = True
    refinement: PromptRerunRefinement | None = None
    demo_reel: DemoReelScope | None = None

    @field_validator("folder_name")
    @classmethod
    def validate_folder_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("folder name is required")
        return normalized

    @model_validator(mode="after")
    def validate_rerun(self) -> PromptRerunCreate:
        if self.seed_mode == "original" and self.quantity != 1:
            raise ValueError("Reusing original seeds queues one generation per prompt.")
        keys = [tuple(sorted(variant.items())) for variant in self.model_variants]
        if len(set(keys)) != len(keys):
            raise ValueError("each checkpoint variant is listed once")
        return self


class PromptRerunResult(APIModel):
    collection: Collection
    items: list[GenerationBatchItem]
    prompt_count: int
    planned_count: int
    resolution_fallback_count: int = 0
    run: dict[str, Any] | None = None


class GenerationDetail(GenerationSummary):
    workflow: WorkflowIdentity
    generation_source: dict[str, Any] = Field(default_factory=dict)
    requested_controls: dict[str, Any]
    effective_controls: dict[str, Any]
    requested_parameters: dict[str, Any] = Field(default_factory=dict)
    effective_parameters: dict[str, Any] = Field(default_factory=dict)
    input_definitions: list[dict[str, Any]] = Field(default_factory=list)
    resolved_seeds: dict[str, str]
    final_prompt: str
    artifacts: list[ArtifactSummary]
    declared_outputs: list[DeclaredOutputSummary] = Field(default_factory=list)
    unmapped_outputs: dict[str, Any] = Field(default_factory=dict)
    raw_history: dict[str, Any] = Field(default_factory=dict)
    warnings: list[Any] = Field(default_factory=list)
    errors: list[Any] = Field(default_factory=list)
    comfyui_status: dict[str, Any] = Field(default_factory=dict)
    events: list[dict[str, Any]]
    error_code: str | None = None
    delete_pending: bool


class RecallResponse(APIModel):
    available: bool
    source_available: bool = False
    reason: str | None = None
    profile_id: str | None = None
    identity: WorkflowIdentity | None = None
    controls: dict[str, Any] = Field(default_factory=dict)
    source_key: str | None = None
    revision: SourceRevision | None = None
    parameters: dict[str, Any] = Field(default_factory=dict)
    input_definitions: list[dict[str, Any]] = Field(default_factory=list)
    prompt_assistant: dict[str, Any] | None = None
    comfyui_instance_id: str | None = None
    comfyui_instance_label: str | None = None
    comfyui_instance_configured: bool = False
    comfyui_instance_available: bool = False
    comfyui_instance_warning: str | None = None
    # New images use the pool, not the historical worker, so the panel only
    # warns when no worker can execute.
    comfyui_pool_available: bool = False


class FavoriteSummary(APIModel):
    id: str
    created_at: datetime
    item_type: Literal["generation", "collection"] = "generation"
    final_prompt: str = ""
    generation: GenerationSummary | None = None
    collection: Collection | None = None

    @model_validator(mode="after")
    def validate_item(self) -> FavoriteSummary:
        if self.item_type == "generation":
            valid = self.generation is not None and self.collection is None
        else:
            valid = self.collection is not None and self.generation is None
        if not valid:
            raise ValueError("A favorite must contain exactly its declared item type.")
        return self


class PromptComposeRequest(APIModel):
    mode: Literal["refine", "create"]
    prompt: str = ""
    creative_direction: str
    think: bool = True
    instructions: str | None = Field(default=None, min_length=1, max_length=8000)

    @field_validator("instructions")
    @classmethod
    def validate_instructions(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("Enter instructions or reset to the default.")
        return value.strip() if value is not None else None


class PromptComposeResponse(APIModel):
    composition_id: str
    prompt: str
    # The model the router reports for the response, recorded as information only.
    model: str
    template_version: str
    # The LLM Router service the request was sent to, and whether it was a fallback.
    service: str | None = None
    fallback: bool = False
    # Why that service answered: the model this account chose, or the automatic choice that
    # answered instead of it while the chosen one could not.
    selection_reason: str | None = None
    pinned_service: str | None = None
    # A plain sentence when the prompt did not arrive the way it was asked for — today that the
    # requested reasoning effort could not finish (it ran out of room, or the model returned
    # nothing), so the prompt was recovered without reasoning. The sentence names which.
    notice: str | None = None


EXPECTATION_CHECK_MAX_ITEMS = 256


class ExpectationCheckCreate(APIModel):
    """Verify Creative Direction against expectations with a vision feedback loop.

    ``items`` are the planned image requests exactly as Generate would submit
    them. The first item is the probe template for every attempt; ``generate``
    queues the remaining items with the qualified prompt after a pass.
    """

    purpose: Literal["apply", "generate"]
    assistant: PromptComposeRequest
    expectations: list[str] = Field(min_length=1, max_length=expectation_rules.MAX_EXPECTATIONS)
    threshold: int = Field(default=expectation_rules.DEFAULT_THRESHOLD, ge=1, le=100)
    max_attempts: int = Field(
        default=expectation_rules.DEFAULT_MAX_ATTEMPTS, ge=1, le=expectation_rules.MAX_ATTEMPTS
    )
    items: list[GenerationCreate] = Field(min_length=1, max_length=EXPECTATION_CHECK_MAX_ITEMS)

    @field_validator("expectations")
    @classmethod
    def normalize_expectation_items(cls, value: list[str]) -> list[str]:
        return _normalized_expectations(value)

    @model_validator(mode="after")
    def validate_items(self) -> ExpectationCheckCreate:
        if self.purpose == "apply" and len(self.items) != 1:
            raise ValueError("Apply verifies one probe image; send exactly one item.")
        first = self.items[0]
        identity = (first.source_key, first.revision, first.collection_id, first.profile_id)
        for item in self.items:
            if (item.source_key, item.revision, item.collection_id, item.profile_id) != identity:
                raise ValueError("Every item must use the same source, revision, and folder.")
            if item.prompt_assistant_run_id is not None:
                raise ValueError("Expectation checks compose their own prompt.")
        return self


class ExpectationResultPublic(APIModel):
    expectation: str
    score: int
    met: bool
    observation: str = ""


class ExpectationAttemptGeneration(APIModel):
    id: str
    status: str
    thumbnail_url: str | None = None
    content_url: str | None = None


class ExpectationAttemptPublic(APIModel):
    number: int
    status: str
    prompt: str | None = None
    composition_id: str | None = None
    generation: ExpectationAttemptGeneration | None = None
    score: int | None = None
    passed: bool | None = None
    results: list[ExpectationResultPublic] = Field(default_factory=list)
    summary: str | None = None
    error: dict[str, str] | None = None


class ExpectationCheckQueued(APIModel):
    generation_ids: list[str] = Field(default_factory=list)
    errors: list[dict[str, Any]] = Field(default_factory=list)


class ExpectationCheckPublic(APIModel):
    id: str
    status: str
    purpose: Literal["apply", "generate"]
    mode: Literal["refine", "create"]
    expectations: list[str]
    threshold: int
    max_attempts: int
    starting_prompt: str
    collection_id: str | None = None
    planned_count: int
    attempts: list[ExpectationAttemptPublic] = Field(default_factory=list)
    best_attempt: int | None = None
    final_prompt: str | None = None
    final_composition_id: str | None = None
    queued: ExpectationCheckQueued = Field(default_factory=ExpectationCheckQueued)
    error: dict[str, str] | None = None
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None = None


class ExpectationCheckLatest(APIModel):
    check: ExpectationCheckPublic | None = None


class PromptAssistantRouterStatus(APIModel):
    """The LLM Router model the assistant would use now; service IDs only."""

    selection: Literal["capability", "named"]
    nsfw_preference: Literal["prefer", "require", "avoid", "any"]
    # ready, waiting (the router is switching configuration), or unavailable.
    state: Literal["ready", "waiting", "unavailable"]
    service: str | None = None
    nsfw: bool | None = None
    # True while the assistant runs on a non-NSFW fallback (or a later named service).
    fallback: bool = False
    reason: str | None = None
    configuration_id: str | None = None
    # The model this account chose, when it chose one, and whether the router can serve it now.
    # When it cannot, ``service`` above is the automatic choice that answers instead and
    # ``fallback`` is true, while the choice itself stays for the next request.
    pinned_service: str | None = None
    pin_honored: bool | None = None
    # The service the application would choose for this account with no choice of its own, which
    # the panel names beside "Automatic". Unlike ``service`` it never moves when a choice is served.
    automatic_service: str | None = None
    vision_service: str | None = None
    vision_nsfw: bool | None = None
    vision_fallback: bool = False
    # A short user-facing explanation when on a fallback or waiting, otherwise null.
    notice: str | None = None


class PromptAssistantModel(APIModel):
    """One model the LLM Router is publishing right now.

    This is the router's current catalog, not a fixed list: a model appears when the router
    publishes it and disappears when the router stops publishing it. Only service IDs are published
    here, never the canonical model ID behind them.
    """

    service: str
    # The router's own name for the model, used for the control panel's list.
    label: str
    available: bool = True
    # Other service IDs the same model answers to; a choice may be saved under any of them.
    aliases: list[str] = Field(default_factory=list)
    nsfw: bool | None = None
    vision: bool = False
    thinking: bool = False
    tools: bool = False
    context_window: int | None = None
    capability_score: float | None = None
    slots: int | None = None
    # Why the router is not taking requests for it now, when it published a reason.
    offline_reason: str | None = None


class PromptAssistantStatus(APIModel):
    available: bool
    message: str | None = None
    # Whether an available model accepts image input, so Creative Direction
    # expectations can be verified with vision.
    vision_available: bool = False
    default_instructions: dict[str, str] = Field(
        default_factory=lambda: dict(DEFAULT_PROMPT_INSTRUCTIONS)
    )
    router: PromptAssistantRouterStatus | None = None
    # The models this account may choose from for Creative Direction, as the LLM Router publishes
    # them now, in the order the router ranks them.
    models: list[PromptAssistantModel] = Field(default_factory=list)
    # The model this account chose, even when the router no longer publishes it: the choice is
    # kept, and answers again once that model returns to the catalog.
    pinned_model: str | None = None


class SpeechToTextStatus(APIModel):
    available: bool
    message: str | None = None


class TranscriptionResponse(APIModel):
    text: str


class UploadResponse(APIModel):
    id: str
    kind: str
    mime_type: str
    byte_size: int
    width: int
    height: int
    sha256: str
    preview_url: str


class ComfyUIPushRequest(APIModel):
    instance_id: str | None = None
    filename: str | None = None

    @field_validator("filename")
    @classmethod
    def normalized_filename(cls, value: str | None) -> str | None:
        if value is None:
            return None
        name = value.strip()
        if any(character in name for character in "\r\n\t\\/"):
            raise ValueError("Choose a file name without a folder or path.")
        if not name or name in {".", ".."}:
            raise ValueError("Choose a file name.")
        return name[:200]


class ComfyUIPushResult(APIModel):
    """Where a gallery image landed inside one ComfyUI instance's input folder.

    Only the ComfyUI file reference travels to the browser, never a ComfyUI URL.
    """

    artifact_id: str
    instance_id: str
    instance_label: str
    name: str
    subfolder: str
    mime_type: str
    byte_size: int
    readable_as_input: bool | None
    warning: str | None


class ComfyUIPushFailure(APIModel):
    """One image of a batch that ComfyUI did not take, and why."""

    artifact_id: str
    code: str
    message: str


class ComfyUIPushBatchResult(APIModel):
    """The outcome of sending a selection's images into ComfyUI's input folders.

    Each image keeps the service that generated it, so a selection can legitimately
    land in more than one container; the labels say where.
    """

    requested: int
    sent: int
    instance_labels: list[str]
    warning: str | None
    failures: list[ComfyUIPushFailure]


class AdminDiagnostic(APIModel):
    basename: str
    accepted: bool
    workflow_id: str | None
    workflow_version: str | None
    code: str
    message: str
    details: dict[str, Any] = Field(default_factory=dict)
    checked_at: datetime


class ServiceStatus(APIModel):
    service: str
    available: bool
    message: str | None
    checked_at: datetime | None


class PromptGenerationCreate(APIModel):
    comfyui_instance_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        pattern=COMFYUI_INSTANCE_ID_PATTERN,
        json_schema_extra={"deprecated": True},
    )
    source_key: str
    revision: SourceRevision
    parameters: dict[str, Any] = Field(default_factory=dict)


class GenerationPreparationItem(APIModel):
    generation: GenerationCreate
    prompt_generation: PromptGenerationCreate
    assistant: PromptComposeRequest | None = None

    @model_validator(mode="after")
    def refinement_only(self) -> GenerationPreparationItem:
        if self.assistant and self.assistant.mode != "refine":
            raise ValueError("Prompt generation supports Creative Direction in Refine mode only")
        if self.generation.prompt_assistant_run_id:
            raise ValueError("Preparation composes its own prompt")
        return self


class GenerationPreparationCreate(APIModel):
    items: list[GenerationPreparationItem] = Field(
        min_length=1, max_length=MAX_BATCH_GENERATION_ITEMS
    )


class RetainedPromptPreparationItem(APIModel):
    """Internal captured input; only the rerun service reads historical prompts."""

    generation: GenerationCreate
    retained_prompt: str
    source_generation_id: str
    assistant: PromptComposeRequest


class AutoGenerationSnapshot(APIModel):
    prompt_generation: PromptGenerationCreate | None = None
    generation: GenerationCreate
    variants: list[dict[str, str]] = Field(
        default_factory=lambda: [dict[str, str]()],
        min_length=1,
        max_length=MAX_BATCH_GENERATION_ITEMS,
    )
    quantity: int = Field(default=1, ge=1, le=16)
    assistant: PromptComposeRequest | None = None
    max_generations: int | None = Field(default=200, ge=1, le=1_000_000)

    @model_validator(mode="after")
    def validate_size(self) -> AutoGenerationSnapshot:
        if self.prompt_generation and self.assistant and self.assistant.mode != "refine":
            raise ValueError("Prompt generation supports Refine mode only")
        if len(self.variants) * self.quantity > MAX_BATCH_GENERATION_ITEMS:
            raise ValueError(
                f"An automatic batch cannot exceed {MAX_BATCH_GENERATION_ITEMS} generations"
            )
        if self.generation.prompt_assistant_run_id:
            raise ValueError("Automation composes its own prompts")
        return self


class AutoGenerationUpdate(APIModel):
    expected_revision: int = Field(ge=0)
    enabled: bool
    snapshot: AutoGenerationSnapshot | None = None


class AutoGenerationApply(APIModel):
    expected_revision: int = Field(ge=0)
    snapshot: AutoGenerationSnapshot


class AutoGenerationRetry(APIModel):
    expected_revision: int = Field(ge=0)


class AutoGenerationProgress(APIModel):
    revision: int
    cycle_id: str | None = None
    cycle_created_at: datetime | None = None
    active_stages: list[Literal["prompt_generation", "creative_direction", "image"]] = Field(
        default_factory=list
    )
    raw_prompt: str | None = None
    refined_prompt: str | None = None


class AutoGenerationResponse(APIModel):
    progress: AutoGenerationProgress | None = None
    prompt_ready: bool = False
    workflow_name: str | None = None
    enabled: bool = False
    revision: int = 0
    status: str = "off"
    snapshot: AutoGenerationSnapshot | None = None
    latest_prompt: str | None = None
    accepted_count: int = 0
    remaining: int | None = None
    error_code: str | None = None
    message: str | None = None
    next_retry_at: datetime | None = None
    updated_at: datetime | None = None
    # Why an enabled loop is idle, for the panel to say so: "waiting" with no error looks
    # exactly like "about to start" without it. Age is of the row being waited on.
    waiting_reason: Literal["generation_active", "preparation_active"] | None = None
    waiting_id: str | None = None
    waiting_age_seconds: float | None = None


class AutoGenerationLimit(APIModel):
    expected_revision: int = Field(ge=0)
    max_generations: int | None = Field(ge=1, le=1_000_000)
