from __future__ import annotations

import base64
import copy
import json
from collections.abc import Mapping
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, cast

from sqlalchemy import and_, case, delete, func, literal, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

if TYPE_CHECKING:
    from .demo_reels import DemoReelService

from ..blocking import run_blocking
from ..config import ComfyUIInstanceConfig
from ..demo_reel_models import DemoReel, DemoReelEntry
from ..domain.checkpoint_identity import generation_checkpoint_identity_v1
from ..domain.compiler import CompileResult, WorkflowCompiler
from ..domain.lora_stack import validate_lora_runtime
from ..domain.publication import publication_kind
from ..domain.results import project_public_declared_outputs, project_public_result
from ..errors import AppError
from ..models import (
    ACTIVE_STATUSES,
    TERMINAL_STATUSES,
    AppLock,
    Artifact,
    ArtifactState,
    AuditLog,
    Collection,
    ComfyUIInstanceHealth,
    Favorite,
    Generation,
    GenerationEvent,
    GenerationStatus,
    GenerationUpload,
    LoraOperation,
    LoraOperationTarget,
    PromptAssistantRun,
    ServiceHealth,
    Upload,
    UploadKind,
    User,
    WorkflowProfile,
    WorkflowState,
)
from ..schemas import (
    ArtifactSummary,
    FavoriteSummary,
    GalleryFilters,
    GenerationBatchCreate,
    GenerationBatchResult,
    GenerationCreate,
    GenerationDetail,
    GenerationMove,
    GenerationPage,
    GenerationProgress,
    GenerationSummary,
    RecallResponse,
    SourceRevision,
    ValidationResult,
    WorkflowIdentity,
)
from .assets import AssetStore
from .comfyui import ComfyUIAdapter
from .comfyui_instances import ComfyUIInstances
from .event_broker import EventBroker
from .events import add_generation_event, event_payload
from .gallery_filters import gallery_filter_predicate
from .generation_activity import retain_deleted_outcome
from .generation_eta import is_checkpoint_declaration, verified_duration
from .shared_reads import generation_readable, resolve_read_owner
from .user_state import asset_is_saved, lock_user_state
from .worker_pool import ImageWorkerPool
from .workflow_registry import WorkflowRegistry

RECALL_SOURCE_WARNING = (
    "The original generation source isn't currently available. Your currently selected source "
    "will stay selected, and compatible historical settings will be recalled."
)


@dataclass(frozen=True)
class _GenerationSummaryRow:
    id: str
    prompt_fingerprint: str
    collection_id: str | None
    status: GenerationStatus
    workflow_display_name: str
    checkpoint_label: str | None
    checkpoint_id: str | None
    comfyui_instance_id: str | None
    comfyui_instance_label: str | None
    accepted_at: datetime
    started_at: datetime | None
    completed_at: datetime | None
    execution_duration_seconds: float | None
    current_stage_id: str | None
    current_stage_label: str | None
    progress_json: dict[str, Any] | None
    artifact_count: int
    final_artifact_count: int
    best_available_artifact_id: str | None
    canonical_artifact_id: str | None
    error_message: str | None
    comfyui_prompt_id: str | None
    workflow_id: str
    workflow_version: str
    ui_graph_sha256: str
    api_graph_sha256: str
    contract_sha256: str
    source_key: str | None
    publication_id: str | None
    expected_width: int | None
    expected_height: int | None

    @property
    def identity(self) -> tuple[str, str, str, str, str]:
        return (
            self.workflow_id,
            self.workflow_version,
            self.ui_graph_sha256,
            self.api_graph_sha256,
            self.contract_sha256,
        )


@dataclass(frozen=True)
class _SummaryContext:
    image_counts: Mapping[str, int]
    display_artifacts: Mapping[str, ArtifactSummary]
    favorite_generation_ids: frozenset[str]
    recallable_identities: frozenset[tuple[str, str, str, str, str]]


class GenerationService:
    def __init__(
        self,
        *,
        session_factory: sessionmaker[Session],
        registry: WorkflowRegistry,
        compiler: WorkflowCompiler,
        assets: AssetStore,
        comfyui: ComfyUIAdapter,
        comfyui_instances: ComfyUIInstances,
        broker: EventBroker,
        image_pool: ImageWorkerPool | None = None,
    ) -> None:
        self.session_factory = session_factory
        self.registry = registry
        self.compiler = compiler
        self.assets = assets
        self.comfyui = comfyui
        self.comfyui_instances = comfyui_instances
        self.image_pool = image_pool or ImageWorkerPool(comfyui_instances)
        self.broker = broker
        self.demo_reels: DemoReelService | None = None

    def validate(
        self, session: Session, *, user: User, request: GenerationCreate
    ) -> ValidationResult:
        self._instance_for_request(session, request, require_available=False)
        self._collection_for_owner(session, user.id, request.collection_id)
        profile = self._profile_for_request(session, request)
        result = self._compile(session, user=user, profile=profile, request=request)
        return ValidationResult(
            valid=True,
            effective_parameters=result.effective_controls,
            resolved_seeds=result.resolved_seeds,
            compiled_graph_sha256=result.compiled_graph_hash,
        )

    async def accept(
        self, session: Session, *, user: User, request: GenerationCreate
    ) -> GenerationSummary:
        from .submissions import accept

        session.close()
        result = await accept(self, user.id, request)
        assert isinstance(result, GenerationSummary)
        return result

    async def accept_batch(
        self, session: Session, *, user: User, request: GenerationBatchCreate
    ) -> GenerationBatchResult:
        from .submissions import accept

        session.close()
        result = await accept(self, user.id, request)
        assert isinstance(result, GenerationBatchResult)
        return result

    def _prepare_accept(
        self,
        session: Session,
        *,
        user: User,
        request: GenerationCreate,
        frozen_profile: WorkflowProfile | None = None,
    ) -> tuple[Generation, GenerationEvent]:
        if not user.is_system:
            from .demo_reel_activity import record_activity

            record_activity(session)
        # Validates the request's runtime assertion and pool readiness. Image
        # execution is not bound here; the dispatcher records the winning worker.
        self._instance_for_request(
            session,
            request,
            require_available=frozen_profile is not None,
            captured=frozen_profile is not None,
        )
        collection = self._collection_for_owner(session, user.id, request.collection_id)
        profile = frozen_profile or self._profile_for_request(session, request)
        self._require_no_lora_maintenance(session, profile)
        if publication_kind(profile.resolved_contract_json) != "image":
            raise AppError(
                "source_kind_invalid", "Choose an image generation source.", status_code=422
            )
        if frozen_profile is not None and not self._pool_object_info():
            raise AppError(
                "comfyui_instance_unavailable",
                "The image worker pool is still being checked.",
                status_code=503,
            )
        try:
            # The catalog instance is the acceptance authority; the dispatcher
            # revalidates the live inventory of the worker that wins the job.
            object_info = self._pool_object_info()
            if object_info:
                validate_lora_runtime(profile.source_api_json, object_info)
            # After an offline restart the cached publication can still queue.
            # The dispatcher rechecks the live LoRA inventory before submitting.
        except ValueError as exc:
            raise AppError("lora_runtime_unavailable", str(exc), status_code=422) from exc
        prompt_run = self._verify_prompt_run(session, user, request.prompt_assistant_run_id)
        prompt_assistant_snapshot = self._assistant_snapshot(request, prompt_run)
        effective_request = self._apply_prompt_assistant_output(profile, request, prompt_run)
        compiled = self._compile(session, user=user, profile=profile, request=effective_request)
        uploads = self._verify_uploads(session, user, profile, compiled)
        queue_seq = self._next_queue_sequence(session)
        generation = Generation(
            owner_id=user.id,
            collection_id=collection.id if collection is not None else None,
            status=GenerationStatus.QUEUED,
            queue_seq=queue_seq,
            # Image execution binds late: the dispatcher records the winning
            # worker when it claims this row.
            comfyui_instance_id=None,
            comfyui_instance_label=None,
            workflow_profile_id=profile.id,
            workflow_id=profile.workflow_id,
            workflow_display_name=profile.display_name,
            workflow_version=profile.workflow_version,
            contract_schema_version=profile.contract_schema_version,
            adapter_version=profile.adapter_version,
            ui_graph_sha256=profile.ui_graph_sha256,
            api_graph_sha256=profile.api_graph_sha256,
            contract_sha256=profile.contract_sha256,
            resolved_contract_json=copy.deepcopy(profile.resolved_contract_json),
            checkpoint_id=generation_checkpoint_identity_v1(
                profile.resolved_contract_json,
                compiled.effective_controls,
                profile.source_api_json,
                str(profile.source_key),
            ),
            requested_controls_json=compiled.requested_controls,
            effective_controls_json=compiled.effective_controls,
            resolved_seeds_json=compiled.resolved_seeds,
            selected_preset=compiled.selected_preset,
            requested_outputs_json=compiled.requested_outputs,
            final_prompt=compiled.final_prompt,
            prompt_assistant_json=prompt_assistant_snapshot,
            compiled_graph_json=compiled.compiled_graph,
            compiled_graph_sha256=compiled.compiled_graph_hash,
            generation_source_json={
                "source_key": profile.source_key,
                "instance_id": profile.instance_id,
                "publication_id": profile.publication_id,
                "workflow_sha256": profile.ui_graph_sha256,
                "api_sha256": profile.api_graph_sha256,
                "manifest_sha256": profile.manifest_sha256,
            },
            result_warnings_json=copy.deepcopy(profile.warnings_json or []),
        )
        session.add(generation)
        session.flush()
        for control_id, upload in uploads.items():
            session.add(
                GenerationUpload(
                    generation_id=generation.id,
                    upload_id=upload.id,
                    control_id=control_id,
                    sha256=upload.sha256,
                )
            )
        if prompt_run is not None:
            prompt_run.generation_id = generation.id
        event = add_generation_event(
            session,
            generation,
            "generation.queued",
            {
                "status": generation.status.value,
                "queue_seq": queue_seq,
                "comfyui_instance_id": None,
                "comfyui_instance_label": None,
                "comfyui_worker_pool": True,
            },
        )
        return generation, event

    def _instance_for_request(
        self,
        session: Session,
        request: GenerationCreate,
        *,
        require_available: bool,
        captured: bool = False,
    ) -> ComfyUIInstanceConfig:
        """Validate runtime selection and pool readiness for an image request.

        Clients cannot choose a worker: a supplied ID is only an assertion that
        the browser still agrees with the server assignment. The returned config
        is the catalog primary, used for acceptance-time validation only; the
        executing worker is chosen later by the dispatcher.
        """

        if not captured:
            # Rejects any client-supplied runtime other than the assignment.
            self.comfyui_instances.for_stage("image", request.comfyui_instance_id)
        instance = self.comfyui_instances.config(self.comfyui_instances.default_id)
        if instance is None:
            raise AppError(
                "comfyui_instance_unconfigured",
                "The selected ComfyUI instance is not configured.",
                status_code=422,
                fields={"comfyui_instance_id": "Choose a configured ComfyUI instance."},
            )
        if require_available:
            self._require_available_worker(session)
        return instance

    def _require_available_worker(self, session: Session) -> None:
        if self.image_pool.available_member_ids(session):
            return
        snapshot = self.image_pool.snapshot(session)
        offline = next((worker.label for worker in snapshot.workers), "The image service")
        detail = (
            "No image worker is available."
            if snapshot.worker_count > 1
            else f"{offline} is unavailable."
        )
        raise AppError(
            "comfyui_instance_unavailable",
            f"{detail} Its availability is still being checked.",
            status_code=503,
            details={"worker_count": snapshot.worker_count, "pool": True},
        )

    def _pool_object_info(self) -> Mapping[str, Any]:
        """Capability data for acceptance checks, preferring the catalog primary."""

        primary = self.comfyui_instances.get(self.image_pool.primary_id).cached_object_info()
        if primary:
            return primary
        for member in self.image_pool.member_ids:
            cached = self.comfyui_instances.get(member).cached_object_info()
            if cached:
                return cached
        return {}

    def _profile_for_request(
        self, session: Session, request: GenerationCreate, *, require_dependencies: bool = True
    ) -> WorkflowProfile:
        profile = self.registry.resolve_source(
            session,
            source_key=request.source_key,
            profile_id=request.profile_id,
            output_kind="image",
            require_dependencies=require_dependencies,
        )
        self._require_no_lora_maintenance(session, profile)
        revision = request.revision
        if revision and (
            revision.publication_id != profile.publication_id
            or revision.workflow_sha256 != profile.ui_graph_sha256
            or revision.api_sha256 != profile.api_graph_sha256
            or revision.manifest_sha256 != profile.manifest_sha256
        ):
            raise AppError(
                "source_republished",
                (
                    "The selected source was republished. Review its current controls before "
                    "generating."
                ),
                status_code=409,
            )
        expected = request.expected_identity
        if expected and (
            expected.workflow_id != profile.workflow_id
            or expected.workflow_version != profile.workflow_version
            or expected.ui_graph_sha256 != profile.ui_graph_sha256
            or expected.api_graph_sha256 != profile.api_graph_sha256
            or expected.contract_sha256 != profile.contract_sha256
        ):
            raise AppError(
                "workflow_unavailable",
                "The exact recalled workflow version is no longer registered.",
                status_code=409,
            )
        return profile

    @staticmethod
    def _require_no_lora_maintenance(session: Session, profile: WorkflowProfile) -> None:
        maintenance = or_(
            LoraOperation.status == "repair_required",
            and_(LoraOperation.action == "remove", LoraOperation.status == "running"),
        )
        library_target = (
            select(LoraOperationTarget.operation_id)
            .where(
                LoraOperationTarget.operation_id == LoraOperation.id,
                LoraOperationTarget.source_id == profile.source_id,
            )
            .correlate(LoraOperation)
            .exists()
        )
        if profile.source_id and session.scalar(
            select(LoraOperation.id)
            .where(
                maintenance,
                or_(LoraOperation.source_id == profile.source_id, library_target),
            )
            .limit(1)
        ):
            raise AppError(
                "lora_maintenance",
                "This source is temporarily unavailable while its LoRA catalog is being changed.",
                status_code=409,
            )

    def _compile(
        self,
        session: Session,
        *,
        user: User,
        profile: WorkflowProfile,
        request: GenerationCreate,
    ) -> CompileResult:
        runtime = profile.runtime_snapshot_json
        object_info = runtime.get("object_info", {}) if isinstance(runtime, dict) else {}
        result = self.compiler.compile(
            contract=profile.resolved_contract_json,
            api_document=profile.source_api_json,
            object_info=object_info,
            requested_controls=request.public_parameters,
            preset_id=request.preset_id,
            requested_outputs=request.requested_outputs,
        )
        uploads = self._verify_uploads(session, user, profile, result)
        inputs = {
            str(item.get("id")): item
            for item in profile.resolved_contract_json.get("inputs", [])
            if isinstance(item, dict)
        }
        for control_id, upload in uploads.items():
            if inputs.get(control_id, {}).get("type") != "image":
                continue
            requested = result.effective_controls.get(control_id)
            asset_id = requested.get("asset_id") if isinstance(requested, dict) else upload.id
            result.effective_controls[control_id] = {
                "asset_id": asset_id,
                "mime_type": upload.mime_type,
                "bytes": upload.byte_size,
                "width": upload.width,
                "height": upload.height,
                "sha256": upload.sha256,
            }
        return result

    def _verify_uploads(
        self,
        session: Session,
        user: User,
        profile: WorkflowProfile,
        compiled: CompileResult,
    ) -> dict[str, Upload]:
        controls = {
            str(item.get("id")): item
            for item in profile.resolved_contract_json.get("inputs", [])
            if isinstance(item, dict)
        }
        result: dict[str, Upload] = {}
        for control_id, upload_id in compiled.selected_uploads.items():
            upload = session.scalar(
                select(Upload).where(Upload.id == upload_id, Upload.owner_id == user.id)
            )
            if upload is None:
                raise AppError(
                    "control_validation_failed",
                    "An uploaded source asset is unavailable.",
                    status_code=422,
                    fields={control_id: "Upload not found."},
                )
            expected = controls.get(control_id, {}).get("type")
            expected_kind = UploadKind.MASK if expected == "mask_upload" else UploadKind.IMAGE
            if upload.kind != expected_kind:
                raise AppError(
                    "control_validation_failed",
                    "An uploaded source asset has the wrong type.",
                    status_code=422,
                    fields={control_id: "Wrong upload type."},
                )
            if expected == "image":
                media = controls[control_id].get("media")
                if not isinstance(media, dict):
                    raise AppError(
                        "source_unavailable",
                        "The accepted image input contract is unavailable.",
                        status_code=409,
                    )
                accepted_mime_types = media.get("accepted_mime_types", [])
                if upload.mime_type not in accepted_mime_types:
                    raise AppError(
                        "parameter_validation_failed",
                        "One or more published parameters are invalid.",
                        status_code=422,
                        fields={
                            control_id: "Choose a PNG, JPEG, or WebP image accepted by this source."
                        },
                    )
                if upload.byte_size > media.get("max_bytes", 0):
                    raise AppError(
                        "parameter_validation_failed",
                        "One or more published parameters are invalid.",
                        status_code=422,
                        fields={control_id: "Image exceeds this source's byte limit."},
                    )
                if upload.width > media.get("max_width", 0):
                    raise AppError(
                        "parameter_validation_failed",
                        "One or more published parameters are invalid.",
                        status_code=422,
                        fields={control_id: "Image exceeds this source's maximum width."},
                    )
                if upload.height > media.get("max_height", 0):
                    raise AppError(
                        "parameter_validation_failed",
                        "One or more published parameters are invalid.",
                        status_code=422,
                        fields={control_id: "Image exceeds this source's maximum height."},
                    )
            result[control_id] = upload
        return result

    @staticmethod
    def _verify_prompt_run(
        session: Session, user: User, run_id: str | None
    ) -> PromptAssistantRun | None:
        if not run_id:
            return None
        run = session.scalar(
            select(PromptAssistantRun).where(
                PromptAssistantRun.id == run_id,
                PromptAssistantRun.owner_id == user.id,
            )
        )
        if (
            run is None
            or run.generation_id is not None
            or run.error_code is not None
            or not isinstance(run.ollama_output, str)
            or not run.ollama_output.strip()
        ):
            raise AppError(
                "prompt_assistant_invalid",
                "Prompt Assistant provenance is unavailable for this request.",
                status_code=422,
            )
        return run

    @staticmethod
    def _apply_prompt_assistant_output(
        profile: WorkflowProfile,
        request: GenerationCreate,
        run: PromptAssistantRun | None,
    ) -> GenerationCreate:
        if run is None:
            return request
        inputs = profile.resolved_contract_json.get("inputs", [])
        positive_prompt_id = next(
            (
                item.get("id")
                for item in inputs
                if isinstance(item, dict)
                and item.get("semantic_role") == "positive_prompt"
                and isinstance(item.get("id"), str)
            ),
            None,
        )
        if positive_prompt_id is None:
            raise AppError(
                "source_unavailable",
                "The accepted source has no prompt input for Prompt Assistant output.",
                status_code=409,
            )
        parameters = copy.deepcopy(request.public_parameters)
        parameters[positive_prompt_id] = run.ollama_output
        return request.model_copy(update={"parameters": parameters, "controls": None})

    @staticmethod
    def _assistant_snapshot(
        request: GenerationCreate, run: PromptAssistantRun | None
    ) -> dict[str, Any] | None:
        """Assistant inputs to persist with the generation so recall can restore them.

        A linked run is authoritative (its fields are what the panel sent at
        composition time). Otherwise the request's own snapshot covers manual
        generations and batch items whose prompt was composed by a run linked
        to a sibling item. Returns None when the client sent no snapshot.
        """
        snapshot = request.prompt_assistant
        expectations = (
            {"expectations": snapshot.expectations.model_dump(mode="json")}
            if snapshot is not None and snapshot.expectations is not None
            else {}
        )
        if run is not None:
            return {
                "mode": run.mode,
                "creative_direction": run.creative_direction,
                "instructions": run.instructions,
                "thinking_enabled": run.thinking_enabled,
                **expectations,
            }
        if snapshot is None:
            return None
        return {
            "mode": snapshot.mode,
            "creative_direction": snapshot.creative_direction,
            "instructions": snapshot.instructions,
            "thinking_enabled": snapshot.thinking_enabled,
            **expectations,
        }

    @staticmethod
    def _next_queue_sequence(session: Session) -> int:
        lock = session.get(AppLock, "queue_sequence")
        if lock is None:
            lock = AppLock(key="queue_sequence", integer_value=0)
            session.add(lock)
            session.flush()
        lock.integer_value += 1
        session.flush()
        return lock.integer_value

    @staticmethod
    def get_owned(session: Session, owner_id: str, generation_id: str) -> Generation:
        generation = session.scalar(
            select(Generation).where(
                Generation.id == generation_id,
                Generation.owner_id == owner_id,
            )
        )
        if generation is None:
            raise AppError("not_found", "Generation was not found.", status_code=404)
        return generation

    @staticmethod
    def _collection_for_owner(
        session: Session,
        owner_id: str,
        collection_id: str | None,
    ) -> Collection | None:
        if collection_id is None:
            return None
        collection = session.scalar(
            select(Collection).where(
                Collection.id == collection_id,
                Collection.owner_id == owner_id,
            )
        )
        if collection is None:
            raise AppError("not_found", "Collection was not found.", status_code=404)
        return collection

    def list_page(
        self,
        session: Session,
        *,
        owner_id: str,
        cursor: str | None,
        limit: int,
        collection_id: str | None = None,
        collection_scoped: bool = False,
        filters: GalleryFilters | None = None,
    ) -> GenerationPage:
        limit = max(1, min(limit, 60))
        # A collection view reads the rows of whoever owns that collection, which for a shared
        # Demo Reel is the system account. Filters stay the viewer's: a Favorites filter and the
        # checkpoint ranks it hides are this account's, not the collection owner's.
        read_owner = (
            resolve_read_owner(session, owner_id, collection_id) if collection_scoped else owner_id
        )
        # A Demo Reel's collection is read in the reel's fixed order - prompt slot first, then the
        # reel's checkpoint order - and never in acceptance order, so the wall does not depend on
        # when an image happened to be generated. A collection is shared exactly when demo_reels
        # says it is a reel's, and resolve_read_owner has already answered that: a read owner other
        # than the viewer is a reel's collection. Every reel image that is visible is the product
        # of exactly one entry, and the entry carries that order; generation IDs are unique across
        # entries, so joining on the generation needs no reel identity of its own.
        reel_order = collection_scoped and collection_id is not None and read_owner != owner_id
        if reel_order:
            statement = select(
                *_summary_projection(), DemoReelEntry.display_order.label("reel_order")
            ).where(Generation.owner_id == read_owner)
            statement = statement.join(
                DemoReelEntry, DemoReelEntry.generation_id == Generation.id
            ).where(DemoReelEntry.display_order.is_not(None))
        else:
            statement = select(*_summary_projection()).where(Generation.owner_id == read_owner)
        if filters is not None and filters.filtered:
            statement = statement.where(gallery_filter_predicate(session, owner_id, filters))
        if collection_scoped:
            statement = statement.where(Generation.pending_delete.is_(False))
            if collection_id is None:
                statement = statement.where(Generation.collection_id.is_(None))
            else:
                statement = statement.where(Generation.collection_id == collection_id)
        if cursor:
            cursor_key, cursor_id = _decode_cursor(cursor)
            if reel_order:
                # The reel's order is ascending, so the next page resumes *after* the cursor.
                statement = statement.where(
                    or_(
                        DemoReelEntry.display_order > cursor_key,
                        and_(
                            DemoReelEntry.display_order == cursor_key,
                            Generation.id > cursor_id,
                        ),
                    )
                )
            else:
                statement = statement.where(
                    or_(
                        Generation.accepted_at < cursor_key,
                        and_(Generation.accepted_at == cursor_key, Generation.id < cursor_id),
                    )
                )
        if reel_order:
            statement = statement.order_by(DemoReelEntry.display_order.asc(), Generation.id.asc())
        else:
            statement = statement.order_by(Generation.accepted_at.desc(), Generation.id.desc())
        result_rows = list(session.execute(statement.limit(limit + 1)))
        has_more = len(result_rows) > limit
        rows = [_summary_row(row) for row in result_rows[:limit]]
        next_cursor = None
        if has_more and rows:
            # The reel's cursor resumes after the last row's fixed position; a personal
            # collection's resumes after the last row's acceptance time, as it always did.
            sort_key = (
                result_rows[limit - 1]._mapping["reel_order"]
                if reel_order
                else rows[-1].accepted_at
            )
            next_cursor = _encode_cursor(sort_key, rows[-1].id)
        context = self._summary_context(session, owner_id=read_owner, viewer_id=owner_id, rows=rows)
        return GenerationPage(
            items=[self._project_summary(row, context) for row in rows],
            next_cursor=next_cursor,
        )

    def _summary_context(
        self,
        session: Session,
        *,
        owner_id: str,
        rows: list[_GenerationSummaryRow],
        known_favorite_generation_ids: frozenset[str] | None = None,
        viewer_id: str | None = None,
    ) -> _SummaryContext:
        """The per-page facts a summary needs.

        ``owner_id`` owns the rows and their artifacts; ``viewer_id`` is the account reading
        them, and is only different when a shared Demo Reel is being browsed. Favorites belong
        to the viewer, which is what lets every account favorite a shared image for itself.
        """

        viewer = viewer_id or owner_id
        generation_ids = [row.id for row in rows]
        if not generation_ids:
            return _SummaryContext({}, {}, frozenset(), frozenset())

        image_counts = {
            str(generation_id): int(count)
            for generation_id, count in session.execute(
                select(Artifact.generation_id, func.count())
                .where(
                    Artifact.generation_id.in_(generation_ids),
                    Artifact.owner_id == owner_id,
                    Artifact.kind == "image",
                )
                .group_by(Artifact.generation_id)
            )
        }
        display_artifacts = self._page_display_artifacts(
            session,
            owner_id=owner_id,
            generation_ids=generation_ids,
        )
        favorite_generation_ids = known_favorite_generation_ids
        if favorite_generation_ids is None:
            favorite_generation_ids = frozenset(
                str(value)
                for value in session.scalars(
                    select(Favorite.generation_id).where(
                        Favorite.owner_id == viewer,
                        Favorite.generation_id.in_(generation_ids),
                    )
                )
            )

        unavailable_source_keys = self.registry.dependency_unavailable_source_keys(session)
        workflow_ids = {row.workflow_id for row in rows}
        recallable_identities = frozenset(
            (
                str(workflow_id),
                str(workflow_version),
                str(ui_hash),
                str(api_hash),
                str(contract_hash),
            )
            for (
                workflow_id,
                workflow_version,
                ui_hash,
                api_hash,
                contract_hash,
                source_key,
            ) in session.execute(
                select(
                    WorkflowProfile.workflow_id,
                    WorkflowProfile.workflow_version,
                    WorkflowProfile.ui_graph_sha256,
                    WorkflowProfile.api_graph_sha256,
                    WorkflowProfile.contract_sha256,
                    WorkflowProfile.source_key,
                ).where(
                    WorkflowProfile.workflow_id.in_(workflow_ids),
                    WorkflowProfile.instance_id == self.comfyui_instances.default_id,
                    WorkflowProfile.is_current.is_(True),
                    WorkflowProfile.state == WorkflowState.VALID,
                )
            )
            if source_key is None or source_key not in unavailable_source_keys
        )
        return _SummaryContext(
            image_counts=image_counts,
            display_artifacts=display_artifacts,
            favorite_generation_ids=favorite_generation_ids,
            recallable_identities=recallable_identities,
        )

    @staticmethod
    def _page_display_artifacts(
        session: Session,
        *,
        owner_id: str,
        generation_ids: list[str],
    ) -> dict[str, ArtifactSummary]:
        target_id = func.coalesce(
            Generation.canonical_artifact_id,
            Generation.best_available_artifact_id,
        )
        ranked = (
            select(
                Artifact.generation_id.label("generation_id"),
                Artifact.id.label("id"),
                Artifact.output_id.label("output_id"),
                Artifact.role.label("role"),
                Artifact.kind.label("kind"),
                Artifact.state.label("state"),
                Artifact.sequence.label("sequence"),
                Artifact.batch_index.label("batch_index"),
                Artifact.width.label("width"),
                Artifact.height.label("height"),
                Artifact.canonical.label("canonical"),
                Artifact.best_available.label("best_available"),
                Artifact.thumbnail_path.label("thumbnail_path"),
                Artifact.available_at.label("available_at"),
                func.row_number()
                .over(
                    partition_by=Artifact.generation_id,
                    order_by=(
                        case((Artifact.id == target_id, 0), else_=1),
                        Artifact.sequence.desc(),
                        Artifact.batch_index,
                        Artifact.available_at.desc(),
                    ),
                )
                .label("summary_rank"),
            )
            .join(Generation, Generation.id == Artifact.generation_id)
            .where(
                Artifact.generation_id.in_(generation_ids),
                Artifact.owner_id == owner_id,
                Generation.owner_id == owner_id,
                or_(Artifact.id == target_id, Artifact.kind == "image"),
            )
            .subquery()
        )
        result: dict[str, ArtifactSummary] = {}
        for row in session.execute(select(ranked).where(ranked.c.summary_rank == 1)):
            state = row.state.value if isinstance(row.state, ArtifactState) else str(row.state)
            artifact = ArtifactSummary(
                id=str(row.id),
                output_id=str(row.output_id),
                role=str(row.role),
                kind=str(row.kind),
                state=state,
                sequence=int(row.sequence),
                batch_index=int(row.batch_index),
                width=row.width,
                height=row.height,
                canonical=bool(row.canonical),
                best_available=bool(row.best_available),
                content_url=f"/api/artifacts/{row.id}/content",
                thumbnail_url=(
                    f"/api/artifacts/{row.id}/thumbnail" if row.thumbnail_path else None
                ),
                available_at=row.available_at,
            )
            result[str(row.generation_id)] = artifact
        return result

    @staticmethod
    def _project_summary(
        row: _GenerationSummaryRow,
        context: _SummaryContext,
    ) -> GenerationSummary:
        exact = row.identity in context.recallable_identities
        status = row.status.value if isinstance(row.status, GenerationStatus) else str(row.status)
        return GenerationSummary(
            id=row.id,
            prompt_fingerprint=row.prompt_fingerprint,
            collection_id=row.collection_id,
            status=status,
            workflow_display_name=row.workflow_display_name,
            checkpoint_label=row.checkpoint_label,
            checkpoint_id=row.checkpoint_id,
            comfyui_instance_id=row.comfyui_instance_id,
            comfyui_instance_label=row.comfyui_instance_label,
            accepted_at=row.accepted_at,
            generation_duration_seconds=row.execution_duration_seconds
            or _generation_duration_seconds(row.started_at, row.completed_at),
            current_stage_id=row.current_stage_id,
            current_stage_label=row.current_stage_label,
            progress=_progress_summary(row.progress_json),
            artifact_count=row.artifact_count,
            image_count=context.image_counts.get(row.id, 0),
            final_artifact_count=row.final_artifact_count,
            best_available_artifact_id=row.best_available_artifact_id,
            canonical_artifact_id=row.canonical_artifact_id,
            display_artifact=context.display_artifacts.get(row.id),
            expected_width=_positive_int(row.expected_width),
            expected_height=_positive_int(row.expected_height),
            error_message=row.error_message,
            recall_available=True,
            recall_source_available=exact,
            recall_warning=None if exact else RECALL_SOURCE_WARNING,
            recall_unavailable_reason=None,
            is_favorite=row.id in context.favorite_generation_ids,
            cancel_allowed=(
                row.status in ACTIVE_STATUSES and row.status != GenerationStatus.CANCEL_REQUESTED
            ),
            prompt_id=row.comfyui_prompt_id,
            source_key=row.source_key,
            publication_id=row.publication_id,
        )

    def _settle_reel_pictures(self, session: Session, generations: list[Generation]) -> None:
        """Re-derive the shared LoRA picture that a just-favorited reel image supplies.

        A Demo Reel image is what the library shows as that LoRA's picture, and a favorite is
        the account's own choice about which image that should be. The idle sweep converges on
        the same answer; settling here means the click is visible the next time the library is
        opened rather than after the next interval.
        """

        reels = self.demo_reels
        if reels is None:
            return
        collections = {
            generation.collection_id for generation in generations if generation.collection_id
        }
        if not collections:
            return
        for reel in session.scalars(
            select(DemoReel).where(DemoReel.collection_id.in_(collections))
        ):
            reels.thumbnail(reel.library_key, reel.lora_identity)

    def add_favorite(
        self, session: Session, *, owner_id: str, generation_id: str
    ) -> FavoriteSummary:
        # A favorite is always the viewer's own, even on an image the viewer does not own:
        # favoriting a Demo Reel image bookmarks it and, per the reel's rule, can become the
        # shared picture of that LoRA for everyone.
        generation = generation_readable(session, owner_id, generation_id)
        favorite = session.scalar(
            select(Favorite).where(
                Favorite.owner_id == owner_id,
                Favorite.generation_id == generation.id,
            )
        )
        if favorite is None:
            favorite = Favorite(owner_id=owner_id, generation_id=generation.id)
            session.add(favorite)
            try:
                session.commit()
            except IntegrityError:
                session.rollback()
                favorite = session.scalar(
                    select(Favorite).where(
                        Favorite.owner_id == owner_id,
                        Favorite.generation_id == generation.id,
                    )
                )
                if favorite is None:
                    raise
        summary = self.favorite_summary(session, favorite, generation)
        self._settle_reel_pictures(session, [generation])
        return summary

    def remove_favorite(self, session: Session, *, owner_id: str, generation_id: str) -> None:
        generation = generation_readable(session, owner_id, generation_id)
        session.execute(
            delete(Favorite).where(
                Favorite.owner_id == owner_id,
                Favorite.generation_id == generation.id,
            )
        )
        session.commit()
        # Undoing the favorite can hand the LoRA's picture back to the image the reel's own
        # display order prefers, so settle that too.
        self._settle_reel_pictures(session, [generation])

    def favorite_summary(
        self, session: Session, favorite: Favorite, generation: Generation
    ) -> FavoriteSummary:
        return FavoriteSummary(
            id=favorite.id,
            created_at=favorite.created_at,
            final_prompt=generation.final_prompt,
            generation=self.summary(session, generation),
        )

    def summary(self, session: Session, generation: Generation) -> GenerationSummary:
        display = self._display_artifact(session, generation)
        exact = self._exact_profile(session, generation)
        expected_width, expected_height = self._expected_dimensions(generation)
        image_count = (
            session.scalar(
                select(func.count())
                .select_from(Artifact)
                .where(Artifact.generation_id == generation.id, Artifact.kind == "image")
            )
            or 0
        )
        return GenerationSummary(
            id=generation.id,
            prompt_fingerprint=generation.prompt_fingerprint,
            collection_id=generation.collection_id,
            status=generation.status.value,
            workflow_display_name=generation.workflow_display_name,
            checkpoint_id=generation.checkpoint_id,
            checkpoint_label=_checkpoint_label(
                generation.resolved_contract_json,
                generation.effective_controls_json,
            ),
            comfyui_instance_id=generation.comfyui_instance_id,
            comfyui_instance_label=generation.comfyui_instance_label,
            accepted_at=generation.accepted_at,
            generation_duration_seconds=verified_duration(generation)
            or _generation_duration_seconds(generation.started_at, generation.completed_at),
            current_stage_id=generation.current_stage_id,
            current_stage_label=generation.current_stage_label,
            progress=_progress_summary(generation.progress_json),
            artifact_count=generation.artifact_count,
            image_count=image_count,
            final_artifact_count=generation.final_artifact_count,
            best_available_artifact_id=generation.best_available_artifact_id,
            canonical_artifact_id=generation.canonical_artifact_id,
            display_artifact=self.artifact_summary(display) if display else None,
            expected_width=expected_width,
            expected_height=expected_height,
            error_message=generation.error_message,
            recall_available=True,
            recall_source_available=exact is not None,
            recall_warning=None if exact is not None else RECALL_SOURCE_WARNING,
            recall_unavailable_reason=None,
            is_favorite=session.scalar(
                select(Favorite.id).where(
                    Favorite.owner_id == generation.owner_id,
                    Favorite.generation_id == generation.id,
                )
            )
            is not None,
            cancel_allowed=(
                generation.status in ACTIVE_STATUSES
                and generation.status != GenerationStatus.CANCEL_REQUESTED
            ),
            prompt_id=generation.comfyui_prompt_id,
            source_key=(generation.generation_source_json or {}).get("source_key"),
            publication_id=(generation.generation_source_json or {}).get("publication_id"),
        )

    def move(
        self,
        session: Session,
        *,
        owner_id: str,
        generation_id: str,
        payload: GenerationMove,
    ) -> GenerationSummary:
        generation = self.get_owned(session, owner_id, generation_id)
        collection = self._collection_for_owner(session, owner_id, payload.collection_id)
        generation.collection_id = collection.id if collection is not None else None
        session.commit()
        return self.summary(session, generation)

    def detail(self, session: Session, generation: Generation) -> GenerationDetail:
        summary = self.summary(session, generation)
        artifacts = list(
            session.scalars(
                select(Artifact)
                .where(Artifact.generation_id == generation.id)
                .order_by(Artifact.sequence, Artifact.batch_index, Artifact.available_at)
            )
        )
        events = list(
            session.scalars(
                select(GenerationEvent)
                .where(GenerationEvent.generation_id == generation.id)
                .order_by(GenerationEvent.id)
            )
        )
        artifact_summaries = [self.artifact_summary(item) for item in artifacts]
        declared_output_order = [
            str(item.get("id", item.get("output_id")))
            for item in generation.resolved_contract_json.get("outputs", [])
            if isinstance(item, Mapping) and isinstance(item.get("id", item.get("output_id")), str)
        ]
        return GenerationDetail(
            **summary.model_dump(),
            workflow=WorkflowIdentity(
                workflow_id=generation.workflow_id,
                workflow_version=generation.workflow_version,
                ui_graph_sha256=generation.ui_graph_sha256,
                api_graph_sha256=generation.api_graph_sha256,
                contract_sha256=generation.contract_sha256,
            ),
            generation_source=copy.deepcopy(generation.generation_source_json or {}),
            requested_controls=generation.requested_controls_json,
            effective_controls=generation.effective_controls_json,
            requested_parameters=generation.requested_controls_json,
            effective_parameters=generation.effective_controls_json,
            input_definitions=self._input_definitions(generation),
            resolved_seeds={
                key: str(value) for key, value in generation.resolved_seeds_json.items()
            },
            final_prompt=generation.final_prompt,
            artifacts=artifact_summaries,
            declared_outputs=project_public_declared_outputs(
                generation.declared_outputs_json or {},
                output_order=declared_output_order,
                artifacts=[item.model_dump() for item in artifact_summaries],
            ),
            unmapped_outputs=copy.deepcopy(generation.unmapped_outputs_json or {}),
            raw_history=_public_raw_history(generation.raw_history_json or {}),
            warnings=copy.deepcopy(generation.result_warnings_json or []),
            errors=copy.deepcopy(generation.result_errors_json or []),
            comfyui_status=copy.deepcopy(generation.comfyui_status_json or {}),
            events=[
                {
                    "id": event.id,
                    "type": event.event_type,
                    "payload": _public_mapping(event.payload_json),
                    "created_at": event.created_at.isoformat(),
                }
                for event in events
            ],
            error_code=generation.error_code,
            delete_pending=generation.pending_delete,
        )

    @staticmethod
    def _input_definitions(generation: Generation) -> list[dict[str, Any]]:
        contract = generation.resolved_contract_json or {}
        inputs = contract.get("inputs") or contract.get("controls") or []
        public_keys = {
            "id",
            "type",
            "label",
            "description",
            "semantic_role",
            "required",
            "advanced",
            "group",
            "order",
            "choices",
            "items",
        }
        return [
            {key: copy.deepcopy(value) for key, value in item.items() if key in public_keys}
            for item in inputs
            if isinstance(item, Mapping) and isinstance(item.get("id"), str)
        ]

    @staticmethod
    def _expected_dimensions(generation: Generation) -> tuple[int | None, int | None]:
        width: int | None = None
        height: int | None = None
        for control in generation.resolved_contract_json.get("inputs", []):
            if not isinstance(control, Mapping):
                continue
            value = generation.effective_controls_json.get(str(control.get("id")))
            if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
                continue
            if control.get("semantic_role") == "width":
                width = value
            elif control.get("semantic_role") == "height":
                height = value
        if width is not None or height is not None:
            return width, height
        # Historical embedded-contract generations remain readable after the publication
        # migration; retain their resolution-card hint without reviving legacy discovery.
        for control in generation.resolved_contract_json.get("controls", []):
            if not isinstance(control, Mapping) or control.get("type") != "resolution":
                continue
            value = generation.effective_controls_json.get(str(control.get("id")))
            if not isinstance(value, Mapping):
                continue
            old_width, old_height = value.get("width"), value.get("height")
            if (
                isinstance(old_width, int)
                and not isinstance(old_width, bool)
                and isinstance(old_height, int)
                and not isinstance(old_height, bool)
            ):
                return old_width, old_height
        return None, None

    @staticmethod
    def artifact_summary(artifact: Artifact) -> ArtifactSummary:
        return ArtifactSummary(
            id=artifact.id,
            output_id=artifact.output_id,
            role=artifact.role,
            kind=artifact.kind,
            state=artifact.state.value,
            sequence=artifact.sequence,
            batch_index=artifact.batch_index,
            width=artifact.width,
            height=artifact.height,
            canonical=artifact.canonical,
            best_available=artifact.best_available,
            content_url=f"/api/artifacts/{artifact.id}/content",
            thumbnail_url=(
                f"/api/artifacts/{artifact.id}/thumbnail" if artifact.thumbnail_path else None
            ),
            available_at=artifact.available_at,
        )

    @staticmethod
    def _display_artifact(session: Session, generation: Generation) -> Artifact | None:
        target_id = generation.canonical_artifact_id or generation.best_available_artifact_id
        if target_id:
            artifact = session.scalar(
                select(Artifact).where(
                    Artifact.id == target_id,
                    Artifact.generation_id == generation.id,
                )
            )
            if artifact:
                return artifact
        return session.scalar(
            select(Artifact)
            .where(Artifact.generation_id == generation.id, Artifact.kind == "image")
            .order_by(Artifact.sequence.desc(), Artifact.batch_index, Artifact.available_at.desc())
            .limit(1)
        )

    def recall(self, session: Session, generation: Generation) -> RecallResponse:
        candidate = copy.deepcopy(generation.effective_controls_json)
        image_input_ids = {
            str(item.get("id"))
            for item in generation.resolved_contract_json.get("inputs", [])
            if isinstance(item, Mapping) and item.get("type") == "image"
        }
        for input_id in image_input_ids:
            value = candidate.get(input_id)
            asset_id = value.get("asset_id") if isinstance(value, Mapping) else None
            if isinstance(asset_id, str) and asset_id:
                candidate[input_id] = {"asset_id": asset_id}
        candidate.update({key: str(value) for key, value in generation.resolved_seeds_json.items()})
        identity = WorkflowIdentity(
            workflow_id=generation.workflow_id,
            workflow_version=generation.workflow_version,
            ui_graph_sha256=generation.ui_graph_sha256,
            api_graph_sha256=generation.api_graph_sha256,
            contract_sha256=generation.contract_sha256,
        )
        source_data = generation.generation_source_json or {}
        source_key = source_data.get("source_key")
        if not isinstance(source_key, str):
            source_key = None
        revision_values = {
            "publication_id": source_data.get("publication_id"),
            "workflow_sha256": source_data.get("workflow_sha256"),
            "api_sha256": source_data.get("api_sha256"),
            "manifest_sha256": source_data.get("manifest_sha256"),
        }
        historical_revision = (
            SourceRevision(**revision_values)
            if all(isinstance(value, str) and value for value in revision_values.values())
            else None
        )
        prompt_run = session.scalar(
            select(PromptAssistantRun).where(PromptAssistantRun.generation_id == generation.id)
        )
        assistant = None
        snapshot = generation.prompt_assistant_json
        if isinstance(snapshot, Mapping):
            # The per-generation snapshot covers every generation type,
            # including manual generations and batch items with no linked run.
            assistant = {
                "mode": snapshot.get("mode"),
                "creative_direction": snapshot.get("creative_direction"),
                "instructions": snapshot.get("instructions"),
                "thinking_enabled": snapshot.get("thinking_enabled"),
                "ollama_output": prompt_run.ollama_output if prompt_run is not None else None,
                "model": prompt_run.model_name if prompt_run is not None else None,
            }
            if isinstance(snapshot.get("expectations"), Mapping):
                assistant["expectations"] = dict(snapshot["expectations"])
        elif prompt_run is not None:
            # Legacy rows predate the snapshot; the linked run is the record.
            assistant = {
                "mode": prompt_run.mode,
                "creative_direction": prompt_run.creative_direction,
                "ollama_output": prompt_run.ollama_output,
                "model": prompt_run.model_name,
                "instructions": prompt_run.instructions,
                "thinking_enabled": prompt_run.thinking_enabled,
            }
        runtime = self._recall_runtime(session, generation)
        historical = {
            "identity": identity,
            "controls": candidate,
            "source_key": source_key,
            "revision": historical_revision,
            "parameters": candidate,
            "input_definitions": self._input_definitions(generation),
            "prompt_assistant": assistant,
            **runtime,
        }
        profile = self._exact_profile(session, generation)
        if profile is None or not profile.source_key or not profile.publication_id:
            return RecallResponse(
                available=True,
                source_available=False,
                reason=RECALL_SOURCE_WARNING,
                **historical,
            )
        owner = session.get(User, generation.owner_id)
        if owner is None:
            return RecallResponse(
                available=False,
                reason="The generation owner is no longer available.",
                **runtime,
            )
        revision = SourceRevision(
            publication_id=profile.publication_id,
            workflow_sha256=profile.ui_graph_sha256,
            api_sha256=profile.api_graph_sha256,
            manifest_sha256=profile.manifest_sha256 or profile.contract_sha256,
        )
        request = GenerationCreate(
            source_key=profile.source_key,
            parameters=candidate,
            revision=revision,
        )
        try:
            compiled = self._compile(
                session,
                user=owner,
                profile=profile,
                request=request,
            )
            exact = (
                compiled.effective_controls == generation.effective_controls_json
                and compiled.compiled_graph_hash == generation.compiled_graph_sha256
            )
        except AppError:
            exact = False
        if not exact:
            return RecallResponse(
                available=True,
                source_available=False,
                reason=RECALL_SOURCE_WARNING,
                **historical,
            )
        return RecallResponse(
            available=True,
            source_available=True,
            profile_id=profile.id,
            identity=identity,
            controls=candidate,
            source_key=profile.source_key,
            revision=revision,
            parameters=candidate,
            input_definitions=self._input_definitions(generation),
            prompt_assistant=assistant,
            **runtime,
        )

    def _recall_runtime(
        self,
        session: Session,
        generation: Generation,
    ) -> dict[str, Any]:
        """Report the historical worker plus whether the pool can run new work.

        A recalled generation is never re-pinned to its historical worker, so a
        removed or offline worker is reported without blocking recall; only an
        exhausted pool is worth warning about.
        """

        historical_id = generation.comfyui_instance_id
        instance = (
            self.comfyui_instances.config(historical_id) if historical_id is not None else None
        )
        pool_available = bool(self.image_pool.available_member_ids(session))
        health = session.get(ComfyUIInstanceHealth, instance.id) if instance else None
        if instance is not None and health is None and instance.id == self.image_pool.primary_id:
            catalog_health = session.get(ServiceHealth, "comfyui")
            available = bool(catalog_health and catalog_health.available)
        else:
            available = bool(health and health.available)
        warning = None
        if not pool_available:
            warning = "No image worker is currently available. New images queue until one recovers."
        return {
            "comfyui_instance_id": historical_id,
            "comfyui_instance_label": generation.comfyui_instance_label,
            "comfyui_instance_configured": instance is not None,
            "comfyui_instance_available": available,
            "comfyui_instance_warning": warning,
            "comfyui_pool_available": pool_available,
        }

    def _exact_profile(self, session: Session, generation: Generation) -> WorkflowProfile | None:
        return self.registry.find_exact(
            session,
            workflow_id=generation.workflow_id,
            workflow_version=generation.workflow_version,
            ui_hash=generation.ui_graph_sha256,
            api_hash=generation.api_graph_sha256,
            contract_hash=generation.contract_sha256,
        )

    async def cancel(self, session: Session, generation: Generation) -> GenerationSummary | None:
        owner_id, generation_id = generation.owner_id, generation.id
        session.close()
        return await self.cancel_owned(owner_id, generation_id)

    async def cancel_owned(self, owner_id: str, generation_id: str) -> GenerationSummary | None:
        result, event, target, _ = await run_blocking(
            self._cancel_transaction, owner_id, generation_id, False
        )
        await self._notify_cancel(owner_id, event, target)
        return cast(GenerationSummary | None, result)

    async def request_delete(self, session: Session, generation: Generation) -> bool:
        owner_id, generation_id = generation.owner_id, generation.id
        session.close()
        return await self.delete_owned(owner_id, generation_id)

    async def delete_owned(self, owner_id: str, generation_id: str) -> bool:
        _, event, target, deleted = await run_blocking(
            self._cancel_transaction, owner_id, generation_id, True
        )
        await self._notify_cancel(owner_id, event, target)
        return bool(deleted)

    async def _notify_cancel(self, owner_id: str, event: Any, target: Any) -> None:
        if event:
            await self.broker.publish(owner_id, event)
        if target:
            with suppress(Exception):
                await self.comfyui_instances.get(target[0]).cancel(target[1], running=True)

    def _cancel_transaction(self, owner_id: str, generation_id: str, deleting: bool) -> Any:
        with self.session_factory() as session:
            lock_user_state(session)
            generation = self.get_owned(session, owner_id, generation_id)
            if generation.status in TERMINAL_STATUSES:
                if deleting:
                    self.delete_terminal(session, generation)
                    return None, None, None, True
                return self.summary(session, generation), None, None, False
            if generation.status == GenerationStatus.QUEUED:
                generation.status = GenerationStatus.CANCELLED_WITHOUT_ARTIFACTS
                generation.cancel_requested_at = datetime.now(UTC)
                generation.completed_at = datetime.now(UTC)
                self.delete_terminal(session, generation)
                return (
                    None,
                    {
                        "id": None,
                        "type": "generation.deleted",
                        "generation_id": generation_id,
                        "created_at": datetime.now(UTC).isoformat(),
                        "payload": {"reason": "queued_cancellation"},
                    },
                    None,
                    True,
                )
            if deleting:
                generation.pending_delete = True
            generation.status = GenerationStatus.CANCEL_REQUESTED
            generation.cancel_requested_at = datetime.now(UTC)
            if isinstance(generation.progress_json, dict):
                progress = copy.deepcopy(generation.progress_json)
                progress.pop("eta", None)
                generation.progress_json = progress
            event = add_generation_event(
                session,
                generation,
                "generation.cancel_requested",
                {"status": generation.status.value},
            )
            target = (
                (generation.comfyui_instance_id, generation.comfyui_prompt_id)
                if generation.comfyui_prompt_id and generation.comfyui_instance_id
                else None
            )
            session.commit()
            return self.summary(session, generation), event_payload(event), target, False

    def delete_terminal(self, session: Session, generation: Generation) -> None:
        if generation.status not in TERMINAL_STATUSES:
            raise AppError(
                "generation_active",
                "Active generation must be cancelled and reconciled before deletion.",
                status_code=409,
            )
        artifact_paths = [
            path
            for artifact in session.scalars(
                select(Artifact).where(Artifact.generation_id == generation.id)
            )
            for path in (artifact.storage_path, artifact.thumbnail_path)
            if path
        ]
        upload_ids = list(
            session.scalars(
                select(GenerationUpload.upload_id).where(
                    GenerationUpload.generation_id == generation.id
                )
            )
        )
        generation_id = generation.id
        owner_id = generation.owner_id
        session.execute(
            delete(PromptAssistantRun).where(PromptAssistantRun.generation_id == generation_id)
        )
        retain_deleted_outcome(session, generation)
        session.delete(generation)
        session.flush()
        upload_paths: list[str] = []
        for upload_id in upload_ids:
            remaining = (
                session.scalar(
                    select(func.count())
                    .select_from(GenerationUpload)
                    .where(GenerationUpload.upload_id == upload_id)
                )
                or 0
            )
            if remaining == 0 and not asset_is_saved(session, owner_id, upload_id):
                upload = session.get(Upload, upload_id)
                if upload:
                    upload_paths.append(upload.storage_path)
                    session.delete(upload)
        session.add(
            AuditLog(
                actor_user_id=owner_id,
                target_type="generation",
                target_id=generation_id,
                action="generation_deleted",
                metadata_json={},
            )
        )
        session.commit()
        self.assets.delete_paths(artifact_paths + upload_paths)


def _checkpoint_label(
    contract: Any,
    controls: Any,
) -> str | None:
    """Resolve the selected checkpoint's public label from the stored contract."""
    if not isinstance(contract, Mapping) or not isinstance(controls, Mapping):
        return None
    inputs = contract.get("inputs")
    if not isinstance(inputs, list):
        return None
    for declaration in inputs:
        if not isinstance(declaration, Mapping) or not is_checkpoint_declaration(declaration):
            continue
        input_id = declaration.get("id")
        value = controls.get(input_id)
        if not isinstance(value, str) or not value:
            continue
        choices = declaration.get("choices")
        if isinstance(choices, list):
            for choice in choices:
                if isinstance(choice, Mapping) and choice.get("value") == value:
                    label = choice.get("label")
                    if isinstance(label, str) and label.strip():
                        return label.strip()
        return value
    return None


def _summary_projection() -> tuple[Any, ...]:
    inputs = (
        func.json_each(Generation.resolved_contract_json, "$.inputs")
        .table_valued("value")
        .alias("summary_inputs")
    )
    controls = (
        func.json_each(Generation.resolved_contract_json, "$.controls")
        .table_valued("value")
        .alias("summary_controls")
    )

    def current_dimension(role: str) -> Any:
        input_id = func.json_extract(inputs.c.value, "$.id")
        path = _json_key_path(input_id)
        value = func.json_extract(Generation.effective_controls_json, path)
        return (
            select(value)
            .select_from(inputs)
            .where(
                func.json_extract(inputs.c.value, "$.semantic_role") == role,
                func.json_type(Generation.effective_controls_json, path) == "integer",
                value > 0,
            )
            .limit(1)
            .correlate(Generation)
            .scalar_subquery()
        )

    def historical_dimension(axis: str) -> Any:
        control_id = func.json_extract(controls.c.value, "$.id")
        path = _json_key_path(control_id).op("||")(literal(f".{axis}"))
        value = func.json_extract(Generation.effective_controls_json, path)
        return (
            select(value)
            .select_from(controls)
            .where(
                func.json_extract(controls.c.value, "$.type") == "resolution",
                func.json_type(Generation.effective_controls_json, path) == "integer",
                value > 0,
            )
            .limit(1)
            .correlate(Generation)
            .scalar_subquery()
        )

    def checkpoint_column() -> Any:
        input_id = func.json_extract(inputs.c.value, "$.id")
        input_role = func.json_extract(inputs.c.value, "$.semantic_role")
        input_type = func.json_extract(inputs.c.value, "$.type")
        selected = func.json_extract(Generation.effective_controls_json, _json_key_path(input_id))
        choice_rows = (
            func.json_each(inputs.c.value, "$.choices")
            .table_valued("value")
            .alias("checkpoint_choices")
        )
        return (
            select(func.coalesce(func.json_extract(choice_rows.c.value, "$.label"), selected))
            .select_from(inputs, choice_rows)
            .where(
                (input_role.in_(("model", "checkpoint"))) | (input_id == "checkpoint"),
                input_type == "choice",
                selected.is_not(None),
                func.json_extract(choice_rows.c.value, "$.value") == selected,
            )
            .limit(1)
            .correlate(Generation)
            .scalar_subquery()
        )

    return (
        Generation.id.label("id"),
        Generation.prompt_fingerprint.label("prompt_fingerprint"),
        Generation.collection_id.label("collection_id"),
        Generation.status.label("status"),
        Generation.workflow_display_name.label("workflow_display_name"),
        checkpoint_column().label("checkpoint_label"),
        Generation.checkpoint_id.label("checkpoint_id"),
        Generation.comfyui_instance_id.label("comfyui_instance_id"),
        Generation.comfyui_instance_label.label("comfyui_instance_label"),
        Generation.accepted_at.label("accepted_at"),
        Generation.started_at.label("started_at"),
        func.json_extract(Generation.execution_timing_json, "$.duration_seconds").label(
            "execution_duration_seconds"
        ),
        Generation.completed_at.label("completed_at"),
        Generation.current_stage_id.label("current_stage_id"),
        Generation.current_stage_label.label("current_stage_label"),
        Generation.progress_json.label("progress_json"),
        Generation.artifact_count.label("artifact_count"),
        Generation.final_artifact_count.label("final_artifact_count"),
        Generation.best_available_artifact_id.label("best_available_artifact_id"),
        Generation.canonical_artifact_id.label("canonical_artifact_id"),
        Generation.error_message.label("error_message"),
        Generation.comfyui_prompt_id.label("comfyui_prompt_id"),
        Generation.workflow_id.label("workflow_id"),
        Generation.workflow_version.label("workflow_version"),
        Generation.ui_graph_sha256.label("ui_graph_sha256"),
        Generation.api_graph_sha256.label("api_graph_sha256"),
        Generation.contract_sha256.label("contract_sha256"),
        func.json_extract(Generation.generation_source_json, "$.source_key").label("source_key"),
        func.json_extract(Generation.generation_source_json, "$.publication_id").label(
            "publication_id"
        ),
        func.coalesce(current_dimension("width"), historical_dimension("width")).label(
            "expected_width"
        ),
        func.coalesce(current_dimension("height"), historical_dimension("height")).label(
            "expected_height"
        ),
    )


def _optional_text(value: Any) -> str | None:
    return str(value) if value is not None else None


def _json_key_path(key: Any) -> Any:
    escaped = func.replace(key, literal('"'), literal('\\"'))
    return literal('$."').op("||")(escaped).op("||")(literal('"'))


def _summary_row(row: Any) -> _GenerationSummaryRow:
    values = row._mapping
    return _GenerationSummaryRow(
        id=str(values["id"]),
        prompt_fingerprint=str(values["prompt_fingerprint"]),
        collection_id=values["collection_id"],
        status=values["status"],
        workflow_display_name=str(values["workflow_display_name"]),
        checkpoint_label=values["checkpoint_label"],
        checkpoint_id=values["checkpoint_id"],
        comfyui_instance_id=_optional_text(values["comfyui_instance_id"]),
        comfyui_instance_label=_optional_text(values["comfyui_instance_label"]),
        accepted_at=values["accepted_at"],
        started_at=values["started_at"],
        completed_at=values["completed_at"],
        execution_duration_seconds=values["execution_duration_seconds"],
        current_stage_id=values["current_stage_id"],
        current_stage_label=values["current_stage_label"],
        progress_json=values["progress_json"],
        artifact_count=int(values["artifact_count"]),
        final_artifact_count=int(values["final_artifact_count"]),
        best_available_artifact_id=values["best_available_artifact_id"],
        canonical_artifact_id=values["canonical_artifact_id"],
        error_message=values["error_message"],
        comfyui_prompt_id=values["comfyui_prompt_id"],
        workflow_id=str(values["workflow_id"]),
        workflow_version=str(values["workflow_version"]),
        ui_graph_sha256=str(values["ui_graph_sha256"]),
        api_graph_sha256=str(values["api_graph_sha256"]),
        contract_sha256=str(values["contract_sha256"]),
        source_key=values["source_key"],
        publication_id=values["publication_id"],
        expected_width=values["expected_width"],
        expected_height=values["expected_height"],
    )


def _progress_summary(value: Mapping[str, Any] | None) -> GenerationProgress | None:
    if not isinstance(value, Mapping):
        return None
    return GenerationProgress.model_validate(copy.deepcopy(dict(value)))


def _positive_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _generation_duration_seconds(
    started_at: datetime | None, completed_at: datetime | None
) -> float | None:
    if started_at is None or completed_at is None:
        return None
    return max(0.0, (completed_at - started_at).total_seconds())


def _encode_cursor(sort_key: datetime | int, generation_id: str) -> str:
    payload: dict[str, Any] = {"id": generation_id}
    if isinstance(sort_key, datetime):
        payload["accepted_at"] = sort_key.isoformat()
    else:
        # A reel's collection is paged in its fixed display order, so its cursor carries the
        # integer position the next page resumes after rather than a timestamp.
        payload["order"] = sort_key
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _public_raw_history(history: Mapping[str, Any]) -> dict[str, Any]:
    """Remove only graph-bearing root envelopes from an otherwise exhaustive history result."""

    graph_envelopes = {
        "api_graph",
        "extra_data",
        "graph",
        "prompt",
        "prompt_graph",
        "submitted_graph",
        "workflow",
    }
    return {
        str(key): copy.deepcopy(value)
        for key, value in history.items()
        if str(key).casefold().replace("-", "_") not in graph_envelopes
    }


def _public_mapping(value: Any) -> dict[str, Any]:
    projected = project_public_result(value)
    return projected if isinstance(projected, dict) else {}


def _decode_cursor(value: str) -> tuple[datetime | int, str]:
    try:
        padded = value + "=" * (-len(value) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        generation_id = str(payload["id"])
        if "accepted_at" in payload:
            timestamp = datetime.fromisoformat(payload["accepted_at"])
            if timestamp.tzinfo is None:
                timestamp = timestamp.replace(tzinfo=UTC)
            return timestamp, generation_id
        if "order" in payload:
            return int(payload["order"]), generation_id
        raise KeyError("accepted_at")
    except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        raise AppError("invalid_cursor", "Pagination cursor is invalid.") from exc
