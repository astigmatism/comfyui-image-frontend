from __future__ import annotations

import asyncio
import copy
import logging
import math
import re
import time
from collections.abc import Awaitable, Callable, Coroutine, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from http import HTTPStatus
from typing import Any, Literal

import httpx
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, load_only, sessionmaker

from ..blocking import run_blocking as _run_blocking
from ..config import Settings
from ..domain.lora_stack import validate_lora_runtime
from ..domain.publication import sha256_json
from ..domain.results import (
    NativeFileOutput,
    NormalizedHistory,
    history_status_indicates_interruption,
    normalize_history,
)
from ..errors import AppError
from ..models import (
    ACTIVE_STATUSES,
    TERMINAL_STATUSES,
    Artifact,
    ArtifactState,
    ComfyUIInstanceHealth,
    Generation,
    GenerationEvent,
    GenerationStatus,
    GenerationUpload,
    PromptGenerationRun,
    SchedulerState,
    ServiceHealth,
    Upload,
    WorkflowProfile,
)
from .assets import AssetStore, StoredImage
from .comfyui import ComfyUIAdapter
from .comfyui_instances import ComfyUIInstances
from .event_broker import EventBroker
from .events import add_generation_event, event_payload, publish_event
from .generation_eta import (
    _MAX_SAMPLE_SECONDS,
    TIMING_FEATURE_VERSION,
    GenerationEtaEstimator,
    native_execution_timing,
)
from .generations import GenerationService
from .ollama import OllamaAdapter
from .user_state import lock_user_state
from .worker_pool import IMAGE_POOL_SCHEDULER_SCOPE, ImageWorkerPool, scheduler_state_key

logger = logging.getLogger(__name__)

DispatcherState = Literal[
    "not_started",
    "recovering",
    "running",
    "backing_off",
    "stopping",
    "stopped",
    "failed",
]
RecoveryNotification = tuple[str, dict[str, Any]]
RecoveryPlan = tuple[tuple[RecoveryNotification, ...], tuple[tuple[str, str, str], ...]]
_PROGRESS_WRITE_INTERVAL_SECONDS = 0.15
_RUNTIME_READY_TIMEOUT_SECONDS = 3.25
_RUNTIME_EVENT_BATCH_SIZE = 128


@dataclass
class _RuntimeEventChannel:
    queue: asyncio.Queue[dict[str, Any]]
    connected: asyncio.Event
    pump: asyncio.Task[None]


@dataclass
class _ProgressTracker:
    last_snapshot: dict[str, Any] | None = None
    pending_snapshot: dict[str, Any] | None = None
    last_persisted_monotonic: float = 0.0
    last_audited_snapshot: dict[str, Any] | None = None
    progress_state_nodes: set[str] = field(default_factory=set)


class QueueWorker:
    def __init__(
        self,
        *,
        settings: Settings,
        session_factory: sessionmaker[Session],
        comfyui: ComfyUIAdapter,
        comfyui_instances: ComfyUIInstances,
        image_pool: ImageWorkerPool | None = None,
        ollama: OllamaAdapter,
        assets: AssetStore,
        broker: EventBroker,
        generations: GenerationService,
        generation_eta: GenerationEtaEstimator,
    ) -> None:
        self.settings = settings
        self.session_factory = session_factory
        self.comfyui_instances = comfyui_instances
        self.image_pool = image_pool or ImageWorkerPool(comfyui_instances)
        # Compatibility alias for focused tests and internal callers that inspect the catalog
        # adapter. Production execution routing always resolves the generation's persisted pin.
        self.comfyui = comfyui
        self.ollama = ollama
        self.assets = assets
        self.broker = broker
        self.prompt_generation: Any = None
        self.generations = generations
        self.generation_eta = generation_eta
        self._execution_observations: dict[str, dict[str, Any]] = {}
        self._stop = asyncio.Event()
        self._main_task: asyncio.Task[None] | None = None
        self._dispatcher_task: asyncio.Task[None] | None = None
        self._health_task: asyncio.Task[None] | None = None
        self._router_task: asyncio.Task[None] | None = None
        self._maintenance_task: asyncio.Task[None] | None = None
        self._active: dict[str, asyncio.Task[None]] = {}
        self._active_instance_ids: dict[str, str] = {}
        # Rows being settled by the orphan paths, so the sweep and a dying task cannot both
        # reconcile the same generation, and rows the last sweep saw but chose to leave alone.
        self._reconciling: set[str] = set()
        self._orphan_candidates: set[str] = set()
        self._orphan_attempts: dict[str, float] = {}
        self._orphan_tasks: set[asyncio.Task[None]] = set()
        self._orphan_task: asyncio.Task[None] | None = None
        self._orphan_reconciliations = 0
        self._last_orphan_at: datetime | None = None
        self._last_orphan_reason: str | None = None
        self._progress_trackers: dict[str, _ProgressTracker] = {}
        self._dispatcher_started = asyncio.Event()
        self._dispatcher_state: DispatcherState = "not_started"
        self._dispatcher_done = False
        self._last_heartbeat_monotonic: float | None = None
        self._last_heartbeat_at: datetime | None = None
        self._last_failure_at: datetime | None = None
        self._last_exception_class: str | None = None
        self._consecutive_failures = 0
        self._restart_count = 0
        # Per-monitor liveness for the tasks nothing waits on (health monitor, router subscriber).
        self._monitor_state: dict[str, dict[str, Any]] = {}

    async def start(self) -> None:
        if self._main_task is not None:
            if not self._main_task.done():
                return
            raise RuntimeError("generation dispatcher supervisor is not running")
        self._stop.clear()
        self._dispatcher_started.clear()
        self._dispatcher_state = "recovering"
        self._dispatcher_done = False
        self._health_task = asyncio.create_task(
            self._supervise_monitor("external-health-monitor", self._health_loop),
            name="external-health-monitor",
        )
        self._orphan_task = asyncio.create_task(
            self._supervise_monitor(
                "orphan-reconciliation",
                self._orphan_reconciliation_loop,
            ),
            name="orphan-reconciliation",
        )
        if getattr(self.ollama, "watch_router", None) is not None:
            # One LLM Router subscription for the process lifetime: it reads the capabilities
            # document at startup and follows /v1/router/events (docs/llm-router-contract.md).
            self._router_task = asyncio.create_task(
                self._supervise_monitor("llm-router-subscriber", self._router_watch_loop),
                name="llm-router-subscriber",
            )
        self._main_task = asyncio.create_task(
            self._supervise_dispatcher(),
            name="generation-queue-supervisor",
        )
        self._main_task.add_done_callback(self._observe_supervisor_done)
        await asyncio.sleep(0)
        if self._main_task.done():
            await self.stop()
            raise RuntimeError("generation dispatcher supervisor stopped during startup")

    async def stop(self) -> None:
        self._stop.set()
        if self._main_task is not None or self._dispatcher_task is not None:
            self._dispatcher_state = "stopping"
        tasks = [
            task
            for task in (
                self._main_task,
                self._dispatcher_task,
                self._health_task,
                getattr(self, "_orphan_task", None),
                getattr(self, "_router_task", None),
                self._maintenance_task,
            )
            if task
        ]
        active_tasks = [*self._active.values(), *getattr(self, "_orphan_tasks", ())]
        for task in tasks:
            task.cancel()
        for task in active_tasks:
            task.cancel()
        await asyncio.gather(*tasks, *active_tasks, return_exceptions=True)
        self._active.clear()
        getattr(self, "_orphan_tasks", set()).clear()
        getattr(self, "_orphan_candidates", set()).clear()
        getattr(self, "_orphan_attempts", {}).clear()
        getattr(self, "_reconciling", set()).clear()
        getattr(self, "_active_instance_ids", {}).clear()
        getattr(self, "_execution_observations", {}).clear()
        self._main_task = None
        self._dispatcher_task = None
        self._health_task = None
        self._orphan_task = None
        self._router_task = None
        self._maintenance_task = None
        self._dispatcher_state = "stopped"
        logger.info("generation_dispatcher_stopped")

    async def _supervise_dispatcher(self) -> None:
        while not self._stop.is_set():
            self._dispatcher_state = "recovering"
            self._mark_dispatcher_heartbeat()
            try:
                await self._reconcile_startup()
                if getattr(self, "prompt_generation", None):
                    await self.prompt_generation.recover(self)
                self._consecutive_failures = 0
                break
            except asyncio.CancelledError:
                raise
            except BaseException as exc:
                self._record_dispatcher_failure(exc)
                backoff = self._dispatcher_backoff(self._consecutive_failures)
                self._dispatcher_state = "backing_off"
                logger.error(
                    "generation_startup_recovery_failed",
                    extra={
                        "consecutive_failures": self._consecutive_failures,
                        "backoff_seconds": backoff,
                        "exception_class": type(exc).__name__,
                    },
                    exc_info=(type(exc), exc, exc.__traceback__),
                )
                if await self._wait_for_stop_or_backoff(backoff):
                    return
        if self._stop.is_set():
            return
        self._maintenance_task = asyncio.create_task(
            self._run_startup_maintenance(), name="generation-history-maintenance"
        )
        while not self._stop.is_set():
            task = asyncio.create_task(
                self._run_dispatcher(),
                name="generation-queue-worker",
            )
            self._dispatcher_task = task
            self._dispatcher_done = False
            self._dispatcher_state = "running"
            self._mark_dispatcher_heartbeat()
            self._dispatcher_started.set()
            logger.info(
                "generation_dispatcher_started",
                extra={"restart_count": self._restart_count},
            )
            unexpected: BaseException | None = None
            try:
                await task
                if not self._stop.is_set():
                    unexpected = RuntimeError("dispatcher task returned unexpectedly")
            except asyncio.CancelledError as exc:
                supervisor = asyncio.current_task()
                if self._stop.is_set() or (supervisor is not None and supervisor.cancelling()):
                    raise
                unexpected = exc
            except BaseException as exc:
                unexpected = exc
            finally:
                self._dispatcher_done = task.done()
                if self._dispatcher_task is task:
                    self._dispatcher_task = None

            if unexpected is None:
                break
            self._record_dispatcher_failure(unexpected)
            backoff = self._dispatcher_backoff(self._consecutive_failures)
            self._dispatcher_state = "backing_off"
            logger.error(
                "generation_dispatcher_unexpected_completion",
                extra={
                    "consecutive_failures": self._consecutive_failures,
                    "backoff_seconds": backoff,
                    "exception_class": self._last_exception_class,
                    "restart_count": self._restart_count,
                },
                exc_info=(type(unexpected), unexpected, unexpected.__traceback__),
            )
            if await self._wait_for_stop_or_backoff(backoff):
                break
            self._restart_count += 1

    async def _run_dispatcher(self) -> None:
        while not self._stop.is_set():
            try:
                await self._dispatch_iteration()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self._record_dispatcher_failure(exc)
                backoff = self._dispatcher_backoff(self._consecutive_failures)
                self._dispatcher_state = "backing_off"
                logger.exception(
                    "generation_dispatcher_iteration_failed",
                    extra={
                        "consecutive_failures": self._consecutive_failures,
                        "backoff_seconds": backoff,
                        "exception_class": self._last_exception_class,
                        "restart_count": self._restart_count,
                    },
                )
                logger.info(
                    "generation_dispatcher_backoff_started",
                    extra={
                        "consecutive_failures": self._consecutive_failures,
                        "backoff_seconds": backoff,
                    },
                )
                if await self._wait_for_stop_or_backoff(backoff):
                    return
                continue
            if self._consecutive_failures:
                logger.info(
                    "generation_dispatcher_recovered",
                    extra={
                        "consecutive_failures": self._consecutive_failures,
                        "restart_count": self._restart_count,
                    },
                )
            self._consecutive_failures = 0
            self._dispatcher_state = "running"
            self._mark_dispatcher_heartbeat()
            if await self._wait_for_stop_or_backoff(self.settings.dispatch_poll_seconds):
                return

    def _active_count(self, instance_id: str) -> int:
        return sum(
            active_instance_id == instance_id
            for active_instance_id in self._active_instance_ids.values()
        )

    def _dispatch_order(self) -> list[str]:
        """Offer free capacity to the least-loaded image worker first.

        Pool members are tried before the remaining configured instances, whose
        claims can only rescue a job that is still pinned to them.
        """

        pool = list(self.image_pool.member_ids)
        ranked = sorted(pool, key=lambda member: (self._active_count(member), pool.index(member)))
        others = [config.id for config in self.comfyui_instances.configs if config.id not in pool]
        return ranked + others

    async def _dispatch_iteration(self) -> None:
        self._reap_active_tasks()
        for instance_id in self._dispatch_order():
            config = self.comfyui_instances.config(instance_id)
            if config is None:
                continue
            available_slots = int(config.concurrency or 1) - self._active_count(instance_id)
            if available_slots <= 0 or not await _run_blocking(
                self._comfyui_available, instance_id
            ):
                continue
            for _ in range(available_slots):
                claiming = asyncio.create_task(_run_blocking(self._claim_next, instance_id))
                try:
                    claim = await asyncio.shield(claiming)
                except asyncio.CancelledError:
                    claim = await claiming
                    if claim:
                        await self._requeue_unstarted_claim(claim[0])
                    raise
                if claim is None:
                    break
                generation_id, event = claim
                execution = (
                    self.prompt_generation.execute(generation_id[5:])
                    if generation_id.startswith("text:")
                    else self._execute(generation_id)
                )
                try:
                    self._start_generation_task(
                        generation_id,
                        execution,
                        name=f"generation-{generation_id}",
                        instance_id=instance_id,
                    )
                except BaseException:
                    await self._requeue_unstarted_claim(generation_id)
                    raise
                if event is not None:
                    await self._publish_event_best_effort(event, generation_id=generation_id)

    def _start_generation_task(
        self,
        generation_id: str,
        coroutine: Coroutine[Any, Any, None],
        *,
        name: str,
        instance_id: str | None = None,
    ) -> None:
        existing = self._active.get(generation_id)
        if existing is not None:
            if not existing.done():
                # Startup reconciliation is retryable. A later attempt may rediscover a prompt
                # whose monitor was already started by an earlier partial attempt; retain the
                # live monitor and close the duplicate coroutine rather than losing its handle.
                coroutine.close()
                return
            self._generation_task_done(generation_id, existing)
        try:
            task = asyncio.create_task(coroutine, name=name)
        except BaseException:
            coroutine.close()
            raise
        self._active[generation_id] = task
        if instance_id is not None:
            self._active_instance_ids[generation_id] = instance_id

        def task_done(completed: asyncio.Task[None]) -> None:
            self._generation_task_done(generation_id, completed)

        task.add_done_callback(task_done)

    def _generation_task_done(
        self,
        generation_id: str,
        task: asyncio.Task[None],
    ) -> None:
        if self._active.get(generation_id) is not task:
            return
        self._active.pop(generation_id, None)
        getattr(self, "_active_instance_ids", {}).pop(generation_id, None)
        try:
            task.result()
        except asyncio.CancelledError:
            pass
        except Exception as error:
            logger.exception(
                "generation_task_failed",
                extra={"generation_id": generation_id, "exception_class": type(error).__name__},
            )
            # The row is still in flight and this process no longer has anything watching it.
            # Logging that and moving on left the durable state pointing at a coroutine that no
            # longer existed: the generation never completed, and the coordinator's idle gate
            # went on believing it was running.
            self._schedule_orphan_reconciliation(generation_id, reason="task_failed")

    def _schedule_orphan_reconciliation(self, generation_id: str, *, reason: str) -> None:
        """Settle a durable in-flight row that no coroutine of this process owns any more.

        Shutdown is the one case that opts out: stopping cancels every monitor, so the rows
        still in flight are legitimately unfinished and startup reconciliation is the path
        that knows how to ask ComfyUI what happened to them.
        """

        if self._stop.is_set() or generation_id in self._reconciling:
            return
        self._reconciling.add(generation_id)
        self._orphan_reconciliations += 1
        self._last_orphan_at = datetime.now(UTC)
        self._last_orphan_reason = reason
        logger.warning(
            "generation_orphan_reconciliation",
            extra={"generation_id": generation_id, "reason": reason},
        )
        attempt = self._orphan_attempts.get(generation_id)
        self._orphan_attempts[generation_id] = time.monotonic()
        # The first sighting is acted on at once. Repeated sightings of the same row wait out one
        # interval, so a monitor that dies again the moment it is restarted cannot turn into a
        # loop that hammers the runtime and the log.
        delay = (
            0.0
            if attempt is None
            else max(
                0.0,
                self.settings.orphan_reconciliation_interval_seconds - (time.monotonic() - attempt),
            )
        )
        task = asyncio.create_task(
            self._reconcile_orphan(generation_id, reason=reason, delay=delay),
            name=f"generation-orphan-{generation_id}",
        )
        self._orphan_tasks.add(task)
        task.add_done_callback(self._orphan_tasks.discard)

    async def _reconcile_orphan(self, generation_id: str, *, reason: str, delay: float) -> None:
        try:
            if delay:
                await asyncio.sleep(delay)
            await self._reconcile_orphan_row(generation_id)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception(
                "generation_orphan_reconciliation_failed",
                extra={"generation_id": generation_id, "reason": reason},
            )
        finally:
            self._reconciling.discard(generation_id)

    async def _orphan_reconciliation_loop(self) -> None:
        """Settle in-flight rows at runtime, not only at process start.

        Startup reconciliation knows how to ask ComfyUI what happened to a prompt this process
        never watched finish, but it ran once, before the first request. A row orphaned hours
        later — a monitor that died of a failed write, a Cancel that assumed a live monitor —
        stayed in flight until the next restart, holding a queue slot and, for auto generation,
        the whole loop.
        """

        while not self._stop.is_set():
            # One interval of grace before the first look. Startup reconciliation has just
            # settled every in-flight row this process inherited, and anything claimed since is
            # the dispatcher's own work; sweeping immediately would only compete with startup
            # for the database.
            if await self._wait_for_stop_or_backoff(
                self.settings.orphan_reconciliation_interval_seconds
            ):
                return
            try:
                await self._orphan_sweep_pass()
            except asyncio.CancelledError:
                raise
            except Exception:
                # One failed pass is a locked database or an unwell runtime, not a reason to
                # stop looking: the next tick tries again, the way the dispatcher does.
                logger.exception("generation_orphan_sweep_failed")

    async def _orphan_sweep_pass(self) -> None:
        for generation_id in await _run_blocking(self._prepare_orphan_sweep):
            if generation_id in self._active or generation_id in self._reconciling:
                continue
            if generation_id not in self._orphan_candidates:
                # Confirmed on two consecutive passes. A row being claimed right now is briefly
                # in flight with no task of its own, and one interval is far longer than a claim
                # takes, so a single sighting is not yet evidence of an orphan.
                self._orphan_candidates.add(generation_id)
                continue
            self._orphan_candidates.discard(generation_id)
            self._schedule_orphan_reconciliation(generation_id, reason="no_monitor")

    def _prepare_orphan_sweep(self) -> list[str]:
        """Rows still in flight that this process cannot be making progress on.

        A queued row is never a candidate: it is the dispatcher's work, and it waits with no
        coroutine by design. Everything else in flight either has a live monitor, which keeps
        it out of here, or is settled from ComfyUI's answer about it.
        """

        with self.session_factory() as session:
            rows = session.scalars(
                select(Generation.id).where(
                    Generation.status.in_(
                        [
                            GenerationStatus.DISPATCHING,
                            GenerationStatus.RUNNING,
                            GenerationStatus.CANCEL_REQUESTED,
                        ]
                    )
                )
            ).all()
        return [str(row_id) for row_id in rows]

    async def _reconcile_orphan_row(self, generation_id: str) -> None:
        """Settle one in-flight row this process owns no more, however it got that way."""

        row = await _run_blocking(self._read_orphan_row, generation_id)
        if row is None:
            # Terminal, or deleted: nothing left to remember about this row.
            self._orphan_attempts.pop(generation_id, None)
            return
        status, prompt_id, instance_id = row
        instance_id = instance_id or str(self.image_pool.primary_id)
        if status == GenerationStatus.CANCEL_REQUESTED and await self._cancel_is_final(
            generation_id, prompt_id, instance_id
        ):
            return
        if prompt_id:
            await self._reconcile_prompt_orphan(generation_id, instance_id, str(prompt_id))
            return
        if status == GenerationStatus.CANCEL_REQUESTED:
            # The user asked for this to stop and the monitor that would have honoured the
            # request is gone, so honour it here against the row as it stands.
            await self._finish_without_execution(generation_id, cancelled=True)
            return
        event = await _run_blocking(self._requeue_unsubmitted_row, generation_id)
        if event is not None:
            await self._publish_event_best_effort(event, generation_id=generation_id)

    async def _cancel_is_final(
        self, generation_id: str, prompt_id: str | None, instance_id: str
    ) -> bool:
        """Finish a pending Cancel the runtime says is already over, and report whether it did.

        A Cancel is normally carried out by the monitor watching the prompt. With no monitor,
        the request has nowhere to go, and reconciling the row from ComfyUI's history alone
        would record the account's own Cancel as an unexplained interruption. So when the
        runtime answers that this prompt is neither queued nor producing history, the Cancel is
        honoured as the outcome it was. When the runtime cannot be reached this returns False:
        finishing a row the runtime may still be working on would destroy real state.
        """

        if not prompt_id:
            return False
        try:
            adapter = self._adapter_for_instance(instance_id)
            queued = prompt_id in _collect_prompt_ids(await adapter.queue())
            history = await adapter.history(prompt_id)
        except (AppError, httpx.HTTPError, OSError):
            return False
        if queued or history is None or _history_terminal(history):
            return False
        await self._finalize(generation_id, history=history, outcome="cancelled", comfyui=adapter)
        return True

    def _read_orphan_row(
        self, generation_id: str
    ) -> tuple[GenerationStatus, str | None, str | None] | None:
        with self.session_factory() as session:
            generation = session.get(Generation, generation_id)
            if generation is None or generation.status not in ACTIVE_STATUSES:
                return None
            return generation.status, generation.comfyui_prompt_id, generation.comfyui_instance_id

    def _requeue_unsubmitted_row(self, generation_id: str) -> GenerationEvent | None:
        """Return a claimed row that never reached ComfyUI to the pool that can run it again."""

        with self.session_factory() as session:
            generation = session.get(Generation, generation_id)
            if (
                generation is None
                or generation.status not in ACTIVE_STATUSES
                or generation.comfyui_prompt_id
            ):
                return None
            generation.status = GenerationStatus.QUEUED
            generation.submitted_graph_json = None
            generation.submitted_graph_sha256 = None
            generation.progress_json = None
            generation.comfyui_instance_id = None
            generation.comfyui_instance_label = None
            event = add_generation_event(
                session,
                generation,
                "generation.requeued",
                {"reason": "Recovered before ComfyUI submission."},
            )
            session.commit()
            return event

    def _reap_active_tasks(self) -> None:
        for generation_id, task in list(self._active.items()):
            if task.done():
                self._generation_task_done(generation_id, task)

    def _adapter_for_instance(self, instance_id: str) -> ComfyUIAdapter:
        if not hasattr(self, "comfyui_instances"):
            # A handful of narrow unit tests construct QueueWorker without __init__ and replace
            # the historical alias directly. Production workers always own ComfyUIInstances.
            return self.comfyui
        return self.comfyui_instances.get(instance_id)

    async def _requeue_unstarted_claim(self, generation_id: str) -> None:
        if generation_id.startswith("text:"):
            await _run_blocking(
                self.prompt_generation._text_state, generation_id[5:], status="queued"
            )
            return
        event = None

        def requeue_unstarted_claim_transaction(event: Any = event) -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if (
                    generation is not None
                    and generation.status == GenerationStatus.DISPATCHING
                    and not generation.comfyui_prompt_id
                ):
                    generation.status = GenerationStatus.QUEUED
                    generation.progress_json = None
                    _release_worker(generation)
                    event = add_generation_event(
                        session,
                        generation,
                        "generation.requeued",
                        {"reason": "Dispatch task could not be scheduled."},
                    )
                    session.commit()
            return (event,)

        _values = await _run_blocking(requeue_unstarted_claim_transaction)
        (event,) = _values
        if event is not None:
            await self._publish_event_best_effort(event, generation_id=generation_id)

    def _record_dispatcher_failure(self, exc: BaseException) -> None:
        self._consecutive_failures += 1
        self._last_failure_at = datetime.now(UTC)
        self._last_exception_class = type(exc).__name__
        self._dispatcher_state = "failed"

    def _dispatcher_backoff(self, consecutive_failures: int) -> float:
        base = float(max(self.settings.dispatch_poll_seconds, 0.1))
        exponent = max(0, min(consecutive_failures - 1, 8))
        return float(min(base * (2**exponent), 5.0))

    async def _wait_for_stop_or_backoff(self, delay: float) -> bool:
        try:
            await asyncio.wait_for(self._stop.wait(), timeout=delay)
        except TimeoutError:
            return False
        return True

    def _mark_dispatcher_heartbeat(self) -> None:
        self._last_heartbeat_monotonic = time.monotonic()
        self._last_heartbeat_at = datetime.now(UTC)

    def _monitor_record(self, name: str) -> dict[str, Any]:
        """The liveness record of one process-lifetime monitor, created on first use."""

        state: dict[str, dict[str, Any]] | None = getattr(self, "_monitor_state", None)
        if state is None:
            state = {}
            self._monitor_state = state
        return state.setdefault(
            name,
            {
                "last_activity_at": None,
                "consecutive_failures": 0,
                "last_failure_at": None,
                "last_exception_class": None,
                "restart_count": 0,
            },
        )

    def _mark_monitor_activity(self, name: str) -> None:
        """Note that a monitor did its work; for the health monitor that is one finished pass."""

        state = self._monitor_record(name)
        state["last_activity_at"] = datetime.now(UTC).isoformat()
        state["consecutive_failures"] = 0

    def _record_monitor_failure(self, name: str, exc: BaseException) -> None:
        state = self._monitor_record(name)
        state["consecutive_failures"] = int(state["consecutive_failures"]) + 1
        state["last_failure_at"] = datetime.now(UTC).isoformat()
        state["last_exception_class"] = type(exc).__name__

    def _monitor_backoff(self, consecutive_failures: int) -> float:
        interval = float(max(getattr(self.settings, "external_health_interval_seconds", 10.0), 1.0))
        exponent = max(0, min(consecutive_failures - 1, 4))
        return float(min(interval * (2**exponent), 60.0))

    async def _supervise_monitor(self, name: str, monitor: Callable[[], Awaitable[None]]) -> None:
        """Run a monitor for the process lifetime, starting it again when it ends unexpectedly.

        The external health monitor and the LLM Router subscriber are background tasks nothing waits
        on, so when one ends nothing else notices: the health monitor leaving stops every cached
        service-health row from being refreshed, which the Prompt Assistant reads as permanently
        stale availability, and a stopped subscriber leaves the router document unrefreshed. An
        unexpected end is therefore an event to log and back off from, in the shape the generation
        dispatcher's supervisor uses.
        """

        while not self._stop.is_set():
            unexpected: BaseException | None = None
            try:
                await monitor()
                if not self._stop.is_set():
                    unexpected = RuntimeError(f"{name} returned unexpectedly")
            except asyncio.CancelledError as exc:
                supervisor = asyncio.current_task()
                if self._stop.is_set() or (supervisor is not None and supervisor.cancelling()):
                    raise
                unexpected = exc
            except BaseException as exc:
                unexpected = exc
            if unexpected is None:
                return
            self._record_monitor_failure(name, unexpected)
            state = self._monitor_record(name)
            backoff = self._monitor_backoff(int(state["consecutive_failures"]))
            state["restart_count"] = int(state["restart_count"]) + 1
            logger.error(
                "service_monitor_restarting",
                extra={
                    "monitor": name,
                    "consecutive_failures": state["consecutive_failures"],
                    "backoff_seconds": backoff,
                    "exception_class": type(unexpected).__name__,
                    "restart_count": state["restart_count"],
                },
                exc_info=(type(unexpected), unexpected, unexpected.__traceback__),
            )
            if await self._wait_for_stop_or_backoff(backoff):
                return

    def _monitor_snapshot(self, name: str, task: asyncio.Task[None] | None) -> dict[str, Any]:
        """What a monitor last did and whether it is still there, for the health endpoint."""

        state = self._monitor_record(name)
        return {
            "started": task is not None,
            "running": bool(task is not None and not task.done()),
            "last_activity_at": state["last_activity_at"],
            "consecutive_failures": int(state["consecutive_failures"]),
            "last_failure_at": state["last_failure_at"],
            "last_exception_class": state["last_exception_class"],
            "restart_count": int(state["restart_count"]),
        }

    def health_snapshot(self) -> dict[str, Any]:
        enabled = self.settings.enable_background_worker
        supervisor_running = bool(self._main_task and not self._main_task.done())
        dispatcher_running = bool(
            supervisor_running and self._dispatcher_task and not self._dispatcher_task.done()
        )
        heartbeat_age = (
            time.monotonic() - self._last_heartbeat_monotonic
            if self._last_heartbeat_monotonic is not None
            else None
        )
        heartbeat_fresh = bool(
            dispatcher_running
            and heartbeat_age is not None
            and heartbeat_age <= self.settings.dispatcher_heartbeat_stale_seconds
        )
        ready = not enabled or (
            supervisor_running
            and (
                self._dispatcher_state == "recovering"
                or (dispatcher_running and heartbeat_fresh and self._dispatcher_state == "running")
            )
        )
        return {
            "enabled": enabled,
            "ready": ready,
            "dispatcher_running": dispatcher_running,
            "dispatcher_done": self._dispatcher_done,
            "heartbeat_fresh": heartbeat_fresh,
            "state": self._dispatcher_state,
            "last_heartbeat_at": (
                self._last_heartbeat_at.isoformat() if self._last_heartbeat_at else None
            ),
            "last_failure_at": (
                self._last_failure_at.isoformat() if self._last_failure_at else None
            ),
            "consecutive_failures": self._consecutive_failures,
            "last_exception_class": self._last_exception_class,
            "restart_count": self._restart_count,
            "health_monitor": self._monitor_snapshot(
                "external-health-monitor", getattr(self, "_health_task", None)
            ),
            "router_subscriber": self._monitor_snapshot(
                "llm-router-subscriber", getattr(self, "_router_task", None)
            ),
            "orphan_reconciliation": self._monitor_snapshot(
                "orphan-reconciliation", getattr(self, "_orphan_task", None)
            ),
            # Times this process stepped in to settle a row it no longer owned, and why it
            # noticed. A number that only ever goes up is the difference between a runtime that
            # heals itself and one quietly accumulating rows nobody is watching.
            "orphan_reconciliations": self._orphan_reconciliations,
            "last_orphan_at": self._last_orphan_at.isoformat() if self._last_orphan_at else None,
            "last_orphan_reason": self._last_orphan_reason,
        }

    def _observe_supervisor_done(self, task: asyncio.Task[None]) -> None:
        if self._stop.is_set():
            with suppress(asyncio.CancelledError, Exception):
                task.result()
            return
        try:
            task.result()
        except asyncio.CancelledError as exc:
            self._record_dispatcher_failure(exc)
            logger.error(
                "generation_dispatcher_supervisor_cancelled",
                extra={"exception_class": type(exc).__name__},
            )
        except BaseException as exc:
            self._record_dispatcher_failure(exc)
            logger.error(
                "generation_dispatcher_supervisor_failed",
                extra={"exception_class": type(exc).__name__},
                exc_info=(type(exc), exc, exc.__traceback__),
            )
        else:
            unexpected_exit = RuntimeError("dispatcher supervisor returned unexpectedly")
            self._record_dispatcher_failure(unexpected_exit)
            logger.error(
                "generation_dispatcher_supervisor_completed",
                extra={"exception_class": type(unexpected_exit).__name__},
            )

    async def _publish_event_best_effort(
        self,
        event: Any,
        *,
        generation_id: str | None = None,
    ) -> None:
        try:
            await publish_event(self.broker, event)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.exception(
                "generation_event_notification_failed",
                extra={
                    "generation_id": generation_id or getattr(event, "generation_id", None),
                    "event_type": getattr(event, "event_type", None),
                    "exception_class": type(exc).__name__,
                },
            )

    async def _publish_broker_best_effort(
        self,
        owner_id: str,
        payload: dict[str, Any],
        *,
        generation_id: str,
    ) -> None:
        try:
            await self.broker.publish(owner_id, payload)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.exception(
                "generation_event_notification_failed",
                extra={
                    "generation_id": generation_id,
                    "event_type": payload.get("type"),
                    "exception_class": type(exc).__name__,
                },
            )

    def _comfyui_available(self, instance_id: str | None = None) -> bool:
        target_id = instance_id or self.comfyui_instances.default_id
        with self.session_factory() as session:
            health = session.get(ComfyUIInstanceHealth, target_id)
            if health is not None:
                return bool(health.available)
            # Legacy/default fallback keeps startup discovery and old databases serviceable
            # until the first per-instance health probe is durably recorded.
            if target_id == self.comfyui_instances.default_id:
                legacy_health = session.get(ServiceHealth, "comfyui")
                return bool(legacy_health and legacy_health.available)
            return False

    def _claim_next(self, instance_id: str | None = None) -> tuple[str, Any] | None:
        target_id = instance_id or self.comfyui_instances.default_id
        pooled = self.image_pool.is_member(target_id)
        # A pool member may take any unassigned image whose exact accepted
        # revision it carries; every target may still rescue a job pinned to it.
        claimable = (
            self.image_pool.claimable_clause(target_id)
            if pooled
            else Generation.comfyui_instance_id == target_id
        )
        with self.session_factory() as session:
            lock_user_state(session)
            from .demo_reel_activity import SYSTEM_OWNER_ID, record_activity

            background_active = session.scalar(
                select(Generation.id)
                .where(
                    Generation.owner_id == SYSTEM_OWNER_ID,
                    Generation.status.in_(ACTIVE_STATUSES),
                )
                .limit(1)
            )
            if background_active and session.scalar(
                select(Generation.id)
                .where(
                    Generation.owner_id != SYSTEM_OWNER_ID,
                    Generation.status.in_(ACTIVE_STATUSES),
                )
                .limit(1)
            ):
                record_activity(session)
            rows = session.execute(
                select(Generation.owner_id, func.min(Generation.queue_seq).label("first_seq"))
                .where(
                    Generation.status == GenerationStatus.QUEUED,
                    claimable,
                )
                .group_by(Generation.owner_id)
                .order_by("first_seq", Generation.owner_id)
            ).all()
            text_rows = session.execute(
                select(
                    PromptGenerationRun.owner_id,
                    func.min(PromptGenerationRun.queue_seq).label("first_seq"),
                )
                .where(
                    PromptGenerationRun.status == "queued",
                    PromptGenerationRun.instance_id == target_id,
                )
                .group_by(PromptGenerationRun.owner_id)
            ).all()
            first_by_owner = {str(row.owner_id): row.first_seq for row in rows}
            for row in text_rows:
                first_by_owner[str(row.owner_id)] = min(
                    first_by_owner.get(str(row.owner_id), row.first_seq), row.first_seq
                )
            if not first_by_owner:
                return None
            owner_ids = sorted(first_by_owner, key=lambda owner: (first_by_owner[owner], owner))
            # One fairness cursor spans the pool, so oldest-per-user FIFO and
            # per-user round robin hold across workers instead of per worker.
            scheduler_key = scheduler_state_key(IMAGE_POOL_SCHEDULER_SCOPE if pooled else target_id)
            state = session.get(SchedulerState, scheduler_key)
            if state is None:
                state = SchedulerState(key=scheduler_key)
                session.add(state)
                session.flush()
            if state.last_user_id in owner_ids:
                start = (owner_ids.index(state.last_user_id) + 1) % len(owner_ids)
                owner_id = owner_ids[start]
            else:
                owner_id = owner_ids[0]
            generation = session.scalar(
                select(Generation)
                .where(
                    Generation.owner_id == owner_id,
                    Generation.status == GenerationStatus.QUEUED,
                    claimable,
                )
                .order_by(Generation.auto_cycle_id.is_not(None), Generation.queue_seq)
                .limit(1)
            )
            text_run = session.scalar(
                select(PromptGenerationRun)
                .where(
                    PromptGenerationRun.owner_id == owner_id,
                    PromptGenerationRun.status == "queued",
                    PromptGenerationRun.instance_id == target_id,
                )
                .order_by(PromptGenerationRun.automatic, PromptGenerationRun.queue_seq)
                .limit(1)
            )
            if text_run and (
                generation is None
                or (text_run.automatic, text_run.queue_seq)
                < (generation.auto_cycle_id is not None, generation.queue_seq)
            ):
                text_run.status = "dispatching"
                state.last_user_id = owner_id
                session.commit()
                return "text:" + text_run.id, None
            if generation is None:
                return None
            generation.status = GenerationStatus.DISPATCHING
            generation.execution_timing_json = None
            generation.progress_json = None
            # The winning worker is recorded durably in this same transaction,
            # before anything is sent to ComfyUI.
            config = self.comfyui_instances.config(target_id)
            generation.comfyui_instance_id = target_id
            generation.comfyui_instance_label = (
                config.label if config is not None else generation.comfyui_instance_label
            ) or target_id
            state.last_user_id = owner_id
            event = add_generation_event(
                session,
                generation,
                "generation.dispatching",
                {
                    "status": GenerationStatus.DISPATCHING.value,
                    "comfyui_instance_id": generation.comfyui_instance_id,
                    "comfyui_instance_label": generation.comfyui_instance_label,
                },
            )
            session.commit()
            return generation.id, event

    async def _execute(self, generation_id: str) -> None:
        def load_execution() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if generation is None:
                    return None
                profile = session.get(WorkflowProfile, generation.workflow_profile_id)
                return (
                    generation.status == GenerationStatus.CANCEL_REQUESTED,
                    generation.comfyui_instance_id,
                    copy.deepcopy(generation.compiled_graph_json),
                    bool(
                        generation.resolved_contract_json.get("runtime", {}).get(
                            "attach_workflow_as_extra_pnginfo", False
                        )
                    ),
                    copy.deepcopy(profile.source_ui_json) if profile else None,
                    generation.comfyui_client_id,
                )

        metadata = await _run_blocking(load_execution)
        if metadata is None:
            return
        cancelled, instance_id, graph, attach_workflow, editable_workflow, client_id = metadata
        if cancelled:
            await self._finish_without_execution(generation_id, cancelled=True)
            return
        try:
            comfyui = self._adapter_for_instance(instance_id)
        except AppError as exc:
            await self._fail_before_start(generation_id, exc)
            return
        try:
            materialized = await self._materialize_uploads(generation_id, graph, comfyui=comfyui)

            def save_graph() -> str:
                with self.session_factory() as session:
                    generation = session.get(Generation, generation_id)
                    if generation is None:
                        return "missing"
                    if generation.status == GenerationStatus.CANCEL_REQUESTED:
                        return "cancelled"
                    generation.submitted_graph_json = materialized
                    generation.submitted_graph_sha256 = sha256_json(materialized)
                    session.commit()
                    return "ready"

            graph_state = await _run_blocking(save_graph)
            if graph_state == "missing":
                return
            if graph_state == "cancelled":
                await self._finish_without_execution(generation_id, cancelled=True)
                return
            extra_data = None
            if attach_workflow:
                if editable_workflow is None:
                    raise RuntimeError(
                        "accepted source revision is missing editable workflow metadata"
                    )
                extra_data = {"extra_pnginfo": {"workflow": editable_workflow}}
        except (httpx.TransportError, OSError):
            # No prompt submission has started yet, so retrying after connectivity returns is
            # unambiguous and cannot duplicate native work.
            await self._requeue_after_outage(generation_id)
            return
        except Exception as exc:
            await self._fail_before_start(generation_id, exc)
            return

        runtime_channel = self._start_runtime_event_channel(
            generation_id,
            client_id,
            comfyui=comfyui,
        )
        try:
            await self._wait_for_runtime_ready(runtime_channel)
        except asyncio.CancelledError:
            await self._close_runtime_event_channel(runtime_channel)
            raise
        try:
            submission_task = asyncio.create_task(
                self._submit_and_mark_running(
                    generation_id,
                    materialized,
                    client_id,
                    comfyui=comfyui,
                    extra_data=extra_data,
                ),
                name=f"generation-submit-{generation_id}",
            )
            try:
                prompt_id, event = await asyncio.shield(submission_task)
            except asyncio.CancelledError:
                # A remote submission and its durable prompt-ID commit are one critical
                # section. Let that bounded operation settle before shutdown continues so a
                # restart never requeues a prompt that ComfyUI may already have accepted.
                try:
                    await submission_task
                except httpx.ConnectError:
                    await self._requeue_after_outage(generation_id)
                except (httpx.TransportError, OSError) as exc:
                    await self._fail_ambiguous_submission(generation_id, exc)
                except Exception as exc:
                    await self._fail_before_start(generation_id, exc)
                await self._close_runtime_event_channel(runtime_channel)
                raise
        except httpx.ConnectError:
            await self._close_runtime_event_channel(runtime_channel)
            await self._requeue_after_outage(generation_id)
            return
        except (httpx.TransportError, OSError) as exc:
            # A response/read/write failure can occur after ComfyUI accepted the prompt. Since
            # the native API has no idempotency key, never requeue this ambiguous submission.
            await self._close_runtime_event_channel(runtime_channel)
            await self._fail_ambiguous_submission(generation_id, exc)
            return
        except Exception as exc:
            await self._close_runtime_event_channel(runtime_channel)
            await self._fail_before_start(generation_id, exc)
            return

        try:
            if event is not None:
                await self._publish_event_best_effort(event, generation_id=generation_id)
            await self._monitor(
                generation_id,
                prompt_id,
                comfyui=comfyui,
                runtime_channel=runtime_channel,
            )
        finally:
            await self._close_runtime_event_channel(runtime_channel)

    async def _submit_and_mark_running(
        self,
        generation_id: str,
        materialized: dict[str, Any],
        client_id: str,
        *,
        comfyui: ComfyUIAdapter | None = None,
        extra_data: dict[str, Any] | None,
    ) -> tuple[str, Any | None]:
        adapter = comfyui or self.comfyui
        validate_lora_runtime(materialized, adapter.cached_object_info())
        prompt_id = await adapter.submit_prompt(
            materialized,
            client_id,
            extra_data=extra_data,
        )
        cancel_prompt = False
        event = None

        def submit_and_mark_running_transaction(
            cancel_prompt: Any = cancel_prompt, event: Any = event
        ) -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if generation is None:
                    raise RuntimeError("generation disappeared after ComfyUI submission")
                generation.comfyui_prompt_id = prompt_id
                generation.dispatched_at = datetime.now(UTC)
                if generation.status == GenerationStatus.CANCEL_REQUESTED:
                    cancel_prompt = True
                else:
                    generation.status = GenerationStatus.RUNNING
                    generation.started_at = datetime.now(UTC)
                    generation.execution_timing_json = None
                    progress = _progress_snapshot(
                        kind="indeterminate",
                        label="Starting workflow",
                        identities={},
                    )
                    generation.progress_json = progress
                    event = add_generation_event(
                        session,
                        generation,
                        "generation.running",
                        {"status": GenerationStatus.RUNNING.value},
                    )
                session.commit()
            return (
                cancel_prompt,
                event,
            )

        _values = await _run_blocking(submit_and_mark_running_transaction)
        cancel_prompt, event = _values
        if not cancel_prompt:
            await self._persist_progress_snapshot(generation_id, audit=False)
        if cancel_prompt:
            with suppress(Exception):
                await adapter.cancel(prompt_id, running=True)
        return prompt_id, event

    async def _fail_ambiguous_submission(self, generation_id: str, exc: Exception) -> None:
        await self._fail_before_start(
            generation_id,
            AppError(
                "comfyui_submission_uncertain",
                "ComfyUI did not confirm whether the workflow request was accepted.",
                status_code=503,
                details={"transport": type(exc).__name__},
            ),
        )

    async def _materialize_uploads(
        self,
        generation_id: str,
        graph: dict[str, Any],
        *,
        comfyui: ComfyUIAdapter | None = None,
    ) -> dict[str, Any]:
        adapter = comfyui or self.comfyui

        def materialize_uploads_transaction() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if generation is None:
                    raise RuntimeError("generation disappeared")
                links = {
                    link.upload_id: session.get(Upload, link.upload_id)
                    for link in session.scalars(
                        select(GenerationUpload).where(
                            GenerationUpload.generation_id == generation_id
                        )
                    )
                }
            return (links,)

        _values = await _run_blocking(materialize_uploads_transaction)
        (links,) = _values
        cache: dict[str, str] = {}

        async def replace(value: Any) -> Any:
            if isinstance(value, dict) and isinstance(value.get("__app_upload_id__"), str):
                upload_id = value["__app_upload_id__"]
                upload = links.get(upload_id)
                if upload is None:
                    raise RuntimeError("referenced upload is unavailable")
                if upload_id not in cache:
                    content = await asyncio.to_thread(self.assets.read, upload.storage_path)
                    extension = {
                        "image/png": ".png",
                        "image/jpeg": ".jpg",
                        "image/webp": ".webp",
                    }.get(upload.mime_type, ".png")
                    cache[upload_id] = await adapter.upload_image(
                        content,
                        f"{upload.id}{extension}",
                        kind=upload.kind.value,
                        mime_type=upload.mime_type,
                        subfolder=f"comfyui-image-frontend/{generation_id}",
                    )
                return cache[upload_id]
            if isinstance(value, dict):
                return {key: await replace(item) for key, item in value.items()}
            if isinstance(value, list):
                return [await replace(item) for item in value]
            return value

        materialized = await replace(graph)
        if not isinstance(materialized, dict):
            raise RuntimeError("compiled graph materialization returned an invalid value")
        return materialized

    def _start_runtime_event_channel(
        self,
        generation_id: str,
        client_id: str,
        *,
        comfyui: ComfyUIAdapter | None = None,
    ) -> _RuntimeEventChannel:
        adapter = comfyui or self.comfyui
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=512)
        connected = asyncio.Event()
        pump = asyncio.create_task(
            self._runtime_event_pump(
                generation_id,
                client_id,
                queue,
                connected,
                comfyui=adapter,
            ),
            name=f"comfy-ws-{generation_id}",
        )
        return _RuntimeEventChannel(queue=queue, connected=connected, pump=pump)

    async def _wait_for_runtime_ready(self, channel: _RuntimeEventChannel) -> None:
        try:
            await asyncio.wait_for(
                channel.connected.wait(),
                timeout=_RUNTIME_READY_TIMEOUT_SECONDS,
            )
        except TimeoutError:
            # Submission remains available through history polling when the progress socket is
            # unavailable. The reconnecting pump continues in the background.
            return

    async def _close_runtime_event_channel(self, channel: _RuntimeEventChannel) -> None:
        channel.pump.cancel()
        await asyncio.gather(channel.pump, return_exceptions=True)

    async def _runtime_event_pump(
        self,
        generation_id: str,
        client_id: str,
        queue: asyncio.Queue[dict[str, Any]],
        connected: asyncio.Event,
        *,
        comfyui: ComfyUIAdapter | None = None,
    ) -> None:
        adapter = comfyui or self.comfyui
        failures = 0
        while not self._stop.is_set():
            try:
                async for event in adapter.events(client_id, connected=connected):
                    failures = 0
                    event["_received_monotonic"] = time.monotonic()
                    event["_received_at"] = datetime.now(UTC).isoformat()
                    await queue.put(event)
            except asyncio.CancelledError:
                raise
            except Exception:
                failures += 1
                logger.info(
                    "comfyui_websocket_disconnected",
                    extra={
                        "generation_id": generation_id,
                        "reconnect_attempt": failures,
                    },
                )
            self._execution_observations.pop(generation_id, None)
            if self._stop.is_set():
                return
            await asyncio.sleep(min(0.25 * (2 ** min(failures, 3)), 2.0))

    async def _monitor(
        self,
        generation_id: str,
        prompt_id: str,
        *,
        comfyui: ComfyUIAdapter | None = None,
        runtime_channel: _RuntimeEventChannel | None = None,
    ) -> None:
        adapter = comfyui
        if runtime_channel is None:

            def monitor_transaction() -> Any:
                with self.session_factory() as session:
                    generation = session.get(Generation, generation_id)
                    if generation is None:
                        return None
                    client_id = generation.comfyui_client_id
                    instance_id = generation.comfyui_instance_id
                return (client_id, instance_id)

            _values = await _run_blocking(monitor_transaction)
            if _values is None:
                return
            client_id, instance_id = _values
            adapter = adapter or self._adapter_for_instance(instance_id)
            runtime_channel = self._start_runtime_event_channel(
                generation_id,
                client_id,
                comfyui=adapter,
            )
        adapter = adapter or self.comfyui
        queue = runtime_channel.queue
        reconciliation_requested = False
        unknown_reachable_since: float | None = None
        latest_history: dict[str, Any] | None = None
        try:
            while not self._stop.is_set():
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=0.75)
                    if await self._process_runtime_event(
                        generation_id,
                        prompt_id,
                        event,
                        comfyui=adapter,
                    ):
                        # WebSocket completion/error/cache messages are only wake-up hints.
                        # Native history remains authoritative for every terminal outcome.
                        reconciliation_requested = True
                    for _ in range(_RUNTIME_EVENT_BATCH_SIZE - 1):
                        try:
                            queued_event = queue.get_nowait()
                        except asyncio.QueueEmpty:
                            break
                        if await self._process_runtime_event(
                            generation_id,
                            prompt_id,
                            queued_event,
                            comfyui=adapter,
                        ):
                            reconciliation_requested = True
                except TimeoutError:
                    pass
                await self._flush_pending_progress(generation_id)
                await self._ensure_cancel_sent(
                    generation_id,
                    prompt_id,
                    comfyui=adapter,
                )
                history = None
                try:
                    history = await adapter.history(prompt_id)
                except AppError as exc:
                    await self._record_reconciliation_error(generation_id, exc)
                    reconciliation_requested = True
                except (httpx.HTTPError, OSError):
                    history = None
                if history is not None:
                    latest_history = history
                terminal = _history_terminal(history)
                if terminal:
                    await self._finalize(
                        generation_id,
                        history=history or {},
                        outcome=terminal,
                        comfyui=adapter,
                    )
                    return

                if reconciliation_requested:
                    reconciled = await self._wait_for_history(
                        prompt_id,
                        generation_id=generation_id,
                        initial_history=latest_history,
                        comfyui=adapter,
                    )
                    if reconciled is not None:
                        latest_history = reconciled
                    terminal = _history_terminal(latest_history)
                    reconciliation_requested = False
                    if terminal:
                        await self._finalize(
                            generation_id,
                            history=latest_history or {},
                            outcome=terminal,
                            comfyui=adapter,
                        )
                        return

                # A non-terminal history snapshot can outlive the actual prompt after an
                # external interruption or ComfyUI reset. Always reconcile it against the live
                # queue so an orphaned prompt cannot retain an application concurrency slot.
                try:
                    queue_state = await adapter.queue()
                    present = prompt_id in _collect_prompt_ids(queue_state)
                except AppError as exc:
                    await self._record_reconciliation_error(generation_id, exc)
                    present = True
                    unknown_reachable_since = None
                except (httpx.HTTPError, OSError):
                    present = True
                    unknown_reachable_since = None
                if present:
                    unknown_reachable_since = None
                elif unknown_reachable_since is None:
                    unknown_reachable_since = time.monotonic()
                elif (
                    time.monotonic() - unknown_reachable_since
                    >= self.settings.reconciliation_grace_seconds
                ):
                    # A prompt that was previously visible may have just left the queue before
                    # its terminal history entry became readable. Give durable history one
                    # bounded retry window and retain any latest partial entry.
                    reconciled = await self._wait_for_history(
                        prompt_id,
                        generation_id=generation_id,
                        initial_history=latest_history,
                        comfyui=adapter,
                    )
                    if reconciled is not None:
                        latest_history = reconciled
                    terminal = _history_terminal(latest_history)
                    await self._finalize(
                        generation_id,
                        history=latest_history or {},
                        outcome=terminal or "interrupted",
                        comfyui=adapter,
                    )
                    return
        finally:
            await self._close_runtime_event_channel(runtime_channel)
            self._progress_trackers.pop(generation_id, None)

    async def _process_runtime_event(
        self,
        generation_id: str,
        prompt_id: str,
        event: Mapping[str, Any],
        *,
        comfyui: ComfyUIAdapter | None = None,
    ) -> bool:
        event_type = event.get("type")
        data = event.get("data", {})
        if not isinstance(data, Mapping):
            data = {}
        event_prompt_id = data.get("prompt_id")
        if event_prompt_id is not None and str(event_prompt_id) != prompt_id:
            return False
        node_id = data.get("node")
        if event_prompt_id == prompt_id:
            await self._observe_execution(
                generation_id,
                prompt_id,
                str(event_type),
                data,
                event.get("_received_monotonic", time.monotonic()),
                event.get("_received_at"),
            )
        if event_type == "execution_start":
            await self._record_indeterminate_progress(
                generation_id,
                label="Starting workflow",
                identities={},
            )
        elif event_type == "executing" and node_id is not None:
            await self._update_stage(generation_id, str(node_id))
            identities = _runtime_node_identities(data)
            await self._record_indeterminate_progress(
                generation_id,
                label=await self._resolve_progress_label(generation_id, identities),
                identities=identities,
            )
        elif event_type == "progress_state":
            await self._record_progress_state(generation_id, data)
        elif event_type == "progress":
            await self._record_legacy_progress(generation_id, data)
        elif event_type == "executed" and node_id is not None:
            await self._flush_pending_progress(generation_id, force=True, audit=True)
            output = data.get("output", {})
            if isinstance(output, Mapping):
                await self._process_node_output(
                    generation_id,
                    str(node_id),
                    output,
                    comfyui=comfyui,
                )
        elif event_type in {
            "execution_success",
            "execution_cached",
            "execution_interrupted",
            "execution_cancelled",
        }:
            return True
        elif event_type == "execution_error":
            await self._record_execution_error(generation_id, data)
            return True
        return False

    async def _observe_execution(
        self,
        generation_id: str,
        prompt_id: str,
        kind: str,
        data: Mapping[str, Any],
        received: float,
        observed_at: str | None = None,
    ) -> None:
        observation = self._execution_observations.get(generation_id)
        if kind == "execution_start" and observation is None:
            now = datetime.now(UTC)
            stamp = data.get("timestamp")
            native = (
                isinstance(stamp, (int, float))
                and not isinstance(stamp, bool)
                and math.isfinite(stamp)
                and 1e12 <= stamp <= now.timestamp() * 1000 + 300_000
            )
            start = (
                datetime.fromtimestamp(float(stamp) / 1000, UTC)
                if native and stamp is not None
                else now
            )
            observation = {
                "prompt_id": prompt_id,
                "monotonic": received,
                "executed": False,
                "started_at": start.isoformat(),
                "version": TIMING_FEATURE_VERSION,
            }
            self._execution_observations[generation_id] = observation

            def save_start() -> bool:
                with self.session_factory() as session:
                    generation = session.get(Generation, generation_id)
                    if (
                        generation
                        and generation.comfyui_prompt_id == prompt_id
                        and not generation.execution_timing_json
                    ):
                        generation.execution_timing_json = {
                            "prompt_id": prompt_id,
                            "started_at": start.isoformat(),
                            "observed_started_at": observed_at or now.isoformat(),
                            "version": TIMING_FEATURE_VERSION,
                        }
                        session.commit()
                        return True
                    return False

            if not await _run_blocking(save_start):
                # A persisted start replayed after reconnect/restart is not a full observation.
                self._execution_observations.pop(generation_id, None)
        elif observation and observation["prompt_id"] == prompt_id:
            if kind in {"executing", "progress", "progress_state"} and (
                data.get("node") is not None or kind != "executing"
            ):
                observation["executed"] = True
            elif kind == "execution_success" and observation["executed"]:
                observation.setdefault("duration_seconds", received - observation["monotonic"])
                observation.setdefault("finished_at", datetime.now(UTC).isoformat())
                observation["provenance"] = "monotonic"

    def _save_execution_timing(
        self, generation_id: str, history: Mapping[str, Any], outcome: str
    ) -> None:
        with self.session_factory() as session:
            generation = session.get(Generation, generation_id)
            if (
                generation is None
                or outcome != "success"
                or generation.status in {*TERMINAL_STATUSES, GenerationStatus.CANCEL_REQUESTED}
            ):
                return
            timing = native_execution_timing(history, generation.comfyui_prompt_id)
            status = history.get("status", {})
            messages = status.get("messages", []) if isinstance(status, Mapping) else []
            messages = messages if isinstance(messages, list) else []
            has_native_timestamps = any(
                isinstance(m, (list, tuple))
                and len(m) == 2
                and isinstance(m[1], Mapping)
                and "timestamp" in m[1]
                for m in messages
            )
            if timing is None and not has_native_timestamps:
                observed = self._execution_observations.get(generation_id, {})
                seconds = observed.get("duration_seconds")
                if (
                    observed.get("prompt_id") == generation.comfyui_prompt_id
                    and isinstance(seconds, (int, float))
                    and 0 < seconds <= _MAX_SAMPLE_SECONDS
                ):
                    timing = {
                        k: observed[k]
                        for k in (
                            "version",
                            "prompt_id",
                            "started_at",
                            "finished_at",
                            "duration_seconds",
                            "provenance",
                        )
                    }
            if timing:
                generation.execution_timing_json = timing
                previous = (generation.progress_json or {}).get("eta")
                if previous:
                    logger.info(
                        "generation_eta_accuracy",
                        extra={
                            "basis": previous.get("basis"),
                            "sample_count": previous.get("sample_count"),
                            "actual_seconds": timing["duration_seconds"],
                            "predicted_completion_at": previous.get("completion_at"),
                        },
                    )
                session.commit()
            else:
                logger.info(
                    "generation_timing_rejected",
                    extra={
                        "reason": "unverified_execution",
                        "model_version": TIMING_FEATURE_VERSION,
                    },
                )

    async def _update_stage(self, generation_id: str, node_id: str) -> None:
        def update_stage_transaction() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if generation is None or generation.status in TERMINAL_STATUSES:
                    return None
                stage = next(
                    (
                        item
                        for item in generation.resolved_contract_json.get("stages", [])
                        if node_id in item.get("resolved_node_ids", [])
                    ),
                    None,
                )
                if stage is None:
                    return None
                if generation.current_stage_id == stage.get("id"):
                    return None
                generation.current_stage_id = str(stage.get("id"))
                generation.current_stage_label = str(stage.get("label"))
                generation.current_stage_sequence = int(stage.get("sequence", 0))
                event = add_generation_event(
                    session,
                    generation,
                    "generation.stage",
                    {
                        "stage_id": generation.current_stage_id,
                        "label": generation.current_stage_label,
                        "sequence": generation.current_stage_sequence,
                    },
                )
                session.commit()
            return (event,)

        _values = await _run_blocking(update_stage_transaction)
        if _values is None:
            return
        (event,) = _values
        await self._publish_event_best_effort(event, generation_id=generation_id)

    async def _record_progress_state(
        self,
        generation_id: str,
        data: Mapping[str, Any],
    ) -> None:
        raw_nodes = data.get("nodes")
        if not isinstance(raw_nodes, Mapping):
            return
        running: list[tuple[str, Mapping[str, Any]]] = []
        for raw_node_id, raw_state in raw_nodes.items():
            if isinstance(raw_state, Mapping) and raw_state.get("state") == "running":
                running.append((str(raw_node_id), raw_state))
        if not running:
            await self._flush_pending_progress(generation_id, force=True, audit=True)
            return
        tracker = await self._progress_tracker(generation_id)
        current_key = _progress_snapshot_node_key(tracker.last_snapshot)
        selected_node_id, selected = next(
            (
                item
                for item in running
                if _progress_node_key(_runtime_node_identities(item[1], fallback_node_id=item[0]))
                == current_key
            ),
            running[0],
        )
        identities = _runtime_node_identities(selected, fallback_node_id=selected_node_id)
        node_key = _progress_node_key(identities)
        if node_key:
            tracker.progress_state_nodes.add(node_key)
        await self._record_numeric_or_indeterminate_progress(
            generation_id,
            identities=identities,
            value=selected.get("value"),
            maximum=selected.get("max"),
        )

    async def _record_legacy_progress(
        self,
        generation_id: str,
        data: Mapping[str, Any],
    ) -> None:
        identities = _runtime_node_identities(data)
        node_key = _progress_node_key(identities)
        tracker = await self._progress_tracker(generation_id)
        if node_key and node_key in tracker.progress_state_nodes:
            return
        await self._record_numeric_or_indeterminate_progress(
            generation_id,
            identities=identities,
            value=data.get("value"),
            maximum=data.get("max"),
        )

    async def _record_numeric_or_indeterminate_progress(
        self,
        generation_id: str,
        *,
        identities: Mapping[str, str | None],
        value: Any,
        maximum: Any,
    ) -> None:
        numeric_value = _finite_number(value)
        if numeric_value is None:
            return
        numeric_maximum = _finite_number(maximum)
        label = await self._resolve_progress_label(generation_id, identities)
        if numeric_maximum is None or numeric_maximum <= 0:
            await self._record_indeterminate_progress(
                generation_id,
                label=label,
                identities=identities,
            )
            return
        fraction = min(1.0, max(0.0, numeric_value / numeric_maximum))
        snapshot = _progress_snapshot(
            kind="node",
            label=label,
            identities=identities,
            value=numeric_value,
            maximum=numeric_maximum,
            fraction=fraction,
        )
        await self._queue_progress_snapshot(generation_id, snapshot)

    async def _record_indeterminate_progress(
        self,
        generation_id: str,
        *,
        label: str,
        identities: Mapping[str, str | None],
    ) -> None:
        await self._queue_progress_snapshot(
            generation_id,
            _progress_snapshot(
                kind="indeterminate",
                label=label,
                identities=identities,
            ),
            audit=True,
        )

    async def _progress_tracker(self, generation_id: str) -> _ProgressTracker:
        tracker = self._progress_trackers.get(generation_id)
        if tracker is not None:
            return tracker

        def load_progress() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                return copy.deepcopy(generation.progress_json) if generation else None

        saved = await _run_blocking(load_progress)
        tracker = self._progress_trackers.setdefault(
            generation_id, _ProgressTracker(last_snapshot=saved)
        )
        return tracker

    async def _queue_progress_snapshot(
        self,
        generation_id: str,
        snapshot: dict[str, Any],
        *,
        audit: bool = False,
    ) -> None:
        tracker = await self._progress_tracker(generation_id)
        previous = tracker.last_snapshot
        if _same_progress_snapshot(previous, snapshot):
            return
        if previous is not None and _progress_snapshot_node_key(
            previous
        ) != _progress_snapshot_node_key(snapshot):
            await self._flush_pending_progress(generation_id, force=True, audit=True)
            audit = True
        if previous is None or previous.get("kind") != snapshot.get("kind"):
            audit = True
        tracker.last_snapshot = copy.deepcopy(snapshot)
        now = time.monotonic()
        if audit or now - tracker.last_persisted_monotonic >= _PROGRESS_WRITE_INTERVAL_SECONDS:
            tracker.pending_snapshot = None
            await self._persist_progress_snapshot(generation_id, snapshot, audit=audit)
            return
        tracker.pending_snapshot = copy.deepcopy(snapshot)

    async def _flush_pending_progress(
        self,
        generation_id: str,
        *,
        force: bool = False,
        audit: bool = False,
    ) -> None:
        tracker = self._progress_trackers.get(generation_id)
        if tracker is None:
            return
        now = time.monotonic()
        if tracker.pending_snapshot is not None and (
            force or now - tracker.last_persisted_monotonic >= _PROGRESS_WRITE_INTERVAL_SECONDS
        ):
            snapshot = tracker.pending_snapshot
            tracker.pending_snapshot = None
            await self._persist_progress_snapshot(generation_id, snapshot, audit=audit)
            return
        if (
            force
            and audit
            and tracker.last_snapshot is not None
            and not _same_progress_snapshot(
                tracker.last_audited_snapshot,
                tracker.last_snapshot,
            )
        ):
            await self._persist_progress_snapshot(
                generation_id,
                tracker.last_snapshot,
                audit=True,
            )

    async def _persist_progress_snapshot(
        self,
        generation_id: str,
        snapshot: Mapping[str, Any] | None = None,
        *,
        audit: bool,
    ) -> None:
        tracker = await self._progress_tracker(generation_id)

        def load_generation() -> Generation | None:
            with self.session_factory() as session:
                return session.get(Generation, generation_id)

        generation = await _run_blocking(load_generation)
        if generation is None or generation.status in TERMINAL_STATUSES:
            return
        saved = snapshot if snapshot is not None else generation.progress_json
        if not isinstance(saved, Mapping):
            return
        stored_snapshot = copy.deepcopy(dict(saved))
        # Estimator and sibling caches belong to the event-loop thread.
        estimate = self.generation_eta.estimate(
            generation,
            progress=stored_snapshot,
        )
        if estimate is not None:
            stored_snapshot["eta"] = estimate
        else:
            stored_snapshot.pop("eta", None)
        should_audit = audit and not _same_progress_snapshot(
            tracker.last_audited_snapshot, stored_snapshot
        )
        observed_status = generation.status
        observed_attempt = generation.started_at

        def persist_progress() -> Any:
            with self.session_factory() as session:
                current = session.get(Generation, generation_id)
                if (
                    current is None
                    or current.status != observed_status
                    or current.started_at != observed_attempt
                ):
                    return None
                current.progress_json = stored_snapshot
                event = (
                    add_generation_event(
                        session, current, "generation.progress", {"progress": stored_snapshot}
                    )
                    if should_audit
                    else None
                )
                owner_id = current.owner_id
                session.commit()
                return event, owner_id

        persisted = await _run_blocking(persist_progress)
        if persisted is None:
            return
        event, owner_id = persisted
        tracker = await self._progress_tracker(generation_id)
        tracker.last_persisted_monotonic = time.monotonic()
        if event is not None:
            tracker.last_audited_snapshot = copy.deepcopy(stored_snapshot)
            await self._publish_event_best_effort(event, generation_id=generation_id)
        elif owner_id is not None:
            await self._publish_broker_best_effort(
                owner_id,
                {
                    "id": None,
                    "type": "generation.progress",
                    "generation_id": generation_id,
                    "created_at": stored_snapshot["updated_at"],
                    "payload": {"progress": stored_snapshot},
                },
                generation_id=generation_id,
            )

    async def _resolve_progress_label(
        self,
        generation_id: str,
        identities: Mapping[str, str | None],
    ) -> str:
        tracker = await self._progress_tracker(generation_id)
        current = tracker.last_snapshot
        if (
            current is not None
            and _progress_snapshot_node_key(current) == _progress_node_key(identities)
            and isinstance(current.get("label"), str)
        ):
            return str(current["label"])
        candidates = [
            value
            for value in (
                identities.get("display_node_id"),
                identities.get("real_node_id"),
                identities.get("node_id"),
            )
            if isinstance(value, str) and value
        ]

        def resolve_progress_label_transaction() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if generation is None:
                    return None
                graph = generation.compiled_graph_json
                instance_id = generation.comfyui_instance_id
                profile = session.get(WorkflowProfile, generation.workflow_profile_id)
                editable = profile.source_ui_json if profile is not None else {}
            return (editable, graph, instance_id)

        _values = await _run_blocking(resolve_progress_label_transaction)
        if _values is None:
            return "Processing"
        editable, graph, instance_id = _values
        class_type = None
        for candidate in candidates:
            raw_node = graph.get(candidate) if isinstance(graph, Mapping) else None
            if not isinstance(raw_node, Mapping):
                continue
            raw_meta = raw_node.get("_meta")
            if isinstance(raw_meta, Mapping):
                label = _safe_progress_label(raw_meta.get("title"))
                if label is not None:
                    return label
            if class_type is None and isinstance(raw_node.get("class_type"), str):
                class_type = str(raw_node["class_type"])
        raw_editable_nodes = editable.get("nodes") if isinstance(editable, Mapping) else None
        if isinstance(raw_editable_nodes, list):
            for candidate in candidates:
                raw_node = next(
                    (
                        item
                        for item in raw_editable_nodes
                        if isinstance(item, Mapping) and str(item.get("id")) == candidate
                    ),
                    None,
                )
                if isinstance(raw_node, Mapping):
                    label = _safe_progress_label(raw_node.get("title"))
                    if label is not None:
                        return label
        object_info = self._adapter_for_instance(instance_id).cached_object_info()
        raw_object = object_info.get(class_type) if class_type is not None else None
        if isinstance(raw_object, Mapping):
            for key in ("display_name", "name"):
                label = _safe_progress_label(raw_object.get(key))
                if label is not None:
                    return label
        return "Processing"

    async def _process_node_output(
        self,
        generation_id: str,
        node_id: str,
        output_payload: Mapping[str, Any],
        *,
        comfyui: ComfyUIAdapter | None = None,
    ) -> None:
        prepared = await _run_blocking(
            self._normalize_generation_history,
            generation_id,
            {"outputs": {node_id: output_payload}},
            retain_raw_history=False,
            require_nonterminal=False,
        )
        if prepared is None:
            return
        normalized, _ = prepared
        for file_output in normalized.files:
            await self._persist_native_file(generation_id, file_output, comfyui=comfyui)

    def _normalize_generation_history(
        self,
        generation_id: str,
        history: Mapping[str, Any],
        *,
        retain_raw_history: bool,
        require_nonterminal: bool,
    ) -> tuple[NormalizedHistory, dict[str, Any] | None] | None:
        """Load normalization context and process large JSON in one worker thread."""

        with self.session_factory() as session:
            generation = session.get(Generation, generation_id)
            if generation is None or (
                require_nonterminal and generation.status in TERMINAL_STATUSES
            ):
                return None
            contract = copy.deepcopy(generation.resolved_contract_json)
            warnings = [str(value) for value in generation.result_warnings_json]
        history_snapshot = copy.deepcopy(dict(history))
        normalized = normalize_history(
            history_snapshot,
            contract=contract,
            warnings=warnings,
        )
        return normalized, history_snapshot if retain_raw_history else None

    async def _persist_native_file(
        self,
        generation_id: str,
        file_output: NativeFileOutput,
        *,
        comfyui: ComfyUIAdapter | None = None,
    ) -> None:
        adapter = comfyui or self.comfyui
        reference = file_output.reference

        def persist_native_file_transaction() -> Any:
            with self.session_factory() as session:
                duplicate = session.scalar(
                    select(Artifact.id).where(
                        Artifact.generation_id == generation_id,
                        Artifact.output_id == file_output.output_id,
                        Artifact.source_node_id == file_output.node_id,
                        Artifact.batch_index == file_output.batch_index,
                        Artifact.source_filename == reference.get("filename"),
                        Artifact.source_subfolder == (reference.get("subfolder") or None),
                        Artifact.source_type == reference.get("type", "output"),
                    )
                )
                return duplicate is not None

        if await _run_blocking(persist_native_file_transaction):
            await _run_blocking(self._record_archived_source_reference, generation_id, file_output)
            await _run_blocking(self._clear_persistence_failure, generation_id, file_output)
            return
        stored: StoredImage | None = None
        retained = False
        try:
            content = await adapter.retrieve_artifact(reference)
            stored = await self.assets.store_artifact_async(
                content,
                generation_id=generation_id,
                kind=file_output.kind,
            )
            declaration: dict[str, Any] = {
                "id": file_output.output_id,
                "role": file_output.role,
                "kind": file_output.kind,
                "resolved_sequence": _artifact_sequence(file_output),
                "canonical_on_success": file_output.role == "final",
                "usable_on_cancel": True,
                "usable_on_failure": True,
                "progression": {},
            }
            event, retained = await self._insert_artifact_async(
                generation_id=generation_id,
                declaration=declaration,
                node_id=file_output.node_id,
                batch_index=file_output.batch_index,
                stored=stored,
                source_filename=reference.get("filename"),
                source_subfolder=reference.get("subfolder") or None,
                source_type=reference.get("type", "output"),
            )
            if not retained:
                await self.assets.delete_stored_async(stored)
                stored = None
            await _run_blocking(self._record_archived_source_reference, generation_id, file_output)
            await _run_blocking(self._clear_persistence_failure, generation_id, file_output)
            if event:
                await self._publish_event_best_effort(event, generation_id=generation_id)
        except Exception as exc:
            if stored is not None and not retained:
                await self.assets.delete_stored_async(stored)
            await self._record_persistence_failure(generation_id, file_output, exc)

    async def _insert_artifact_async(
        self,
        *,
        generation_id: str,
        declaration: Mapping[str, Any],
        node_id: str,
        batch_index: int,
        stored: StoredImage,
        source_filename: str | None,
        source_subfolder: str | None,
        source_type: str | None,
    ) -> tuple[Any | None, bool]:
        task = asyncio.create_task(
            _run_blocking(
                self._insert_artifact,
                generation_id=generation_id,
                declaration=declaration,
                node_id=node_id,
                batch_index=batch_index,
                stored=stored,
                source_filename=source_filename,
                source_subfolder=source_subfolder,
                source_type=source_type,
            )
        )
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            result: tuple[Any | None, bool] | None = None
            with suppress(Exception):
                result = await task
            if result is None or not result[1]:
                await asyncio.shield(self.assets.delete_stored_async(stored))
            raise

    def _insert_artifact(
        self,
        *,
        generation_id: str,
        declaration: Mapping[str, Any],
        node_id: str,
        batch_index: int,
        stored: StoredImage,
        source_filename: str | None,
        source_subfolder: str | None,
        source_type: str | None,
    ) -> tuple[Any | None, bool]:
        output_id = str(declaration.get("id"))
        sequence = int(declaration.get("resolved_sequence", 0))
        with self.session_factory() as session:
            generation = session.get(Generation, generation_id)
            if generation is None:
                return None, False
            duplicate = session.scalar(
                select(Artifact).where(
                    Artifact.generation_id == generation_id,
                    Artifact.output_id == output_id,
                    Artifact.batch_index == batch_index,
                    Artifact.sha256 == stored.sha256,
                )
            )
            if duplicate:
                return None, False
            existing_images = list(
                session.scalars(
                    select(Artifact).where(
                        Artifact.generation_id == generation_id,
                        Artifact.kind == "image",
                    )
                )
            )
            current = max(
                existing_images,
                key=lambda item: (
                    item.sequence,
                    item.batch_index == 0,
                    item.emitted_at.timestamp() if item.emitted_at else 0.0,
                ),
                default=None,
            )
            artifact_kind = str(declaration.get("kind"))
            # A delayed/cached event from an older stage is no longer useful once a more
            # advanced image is safely archived. The caller removes its just-written local file.
            if artifact_kind == "image" and current is not None and sequence < current.sequence:
                return None, False
            supersedes = declaration.get("progression", {}).get("supersedes", [])
            parent = None
            if supersedes:
                parent = session.scalar(
                    select(Artifact)
                    .where(
                        Artifact.generation_id == generation_id,
                        Artifact.output_id.in_(list(supersedes)),
                    )
                    .order_by(Artifact.sequence.desc(), Artifact.available_at.desc())
                    .limit(1)
                )
                session.execute(
                    update(Artifact)
                    .where(
                        Artifact.generation_id == generation_id,
                        Artifact.output_id.in_(list(supersedes)),
                        Artifact.state == ArtifactState.PROVISIONAL,
                    )
                    .values(state=ArtifactState.SUPERSEDED)
                )
            artifact = Artifact(
                generation_id=generation_id,
                owner_id=generation.owner_id,
                output_id=output_id,
                role=str(declaration.get("role")),
                kind=artifact_kind,
                state=ArtifactState.PROVISIONAL,
                sequence=sequence,
                batch_index=batch_index,
                parent_artifact_id=parent.id if parent else None,
                storage_path=stored.relative_path,
                thumbnail_path=stored.thumbnail_path,
                mime_type=(
                    "text/plain; charset=utf-8"
                    if declaration.get("kind") == "text"
                    else stored.mime_type
                ),
                byte_size=stored.byte_size,
                width=stored.width or None,
                height=stored.height or None,
                sha256=stored.sha256,
                source_node_id=node_id,
                source_filename=source_filename,
                source_subfolder=source_subfolder,
                source_type=source_type,
                usable_on_cancel=bool(declaration.get("usable_on_cancel", False)),
                usable_on_failure=bool(
                    declaration.get("usable_on_failure", declaration.get("usable_on_cancel", False))
                ),
                emitted_at=datetime.now(UTC),
            )
            session.add(artifact)
            session.flush()
            pruned_paths: list[str] = []
            if artifact.kind == "image":
                if current is None or _is_better_presentation_candidate(artifact, current):
                    generation.best_available_artifact_id = artifact.id
                if current is None or artifact.sequence > current.sequence:
                    superseded_images = [
                        item for item in existing_images if item.sequence < artifact.sequence
                    ]
                else:
                    # A repeated emission for the same logical batch replaces its older bytes.
                    superseded_images = [
                        item
                        for item in existing_images
                        if item.sequence == artifact.sequence
                        and item.output_id == artifact.output_id
                        and item.batch_index == artifact.batch_index
                    ]
                    if current in superseded_images:
                        generation.best_available_artifact_id = artifact.id
                for superseded in superseded_images:
                    pruned_paths.extend(
                        path
                        for path in (superseded.storage_path, superseded.thumbnail_path)
                        if path
                    )
                    session.delete(superseded)
                session.flush()
            generation.artifact_count = (
                session.scalar(
                    select(func.count())
                    .select_from(Artifact)
                    .where(Artifact.generation_id == generation_id)
                )
                or 0
            )
            event = add_generation_event(
                session,
                generation,
                "artifact.available",
                {
                    "artifact": {
                        "id": artifact.id,
                        "output_id": artifact.output_id,
                        "role": artifact.role,
                        "state": artifact.state.value,
                        "sequence": artifact.sequence,
                        "batch_index": artifact.batch_index,
                        "content_url": f"/api/artifacts/{artifact.id}/content",
                        "thumbnail_url": (
                            f"/api/artifacts/{artifact.id}/thumbnail"
                            if artifact.thumbnail_path
                            else None
                        ),
                    },
                    "status": generation.status.value,
                    "best_available_artifact_id": generation.best_available_artifact_id,
                },
            )
            session.commit()
            self.assets.delete_paths(pruned_paths)
            return event, True

    async def _record_persistence_failure(
        self, generation_id: str, file_output: NativeFileOutput, exc: Exception
    ) -> None:
        failure_key = _persistence_failure_key(file_output)
        required = _artifact_requires_persistence(file_output)
        diagnostic_key = (
            "artifact_persistence_failures" if required else "artifact_persistence_warnings"
        )

        def record_persistence_failure_transaction() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if generation is None:
                    return None
                diagnostics = dict(generation.internal_diagnostics_json or {})
                failures = [
                    value
                    for value in diagnostics.get(diagnostic_key, [])
                    if not isinstance(value, Mapping)
                    or any(value.get(key) != expected for key, expected in failure_key.items())
                ]
                failures.append(
                    {**failure_key, "error": type(exc).__name__, **_failure_status(exc)}
                )
                diagnostics[diagnostic_key] = failures
                generation.internal_diagnostics_json = diagnostics
                event = add_generation_event(
                    session,
                    generation,
                    "artifact.persistence_failed",
                    {
                        "output_id": file_output.output_id,
                        "required": required,
                        "message": (
                            "A required output could not be archived."
                            if required
                            else (
                                "An optional output could not be archived; its native reference "
                                "was retained."
                            )
                        ),
                    },
                )
                session.commit()
            return (event,)

        _values = await _run_blocking(record_persistence_failure_transaction)
        if _values is None:
            return
        (event,) = _values
        await self._publish_event_best_effort(event, generation_id=generation_id)

    def _record_archived_source_reference(
        self, generation_id: str, file_output: NativeFileOutput
    ) -> None:
        reference = _cleanup_reference(file_output.reference)
        if reference is None:
            return
        with self.session_factory() as session:
            generation = session.get(Generation, generation_id)
            if generation is None:
                return
            diagnostics = dict(generation.internal_diagnostics_json or {})
            archived = [
                value
                for value in diagnostics.get("archived_comfyui_sources", [])
                if isinstance(value, Mapping)
            ]
            if not any(
                all(value.get(key) == expected for key, expected in reference.items())
                for value in archived
            ):
                archived.append(reference)
                diagnostics["archived_comfyui_sources"] = archived
                diagnostics["comfyui_source_cleanup_complete"] = False
                generation.internal_diagnostics_json = diagnostics
                session.commit()

    def _clear_persistence_failure(self, generation_id: str, file_output: NativeFileOutput) -> None:
        failure_key = _persistence_failure_key(file_output)
        with self.session_factory() as session:
            generation = session.get(Generation, generation_id)
            if generation is None:
                return
            diagnostics = dict(generation.internal_diagnostics_json or {})
            changed = False
            for diagnostic_key in (
                "artifact_persistence_failures",
                "artifact_persistence_warnings",
            ):
                failures = diagnostics.get(diagnostic_key, [])
                if not isinstance(failures, list):
                    continue
                remaining = [
                    value
                    for value in failures
                    if not isinstance(value, Mapping)
                    or any(value.get(key) != expected for key, expected in failure_key.items())
                ]
                if len(remaining) == len(failures):
                    continue
                changed = True
                if remaining:
                    diagnostics[diagnostic_key] = remaining
                else:
                    diagnostics.pop(diagnostic_key, None)
            if not changed:
                return
            generation.internal_diagnostics_json = diagnostics
            session.commit()

    async def _record_execution_error(self, generation_id: str, data: Mapping[str, Any]) -> None:
        def record_execution_error_transaction() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if generation is None:
                    return None
                diagnostics = dict(generation.internal_diagnostics_json or {})
                diagnostics["comfyui_execution_error"] = {
                    key: data.get(key)
                    for key in ("node_id", "node_type", "exception_type")
                    if data.get(key) is not None
                }
                generation.internal_diagnostics_json = diagnostics
                generation.error_code = "execution_failed"
                generation.error_message = "ComfyUI failed during workflow execution."
                generation.result_errors_json = [
                    *(generation.result_errors_json or []),
                    {
                        "code": generation.error_code,
                        "message": generation.error_message,
                    },
                ]
                event = add_generation_event(
                    session,
                    generation,
                    "generation.error",
                    {"code": generation.error_code, "message": generation.error_message},
                )
                session.commit()
            return (event,)

        _values = await _run_blocking(record_execution_error_transaction)
        if _values is None:
            return
        (event,) = _values
        await self._publish_event_best_effort(event, generation_id=generation_id)

    async def _record_reconciliation_error(self, generation_id: str, exc: AppError) -> None:
        def record_reconciliation_error_transaction() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if generation is None or generation.status in TERMINAL_STATUSES:
                    return None
                diagnostics = dict(generation.internal_diagnostics_json or {})
                diagnostics["history_reconciliation_error"] = {"code": exc.code}
                generation.internal_diagnostics_json = diagnostics
                generation.error_code = "history_reconciliation_failed"
                generation.error_message = (
                    "ComfyUI returned execution state that could not be reconciled safely."
                )
                errors = list(generation.result_errors_json or [])
                if not any(
                    isinstance(value, Mapping) and value.get("code") == generation.error_code
                    for value in errors
                ):
                    errors.append(
                        {
                            "code": generation.error_code,
                            "message": generation.error_message,
                        }
                    )
                    generation.result_errors_json = errors
                event = add_generation_event(
                    session,
                    generation,
                    "generation.error",
                    {"code": generation.error_code, "message": generation.error_message},
                )
                session.commit()
            return (event,)

        _values = await _run_blocking(record_reconciliation_error_transaction)
        if _values is None:
            return
        (event,) = _values
        await self._publish_event_best_effort(event, generation_id=generation_id)

    async def _ensure_cancel_sent(
        self,
        generation_id: str,
        prompt_id: str,
        *,
        comfyui: ComfyUIAdapter | None = None,
    ) -> None:
        instance_id: str | None = None

        def ensure_cancel_sent_transaction(instance_id: Any = instance_id) -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                should_cancel = bool(
                    generation and generation.status == GenerationStatus.CANCEL_REQUESTED
                )
                diagnostics = dict(generation.internal_diagnostics_json or {}) if generation else {}
                sent = bool(diagnostics.get("cancel_sent"))
                if should_cancel and not sent and generation:
                    instance_id = generation.comfyui_instance_id
                    diagnostics["cancel_sent"] = True
                    generation.internal_diagnostics_json = diagnostics
                    session.commit()
                else:
                    should_cancel = False
            return (
                diagnostics,
                generation,
                instance_id,
                should_cancel,
            )

        _values = await _run_blocking(ensure_cancel_sent_transaction)
        diagnostics, generation, instance_id, should_cancel = _values
        if should_cancel:
            try:
                adapter = comfyui or self._adapter_for_instance(str(instance_id))
                await adapter.cancel(prompt_id, running=True)
            except Exception:

                def ensure_cancel_sent_transaction_1(
                    diagnostics: Any = diagnostics, generation: Any = generation
                ) -> Any:
                    with self.session_factory() as session:
                        generation = session.get(Generation, generation_id)
                        if generation:
                            diagnostics = dict(generation.internal_diagnostics_json or {})
                            diagnostics.pop("cancel_sent", None)
                            generation.internal_diagnostics_json = diagnostics
                            session.commit()
                    return ()

                _values = await _run_blocking(ensure_cancel_sent_transaction_1)

    async def _wait_for_history(
        self,
        prompt_id: str,
        *,
        generation_id: str | None = None,
        initial_history: dict[str, Any] | None = None,
        raise_unreachable: bool = False,
        comfyui: ComfyUIAdapter | None = None,
    ) -> dict[str, Any] | None:
        adapter = comfyui or self.comfyui
        grace = getattr(getattr(self, "settings", None), "reconciliation_grace_seconds", 1.0)
        delay = min(0.1, max(0.01, grace))
        maximum_delay = min(1.0, max(delay, grace))
        latest_history = initial_history
        recorded_error_codes: set[str] = set()
        for attempt in range(12):
            try:
                history = await adapter.history(prompt_id)
                if history is not None:
                    latest_history = history
                    if _history_terminal(history):
                        return history
            except AppError as exc:
                if generation_id is not None and exc.code not in recorded_error_codes:
                    recorded_error_codes.add(exc.code)
                    await self._record_reconciliation_error(generation_id, exc)
            except (httpx.HTTPError, OSError):
                if raise_unreachable:
                    raise
            if attempt < 11:
                await asyncio.sleep(delay)
                delay = min(delay * 1.7, maximum_delay)
        return latest_history

    async def _finalize(
        self,
        generation_id: str,
        *,
        history: Mapping[str, Any],
        outcome: str,
        comfyui: ComfyUIAdapter | None = None,
    ) -> None:
        prepared = await _run_blocking(
            self._normalize_generation_history,
            generation_id,
            history,
            retain_raw_history=True,
            require_nonterminal=True,
        )
        if prepared is None:
            return
        normalized, raw_history = prepared
        if raw_history is None:
            raise RuntimeError("final history snapshot was not retained")
        await _run_blocking(self._save_execution_timing, generation_id, history, outcome)
        for file_output in normalized.files:
            await self._persist_native_file(generation_id, file_output, comfyui=comfyui)
        await self._cleanup_comfyui_sources(generation_id, comfyui=comfyui)
        committed = await _run_blocking(
            self._commit_finalization,
            generation_id,
            raw_history=raw_history,
            normalized=normalized,
            outcome=outcome,
        )
        if committed is None:
            return
        event, pending_delete, owner_id, pruned_paths, requeued_from = committed
        if requeued_from is not None:
            await self._reset_execution_cache(requeued_from, comfyui=comfyui)
            self._execution_observations.pop(generation_id, None)
            await self._publish_event_best_effort(event, generation_id=generation_id)
            return
        await _run_blocking(self.generation_eta.refresh, generation_id)
        self._execution_observations.pop(generation_id, None)
        await self._refresh_batch_estimates(generation_id)
        if pruned_paths:
            await asyncio.to_thread(self.assets.delete_paths, pruned_paths)
        await self._publish_event_best_effort(event, generation_id=generation_id)
        self.generation_eta.notify()
        if pending_delete:
            await _run_blocking(self._delete_terminal_if_present, generation_id)
            await self._publish_broker_best_effort(
                owner_id,
                {
                    "id": None,
                    "type": "generation.deleted",
                    "generation_id": generation_id,
                    "created_at": datetime.now(UTC).isoformat(),
                    "payload": {},
                },
                generation_id=generation_id,
            )

    async def _refresh_batch_estimates(self, generation_id: str) -> None:
        """Publish new batch evidence to already executing members, including after restart."""

        def running_members() -> list[str]:
            with self.session_factory() as session:
                batch_id = session.scalar(
                    select(Generation.timing_batch_id).where(Generation.id == generation_id)
                )
                if not batch_id:
                    return []
                return list(
                    session.scalars(
                        select(Generation.id).where(
                            Generation.timing_batch_id == batch_id,
                            Generation.status == GenerationStatus.RUNNING,
                            Generation.id != generation_id,
                        )
                    )
                )

        for member_id in await _run_blocking(running_members):
            await self._refresh_sibling_eta(member_id)

    async def _refresh_sibling_eta(self, generation_id: str) -> None:
        def refresh_sibling_eta_transaction() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                eligible = generation is not None and generation.status in {
                    GenerationStatus.DISPATCHING,
                    GenerationStatus.RUNNING,
                }
            return (eligible,)

        _values = await _run_blocking(refresh_sibling_eta_transaction)
        (eligible,) = _values
        if not eligible:
            return
        tracker = await self._progress_tracker(generation_id)
        await self._persist_progress_snapshot(generation_id, tracker.last_snapshot, audit=False)

    async def _cleanup_comfyui_sources(
        self,
        generation_id: str,
        *,
        comfyui: ComfyUIAdapter | None = None,
    ) -> None:
        references = await _run_blocking(self._source_cleanup_references, generation_id)
        if references is None:
            return
        adapter = comfyui
        if adapter is None:

            def cleanup_comfyui_sources_transaction() -> Any:
                with self.session_factory() as session:
                    generation = session.get(Generation, generation_id)
                    instance_id = generation.comfyui_instance_id if generation is not None else None
                return (instance_id,)

            _values = await _run_blocking(cleanup_comfyui_sources_transaction)
            (instance_id,) = _values
            if instance_id is None:
                instance_id = self.image_pool.primary_id
            try:
                adapter = self._adapter_for_instance(instance_id)
            except Exception as exc:
                await _run_blocking(self._record_source_cleanup_result, generation_id, exc)
                return
        delete_artifacts = getattr(adapter, "delete_artifacts", None)
        if delete_artifacts is None:
            await _run_blocking(
                self._record_source_cleanup_result,
                generation_id,
                RuntimeError("ComfyUI adapter has no artifact cleanup capability"),
            )
            return
        try:
            await delete_artifacts(references)
        except Exception as exc:
            await _run_blocking(self._record_source_cleanup_result, generation_id, exc)
        else:
            await _run_blocking(self._record_source_cleanup_result, generation_id, None)

    async def _reset_execution_cache(
        self,
        instance_id: str,
        *,
        comfyui: ComfyUIAdapter | None = None,
    ) -> None:
        """Clear a runtime's execution cache before a released job is offered again.

        Best effort by design. The retry is worthwhile even if this fails, because any
        other pool member holds no cache entry for the graph at all.
        """

        adapter = comfyui
        if adapter is None:
            try:
                adapter = self._adapter_for_instance(instance_id)
            except Exception:
                logger.warning(
                    "comfyui_execution_cache_reset_unavailable",
                    extra={"comfyui_instance_id": instance_id},
                )
                return
        reset = getattr(adapter, "reset_execution_cache", None)
        if reset is None:
            return
        try:
            await reset()
        except Exception:
            logger.warning(
                "comfyui_execution_cache_reset_failed",
                extra={"comfyui_instance_id": instance_id},
            )

    def _source_cleanup_references(self, generation_id: str) -> list[dict[str, str]] | None:
        with self.session_factory() as session:
            generation = session.get(
                Generation,
                generation_id,
                options=[load_only(Generation.id, Generation.internal_diagnostics_json)],
            )
            if generation is None:
                return None
            diagnostics = generation.internal_diagnostics_json or {}
            references = [
                reference
                for value in diagnostics.get("archived_comfyui_sources", [])
                if isinstance(value, Mapping)
                and (reference := _cleanup_reference(value)) is not None
            ]
            return references

    def _record_source_cleanup_result(self, generation_id: str, error: Exception | None) -> None:
        with self.session_factory() as session:
            generation = session.get(
                Generation,
                generation_id,
                options=[
                    load_only(
                        Generation.id,
                        Generation.internal_diagnostics_json,
                        Generation.result_warnings_json,
                    )
                ],
            )
            if generation is None:
                return
            diagnostics = dict(generation.internal_diagnostics_json or {})
            warnings = [
                value
                for value in (generation.result_warnings_json or [])
                if not (
                    isinstance(value, Mapping)
                    and value.get("code") == "comfyui_source_cleanup_failed"
                )
            ]
            if error is None:
                diagnostics["comfyui_source_cleanup_complete"] = True
                diagnostics.pop("comfyui_source_cleanup_error", None)
            else:
                diagnostics["comfyui_source_cleanup_complete"] = False
                diagnostics["comfyui_source_cleanup_error"] = type(error).__name__
                warnings.append(_source_cleanup_warning())
            generation.internal_diagnostics_json = diagnostics
            generation.result_warnings_json = warnings
            session.commit()

    def _commit_finalization(
        self,
        generation_id: str,
        *,
        raw_history: dict[str, Any],
        normalized: NormalizedHistory,
        outcome: str,
    ) -> tuple[Any, bool, str, list[str], str | None] | None:
        """Atomically persist the terminal result using a thread-confined session.

        The final element names the runtime that must have its execution cache cleared
        because the job was returned to the queue instead of finished; it is ``None`` for
        every ordinary terminal outcome.
        """

        with self.session_factory() as session:
            lock_user_state(session)
            generation = session.get(Generation, generation_id)
            if generation is None or generation.status in TERMINAL_STATUSES:
                return None
            generation.raw_history_json = raw_history
            generation.declared_outputs_json = normalized.declared_outputs
            generation.unmapped_outputs_json = normalized.unmapped_outputs
            generation.comfyui_status_json = normalized.status
            diagnostics = generation.internal_diagnostics_json or {}
            provisional_error_codes = {"execution_failed", "history_reconciliation_failed"}
            if outcome == "success" and generation.error_code in provisional_error_codes:
                generation.error_code = None
                generation.error_message = None
            existing_errors = [
                value
                for value in (generation.result_errors_json or [])
                if not (
                    outcome == "success"
                    and isinstance(value, Mapping)
                    and value.get("code") in provisional_error_codes
                )
            ]
            existing_errors.extend(list(normalized.errors))
            generation.result_errors_json = existing_errors
            artifacts = list(
                session.scalars(
                    select(Artifact)
                    .where(Artifact.generation_id == generation_id)
                    .order_by(Artifact.sequence.desc(), Artifact.batch_index)
                )
            )
            persistence_failures = diagnostics.get("artifact_persistence_failures", [])
            persistence_warnings = diagnostics.get("artifact_persistence_warnings", [])
            pruned_paths: list[str] = []
            result_warnings: list[Any] = list(normalized.warnings)
            if outcome == "success" and diagnostics.get("comfyui_execution_error"):
                result_warnings.append(
                    {
                        "code": "websocket_outcome_overridden",
                        "message": (
                            "A WebSocket execution-error hint was superseded by authoritative "
                            "successful ComfyUI history."
                        ),
                    }
                )
            if isinstance(persistence_warnings, list):
                for failure in persistence_warnings:
                    if not isinstance(failure, Mapping):
                        continue
                    warning = _optional_persistence_warning(failure)
                    if warning not in result_warnings:
                        result_warnings.append(warning)
            if diagnostics.get("comfyui_source_cleanup_error"):
                result_warnings.append(_source_cleanup_warning())
            generation.result_warnings_json = result_warnings
            if outcome == "success" and not persistence_failures:
                declared_final = [item for item in artifacts if item.role == "final"]
                declared_final.sort(key=lambda item: (item.sequence, item.batch_index))
                presentation = (
                    declared_final[0] if declared_final else _best_native_image(artifacts)
                )
                retained_images = {
                    item.id for item in (declared_final or ([presentation] if presentation else []))
                }
                for artifact in artifacts:
                    artifact.canonical = artifact in declared_final
                    artifact.best_available = bool(presentation and artifact.id == presentation.id)
                    if artifact in declared_final:
                        artifact.state = ArtifactState.FINAL
                    elif presentation and artifact.id == presentation.id:
                        artifact.state = ArtifactState.BEST_AVAILABLE
                    elif artifact.state == ArtifactState.PROVISIONAL:
                        artifact.state = ArtifactState.SUPERSEDED
                    if artifact.kind == "image" and artifact.id not in retained_images:
                        pruned_paths.extend(
                            path
                            for path in (artifact.storage_path, artifact.thumbnail_path)
                            if path
                        )
                        session.delete(artifact)
                generation.canonical_artifact_id = declared_final[0].id if declared_final else None
                generation.best_available_artifact_id = presentation.id if presentation else None
                generation.final_artifact_count = len(declared_final)
                generation.status = GenerationStatus.SUCCEEDED
            elif outcome == "success" and persistence_failures:
                if (
                    not artifacts
                    and not diagnostics.get("comfyui_absent_sources_retry")
                    and _sources_were_absent(persistence_failures)
                ):
                    # ComfyUI reported success yet every declared source was absent and
                    # nothing was archived, so there is no result to keep. The usual cause
                    # is its execution cache answering a byte-identical prompt with the
                    # previous run's filenames, which this application has since archived
                    # and deleted. Return the job to the pool for one genuine execution
                    # rather than failing work the user can reasonably expect to succeed.
                    # A fresh mapping is required: this column is plain JSON, so an
                    # in-place mutation of the loaded value is not flushed and the retry
                    # marker would be lost, allowing the job to loop. The abandoned
                    # attempt's records are dropped with it: they name files from a prompt
                    # that no longer applies, and keeping them would both fail the retry
                    # and ask the companion to delete sources that never existed.
                    generation.internal_diagnostics_json = {
                        key: value
                        for key, value in diagnostics.items()
                        if key
                        not in {
                            "artifact_persistence_failures",
                            "artifact_persistence_warnings",
                            "archived_comfyui_sources",
                            "comfyui_source_cleanup_complete",
                            "comfyui_source_cleanup_error",
                        }
                    } | {
                        "comfyui_absent_sources_retry": True,
                        "comfyui_absent_sources_cached_nodes": _cached_node_count(raw_history),
                    }
                    generation.result_warnings_json = []
                    generation.result_errors_json = [
                        value
                        for value in (generation.result_errors_json or [])
                        if not (
                            isinstance(value, Mapping)
                            and value.get("code") == "artifact_persistence_failed"
                        )
                    ]
                    generation.status = GenerationStatus.QUEUED
                    generation.comfyui_prompt_id = None
                    generation.submitted_graph_json = None
                    generation.submitted_graph_sha256 = None
                    generation.progress_json = None
                    served_by = generation.comfyui_instance_id
                    _release_worker(generation)
                    requeued = add_generation_event(
                        session,
                        generation,
                        "generation.requeued",
                        {
                            "reason": (
                                "ComfyUI reported a completed run whose output files were "
                                "already archived and removed. Retrying once with a cleared "
                                "execution cache."
                            )
                        },
                    )
                    session.commit()
                    return requeued, False, generation.owner_id, [], served_by
                outcome = "failed"
                generation.error_code = "artifact_persistence_failed"
                generation.error_message = (
                    "ComfyUI completed, but one or more outputs could not be archived."
                )
                generation.result_errors_json = [
                    *(generation.result_errors_json or []),
                    {
                        "code": generation.error_code,
                        "message": generation.error_message,
                    },
                ]

            if outcome in {"cancelled", "failed", "interrupted"}:
                cancelled = outcome == "cancelled" or (
                    generation.status == GenerationStatus.CANCEL_REQUESTED and outcome != "failed"
                )
                eligible = [
                    item
                    for item in artifacts
                    if item.kind == "image"
                    and (item.usable_on_cancel if cancelled else item.usable_on_failure)
                ]
                best = _best_native_image(eligible)
                for artifact in artifacts:
                    artifact.canonical = False
                    artifact.best_available = bool(best and artifact.id == best.id)
                    if best and artifact.id == best.id:
                        artifact.state = ArtifactState.BEST_AVAILABLE
                    elif artifact.state == ArtifactState.PROVISIONAL:
                        artifact.state = ArtifactState.SUPERSEDED
                    if artifact.kind == "image" and (best is None or artifact.id != best.id):
                        pruned_paths.extend(
                            path
                            for path in (artifact.storage_path, artifact.thumbnail_path)
                            if path
                        )
                        session.delete(artifact)
                generation.canonical_artifact_id = None
                generation.best_available_artifact_id = best.id if best else None
                if outcome == "interrupted":
                    generation.status = GenerationStatus.INTERRUPTED
                    generation.error_code = generation.error_code or "execution_interrupted"
                    generation.error_message = generation.error_message or (
                        "Execution outcome could not be reconciled from ComfyUI history."
                    )
                elif cancelled:
                    generation.status = (
                        GenerationStatus.CANCELLED_WITH_ARTIFACTS
                        if best
                        else GenerationStatus.CANCELLED_WITHOUT_ARTIFACTS
                    )
                else:
                    generation.status = (
                        GenerationStatus.FAILED_WITH_ARTIFACTS
                        if best
                        else GenerationStatus.FAILED_WITHOUT_ARTIFACTS
                    )
                    generation.error_code = generation.error_code or "execution_failed"
                    generation.error_message = generation.error_message or (
                        "Workflow execution failed before a final image was archived."
                    )
                if generation.error_code and not any(
                    isinstance(value, Mapping) and value.get("code") == generation.error_code
                    for value in generation.result_errors_json
                ):
                    generation.result_errors_json = [
                        *(generation.result_errors_json or []),
                        {
                            "code": generation.error_code,
                            "message": generation.error_message or "Generation did not complete.",
                        },
                    ]
            session.flush()
            generation.artifact_count = (
                session.scalar(
                    select(func.count())
                    .select_from(Artifact)
                    .where(Artifact.generation_id == generation_id)
                )
                or 0
            )
            generation.completed_at = datetime.now(UTC)
            self.generation_eta.record_success(session, generation)
            generation.current_stage_id = None
            generation.current_stage_label = None
            generation.progress_json = None
            event = add_generation_event(
                session,
                generation,
                "generation.terminal",
                {
                    "status": generation.status.value,
                    "canonical_artifact_id": generation.canonical_artifact_id,
                    "best_available_artifact_id": generation.best_available_artifact_id,
                    "error": generation.error_message,
                },
            )
            pending_delete = generation.pending_delete
            owner_id = generation.owner_id
            session.commit()
            return event, pending_delete, owner_id, pruned_paths, None

    def _delete_terminal_if_present(self, generation_id: str) -> None:
        """Delete a reconciled pending generation and its files in one worker thread."""

        with self.session_factory() as session:
            lock_user_state(session)
            generation = session.get(Generation, generation_id)
            if generation is not None:
                self.generations.delete_terminal(session, generation)

    async def _finish_without_execution(self, generation_id: str, *, cancelled: bool) -> None:
        await self._finalize(
            generation_id,
            history={},
            outcome="cancelled" if cancelled else "interrupted",
        )

    async def _requeue_after_outage(self, generation_id: str) -> None:

        def requeue() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if generation is None:
                    return False, None
                if generation.status == GenerationStatus.CANCEL_REQUESTED:
                    return True, None
                generation.status = GenerationStatus.QUEUED
                generation.submitted_graph_json = None
                generation.submitted_graph_sha256 = None
                generation.progress_json = None
                event = add_generation_event(
                    session,
                    generation,
                    "generation.requeued",
                    {"reason": "ComfyUI is temporarily unavailable."},
                )
                # Record the unreachable worker before releasing the job, so a
                # healthy pool member can take it on the next iteration.
                instance_id = generation.comfyui_instance_id
                _release_worker(generation)
                if instance_id is not None:
                    self._set_instance_health(
                        session, instance_id, False, "ComfyUI is unreachable."
                    )
                    if instance_id == self.comfyui_instances.default_id:
                        self._set_health(session, "comfyui", False, "ComfyUI is unreachable.")
                session.commit()
                return False, event

        cancelled, event = await _run_blocking(requeue)
        if event is not None:
            await self._publish_event_best_effort(event, generation_id=generation_id)
        if cancelled:
            await self._finish_without_execution(generation_id, cancelled=True)

    async def _fail_before_start(self, generation_id: str, exc: Exception) -> None:
        def fail_before_start_transaction() -> Any:
            with self.session_factory() as session:
                generation = session.get(Generation, generation_id)
                if generation is None:
                    return None
                generation.status = GenerationStatus.FAILED_WITHOUT_ARTIFACTS
                generation.error_code = getattr(exc, "code", "comfyui_prompt_rejected")
                generation.error_message = getattr(
                    exc, "message", "The workflow could not be dispatched to ComfyUI."
                )
                generation.result_errors_json = [
                    {"code": generation.error_code, "message": generation.error_message}
                ]
                generation.completed_at = datetime.now(UTC)
                generation.progress_json = None
                generation.internal_diagnostics_json = {
                    "exception_type": type(exc).__name__,
                    "queue_validation": copy.deepcopy(getattr(exc, "details", {})),
                }
                event = add_generation_event(
                    session,
                    generation,
                    "generation.terminal",
                    {"status": generation.status.value, "error": generation.error_message},
                )
                pending_delete = generation.pending_delete
                owner_id = generation.owner_id
                session.commit()
            return (event, generation, owner_id, pending_delete)

        _values = await _run_blocking(fail_before_start_transaction)
        if _values is None:
            return
        event, generation, owner_id, pending_delete = _values
        self._execution_observations.pop(generation_id, None)
        await self._publish_event_best_effort(event, generation_id=generation_id)
        if pending_delete:

            def fail_before_start_transaction_1(generation: Any = generation) -> Any:
                with self.session_factory() as session:
                    lock_user_state(session)
                    generation = session.get(Generation, generation_id)
                    if generation:
                        self.generations.delete_terminal(session, generation)
                return ()

            _values = await _run_blocking(fail_before_start_transaction_1)
            await self._publish_broker_best_effort(
                owner_id,
                {
                    "id": None,
                    "type": "generation.deleted",
                    "generation_id": generation_id,
                    "created_at": datetime.now(UTC).isoformat(),
                    "payload": {},
                },
                generation_id=generation_id,
            )

    async def _reconcile_startup(self) -> None:
        notifications, prompt_jobs = await _run_blocking(self._prepare_startup_recovery)
        for owner_id, event in notifications:
            generation_id = str(event["generation_id"])
            await self._publish_broker_best_effort(
                owner_id,
                event,
                generation_id=generation_id,
            )
        for generation_id, instance_id, prompt_id in prompt_jobs:
            await self._reconcile_prompt_orphan(generation_id, instance_id, prompt_id)

    async def _reconcile_prompt_orphan(
        self,
        generation_id: str,
        instance_id: str,
        prompt_id: str,
    ) -> None:
        """Settle one durable in-flight prompt this process has no monitor for.

        The same question at startup and while running: is ComfyUI still working on it, did
        it finish while nobody was watching, or did it die? Answering it only at process
        start is what let a row orphaned later hold its queue slot until the next restart.
        """

        try:
            comfyui = self._adapter_for_instance(instance_id)
        except AppError as exc:
            await self._record_reconciliation_error(generation_id, exc)
            await self._finalize(
                generation_id,
                history={},
                outcome="interrupted",
            )
            return
        history = None
        history_reachable = True
        try:
            history = await comfyui.history(prompt_id)
        except Exception:
            history_reachable = False
        terminal = _history_terminal(history)
        if terminal:
            await self._finalize(
                generation_id,
                history=history or {},
                outcome=terminal,
                comfyui=comfyui,
            )
            return
        queue_reachable = True
        try:
            queue = await comfyui.queue()
            queued_ids = _collect_prompt_ids(queue)
        except Exception:
            queue_reachable = False
            queued_ids = set()
        if prompt_id in queued_ids or not (history_reachable and queue_reachable):
            self._start_generation_task(
                generation_id,
                self._monitor(generation_id, prompt_id, comfyui=comfyui),
                name=f"generation-recovered-{generation_id}",
                instance_id=instance_id,
            )
            return
        await asyncio.sleep(self.settings.reconciliation_grace_seconds)
        try:
            history = await self._wait_for_history(
                prompt_id,
                generation_id=generation_id,
                initial_history=history,
                raise_unreachable=True,
                comfyui=comfyui,
            )
            queue = await comfyui.queue()
            queued_ids = _collect_prompt_ids(queue)
        except Exception as exc:
            if isinstance(exc, AppError):
                await self._record_reconciliation_error(generation_id, exc)
            # The service became unavailable during the grace period. Preserve the
            # in-flight state and let the monitor reconcile after connectivity returns.
            self._start_generation_task(
                generation_id,
                self._monitor(generation_id, prompt_id, comfyui=comfyui),
                name=f"generation-recovered-{generation_id}",
                instance_id=instance_id,
            )
            return
        terminal = _history_terminal(history)
        if terminal:
            await self._finalize(
                generation_id,
                history=history or {},
                outcome=terminal,
                comfyui=comfyui,
            )
        elif prompt_id in queued_ids:
            self._start_generation_task(
                generation_id,
                self._monitor(generation_id, prompt_id, comfyui=comfyui),
                name=f"generation-recovered-{generation_id}",
                instance_id=instance_id,
            )
        else:
            await self._finalize(
                generation_id,
                history=history or {},
                outcome="interrupted",
                comfyui=comfyui,
            )

    async def _run_startup_maintenance(self) -> None:
        """Historical retention and remote cleanup must not gate queue readiness."""
        try:
            # Capture legacy source locators before pruning archived artifacts.
            cleanup_jobs = await _run_blocking(self._prepare_terminal_source_cleanup)
            await _run_blocking(self._compact_existing_artifacts)
            for generation_id, instance_id in cleanup_jobs:
                try:
                    adapter = self._adapter_for_instance(instance_id)
                except Exception:
                    adapter = None
                await self._cleanup_comfyui_sources(generation_id, comfyui=adapter)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            # Receipts and archived files remain durable for the next startup.
            logger.error(
                "generation_history_maintenance_failed",
                extra={"exception_class": type(exc).__name__},
            )

    def _prepare_terminal_source_cleanup(self) -> list[tuple[str, str]]:
        """Seed cleanup locators for old rows and return terminal jobs needing cleanup."""

        with self.session_factory() as session:
            generations = list(
                session.scalars(
                    select(Generation)
                    .options(
                        load_only(
                            Generation.id,
                            Generation.comfyui_instance_id,
                            Generation.internal_diagnostics_json,
                        )
                    )
                    .where(Generation.status.in_(TERMINAL_STATUSES))
                )
            )
            jobs: list[tuple[str, str]] = []
            for generation in generations:
                diagnostics = dict(generation.internal_diagnostics_json or {})
                if diagnostics.get("comfyui_source_cleanup_complete") is True:
                    continue
                archived = [
                    reference
                    for value in diagnostics.get("archived_comfyui_sources", [])
                    if isinstance(value, Mapping)
                    and (reference := _cleanup_reference(value)) is not None
                ]
                if not archived:
                    for artifact in session.scalars(
                        select(Artifact).where(Artifact.generation_id == generation.id)
                    ):
                        reference = _cleanup_reference(
                            {
                                "filename": artifact.source_filename,
                                "subfolder": artifact.source_subfolder or "",
                                "type": artifact.source_type or "output",
                            }
                        )
                        if reference is not None and reference not in archived:
                            archived.append(reference)
                diagnostics["archived_comfyui_sources"] = archived
                diagnostics["comfyui_source_cleanup_complete"] = False
                generation.internal_diagnostics_json = diagnostics
                # A row that never reached a worker (historical or interrupted
                # before dispatch) still gets its cleanup attempted on the primary.
                jobs.append(
                    (
                        generation.id,
                        str(generation.comfyui_instance_id or self.image_pool.primary_id),
                    )
                )
            session.commit()
            return jobs

    def _compact_existing_artifacts(self) -> None:
        """Apply compact retention to generations created before this policy was enabled."""

        pruned_paths: list[str] = []
        with self.session_factory() as session:
            generations = list(
                session.scalars(
                    select(Generation)
                    .options(
                        load_only(
                            Generation.id,
                            Generation.status,
                            Generation.canonical_artifact_id,
                            Generation.final_artifact_count,
                            Generation.best_available_artifact_id,
                            Generation.artifact_count,
                        )
                    )
                    # Active generations now run concurrently with maintenance;
                    # their execution/finalization owns artifact retention.
                    .where(Generation.status.in_(TERMINAL_STATUSES))
                )
            )
            for generation in generations:
                artifacts = list(
                    session.scalars(
                        select(Artifact)
                        .where(Artifact.generation_id == generation.id)
                        .order_by(Artifact.sequence, Artifact.batch_index, Artifact.available_at)
                    )
                )
                images = [artifact for artifact in artifacts if artifact.kind == "image"]
                if not images:
                    continue
                keep: list[Artifact]
                if generation.status == GenerationStatus.SUCCEEDED:
                    finals = [artifact for artifact in images if artifact.role == "final"]
                    fallback = _best_native_image(images)
                    keep = finals or ([fallback] if fallback is not None else [])
                elif generation.status in TERMINAL_STATUSES:
                    cancelled = generation.status in {
                        GenerationStatus.CANCELLED_WITH_ARTIFACTS,
                        GenerationStatus.CANCELLED_WITHOUT_ARTIFACTS,
                    }
                    eligible = [
                        artifact
                        for artifact in images
                        if (artifact.usable_on_cancel if cancelled else artifact.usable_on_failure)
                    ]
                    best = _best_native_image(eligible)
                    keep = [best] if best is not None else []
                else:
                    latest_sequence = max(artifact.sequence for artifact in images)
                    keep = [artifact for artifact in images if artifact.sequence == latest_sequence]
                retained = {artifact.id for artifact in keep if artifact is not None}
                for artifact in images:
                    if artifact.id in retained:
                        continue
                    pruned_paths.extend(
                        path for path in (artifact.storage_path, artifact.thumbnail_path) if path
                    )
                    session.delete(artifact)
                session.flush()
                retained_images = [artifact for artifact in keep if artifact is not None]
                presentation = _best_native_image(retained_images)
                if generation.status == GenerationStatus.SUCCEEDED:
                    finals = [artifact for artifact in retained_images if artifact.role == "final"]
                    finals.sort(key=lambda item: (item.sequence, item.batch_index))
                    for artifact in retained_images:
                        artifact.canonical = artifact in finals
                        artifact.best_available = bool(
                            presentation and artifact.id == presentation.id
                        )
                        artifact.state = (
                            ArtifactState.FINAL
                            if artifact in finals
                            else ArtifactState.BEST_AVAILABLE
                        )
                    generation.canonical_artifact_id = finals[0].id if finals else None
                    generation.final_artifact_count = len(finals)
                else:
                    for artifact in retained_images:
                        artifact.canonical = False
                        artifact.best_available = bool(
                            presentation and artifact.id == presentation.id
                        )
                        if generation.status in TERMINAL_STATUSES:
                            artifact.state = ArtifactState.BEST_AVAILABLE
                    generation.canonical_artifact_id = None
                    generation.final_artifact_count = 0
                generation.best_available_artifact_id = (
                    presentation.id if presentation is not None else None
                )
                generation.artifact_count = (
                    session.scalar(
                        select(func.count())
                        .select_from(Artifact)
                        .where(Artifact.generation_id == generation.id)
                    )
                    or 0
                )
            session.commit()
        self.assets.delete_paths(pruned_paths)

    def _prepare_startup_recovery(self) -> RecoveryPlan:
        """Build a primitive recovery plan without loading generation JSON payloads."""

        with self.session_factory() as session:
            notifications: list[RecoveryNotification] = []
            configured_ids = tuple(self.comfyui_instances.configured_ids)
            # A queued image is never bound to one runtime: the claim transaction
            # re-binds it. Release every pin an image worker can still execute,
            # whether that runtime was removed, is merely unhealthy, or was
            # recorded before pooled execution existed.
            orphaned_queued = list(
                session.execute(
                    select(
                        Generation.id,
                        Generation.owner_id,
                        Generation.comfyui_instance_id,
                        Generation.comfyui_instance_label,
                    ).where(
                        Generation.status == GenerationStatus.QUEUED,
                        Generation.comfyui_instance_id.is_not(None),
                    )
                )
            )
            releasable: set[str] = set()
            if orphaned_queued:
                orphan_ids = [str(row.id) for row in orphaned_queued]
                for member in self.image_pool.member_ids:
                    releasable.update(
                        str(value)
                        for value in session.scalars(
                            select(Generation.id).where(
                                Generation.id.in_(orphan_ids),
                                self.image_pool.eligible_clause(member),
                            )
                        )
                    )
            for row in orphaned_queued:
                generation_id = str(row.id)
                owner_id = str(row.owner_id)
                instance_label = row.comfyui_instance_label or row.comfyui_instance_id
                configured = row.comfyui_instance_id in configured_ids
                if generation_id in releasable:
                    session.execute(
                        update(Generation)
                        .where(Generation.id == generation_id)
                        .values(
                            comfyui_instance_id=None,
                            comfyui_instance_label=None,
                            progress_json=None,
                        )
                    )
                    event = GenerationEvent(
                        generation_id=generation_id,
                        owner_id=owner_id,
                        event_type="generation.requeued",
                        payload_json={
                            "reason": (
                                "The generation returned to the image worker pool."
                                if configured
                                else f"{instance_label} is no longer configured. "
                                "The generation returned to the image worker pool."
                            )
                        },
                        created_at=datetime.now(UTC),
                    )
                    session.add(event)
                    session.flush()
                    notifications.append((owner_id, event_payload(event)))
                    continue
                if configured:
                    # Its own runtime remains configured; leave it pinned so the
                    # dispatcher can still rescue it there.
                    continue
                message = (
                    f"{instance_label} is no longer configured. "
                    "The generation was not redirected to another runtime."
                )
                session.execute(
                    update(Generation)
                    .where(Generation.id == generation_id)
                    .values(
                        status=GenerationStatus.FAILED_WITHOUT_ARTIFACTS,
                        error_code="comfyui_instance_unconfigured",
                        error_message=message,
                        result_errors_json=[
                            {
                                "code": "comfyui_instance_unconfigured",
                                "message": message,
                            }
                        ],
                        completed_at=datetime.now(UTC),
                        progress_json=None,
                    )
                )
                event = GenerationEvent(
                    generation_id=generation_id,
                    owner_id=owner_id,
                    event_type="generation.terminal",
                    payload_json={
                        "status": GenerationStatus.FAILED_WITHOUT_ARTIFACTS.value,
                        "error": message,
                    },
                    created_at=datetime.now(UTC),
                )
                session.add(event)
                session.flush()
                notifications.append((owner_id, event_payload(event)))

            in_flight = list(
                session.execute(
                    select(
                        Generation.id,
                        Generation.owner_id,
                        Generation.status,
                        Generation.comfyui_instance_id,
                        Generation.comfyui_prompt_id,
                    ).where(
                        Generation.status.in_(
                            [
                                GenerationStatus.DISPATCHING,
                                GenerationStatus.RUNNING,
                                GenerationStatus.CANCEL_REQUESTED,
                            ]
                        )
                    )
                )
            )
            prompt_jobs: list[tuple[str, str, str]] = []
            for generation_id, owner_id, status, instance_id, prompt_id in in_flight:
                generation_id = str(generation_id)
                owner_id = str(owner_id)
                if not prompt_id:
                    if status == GenerationStatus.CANCEL_REQUESTED:
                        session.execute(
                            update(Generation)
                            .where(Generation.id == generation_id)
                            .values(
                                status=GenerationStatus.CANCELLED_WITHOUT_ARTIFACTS,
                                completed_at=datetime.now(UTC),
                            )
                        )
                    else:
                        session.execute(
                            update(Generation)
                            .where(Generation.id == generation_id)
                            .values(
                                status=GenerationStatus.QUEUED,
                                submitted_graph_json=None,
                                submitted_graph_sha256=None,
                                progress_json=None,
                                comfyui_instance_id=None,
                                comfyui_instance_label=None,
                            )
                        )
                        event = GenerationEvent(
                            generation_id=generation_id,
                            owner_id=owner_id,
                            event_type="generation.requeued",
                            payload_json={"reason": "Recovered before ComfyUI submission."},
                            created_at=datetime.now(UTC),
                        )
                        session.add(event)
                        session.flush()
                        notifications.append((owner_id, event_payload(event)))
                else:
                    # A submitted prompt always recorded its worker; a row from
                    # before pooled execution falls back to the primary so its
                    # history can still be reconciled.
                    prompt_jobs.append(
                        (
                            generation_id,
                            str(instance_id or self.image_pool.primary_id),
                            str(prompt_id),
                        )
                    )
            session.commit()
            return tuple(notifications), tuple(prompt_jobs)

    async def _health_loop(self) -> None:
        """Probe the external services on a fixed interval for the lifetime of the worker.

        One pass that raises — the database locked by a longer transaction, an instance answering
        something no client expected — is logged and retried on the next tick, the way the
        dispatcher treats a failed iteration. The rows it was about to write keep their previous
        values, which the API reports as stale, instead of freezing forever behind a task nobody is
        watching; a monitor that ended for good is restarted by :meth:`_supervise_monitor`.
        """

        while not self._stop.is_set():
            try:
                await self._health_pass()
                self._mark_monitor_activity("external-health-monitor")
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self._record_monitor_failure("external-health-monitor", exc)
                logger.exception(
                    "external_health_pass_failed",
                    extra={
                        "consecutive_failures": int(
                            self._monitor_record("external-health-monitor")["consecutive_failures"]
                        ),
                        "exception_class": type(exc).__name__,
                        "interval_seconds": self.settings.external_health_interval_seconds,
                    },
                )
            if self._stop.is_set():
                return
            try:
                await asyncio.wait_for(
                    self._stop.wait(), timeout=self.settings.external_health_interval_seconds
                )
            except TimeoutError:
                continue

    async def _health_pass(self) -> None:
        """One round of external probes, each result persisted as soon as it is known."""

        instances = getattr(self, "comfyui_instances", None)
        if instances is None:
            # Compatibility for the isolated health-loop unit test that constructs a worker
            # without __init__. Production always follows the per-instance path below.
            comfy_available, comfy_message = await self.comfyui.health()
            ollama_available, ollama_message = await self.ollama.status()
            await self._record_ollama_status(ollama_available, ollama_message)
            catalog_loading, should_refresh_catalog = await _run_blocking(
                self._comfy_recovery_state,
                comfy_available,
            )
            catalog_refreshed = False
            legacy_catalog_failure_message: str | None = None
            if should_refresh_catalog:
                try:
                    await self.generations.registry.refresh()
                    catalog_refreshed = True
                except Exception:
                    logger.exception("workflow_catalog_recovery_refresh_failed")
                    legacy_catalog_failure_message = (
                        "ComfyUI source discovery failed during recovery."
                    )
            if not catalog_refreshed and not catalog_loading:
                await _run_blocking(
                    self._persist_service_health,
                    "comfyui",
                    False if legacy_catalog_failure_message else comfy_available,
                    legacy_catalog_failure_message or comfy_message,
                )
            return

        health_results = await asyncio.gather(
            self.ollama.status(),
            *(self._adapter_for_instance(config.id).health() for config in instances.configs),
        )
        ollama_available, ollama_message = health_results[0]
        await self._record_ollama_status(ollama_available, ollama_message)
        comfy_health = {
            config.id: health_results[index]
            for index, config in enumerate(instances.configs, start=1)
        }
        for instance_id, (available, message) in comfy_health.items():
            await _run_blocking(
                self._persist_instance_health,
                instance_id,
                available,
                message,
            )
        for instance_id, (available, message) in comfy_health.items():
            catalog_loading, should_refresh_catalog = await _run_blocking(
                self._comfy_recovery_state,
                available,
                instance_id,
            )
            if should_refresh_catalog:
                try:
                    await self.generations.registry.refresh(instance_id)
                except Exception as exc:
                    # The registry persists what it learned about the catalog on its own; the
                    # execution probe above stays as measured, because a failed discovery is not a
                    # failed runtime. Only the pass must survive it.
                    self._record_monitor_failure("external-health-monitor", exc)
                    logger.exception(
                        "workflow_catalog_recovery_refresh_failed",
                        extra={"instance_id": instance_id},
                    )
            elif not catalog_loading and not available:
                await _run_blocking(self.generations.registry.record_offline, instance_id, message)

    def _comfy_recovery_state(
        self, comfy_available: bool, instance_id: str | None = None
    ) -> tuple[bool, bool]:
        """Read the small cached state needed to decide whether catalog recovery is due."""

        with self.session_factory() as session:
            previous_comfy = (
                self.generations.registry.catalog_health(session, instance_id)
                if instance_id
                else session.get(ServiceHealth, "comfyui")
            )
            catalog_state = (
                previous_comfy.capabilities_json.get("catalog_state") if previous_comfy else None
            )
            catalog_loading = catalog_state == "loading"
            should_refresh_catalog = (
                not catalog_loading
                and comfy_available
                and (
                    previous_comfy is None
                    or not previous_comfy.available
                    or catalog_state in {"unavailable", "cached_offline"}
                )
            )
            return catalog_loading, should_refresh_catalog

    async def _router_watch_loop(self) -> None:
        """Follow the LLM Router for the process lifetime; never fail application startup.

        A failure is reported rather than swallowed, because the supervisor is what starts the
        subscription again. While it is away the request path still reads the document before each
        request, so what dying silently costs is a catalog that never refreshes again.
        """

        await self.ollama.watch_router(self._stop, on_change=self._on_router_change)

    async def _on_router_change(self, _doc: dict[str, Any]) -> None:
        """Persist the Prompt Assistant row as soon as the router's document changes."""

        self._mark_monitor_activity("llm-router-subscriber")
        await self._persist_ollama_status()

    async def _persist_ollama_status(self) -> None:
        try:
            available, message = await self.ollama.status()
            await self._record_ollama_status(available, message)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("ollama_status_persist_failed", exc_info=True)

    def _ollama_status_lock(self) -> asyncio.Lock:
        # Created per event loop: the worker may outlive one test client's loop.
        loop = asyncio.get_running_loop()
        lock: asyncio.Lock | None = getattr(self, "_ollama_lock", None)
        if lock is None or getattr(self, "_ollama_lock_loop", None) is not loop:
            lock = asyncio.Lock()
            self._ollama_lock = lock
            self._ollama_lock_loop = loop
        return lock

    async def _record_ollama_status(self, available: bool, message: str | None) -> None:
        """Persist the Prompt Assistant row; the health loop and router changes take turns."""

        async with self._ollama_status_lock():
            await _run_blocking(self._persist_service_health, "ollama", available, message)
            capabilities = await self._ollama_capabilities(available)
            if capabilities is not None:
                await _run_blocking(self._persist_service_capabilities, "ollama", capabilities)

    async def _ollama_capabilities(self, available: bool) -> dict[str, Any] | None:
        """The chosen models and their capabilities (vision, fallback) for the assistant row.

        They come from the router's current capabilities document, which the subscriber keeps
        current, so each health pass reads it without a per-pass ``/api/tags`` probe. The published
        catalog travels with them, which is what the control panel's model list is built from. An
        empty result clears it too, so a panel never offers a model the failed probe cannot confirm.
        """

        probe = getattr(self.ollama, "capabilities", None)
        if probe is None:
            return None
        try:
            result = await probe()
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("ollama_capability_probe_failed", exc_info=True)
            return {"vision": False, "capabilities": [], "router": None, "catalog": None}
        if not isinstance(result, dict):
            return {"vision": False, "capabilities": [], "router": None, "catalog": None}
        return result if available else {**result, "vision": False}

    def _persist_service_health(
        self,
        service: str,
        available: bool,
        message: str | None,
    ) -> None:
        """Persist one service probe in a short thread-confined transaction."""

        with self.session_factory() as session:
            self._set_health(session, service, available, message)
            session.commit()

    def _persist_service_capabilities(self, service: str, capabilities: dict[str, Any]) -> None:
        with self.session_factory() as session:
            health = session.get(ServiceHealth, service)
            merged = {**((health.capabilities_json or {}) if health else {}), **capabilities}
            # Write only on change: the health loop runs often and SQLite has one writer.
            if health is not None and merged != (health.capabilities_json or {}):
                health.capabilities_json = merged
                session.commit()

    def _persist_instance_health(
        self,
        instance_id: str,
        available: bool,
        message: str | None,
    ) -> None:
        """Persist one configured ComfyUI target's independent probe result."""

        with self.session_factory() as session:
            self._set_instance_health(session, instance_id, available, message)
            session.commit()

    @staticmethod
    def _set_instance_health(
        session: Session,
        instance_id: str,
        available: bool,
        message: str | None,
    ) -> None:
        health = session.get(ComfyUIInstanceHealth, instance_id)
        if health is None:
            health = ComfyUIInstanceHealth(instance_id=instance_id)
            session.add(health)
        health.available = available
        health.message = message
        health.checked_at = datetime.now(UTC)

    @staticmethod
    def _set_health(session: Session, service: str, available: bool, message: str | None) -> None:
        health = session.get(ServiceHealth, service)
        if health is None:
            health = ServiceHealth(service=service)
            session.add(health)
        health.available = available
        health.message = message
        health.checked_at = datetime.now(UTC)


def _release_worker(generation: Generation) -> None:
    """Return an image generation to the pool by clearing its worker pin."""

    generation.comfyui_instance_id = None
    generation.comfyui_instance_label = None


def _finite_number(value: Any) -> int | float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return value if math.isfinite(value) else None


def _safe_node_id(value: Any) -> str | None:
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        return None
    normalized = str(value).strip()
    return normalized if normalized and len(normalized) <= 100 else None


def _runtime_node_identities(
    data: Mapping[str, Any],
    *,
    fallback_node_id: str | None = None,
) -> dict[str, str | None]:
    return {
        "node_id": _safe_node_id(data.get("node_id", data.get("node", fallback_node_id))),
        "display_node_id": _safe_node_id(data.get("display_node_id", data.get("display_node"))),
        "real_node_id": _safe_node_id(data.get("real_node_id")),
        "parent_node_id": _safe_node_id(data.get("parent_node_id")),
    }


def _progress_node_key(identities: Mapping[str, str | None]) -> str | None:
    return next(
        (
            value
            for value in (
                identities.get("display_node_id"),
                identities.get("real_node_id"),
                identities.get("node_id"),
            )
            if isinstance(value, str) and value
        ),
        None,
    )


def _progress_snapshot_node_key(snapshot: Mapping[str, Any] | None) -> str | None:
    if not isinstance(snapshot, Mapping):
        return None
    return _progress_node_key(
        {
            "node_id": _safe_node_id(snapshot.get("node_id")),
            "display_node_id": _safe_node_id(snapshot.get("display_node_id")),
            "real_node_id": _safe_node_id(snapshot.get("real_node_id")),
            "parent_node_id": _safe_node_id(snapshot.get("parent_node_id")),
        }
    )


def _progress_snapshot(
    *,
    kind: Literal["indeterminate", "node"],
    label: str,
    identities: Mapping[str, str | None],
    value: int | float | None = None,
    maximum: int | float | None = None,
    fraction: float | None = None,
) -> dict[str, Any]:
    return {
        "kind": kind,
        "node_id": identities.get("node_id"),
        "display_node_id": identities.get("display_node_id"),
        "real_node_id": identities.get("real_node_id"),
        "parent_node_id": identities.get("parent_node_id"),
        "label": label,
        "value": value,
        "maximum": maximum,
        "fraction": fraction,
        "updated_at": datetime.now(UTC).isoformat(),
    }


def _same_progress_snapshot(
    left: Mapping[str, Any] | None,
    right: Mapping[str, Any] | None,
) -> bool:
    if not isinstance(left, Mapping) or not isinstance(right, Mapping):
        return left is None and right is None
    keys = {
        "kind",
        "node_id",
        "display_node_id",
        "real_node_id",
        "parent_node_id",
        "label",
        "value",
        "maximum",
        "fraction",
    }
    return all(left.get(key) == right.get(key) for key in keys)


def _safe_progress_label(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = re.sub(r"\s+", " ", value).strip()
    if not normalized:
        return None
    return normalized[:120]


def _history_terminal(history: Mapping[str, Any] | None) -> str | None:
    if not history:
        return None
    status = history.get("status", {})
    if isinstance(status, str):
        status_text = status.casefold()
        completed = status_text in {"success", "completed", "error", "failed", "cancelled"}
    elif isinstance(status, Mapping):
        status_text = str(status.get("status_str", status.get("status", ""))).casefold()
        completed = bool(status.get("completed", False))
    else:
        return None
    if history_status_indicates_interruption(status):
        return "cancelled"
    if not completed and status_text not in {
        "success",
        "error",
        "failed",
        "cancelled",
        "canceled",
        "interrupted",
    }:
        return None
    if status_text in {"success", "completed"}:
        return "success"
    if status_text in {"cancelled", "canceled", "interrupted"}:
        return "cancelled"
    return "failed"


def _persistence_failure_key(file_output: NativeFileOutput) -> dict[str, Any]:
    return {
        "output_id": file_output.output_id,
        "node_id": file_output.node_id,
        "batch_index": file_output.batch_index,
        "filename": file_output.reference.get("filename"),
        "subfolder": file_output.reference.get("subfolder", ""),
        "type": file_output.reference.get("type", "output"),
    }


def _failure_status(exc: Exception) -> dict[str, int]:
    """Record the HTTP status of a retrieval failure when the transport exposed one.

    Only a definitively absent source justifies re-executing a job that ComfyUI already
    reported as successful, so the status has to survive into the diagnostics.
    """

    status = getattr(getattr(exc, "response", None), "status_code", None)
    return {"status": int(status)} if isinstance(status, int) else {}


def _sources_were_absent(failures: Any) -> bool:
    """True when every recorded persistence failure was a missing ComfyUI source."""

    if not isinstance(failures, list) or not failures:
        return False
    return all(
        isinstance(failure, Mapping) and failure.get("status") == HTTPStatus.NOT_FOUND
        for failure in failures
    )


def _cached_node_count(raw_history: Mapping[str, Any]) -> int:
    """Count the nodes ComfyUI reported as served from its execution cache."""

    status = raw_history.get("status")
    if not isinstance(status, Mapping):
        return 0
    total = 0
    for message in status.get("messages") or []:
        if (
            isinstance(message, (list, tuple))
            and len(message) > 1
            and message[0] == "execution_cached"
            and isinstance(message[1], Mapping)
        ):
            nodes = message[1].get("nodes")
            if isinstance(nodes, list):
                total += len(nodes)
    return total


def _cleanup_reference(reference: Mapping[str, Any]) -> dict[str, str] | None:
    filename = reference.get("filename")
    subfolder = reference.get("subfolder", "")
    storage_type = reference.get("type", "output")
    if (
        not isinstance(filename, str)
        or not filename
        or not isinstance(subfolder, str)
        or storage_type not in {"output", "temp"}
    ):
        return None
    return {"filename": filename, "subfolder": subfolder, "type": str(storage_type)}


def _source_cleanup_warning() -> dict[str, str]:
    return {
        "code": "comfyui_source_cleanup_failed",
        "message": (
            "The result is safely stored by the frontend, but its ComfyUI source file could "
            "not yet be removed. Cleanup will retry after restart."
        ),
    }


def _artifact_requires_persistence(file_output: NativeFileOutput) -> bool:
    """Only a declared final file in durable ComfyUI storage is success-critical."""

    return (
        file_output.declared
        and file_output.role == "final"
        and file_output.reference.get("type", "output") in {"input", "output"}
    )


def _artifact_sequence(file_output: NativeFileOutput) -> int:
    """Rank authored roles while retaining manifest declaration order within each role."""

    role_rank = {
        "unmapped": 0,
        "auxiliary": 1,
        "preview": 2,
        "comparison": 3,
        "final": 4,
    }.get(file_output.role, 0)
    return role_rank * 1_000 + max(0, file_output.sequence)


def _is_better_presentation_candidate(candidate: Artifact, current: Artifact) -> bool:
    """Advance to a later authored stage without replacing its stable batch-zero image."""

    return candidate.sequence > current.sequence or (
        candidate.sequence == current.sequence
        and candidate.batch_index == 0
        and current.batch_index != 0
    )


def _optional_persistence_warning(failure: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "code": "optional_artifact_unavailable",
        "message": (
            "An optional ComfyUI file could not be archived; its native reference remains "
            "available in the result history."
        ),
        "output_id": failure.get("output_id"),
        "node_id": failure.get("node_id"),
        "reference": {
            "filename": failure.get("filename"),
            "subfolder": failure.get("subfolder", ""),
            "type": failure.get("type", "output"),
        },
    }


def _best_native_image(artifacts: list[Artifact]) -> Artifact | None:
    """Prefer authored roles and durable files while keeping batch zero presentation-stable."""

    images = [artifact for artifact in artifacts if artifact.kind == "image"]
    if not images:
        return None

    def emitted_score(artifact: Artifact) -> float:
        return artifact.emitted_at.timestamp() if artifact.emitted_at else 0.0

    role_rank = {"unmapped": 0, "auxiliary": 1, "preview": 2, "comparison": 3, "final": 4}
    storage_rank = {"temp": 0, "input": 1, "output": 2}
    return max(
        images,
        key=lambda artifact: (
            role_rank.get(artifact.role, 0),
            storage_rank.get(artifact.source_type or "", 0),
            artifact.sequence,
            artifact.batch_index == 0,
            emitted_score(artifact),
        ),
    )


def _collect_prompt_ids(value: Any) -> set[str]:
    result: set[str] = set()
    if isinstance(value, Mapping):
        for key, item in value.items():
            if key in {"prompt_id", "id"} and isinstance(item, str):
                result.add(item)
            result.update(_collect_prompt_ids(item))
    elif isinstance(value, list):
        # ComfyUI queue entries are commonly positional arrays where element 1
        # is the prompt_id: [queue_number, prompt_id, graph, ...].
        if len(value) > 1 and isinstance(value[1], str):
            result.add(value[1])
        for item in value:
            result.update(_collect_prompt_ids(item))
    return result
