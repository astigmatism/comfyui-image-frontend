"""Idle-only shared galleries. ComfyUI remains the sole image execution authority."""

from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import logging
import secrets
import time
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import TYPE_CHECKING, Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..blocking import run_blocking
from ..demo_reel_models import DemoReel, DemoReelConfig, DemoReelEntry
from ..demo_reel_schemas import DemoReelUpdate
from ..domain.checkpoint_identity import checkpoint_identity_v1
from ..domain.publication import publication_kind
from ..errors import AppError
from ..models import (
    ACTIVE_STATUSES,
    TERMINAL_STATUSES,
    AutoGeneration,
    Collection,
    ExpectationCheck,
    Generation,
    GenerationPreparation,
    GenerationStatus,
    LoraOperation,
    PromptGenerationRun,
    User,
    UserPreference,
    UserRole,
    UserState,
    WorkflowProfile,
    WorkflowState,
    utcnow,
)
from ..schemas import GenerationCreate, SourceRevision
from .demo_reel_activity import IDLE_SECONDS, SYSTEM_OWNER_ID, record_activity
from .lora_groups import UNCATEGORIZED, grouping
from .lora_images import image_url, image_version, library_rows
from .lora_library import Library, LibraryMember, catalog_identities, libraries, library_key
from .lora_thumbnails import refresh as refresh_thumbnails
from .shared_reads import reel_collection_ids
from .user_state import lock_user_state

if TYPE_CHECKING:
    from ..container import AppContainer

logger = logging.getLogger(__name__)

# How often the idle loop re-checks every LoRA's display image against its reel. A
# favorite refreshes its own LoRA immediately, so this only has to catch deletions,
# invalidations, and settings changes.
THUMBNAIL_SWEEP_SECONDS = 20.0


def digest(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def reel_state(
    *,
    disabled: bool,
    paused: bool,
    states: Iterable[str],
    rating_unavailable: bool,
) -> str:
    """One word for what a reel is doing, read the same way by its gallery and its strip."""

    found = list(states)
    if rating_unavailable and not paused:
        return "blocked"
    if disabled:
        return "off"
    if paused:
        return "paused"
    if "running" in found:
        return "generating"
    if "blocked" in found:
        return "blocked"
    if "failed" in found:
        return "failed"
    if found and all(state == "ready" for state in found):
        return "complete"
    return "waiting"


def aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


# Nodes that name their output files; ComfyUI derives the folder and timestamp from the
# moment a workflow is published, so these inputs differ between publications of identical
# pipelines.
OUTPUT_NAMING_NODES = frozenset({"SaveImage", "SaveAnimatedWEBP", "SaveAnimatedPNG"})


def render_revision(profile: WorkflowProfile) -> str:
    """Ignore everything that cannot change the pixels a workflow renders.

    Catalog growth, widget defaults, and validation ranges are this application's own
    presentation and admission rules: the strength or value a picture is generated with
    comes from the request, and a wider or narrower range admits or refuses that request
    rather than drawing it differently. ComfyUI also stamps the publish date and time into
    Save-node output names, so naming is excluded for the same reason it changes on every
    publication and never changes an image. Bindings, wiring, and executable node inputs
    stay in the digest.
    """

    graph = copy.deepcopy(profile.source_api_json)
    for node in graph.values():
        node.pop("_meta", None)
        inputs = node.get("inputs", {})
        kind = node.get("class_type", "")
        if kind.startswith("CIF"):
            descriptive = (
                "label",
                "description",
                "group",
                "order",
                "advanced",
                "minimum",
                "maximum",
                "step",
            )
            for field in descriptive:
                inputs.pop(field, None)
        if kind == "CIFLoraStack":
            inputs.pop("catalog_json", None)
            inputs.pop("value", None)
        elif kind.startswith("CIF") and kind.endswith("Parameter"):
            inputs.pop("value", None)
            inputs.pop("options_json", None)
        if kind in OUTPUT_NAMING_NODES:
            inputs.pop("filename_prefix", None)
    return digest(graph)


def checkpoint_choices(member: LibraryMember | WorkflowProfile) -> dict[str, tuple[str, str, str]]:
    profile = member.profile if isinstance(member, LibraryMember) else member
    for control in profile.resolved_contract_json.get("inputs", []):
        if control.get("type") != "choice" or not (
            control.get("semantic_role") in {"model", "checkpoint"}
            or control.get("id") == "checkpoint"
        ):
            continue
        choices = {}
        for option in control.get("choices", []):
            value = option.get("value", option.get("id"))
            identity = checkpoint_identity_v1(
                control, value, profile.source_api_json, str(profile.source_key)
            )
            if identity:
                choices[identity] = (control["id"], value, option.get("label", value))
        return choices
    return {}


@dataclass
class Candidate:
    reel: DemoReel
    slot: dict[str, Any]
    checkpoint_id: str
    checkpoint_label: str
    signature: str
    member: LibraryMember | None
    parameters: dict[str, Any]
    error: str | None

    @property
    def key(self) -> tuple[str, str, str]:
        return self.reel.id, self.slot["id"], self.checkpoint_id


@dataclass(frozen=True)
class _Family:
    """One model family's part of the matrix, prepared once for every prompt slot.

    Nothing here depends on the slot, which is what lets the idle loop fill one slot across all
    the families and LoRAs it holds before starting the next.
    """

    key: str
    recipe: dict[str, Any]
    member: LibraryMember | None
    choices: dict[str, tuple[str, str, str]]
    supported: dict[str, tuple[str, str, str]]
    checkpoints: tuple[str, ...]
    catalog_ids: frozenset[str]
    conflicts: bool
    render_revision: str | None
    strengths: dict[str, Any]
    reels: tuple[tuple[dict[str, Any], str, DemoReel], ...]


class DemoReelService:
    def __init__(self, container: AppContainer) -> None:
        self.container = container
        self.idle_seconds = IDLE_SECONDS
        self.foreground_requests = 0
        self._was_busy = False
        self._quiet_reset_requested = False
        self._configured = False
        self._task: asyncio.Task[None] | None = None
        self._cancellations: set[asyncio.Task[None]] = set()
        self._cancel_keys: set[tuple[str, str]] = set()
        self._thumbnails_at = 0.0

    def config(self, session: Session) -> DemoReelConfig:
        row = session.get(DemoReelConfig, 1)
        if row is None:
            row = DemoReelConfig(id=1)
            session.add(row)
            session.flush()
        if session.get(User, SYSTEM_OWNER_ID) is None:
            session.add(
                User(
                    id=SYSTEM_OWNER_ID,
                    username="Demo Reel system",
                    username_normalized="__demo_reel__",
                    password_hash="!",  # noqa: S106 -- deliberately unusable, login also rejects is_system
                    role=UserRole.USER,
                    is_system=True,
                    must_change_password=False,
                )
            )
            session.flush()
        self._configured = bool(row.slots)
        return row

    async def recover(self) -> None:
        def recover_transaction() -> list[tuple[str, str]]:
            with self.container.db.session_factory() as session:
                lock_user_state(session)
                self.config(session)
                targets = record_activity(session)
                session.commit()
                return targets

        self.cancel_targets(await run_blocking(recover_transaction))

    async def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._run(), name="demo-reels")

    async def stop(self) -> None:
        tasks = list(self._cancellations)
        if self._task:
            tasks.append(self._task)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._task = None

    def cancel_targets(self, targets: list[tuple[str, str]]) -> None:
        for instance, prompt in set(targets):
            key = (instance, prompt)
            if key in self._cancel_keys:
                continue
            self._cancel_keys.add(key)
            task = asyncio.create_task(self._cancel(instance, prompt))
            self._cancellations.add(task)
            task.add_done_callback(partial(self._cancel_done, key))

    def _cancel_done(self, key: tuple[str, str], task: asyncio.Task[None]) -> None:
        self._cancel_keys.discard(key)
        self._cancellations.discard(task)

    async def _cancel(self, instance: str, prompt: str) -> None:
        try:
            await self.container.comfyui_instances.get(instance).cancel(prompt, running=True)
        except Exception:
            # Discard is durable even if safe interruption is temporarily unavailable.
            logger.info("demo_reel_interrupt_deferred", extra={"instance_id": instance})

    async def activity(self, *, input_report: bool = False) -> None:
        if not self._configured:
            return

        def transaction() -> list[tuple[str, str]]:
            with self.container.db.session_factory() as session:
                lock_user_state(session)
                config = session.get(DemoReelConfig, 1)
                now = utcnow()
                on_demand = (
                    list(session.scalars(select(DemoReel).where(DemoReel.on_demand.is_(True))))
                    if config is not None
                    else []
                )
                if config is not None and on_demand and input_report:
                    # The browser's report of genuine input, while the appliance is generating on
                    # demand: it only refreshes the durable timer. The user asked for images now
                    # and to keep making them while they are around, so a pointer or a keypress
                    # neither interrupts the attempt nor ends the override.
                    config.last_activity_at = now
                    session.commit()
                    return []
                # Work in the application -- submitting a generation, saving settings, any other
                # state-changing request -- ends "generate now", on every reel that asked for it.
                # The attempt below is retired by the activity it accompanies, and the appliance
                # returns to its automatic routine: a full quiet period is required again before
                # the idle worker takes over on its own.
                for reel in on_demand:
                    reel.on_demand = False
                targets = record_activity(session, now)
                session.commit()
                return targets

        self.cancel_targets(await run_blocking(transaction))

    def foreground_finished(self) -> None:
        # A response finalizer may already be inside an AnyIO cancellation scope.
        # Do not start another database await there; the coordinator resets the
        # durable timer before its next admission, and recovery resets it on restart.
        self._quiet_reset_requested = True

    async def _run(self) -> None:
        while True:
            try:
                self.cancel_targets(await run_blocking(self.step))
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("demo_reel_step_failed")
            await asyncio.sleep(max(1.0, self.container.settings.dispatch_poll_seconds))

    def _libraries(self, session: Session) -> dict[str, Library]:
        return libraries(session, self.container.comfyui_instances.default_id)

    def _reel(self, session: Session, key: str, identity: str, label: str) -> DemoReel:
        reel = session.scalar(
            select(DemoReel).where(
                DemoReel.library_key == key,
                DemoReel.lora_identity == identity,
            )
        )
        if reel is None:
            collection = Collection(owner_id=SYSTEM_OWNER_ID, name=f"{label[:100]} Demo Reel")
            session.add(collection)
            session.flush()
            reel = DemoReel(library_key=key, lora_identity=identity, collection_id=collection.id)
            session.add(reel)
            session.flush()
        return reel

    def _checkpoint_inventory(self, session: Session) -> dict[str, dict[str, tuple[str, str, str]]]:
        """Every checkpoint identity published by a current image workflow, per model family.

        Keys are the family's library key, then the checkpoint identity a Demo Reel entry records;
        values are the workflow control, the value it must be set to, and the label a workflow
        author published for it.
        """

        inventory: dict[str, dict[str, tuple[str, str, str]]] = {}
        for profile in session.scalars(
            select(WorkflowProfile).where(
                WorkflowProfile.instance_id == self.container.comfyui_instances.default_id,
                WorkflowProfile.is_current.is_(True),
                WorkflowProfile.state == WorkflowState.VALID,
            )
        ):
            if publication_kind(profile.resolved_contract_json) == "image":
                inventory.setdefault(library_key(profile.manifest_json)[0], {}).update(
                    checkpoint_choices(profile)
                )
        return inventory

    def _thumbnail_choices(self, session: Session, config: DemoReelConfig) -> list[dict[str, Any]]:
        """The checkpoints this Demo Reel may develop, in the order pictures prefer them.

        This is the rating account's saved A then B order restricted to checkpoints an installed
        image workflow actually publishes; once that account is gone the published inventory is
        listed by identity, which is the same fallback the reel gallery and the picture rule use.
        Being listed is not the same as being developed: ``qualifying_checkpoint_ids`` narrows
        this list, and a row says which side of that tick it is on.

        Each row carries what a settings list has to say beside its tick — the tier it is graded
        at, the model family publishing it, whether it is developed at all, how many images it
        holds now, and why a ticked row can still be producing nothing — because a checkbox with
        no way to explain itself is a checkbox nobody dares touch.
        """

        inventory = self._checkpoint_inventory(session)
        libraries = self._libraries(session)
        available: dict[str, tuple[str, str]] = {}
        publishers: dict[str, set[str]] = {}
        for key, choices in inventory.items():
            for identity, (_, _, label) in choices.items():
                available.setdefault(identity, (key, label))
                publishers.setdefault(identity, set()).add(key)
        # What the workflow a family's recipe chose publishes is narrower than what that family
        # publishes, and only the narrower set can ever be generated.
        configured: set[str] = set()
        producible: set[str] = set()
        for key, recipe in config.recipes.items():
            configured.add(key)
            library = libraries.get(key)
            member = (
                next(
                    (
                        candidate
                        for candidate in library.members
                        if candidate.source_key == recipe.get("source_key")
                    ),
                    None,
                )
                if library
                else None
            )
            if member is not None:
                producible.update(checkpoint_choices(member))
        counts = {
            str(checkpoint_id): int(total)
            for checkpoint_id, total in session.execute(
                select(DemoReelEntry.checkpoint_id, func.count())
                .where(DemoReelEntry.state == "ready")
                .group_by(DemoReelEntry.checkpoint_id)
            ).all()
        }
        owner = session.get(User, config.rating_user_id) if config.rating_user_id else None
        preference = (
            session.get(UserPreference, config.rating_user_id) if config.rating_user_id else None
        )
        ratings = (preference.checkpoint_tiers_json if preference else None) or {}
        tiers = {str(identity): tier for tier in ("A", "B") for identity in ratings.get(tier, [])}
        if owner is None or owner.state != UserState.ACTIVE or preference is None:
            order = sorted(available)
        else:
            order = [
                identity
                for identity in dict.fromkeys([*ratings.get("A", []), *ratings.get("B", [])])
                if identity in available
            ]
        selected = config.qualifying_checkpoint_ids
        rows = []
        for identity in order:
            key, label = available[identity]
            library = libraries.get(key)
            rows.append(
                {
                    "id": identity,
                    "label": label,
                    "tier": tiers.get(str(identity)),
                    "library_key": key,
                    "library_label": (library.label if library else None) or key,
                    "developing": selected is None or identity in set(selected),
                    "images": int(counts.get(identity) or 0),
                    "note": (
                        None
                        if identity in producible
                        else (
                            "not in the selected workflow"
                            if publishers[identity] & configured
                            else "its model family is off"
                        )
                    ),
                }
            )
        return rows

    def _matrix(self, session: Session, config: DemoReelConfig) -> list[Candidate]:
        """Every image the Demo Reel should hold, in the order the idle loop should make it.

        Prompt slots are the outermost priority: every LoRA in every model family has its first
        slot filled before any later slot starts, because that slot is what a LoRA's library
        picture is derived from. Within a slot the order is the one the gallery lists — model
        family, LoRA gallery order, then the rating account's A and B checkpoint order.

        The grades decide that order and nothing else: which graded checkpoints are asked for at
        all is ``qualifying_checkpoint_ids``, so narrowing the reel drops whole images rather than
        changing any image that stays.
        """

        preference = (
            session.get(UserPreference, config.rating_user_id) if config.rating_user_id else None
        )
        ratings = preference.checkpoint_tiers_json if preference else {}
        rank_order = list(dict.fromkeys([*ratings.get("A", []), *ratings.get("B", [])]))
        rating_owner = session.get(User, config.rating_user_id) if config.rating_user_id else None
        if rating_owner is None or rating_owner.state != UserState.ACTIVE:
            # Losing the rating account pauses generation; it must not erase existing images.
            rank_order = list(
                session.scalars(
                    select(DemoReelEntry.checkpoint_id)
                    .distinct()
                    .order_by(DemoReelEntry.checkpoint_id)
                )
            )
        inventory = self._checkpoint_inventory(session)
        # The graded order decides which checkpoint comes first; this decides which ones are asked
        # for at all. None is automatic, and an empty list is a deliberate "none": both are the
        # administrator's choice, and neither is a reason to invent a checkpoint to develop.
        selected = config.qualifying_checkpoint_ids
        families: list[_Family] = []
        for key, library in sorted(self._libraries(session).items()):
            recipe = config.recipes.get(key, {})
            member = next(
                (m for m in library.members if m.source_key == recipe.get("source_key")), None
            )
            all_choices = inventory.get(key, {})
            supported = checkpoint_choices(member) if member else {}
            reels: list[tuple[dict[str, Any], str, DemoReel]] = []
            identities = catalog_identities(library.canonical)
            groups = grouping(session, key, identities.values())
            group_order = {group["id"]: i for i, group in enumerate(groups["groups"])}
            for item in sorted(
                library.canonical,
                key=lambda item: (
                    group_order.get(groups["assignments"].get(identities.get(item["id"])), 0),
                    item["label"].casefold(),
                    item["id"],
                ),
            ):
                identity = identities.get(item["id"])
                if not identity:
                    continue
                reel = self._reel(session, key, identity, item["label"])
                if reel.disabled:
                    # An administrator took this LoRA out of the Demo Reel: no candidates means
                    # its images are reconciled away below, exactly like a retired LoRA's.
                    continue
                reels.append((item, identity, reel))
            families.append(
                _Family(
                    key=key,
                    recipe=recipe,
                    member=member,
                    choices=all_choices,
                    supported=supported,
                    checkpoints=tuple(
                        checkpoint_id
                        for checkpoint_id in rank_order
                        if checkpoint_id in all_choices
                        and (selected is None or checkpoint_id in selected)
                    ),
                    catalog_ids=frozenset(str(entry["id"]) for entry in member.catalog)
                    if member
                    else frozenset(),
                    conflicts=bool(library.conflicts),
                    render_revision=(render_revision(member.profile) if member else None),
                    strengths=config.strengths.get(key, {}),
                    reels=tuple(reels),
                )
            )
        result: list[Candidate] = []
        for slot in config.slots:
            for family in families:
                member = family.member
                recipe = family.recipe
                for item, identity, reel in family.reels:
                    in_catalog = str(item["id"]) in family.catalog_ids
                    for checkpoint_id in family.checkpoints:
                        error = None
                        if member is None:
                            error = "Choose an available Demo Reel workflow for this model family."
                        elif family.conflicts:
                            error = "Repair the LoRA library conflicts before generating."
                        elif recipe.get("render_revision") != family.render_revision:
                            error = (
                                "Rendering workflow changed. Review and save its Demo Reel recipe."
                            )
                        elif checkpoint_id not in family.supported:
                            error = (
                                "This A/B checkpoint is not available in the configured workflow."
                            )
                        elif not in_catalog:
                            error = "Sync this LoRA into the configured workflow."
                        parameters = copy.deepcopy(recipe.get("parameters", {}))
                        prompt = slot["prompt"].replace(
                            "{subject}", item.get("trigger_word") or item["label"]
                        )
                        strength = family.strengths.get(identity, recipe.get("strength", 1.0))
                        if member:
                            parameters.update(slot.get("resolutions", {}).get(family.key, {}))
                            for control in member.profile.resolved_contract_json.get("inputs", []):
                                if control.get("semantic_role") == "positive_prompt":
                                    parameters[control["id"]] = prompt
                                if control.get("type") == "seed":
                                    parameters[control["id"]] = None
                                if control.get("type") == "lora_stack":
                                    parameters[control["id"]] = [
                                        {
                                            "id": entry["id"],
                                            "strength": strength
                                            if entry["id"] == item["id"]
                                            else 0,
                                        }
                                        for entry in control["items"]
                                    ]
                            if checkpoint_id in family.supported:
                                control_id, value, _ = family.supported[checkpoint_id]
                                parameters[control_id] = value
                        signature = digest(
                            [
                                prompt,
                                slot.get("resolutions", {}).get(family.key, {}),
                                recipe,
                                strength,
                                checkpoint_id,
                                identity,
                                family.render_revision,
                                error,
                            ]
                        )
                        result.append(
                            Candidate(
                                reel,
                                slot,
                                checkpoint_id,
                                family.choices[checkpoint_id][2],
                                signature,
                                member,
                                parameters,
                                error,
                            )
                        )
        return result

    @staticmethod
    def _busy(session: Session) -> bool:
        queries = [
            select(Generation.id).where(
                Generation.owner_id != SYSTEM_OWNER_ID, Generation.status.in_(ACTIVE_STATUSES)
            ),
            select(AutoGeneration.user_id).where(AutoGeneration.enabled.is_(True)),
            select(GenerationPreparation.id).where(
                GenerationPreparation.status.in_(["preparing", "refining", "ready"])
            ),
            select(PromptGenerationRun.id).where(
                PromptGenerationRun.status.in_(["queued", "dispatching", "submitting", "running"])
            ),
            select(ExpectationCheck.id).where(
                ExpectationCheck.status.in_(["composing", "generating", "evaluating"])
            ),
            select(LoraOperation.id).where(
                LoraOperation.status.in_(["awaiting_upload", "running", "repair_required"])
            ),
        ]
        return any(session.scalar(query.limit(1)) is not None for query in queries)

    def _discard(self, session: Session, entry: DemoReelEntry) -> list[tuple[str, str]]:
        generation = session.get(Generation, entry.generation_id) if entry.generation_id else None
        targets = []
        if generation:
            if generation.status in TERMINAL_STATUSES:
                generation.pending_delete = True
                entry.generation_id = None
            else:
                entry.state = "discarded"
                generation.pending_delete = True
                generation.cancel_requested_at = utcnow()
                if generation.status == GenerationStatus.QUEUED:
                    generation.status = GenerationStatus.CANCELLED_WITHOUT_ARTIFACTS
                    generation.completed_at = utcnow()
                else:
                    generation.status = GenerationStatus.CANCEL_REQUESTED
                if generation.comfyui_instance_id and generation.comfyui_prompt_id:
                    targets.append((generation.comfyui_instance_id, generation.comfyui_prompt_id))
        return targets

    def reconcile(
        self, session: Session, config: DemoReelConfig
    ) -> tuple[list[Candidate], list[tuple[str, str]]]:
        candidates = self._matrix(session, config)
        desired = {candidate.key: candidate for candidate in candidates}
        rows = list(session.scalars(select(DemoReelEntry)))
        existing = {(entry.reel_id, entry.slot_id, entry.checkpoint_id): entry for entry in rows}
        # The reel's fixed display order: prompt slot first, then the reel's checkpoint order.
        # Every pass rewrites it, so adding, removing, or re-ranking a checkpoint re-sequences
        # the wall by rank position rather than by when an image happened to be generated.
        for position, matrix_candidate in enumerate(candidates):
            entry = existing.get(matrix_candidate.key)
            if entry is not None and entry.display_order != position:
                entry.display_order = position
        targets = []
        now = utcnow()
        for key, entry in existing.items():
            candidate = desired.get(key)
            obsolete = candidate is None or entry.signature != candidate.signature
            if obsolete or entry.state == "discarded":
                targets.extend(self._discard(session, entry))
                if entry.generation_id and session.get(Generation, entry.generation_id):
                    continue
                entry.generation_id = None
                if candidate is None:
                    session.delete(entry)
                    continue
                entry.signature = candidate.signature
                entry.failures = 0
                entry.next_retry_at = None
                entry.state = "missing"
                entry.error = None
            if entry.state == "running":
                generation = (
                    session.get(Generation, entry.generation_id) if entry.generation_id else None
                )
                if generation is None or generation.status in TERMINAL_STATUSES:
                    if (
                        generation
                        and generation.status == GenerationStatus.SUCCEEDED
                        and generation.canonical_artifact_id
                        and not generation.pending_delete
                    ):
                        entry.state = "ready"
                        entry.error = None
                    else:
                        entry.failures += 1
                        entry.error = (
                            generation.error_message if generation else None
                        ) or "Generation did not produce a final image."
                        targets.extend(self._discard(session, entry))
                        entry.state = "failed" if entry.failures >= 3 else "missing"
                        entry.next_retry_at = now + timedelta(
                            seconds=60 * 5 ** (entry.failures - 1)
                        )
            if candidate and entry.state not in {
                "running",
                "discarded",
                "ready",
                "failed",
                "blocked",
            }:
                entry.state = "blocked" if candidate.error else "missing"
                entry.error = candidate.error
        for position, candidate in enumerate(candidates):
            if candidate.key not in existing:
                session.add(
                    DemoReelEntry(
                        reel_id=candidate.reel.id,
                        slot_id=candidate.slot["id"],
                        checkpoint_id=candidate.checkpoint_id,
                        display_order=position,
                        signature=candidate.signature,
                        state="blocked" if candidate.error else "missing",
                        error=candidate.error,
                    )
                )
        # Retired LoRAs leave no hidden collections or empty reel records behind.
        live_reels = {candidate.reel.id for candidate in candidates}
        live_identities = {
            (key, identity)
            for key, library in self._libraries(session).items()
            for identity in catalog_identities(library.canonical).values()
        }
        session.flush()
        for reel in session.scalars(select(DemoReel)):
            if (
                reel.id not in live_reels
                and (reel.library_key, reel.lora_identity) not in live_identities
                and session.scalar(
                    select(DemoReelEntry.id).where(DemoReelEntry.reel_id == reel.id).limit(1)
                )
                is None
            ):
                collection = session.get(Collection, reel.collection_id)
                session.delete(reel)
                session.flush()
                if collection:
                    session.delete(collection)
        session.flush()
        return candidates, targets

    def step(self) -> list[tuple[str, str]]:
        with self.container.db.session_factory() as session:
            lock_user_state(session)
            config = self.config(session)
            now = utcnow()
            if self._quiet_reset_requested:
                config.last_activity_at = now
                self._quiet_reset_requested = False
            if not config.slots and session.scalar(select(DemoReelEntry.id).limit(1)) is None:
                session.commit()
                self.cleanup()
                self.thumbnails()
                return []
            candidates, targets = self.reconcile(session, config)
            # "Generate now" belongs to the collection it was asked for, so a reel that asked for
            # it is generated first and the appliance hands itself back to the timer once that
            # reel has nothing dispatchable left. Reading the requests after reconciliation means
            # a reel that finished during this pass is not dispatched to again. The entries are
            # read only while a request stands, because the common case has none and the table is
            # already large.
            asked: list[str] = []
            standing = [reel for reel in session.scalars(select(DemoReel)) if reel.on_demand]
            if standing:
                entries_by_reel: dict[str, list[DemoReelEntry]] = {}
                for entry in session.scalars(select(DemoReelEntry)):
                    entries_by_reel.setdefault(entry.reel_id, []).append(entry)
                for reel in standing:
                    if any(
                        entry.state in {"missing", "running"}
                        for entry in entries_by_reel.get(reel.id, [])
                    ):
                        asked.append(reel.id)
                    else:
                        reel.on_demand = False
            if asked:
                # A stable partition: the reel that asked keeps the slot-first order _matrix gave
                # it, and every other reel keeps its own place behind it. Nothing is reordered
                # within either group, so the rule that a LoRA's library picture comes from its
                # first slot still holds inside the reel being generated.
                priority = set(asked)
                candidates = [
                    *filter(lambda candidate: candidate.reel.id in priority, candidates),
                    *filter(lambda candidate: candidate.reel.id not in priority, candidates),
                ]
            if self.foreground_requests or self._busy(session):
                self._was_busy = True
                targets.extend(record_activity(session, now))
            elif self._was_busy:
                self._was_busy = False
                config.last_activity_at = now
            elif (
                not config.paused
                and config.rating_user_id is not None
                and (rating_owner := session.get(User, config.rating_user_id)) is not None
                and rating_owner.state == UserState.ACTIVE
                and (
                    # "Generate now" replaces the quiet period for as long as any reel has asked
                    # for it: the worker dispatches on the next step instead of waiting for five
                    # minutes of inactivity. Everything after this gate -- one attempt at a time,
                    # the slot-first order, the backoff, the pool -- is unchanged.
                    asked
                    or (now - aware(config.last_activity_at)).total_seconds() >= self.idle_seconds
                )
            ):
                active = session.scalar(
                    select(Generation.id)
                    .where(
                        Generation.owner_id == SYSTEM_OWNER_ID,
                        Generation.status.in_(ACTIVE_STATUSES),
                    )
                    .limit(1)
                )
                if (
                    active is None
                    and self.container.image_pool.snapshot(session).free_slot_count > 0
                ):
                    rows = {
                        (row.reel_id, row.slot_id, row.checkpoint_id): row
                        for row in session.scalars(select(DemoReelEntry))
                    }
                    for candidate in candidates:
                        entry = rows[candidate.key]
                        if entry.state != "missing" or candidate.error or candidate.member is None:
                            continue
                        if entry.next_retry_at and aware(entry.next_retry_at) > now:
                            continue
                        try:
                            with session.begin_nested():
                                user = session.get(User, SYSTEM_OWNER_ID)
                                assert user is not None
                                parameters = copy.deepcopy(candidate.parameters)
                                for control in candidate.member.profile.resolved_contract_json.get(
                                    "inputs", []
                                ):
                                    if control.get("type") == "seed":
                                        minimum, maximum, step = (
                                            control["minimum"],
                                            control["maximum"],
                                            control.get("step", 1),
                                        )
                                        parameters[control["id"]] = str(
                                            minimum
                                            + step
                                            * secrets.randbelow((maximum - minimum) // step + 1)
                                        )
                                request = GenerationCreate(
                                    source_key=candidate.member.source_key,
                                    revision=SourceRevision(**candidate.member.revision),
                                    parameters=parameters,
                                    collection_id=candidate.reel.collection_id,
                                )
                                generation, _ = self.container.generations._prepare_accept(
                                    session, user=user, request=request
                                )
                                entry.generation_id = generation.id
                                entry.state = "running"
                        except AppError as error:
                            if error.status_code >= 500 or error.code in {
                                "lora_maintenance",
                                "lora_runtime_unavailable",
                            }:
                                entry.error = error.message
                                break
                            entry.error = error.message
                            entry.state = "blocked"
                        break
            session.commit()
        self.cleanup()
        self.thumbnails()
        return targets

    def thumbnails(self, *, force: bool = False) -> None:
        """Give every LoRA the display image its Demo Reel now supplies.

        Reconciling is idempotent and only rewrites LoRAs whose reel image actually
        changed, so an interval is enough to converge after a deletion, an
        invalidation, or a settings change without touching every LoRA each second.
        """

        now = time.monotonic()
        if not force and now - self._thumbnails_at < THUMBNAIL_SWEEP_SECONDS:
            return
        self._thumbnails_at = now
        try:
            refresh_thumbnails(self.container)
        except Exception:
            # A LoRA display image is presentation only: never disturb reel work, and
            # retry on the next pass instead of waiting out the whole interval.
            self._thumbnails_at = 0.0
            logger.exception("demo_reel_thumbnail_sweep_failed")

    def thumbnail(self, library_key: str, lora_identity: str) -> None:
        """Re-derive one LoRA's display image, as soon as its reel was favorited."""

        try:
            refresh_thumbnails(self.container, identities={(library_key, lora_identity)})
        except Exception:
            logger.exception("demo_reel_thumbnail_refresh_failed")

    def cleanup(self) -> None:
        with self.container.db.session_factory() as session:
            ids = list(
                session.scalars(
                    select(Generation.id).where(
                        Generation.owner_id == SYSTEM_OWNER_ID,
                        Generation.pending_delete.is_(True),
                        Generation.status.in_(TERMINAL_STATUSES),
                    )
                )
            )
        for generation_id in ids:
            with self.container.db.session_factory() as session:
                lock_user_state(session)
                generation = session.get(Generation, generation_id)
                if generation and generation.status in TERMINAL_STATUSES:
                    self.container.generations.delete_terminal(session, generation)

    def save(self, session: Session, actor_id: str, payload: DemoReelUpdate) -> dict[str, Any]:
        lock_user_state(session)
        config = self.config(session)
        if config.revision != payload.revision:
            raise AppError(
                "demo_reel_conflict",
                "Demo Reel settings changed elsewhere. Reload before saving.",
                status_code=409,
            )
        owner_id = (
            str(payload.rating_user_id)
            if payload.rating_user_id
            else config.rating_user_id or actor_id
        )
        owner = session.get(User, owner_id)
        if owner is None or owner.is_system or owner.state != UserState.ACTIVE:
            raise AppError(
                "demo_reel_ratings_unavailable",
                "Choose an active checkpoint-rating account.",
                status_code=422,
            )
        catalogs = self._libraries(session)
        recipes = {}
        for key, value in payload.recipes.items():
            library = catalogs.get(key)
            member = (
                next((m for m in library.members if m.source_key == value.source_key), None)
                if library
                else None
            )
            if member is None:
                raise AppError(
                    "demo_reel_recipe_invalid",
                    "Choose a published LoRA workflow from this model family.",
                    status_code=422,
                )
            parameters = copy.deepcopy(value.parameters)
            controls = member.profile.resolved_contract_json.get("inputs", [])
            if not any(control.get("type") == "seed" for control in controls):
                raise AppError(
                    "demo_reel_recipe_invalid",
                    "Choose a workflow with a published seed control.",
                    status_code=422,
                )
            for control in controls:
                if control.get("type") in {"image", "image_upload", "mask_upload"} and (
                    control.get("required") or parameters.get(control["id"])
                ):
                    raise AppError(
                        "demo_reel_recipe_invalid",
                        "Demo Reel recipes cannot require uploaded images.",
                        status_code=422,
                    )
                if (
                    control.get("type") == "seed"
                    or control.get("type") == "lora_stack"
                    or control.get("semantic_role") == "positive_prompt"
                ):
                    parameters.pop(control["id"], None)
                elif (
                    control.get("type") not in {"image", "image_upload", "mask_upload"}
                    and control["id"] not in parameters
                ):
                    parameters[control["id"]] = copy.deepcopy(control.get("default"))
            dimension_ids = {
                control["id"]
                for control in controls
                if control.get("semantic_role") in {"width", "height"}
            }
            for slot in payload.slots:
                if set(slot.resolutions.get(key, {})) - dimension_ids:
                    raise AppError(
                        "demo_reel_recipe_invalid",
                        "Resolution overrides must use published width and height controls.",
                        status_code=422,
                    )
            recipes[key] = {
                "source_key": value.source_key,
                "parameters": parameters,
                "strength": value.strength,
                "render_revision": render_revision(member.profile),
            }
        config.rating_user_id = owner_id
        choices = self._thumbnail_choices(session, config)
        # The list of developed checkpoints is checked against the graded checkpoints rather than
        # against what is already being developed: leaving one out is a choice about generating,
        # and an administrator may well put a checkpoint back on the list they are naming here.
        # A name outside the graded set is a different thing -- a checkpoint that qualified for
        # nothing before and qualifies for nothing now -- so it is refused rather than stored
        # quietly waiting for grades that may never come.
        if payload.qualifying_checkpoint_ids is not None:
            graded = {choice["id"] for choice in choices}
            unknown = [
                identity for identity in payload.qualifying_checkpoint_ids if identity not in graded
            ]
            if unknown:
                raise AppError(
                    "demo_reel_checkpoints_invalid",
                    "Develop only checkpoints this account ranks A or B, or restore automatic.",
                    status_code=422,
                )
        # The picture preference is checked against the account that now grades the checkpoints,
        # because that account's A/B order is what the preference picks from. A value saved here
        # and only later downgraded out of A/B is kept and simply stops matching, which leaves the
        # pictures on the highest-ranked image instead of silently rewriting a saved setting.
        checkpoint_id = payload.thumbnail_checkpoint_id
        if checkpoint_id is not None and checkpoint_id not in {choice["id"] for choice in choices}:
            raise AppError(
                "demo_reel_checkpoint_invalid",
                "Choose a checkpoint this account ranks A or B for LoRA pictures, or Automatic.",
                status_code=422,
            )
        config.thumbnail_checkpoint_id = checkpoint_id
        config.qualifying_checkpoint_ids = (
            None
            if payload.qualifying_checkpoint_ids is None
            else list(dict.fromkeys(payload.qualifying_checkpoint_ids))
        )
        config.slots = [slot.model_dump(mode="json") for slot in payload.slots]
        config.recipes = recipes
        config.strengths = copy.deepcopy(payload.strengths)
        config.paused = payload.paused
        config.revision += 1
        record_activity(session)
        candidates, _ = self.reconcile(session, config)
        # Compile all configured variants now: invalid settings never enter the background queue.
        for candidate in candidates:
            if candidate.error or candidate.member is None:
                continue
            self.container.compiler.compile(
                contract=candidate.member.profile.resolved_contract_json,
                api_document=candidate.member.profile.source_api_json,
                requested_controls=candidate.parameters,
            )
        session.commit()
        # A saved picture preference changes which image every LoRA is drawn from, so the next
        # idle step re-derives them at once instead of waiting out the sweep interval. The work
        # stays off this request: it re-encodes one small file per LoRA, and the reels themselves
        # are untouched, since all A and B images are still generated either way.
        self._thumbnails_at = 0.0
        return self.settings(session)

    def set_enabled(
        self, session: Session, library_key: str, identity: str, *, enabled: bool
    ) -> dict[str, Any]:
        """Take one LoRA out of the Demo Reel, or put it back.

        Switching a LoRA off is the same retirement a removed LoRA gets: below, it drops out of
        the candidate matrix, so its images are discarded and their files deleted.  It happens
        in this request rather than on the next pass because the LoRA gallery answers straight
        afterwards and an administrator should not be looking at a picture that no longer
        exists.  Switching it back on leaves nothing to restore: the reel starts over.
        """

        lock_user_state(session)
        config = self.config(session)
        item = self._catalog_item(session, library_key, identity)
        if item is None:
            raise AppError("not_found", "LoRA was not found.", status_code=404)
        reel = self._reel(session, library_key, identity, item["label"])
        produced = int(
            session.scalar(
                select(func.count())
                .select_from(DemoReelEntry)
                .where(DemoReelEntry.reel_id == reel.id, DemoReelEntry.generation_id.is_not(None))
            )
            or 0
        )
        changed = bool(reel.disabled) != (not enabled)
        reel.disabled = not enabled
        if enabled:
            session.commit()
            return {
                "library_key": library_key,
                "lora_identity": identity,
                "demo_reel_enabled": True,
                "images_removed": 0,
                "changed": changed,
            }
        self.reconcile(session, config)
        session.commit()
        self.cleanup()
        self.thumbnail(library_key, identity)
        return {
            "library_key": library_key,
            "lora_identity": identity,
            "demo_reel_enabled": False,
            "images_removed": produced,
            "changed": changed,
        }

    def settings(self, session: Session) -> dict[str, Any]:
        config = self.config(session)
        owner = session.get(User, config.rating_user_id) if config.rating_user_id else None
        catalogs = self._libraries(session)
        counts: dict[str, int] = {
            str(state): int(count)
            for state, count in session.execute(
                select(DemoReelEntry.state, func.count()).group_by(DemoReelEntry.state)
            )
        }
        disabled_reels = int(
            session.scalar(select(func.count()).select_from(DemoReel).where(DemoReel.disabled)) or 0
        )
        return {
            "revision": config.revision,
            "paused": config.paused,
            "rating_user_id": config.rating_user_id,
            "rating_username": owner.username if owner else None,
            "thumbnail_checkpoint_id": config.thumbnail_checkpoint_id,
            "qualifying_checkpoint_ids": config.qualifying_checkpoint_ids,
            "thumbnail_checkpoint_choices": self._thumbnail_choices(session, config),
            "slots": config.slots,
            "recipes": {
                key: {k: v for k, v in recipe.items() if k != "render_revision"}
                for key, recipe in config.recipes.items()
            },
            "strengths": config.strengths,
            "idle_seconds": self.idle_seconds,
            "disabled_reels": disabled_reels,
            "progress": {
                "completed": counts.get("ready", 0),
                "expected": sum(counts.values()),
                "states": counts,
            },
            "libraries": [
                {
                    "key": key,
                    "label": library.label,
                    "sources": [
                        {"source_key": member.source_key, "label": member.profile.display_name}
                        for member in library.members
                    ],
                }
                for key, library in catalogs.items()
            ],
        }

    def _catalog_item(
        self, session: Session, library_key: str, identity: str
    ) -> dict[str, Any] | None:
        """The published library entry a reel belongs to, or None once its LoRA is gone."""

        library = self._libraries(session).get(library_key)
        if library is None:
            return None
        identities = catalog_identities(library.canonical)
        return next(
            (item for item in library.canonical if identities.get(str(item["id"])) == identity),
            None,
        )

    def index(self, session: Session, viewer_id: str) -> list[dict[str, Any]]:
        """Every LoRA with a Demo Reel, with what a browser needs to open one.

        A reel's own collection is its address: the main gallery reads it the way it reads a
        personal folder, so this only names the LoRA, points at that collection, and shows the
        picture the reel already supplies for it. A LoRA published by two libraries is listed
        twice, because each library develops its own reel for it.
        """

        reels = {
            (reel.library_key, reel.lora_identity): reel
            for reel in session.scalars(select(DemoReel).where(DemoReel.disabled.is_(False)))
        }
        if not reels:
            return []
        viewer = session.get(User, viewer_id)
        admin = viewer is not None and viewer.role == UserRole.ADMIN
        counts = {
            str(collection_id): int(count)
            for collection_id, count in session.execute(
                select(Generation.collection_id, func.count())
                .where(
                    Generation.collection_id.in_(reel_collection_ids()),
                    Generation.pending_delete.is_(False),
                )
                .group_by(Generation.collection_id)
            )
        }
        secret = self.container.settings.session_secret.get_secret_value()
        pictures = library_rows(session, [identity for _, identity in reels])
        entries: list[dict[str, Any]] = []
        for key, library in self._libraries(session).items():
            identities = catalog_identities(library.canonical)
            # The index stays alphabetical on the server, but a browser that wants the LoRA
            # dialog's order needs each entry's group and that group's position in the dialog.
            # This is the same grouping() the dialog reads, so the two cannot drift apart.
            groups = grouping(session, key, identities.values())
            group_order = {group["id"]: index for index, group in enumerate(groups["groups"])}
            group_names = {group["id"]: group["name"] for group in groups["groups"]}
            for item in library.canonical:
                identity = identities.get(str(item["id"]))
                if identity is None:
                    continue
                reel = reels.get((key, identity))
                if reel is None:
                    continue
                picture = pictures.get(identity)
                assigned = groups["assignments"].get(identity) or UNCATEGORIZED
                entries.append(
                    {
                        "library_key": key,
                        "library_label": library.label,
                        "lora_identity": identity,
                        "label": str(item["label"]),
                        "subject": str(item.get("trigger_word") or item["label"]),
                        "collection_id": reel.collection_id,
                        "image_count": counts.get(reel.collection_id, 0),
                        "image_url": (
                            image_url(identity, image_version(secret, identity, picture.revision))
                            if picture is not None and picture.storage_path
                            else None
                        ),
                        "can_manage": admin,
                        "group_id": assigned,
                        "group_name": group_names.get(assigned, "Uncategorized"),
                        "group_order": group_order.get(assigned, len(group_order)),
                    }
                )
        return sorted(
            entries,
            key=lambda entry: (
                entry["library_label"].casefold(),
                entry["label"].casefold(),
                entry["lora_identity"],
            ),
        )

    def status(
        self, session: Session, viewer_id: str, library_key: str, identity: str
    ) -> dict[str, Any]:
        """What the strip above a reel's images says about the reel.

        The images themselves come from the gallery's own paged read of the reel's collection.
        What an image cannot show lives here: how many pictures the reel still owes, the slot and
        checkpoint behind each missing one, the revision an administrator needs to pause or
        resume the worker without opening the settings, whether "generate now" is set, and the
        seconds left in the automatic quiet period for the strip to count down.
        """

        lock_user_state(session)
        config = self.config(session)
        item = self._catalog_item(session, library_key, identity)
        if item is None:
            raise AppError("not_found", "LoRA was not found.", status_code=404)
        reel = self._reel(session, library_key, identity, item["label"])
        candidates, _ = self.reconcile(session, config)
        rows = {
            (row.slot_id, row.checkpoint_id): row
            for row in session.scalars(
                select(DemoReelEntry).where(DemoReelEntry.reel_id == reel.id)
            )
        }
        # Slot-major order, the order the worker produces in, so reading the list top to bottom
        # reads as "what is it working on now, and what is it waiting for".
        entries = [
            {
                "slot_id": candidate.slot["id"],
                "checkpoint_id": candidate.checkpoint_id,
                "checkpoint_label": candidate.checkpoint_label,
                "state": (row.state if row is not None else "missing"),
                "error": row.error if row is not None else None,
                "generation_id": row.generation_id if row is not None else None,
            }
            for candidate in candidates
            if candidate.reel.id == reel.id
            for row in [rows.get((candidate.slot["id"], candidate.checkpoint_id))]
        ]
        states = [entry["state"] for entry in entries]
        rating_owner = session.get(User, config.rating_user_id) if config.rating_user_id else None
        rating_unavailable = bool(config.slots) and (
            rating_owner is None or rating_owner.state != UserState.ACTIVE
        )
        viewer = session.get(User, viewer_id)
        admin = viewer is not None and viewer.role == UserRole.ADMIN
        now = utcnow()
        # The countdown the strip ticks while the automatic quiet period is still running: the
        # seconds left before the idle worker would take over on its own. NULL whenever that
        # wait is not what stands between this reel and its next image -- this reel is being
        # generated on demand, the appliance is paused, switched off, has no rating account, or
        # has nothing configured to make -- so a number is shown only when it means something.
        idle_remaining_seconds = None
        if (
            config.slots
            and not config.paused
            and not reel.on_demand
            and not reel.disabled
            and not rating_unavailable
        ):
            idle_remaining_seconds = max(
                0.0, self.idle_seconds - (now - aware(config.last_activity_at)).total_seconds()
            )
        result = {
            "library_key": library_key,
            "lora_identity": identity,
            "label": item["label"],
            "subject": item.get("trigger_word") or item["label"],
            "collection_id": reel.collection_id,
            "slots": config.slots,
            "entries": entries,
            "status": reel_state(
                disabled=reel.disabled,
                paused=config.paused,
                states=states,
                rating_unavailable=rating_unavailable,
            ),
            "completed": sum(state == "ready" for state in states),
            "expected": len(states),
            "paused": config.paused,
            "on_demand": reel.on_demand,
            "idle_seconds": self.idle_seconds,
            "idle_remaining_seconds": idle_remaining_seconds,
            "revision": config.revision,
            "demo_reel_enabled": not reel.disabled,
            "can_manage": admin,
            "rating_username": rating_owner.username if rating_owner else None,
            "message": "Rating account unavailable. Select an active account in Demo Reel settings."
            if rating_unavailable
            else "Demo Reel is off for this LoRA."
            if reel.disabled
            else None,
        }
        session.commit()
        return result

    def readable(
        self, session: Session, library_key: str, identity: str, generation_id: str
    ) -> Generation:
        lock_user_state(session)
        config = self.config(session)
        desired = {
            candidate.key: candidate.signature for candidate in self._matrix(session, config)
        }
        entry = session.scalar(
            select(DemoReelEntry)
            .join(DemoReel)
            .where(
                DemoReel.library_key == library_key,
                DemoReel.lora_identity == identity,
                DemoReelEntry.generation_id == generation_id,
                DemoReelEntry.state == "ready",
            )
        )
        generation = session.get(Generation, generation_id)
        if (
            entry is None
            or entry.signature != desired.get((entry.reel_id, entry.slot_id, entry.checkpoint_id))
            or generation is None
            or generation.pending_delete
            or generation.status != GenerationStatus.SUCCEEDED
        ):
            raise AppError("not_found", "Demo Reel image was not found.", status_code=404)
        return generation
