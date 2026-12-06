from __future__ import annotations

import asyncio
import contextlib
import functools
import hashlib
import json
import logging
import secrets
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from dataclasses import field as dataclass_field
from typing import Any, Literal

import httpx

from ..config import Settings
from ..domain.expectations import (
    Evaluation,
    evaluation_schema,
    validate_evaluation,
    vision_instruction,
)
from ..domain.prompt_instructions import (
    DEFAULT_PROMPT_INSTRUCTIONS,
    DEFAULT_VISION_CHECK_INSTRUCTIONS,
)
from ..errors import AppError
from .llm_router import (
    CLIENT_NAME,
    CLIENT_NAME_HEADER,
    FALLBACK,
    PIN_ABSENT,
    PIN_OFFLINE,
    PIN_OK,
    PIN_UNSUPPORTED,
    REASONING_DEFAULT,
    REASONING_OFF,
    RETRY,
    UNAVAILABLE,
    WAIT,
    ChangeListener,
    RouterWatch,
    accepting_requests,
    catalog_models,
    catalog_view,
    classify_error,
    entry_has_features,
    error_code,
    model_for,
    pick_from_catalog,
    pin_status,
    resolve_from_catalog,
    thinking_value,
)

CANDIDATE_SEED_MAXIMUM = 2**31 - 1
MAX_REFINE_ATTEMPTS = 3
MAX_CREATE_ATTEMPTS = 3
MAX_CREATE_EXCLUSIONS = 8
MAX_REFINE_CHAIN_EXCLUSIONS = 8
# A one-shot refinement starts conservatively so it stays faithful to the current prompt, then
# escalates when a candidate fails to apply the direction. Replaying a production refinement that
# returned its input verbatim stayed unchanged at temperatures 0.1 and 0.5 and changed at 1.0.
REFINE_TEMPERATURES = (0.1, 0.7, 1.0)
# A chained automatic refinement feeds each output back as the next input, so it starts warmer
# to keep the sequence moving instead of converging on a fixed point.
CHAINED_REFINE_TEMPERATURES = (0.7, 1.0, 1.0)
REFINE_RETRY_FEEDBACK = (
    "Your previous answer did not apply the creative direction: it repeated the current prompt "
    "or an earlier result. Apply the creative direction now and return a prompt that differs "
    "from them."
)
# Transient router failures (other 5xx, 408, 429, connection errors, malformed JSON) retry the
# same service. SERVICE_OFFLINE, BACKEND_UNAVAILABLE and MODEL_NOT_FOUND choose again at once and
# never consume these attempts (docs/llm-router-contract.md section 10).
MAX_GENERATE_ATTEMPTS = 3
GENERATE_RETRY_BASE_SECONDS = 0.25
RETRYABLE_GENERATE_STATUS_CODES = frozenset({408, 425, 429, 500, 502, 503, 504})
# BACKEND_DRAINING, MAINTENANCE_MODE and a draining capabilities document wait with this backoff
# for at least Settings.ollama_router_wait_seconds (ten minutes), then choose the model again.
ROUTER_WAIT_INITIAL_SECONDS = 2.0
ROUTER_WAIT_MAX_SECONDS = 30.0
# The reasoning effort the Creative Direction panel's Thinking mode checkbox asks for when it is
# **checked**. It is sent only to a model that lists it in metadata.reasoning.efforts; otherwise
# the closest listed effort, or true, is sent instead (llm_router.thinking_value).
THINKING_EFFORT = "xhigh"
# The effort it asks for when it is **unchecked**: the model's own default reasoning effort, not
# "no reasoning". A user who leaves the box unticked has expressed no opinion about reasoning, so
# they get whatever the served model gives by default; only the application's own recovery steps
# below switch reasoning off. The checkbox has never been an on/off switch for reasoning, and
# sending False for it asked for something the user never chose (docs/llm-router-contract.md,
# "Thinking mode is an effort choice").
UNCHECKED_EFFORT = REASONING_DEFAULT
# The effort of the application's deliberate no-thinking recovery steps: the composition ladder's
# final fallback and the vision scorer's redraws. These are internal recovery, not a user choice,
# and they are the only requests that resolve to a genuine "no reasoning".
RECOVERY_EFFORT = REASONING_OFF
# Ollama's generated-token allowance is shared by thinking and final output. Creative prompt
# composition therefore starts with enough room for reasoning and escalates deterministically if
# the upstream answer reports that it exhausted the allowance before completing the schema.
#
# The ceiling comes from measurement on the live router (2026-11-24): with a realistic
# ~9,800-character instruction the default effort spent 20,180 generated tokens and xhigh 16,818
# before emitting the constrained object, so nothing below 32,768 can serve that request at any
# effort, and the router's output_limit_policy "reject" answers an over-length structured output
# with an HTTP 502 instead of a truncated success.
OUTPUT_TOKEN_BUDGETS = (2_048, 4_096, 8_192, 16_384, 32_768)
# Estimated input tokens per allowance token to start a thinking ladder with. Measured traces ran
# 4.5-6.8 estimated input tokens per rung on 2026-11-24 (a 9,819-character instruction needed
# 32,768), and the estimate is deliberately generous because a rung that is too small burns its
# whole allowance before failing: starting one rung high costs nothing on a request that would
# have completed anyway, starting one rung low costs the full failing allowance.
REASONING_ALLOWANCE_MULTIPLIER = 10
# Wall-clock ceiling for one composition's allowance escalation, counted across every candidate
# and rung rather than per request (the socket timeout is far longer, at 900 s read). Measured on
# 2026-11-24 a completing composition costs 159-166 s at 32,768 tokens, and a rung that overflows
# costs allowance ÷ ~120 tokens/s, so this bounds a request at "one full ladder at the ceiling,
# plus the no-thinking fallback" instead of letting three candidates stack up a quarter of an
# hour of router time on one user click.
OUTPUT_BUDGET_WALL_CLOCK_SECONDS = 420.0
# Fields an upstream answer can report a reached output limit in: the Ollama route's
# ``done_reason``, and the router's ``finish_reason`` / ``x_router.stop_reason``.
_LENGTH_FIELDS: tuple[str, ...] = ("done_reason", "finish_reason", "stop_reason")
# The ``done_reason`` this client records for an answer that reached its output limit, accepted
# as ``done_reason: "length"`` or reported as an over-length rejection.
_LENGTH_DONE_REASON = "length"
# The ``done_reason`` this client records for an upstream answer that carried no content at all
# (:func:`_empty_upstream_answer`). It is a different permanent failure from ``length`` -- the
# engine emitted nothing rather than running out of room -- so the two stay distinguishable in
# diagnostics, in the run record and in what the user is told, while both advance the plan.
_EMPTY_ANSWER_DONE_REASON = "empty"
# The ``failure_kind`` recorded for a rung whose upstream answer carried nothing. It names the
# cause in the run record and in the log; ``_EMPTY_ANSWER_DONE_REASON`` is what the answer's own
# ``done_reason`` says, and the two are deliberately different strings.
_EMPTY_ANSWER_FAILURE_KIND = "empty_answer"
# Every field an answer can carry text in, in either shape this client accepts: a rejected
# request's ``partial_response``, and an accepted answer's ``response`` / ``thinking`` or the
# chat ``message`` they are normalized from.
_ANSWER_TEXT_SOURCES: tuple[tuple[str, str], ...] = (
    ("", "response"),
    ("", "thinking"),
    ("message", "content"),
    ("message", "thinking"),
    ("partial_response", "content"),
    ("partial_response", "reasoning_content"),
)
# The ``AppError`` codes one rung of the allowance ladder can raise when its request never
# produced an answer at all: the router answered 5xx until the bounded retries ran out, the
# connection never opened, or the read timed out. Those are this rung's failure and not the
# request's, so the ladder advances instead of the exception ending the whole composition. A
# rung that *did* answer with something unusable (``ollama_generate_invalid_json``,
# ``ollama_generate_incomplete``) keeps reporting itself, because that is an answer about the
# payload rather than a request that went nowhere.
RUNG_TRANSPORT_CODES = frozenset(
    {
        "ollama_generate_unavailable",
        "ollama_generate_timeout",
        "ollama_generate_transport_error",
    }
)
# The ``failure_kind`` values a rung diagnostic carries when its request never answered, as
# opposed to an answer that arrived and was permanently unusable (``length``, ``empty_answer``).
TRANSPORT_FAILURE_KINDS = frozenset(
    {"http_status", "timeout", "transport", "invalid_json", "incomplete"}
)
# Vision scoring is a judgement, not a creative draw: sample conservatively and redraw a
# structurally invalid score sheet with the next seed.
MAX_VISION_CANDIDATES = 3
VISION_TEMPERATURE = 0.1
# A non-NSFW model that declines a request, or answers with output that fails the JSON schema,
# is reported plainly and never retried in a loop (contract section 5).
DECLINE_CODES = frozenset({"MALFORMED_STRUCTURED_OUTPUT", "EMPTY_UPSTREAM_RESPONSE"})
_REFUSAL_OPENINGS = (
    "i can't",
    "i cannot",
    "i can not",
    "i won't",
    "i will not",
    "i'm sorry",
    "i am sorry",
    "sorry,",
    "sorry but",
    "i'm unable",
    "i am unable",
    "i'm not able",
    "i am not able",
    "i must decline",
    "i apologize",
    "i'm afraid i",
    "i am afraid i",
    "i refuse",
    "as an ai",
    "unfortunately, i",
    "i'm not comfortable",
    "i am not comfortable",
    "i don't feel comfortable",
    "i do not feel comfortable",
)
CandidateSeedResolver = Callable[[int, int], int]
GenerateRetrySleeper = Callable[[float], Awaitable[None]]
# Waits up to the given seconds while the router drains; returns the seconds actually waited,
# or None for the full interval.
RouterWaiter = Callable[[float], Awaitable[float | None]]
SelectionMode = Literal["selected", "wait", "unavailable"]

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class RouterSelection:
    """The service chosen for one request from the current capabilities document.

    ``fallback`` is true when the assistant is not on the model its account or instance asked
    for: a non-NSFW model under ``CIF_OLLAMA_NSFW=prefer``, a later name under
    ``CIF_OLLAMA_SELECTION=named``, or the automatic service that answered instead of a pinned
    one. ``model`` is the catalog entry for the service (limits and capabilities); it is never
    persisted, because it can carry the canonical model ID. ``pinned_service`` is set whenever an
    account's Creative Direction override took part in the choice, honored or not.
    """

    outcome: SelectionMode
    service: str | None = None
    nsfw: bool | None = None
    fallback: bool = False
    reason: str = ""
    configuration_id: str | None = None
    pinned_service: str | None = None
    model: dict[str, Any] | None = dataclass_field(default=None, repr=False, compare=False)

    def public(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "service": self.service,
            "nsfw": self.nsfw,
            "fallback": self.fallback,
            "reason": self.reason,
            "configuration_id": self.configuration_id,
        }
        if self.pinned_service:
            payload["pinned_service"] = self.pinned_service
        return payload


# Why an account's chosen model did not serve this request. The choice is kept either way, so the
# next request uses it again once the router publishes that service.
PIN_FALLBACK_REASONS = {
    PIN_ABSENT: "pinned_service_absent",
    PIN_OFFLINE: "pinned_service_offline",
    PIN_UNSUPPORTED: "pinned_service_cannot_serve",
}


@dataclass(frozen=True)
class ComposeResult:
    prompt: str
    model: str
    raw_response: dict[str, Any]
    duration_ms: int
    service: str | None = None
    fallback: bool = False
    nsfw: bool | None = None
    # Why this service answered: the account's choice, or the automatic choice that answered
    # instead of it. ``pinned_service`` is set whenever the account had chosen one.
    selection_reason: str | None = None
    pinned_service: str | None = None
    # A plain sentence for the user when what they asked for is not what they got: today only
    # that the requested reasoning effort could not finish and the prompt was recovered without
    # reasoning. None when the request was served as asked.
    notice: str | None = None


@dataclass(frozen=True)
class VisionEvaluationResult:
    evaluation: Evaluation
    model: str
    diagnostics: dict[str, Any]
    duration_ms: int
    service: str | None = None
    fallback: bool = False
    selection_reason: str | None = None
    pinned_service: str | None = None


@dataclass(frozen=True)
class GenerateResult:
    data: Any
    status: int
    selection: RouterSelection | None = None
    think: bool | str = False
    # The router marked the answer incomplete because it reached the requested output limit
    # (x_router.status "incomplete", done_reason "length"). It is never accepted as complete.
    incomplete: bool = False
    # The effort this application asked for, kept next to the value actually sent so "xhigh was
    # requested and medium was served" is visible in the diagnostics of a successful run.
    requested_effort: str | None = None
    # The router's error code when it rejected the request outright instead of answering, for the
    # attempts this client escalates rather than retries (an over-length structured output).
    rejection_code: str | None = None


@dataclass(frozen=True)
class _CandidateCompose:
    """One candidate that produced a usable structured prompt.

    ``budget_diagnostics`` holds the metadata-only diagnostics of the attempts
    before the selected one (the thinking escalation levels that overflowed);
    the selected attempt is described by ``selected_budget_attempt`` and
    ``selected_budget`` so callers can reconstruct the exact allowance history.
    """

    final: str
    selected_field: str | None
    data: dict[str, Any]
    status: int
    budget_diagnostics: tuple[dict[str, Any], ...]
    selected_budget_attempt: int
    selected_budget: int
    used_no_thinking_fallback: bool
    # What ended the reasoning rung that made this candidate drop reasoning ("length", "empty",
    # or the failure kind of a request that never answered), so the notice tells the user why.
    fallback_reason: str | None = None
    generated: GenerateResult | None = None


@dataclass
class _RouterWaitBudget:
    """Shared by every wait of one request: a draining document and drain/maintenance codes."""

    limit: float
    waited: float = 0.0
    delay: float = ROUTER_WAIT_INITIAL_SECONDS

    @property
    def exhausted(self) -> bool:
        return self.waited >= self.limit


@dataclass
class _OutputBudgetClock:
    """Wall-clock ceiling for one request's allowance escalation, shared by its candidates.

    Every rung of a thinking ladder costs the router real time — a rung that overflows costs its
    whole allowance — and the composition candidates repeat the ladder, so without a ceiling one
    user click can spend a quarter of an hour of a single-slot router. The clock spans the whole
    request, so a candidate that starts after the ceiling is reached reports the exhaustion
    instead of starting another multi-minute allowance.
    """

    limit: float = OUTPUT_BUDGET_WALL_CLOCK_SECONDS
    monotonic: Callable[[], float] = time.monotonic
    started: float = dataclass_field(default_factory=time.monotonic)
    attempts: int = 0

    def record_attempt(self) -> None:
        self.attempts += 1

    @property
    def elapsed(self) -> float:
        return max(0.0, self.monotonic() - self.started)

    @property
    def exhausted(self) -> bool:
        # The first allowance of a request is always tried: the ceiling bounds *escalation*,
        # never the attempt the user asked for.
        return self.attempts >= 1 and self.elapsed >= self.limit


class _ServiceSlots:
    """Admit at most a service's published ``slots`` concurrent requests, first come first served.

    The router queues extra requests itself; holding them here keeps this client within the
    contract's concurrency guidance (section 7). The capacity is read from the current document
    on every check, so a configuration change applies immediately.
    """

    # Waiters also re-check periodically, so a larger slot count published by a configuration
    # change admits them without a release.
    RECHECK_SECONDS = 1.0

    def __init__(self) -> None:
        self._active: dict[str, int] = {}
        self._queue: dict[str, list[asyncio.Event]] = {}
        self._loop: asyncio.AbstractEventLoop | None = None

    def _bind(self) -> None:
        loop = asyncio.get_running_loop()
        if loop is not self._loop:
            self._loop = loop
            self._active = {}
            self._queue = {}

    def active(self, service: str) -> int:
        return self._active.get(service, 0)

    def _wake_next(self, service: str) -> None:
        queue = self._queue.get(service)
        if queue:
            queue[0].set()

    @asynccontextmanager
    async def hold(self, service: str, capacity: Callable[[], int]) -> AsyncIterator[None]:
        self._bind()
        waiter = asyncio.Event()
        queue = self._queue.setdefault(service, [])
        queue.append(waiter)
        try:
            while queue[0] is not waiter or self._active.get(service, 0) >= max(1, capacity()):
                waiter.clear()
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(waiter.wait(), timeout=self.RECHECK_SECONDS)
        finally:
            queue.remove(waiter)
            self._wake_next(service)
        self._active[service] = self._active.get(service, 0) + 1
        try:
            yield
        finally:
            self._active[service] = max(0, self._active.get(service, 0) - 1)
            self._wake_next(service)


class OllamaAdapter:
    """Prompt Assistant client for the LLM Router (``docs/llm-router-contract.md``).

    The model is chosen for every request from the router's capabilities document, kept current
    by :meth:`watch_router` (a lifespan task) or, when no subscriber runs, read before each
    request. Requests use the router's native Ollama ``/api/chat`` route.
    """

    def __init__(
        self,
        settings: Settings,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        seed_resolver: CandidateSeedResolver | None = None,
        retry_sleeper: GenerateRetrySleeper | None = None,
        router_waiter: RouterWaiter | None = None,
    ):
        self.settings = settings
        self.base_url = settings.ollama_base_url
        self.seed_resolver = seed_resolver or self._secure_seed
        self.retry_sleeper = retry_sleeper or asyncio.sleep
        self.router_waiter = router_waiter or self._wait_for_router
        headers = {CLIENT_NAME_HEADER: CLIENT_NAME}
        if settings.ollama_api_key and settings.ollama_api_key.get_secret_value():
            headers["Authorization"] = f"Bearer {settings.ollama_api_key.get_secret_value()}"
        self._client = (
            httpx.AsyncClient(
                base_url=self.base_url,
                # A request may wait in the router's first-in, first-out queue behind long
                # generations, and the router has no queue deadline: keep the read timeout long
                # and never abandon and resubmit a queued request (contract section 7).
                timeout=httpx.Timeout(connect=5.0, read=900.0, write=30.0, pool=5.0),
                transport=transport,
                headers=headers,
            )
            if self.base_url
            else None
        )
        self.router: RouterWatch | None = RouterWatch(self._client) if self._client else None
        self._slots = _ServiceSlots()
        self._last_selection: dict[str, tuple[Any, ...]] = {}

    @staticmethod
    def _secure_seed(minimum: int, maximum: int) -> int:
        return minimum + secrets.randbelow(maximum - minimum + 1)

    async def close(self) -> None:
        if self._client:
            await self._client.aclose()

    # ---------- discovery and selection ----------

    def log_configuration(self) -> None:
        """Startup log: which selection mode and NSFW preference are active."""

        if not self._client:
            logger.info(
                "prompt_assistant_router_disabled",
                extra={"service": "llm_router", "operation": "configuration"},
            )
            return
        named = self.settings.ollama_selection == "named"
        logger.info(
            "prompt_assistant_router_selection",
            extra={
                "service": "llm_router",
                "operation": "configuration",
                "router_selection": self.settings.ollama_selection,
                "router_nsfw_preference": None if named else self.settings.ollama_nsfw,
                "router_named_models": list(self.settings.ollama_named_models) if named else None,
                "router_wait_seconds": self.settings.ollama_router_wait_seconds,
            },
        )
        if (
            not named
            and self.settings.ollama_model
            and "ollama_model" in self.settings.model_fields_set
        ):
            # Capability selection replaces the name: an existing CIF_OLLAMA_MODEL=nighttime
            # in a production .env no longer chooses the model.
            logger.info(
                "prompt_assistant_router_setting_ignored",
                extra={
                    "service": "llm_router",
                    "operation": "configuration",
                    "router_ignored_setting": "CIF_OLLAMA_MODEL",
                    "router_selection": self.settings.ollama_selection,
                },
            )
        key = self.settings.ollama_api_key
        if key and key.get_secret_value() and key.get_secret_value() != "local-only":
            logger.warning(
                "prompt_assistant_router_credential_configured",
                extra={"service": "llm_router", "operation": "configuration"},
            )

    async def watch_router(
        self, stop: asyncio.Event | None = None, on_change: ChangeListener | None = None
    ) -> None:
        """Lifespan task: read the capabilities document, then follow its change events."""

        if self.router is None:
            return
        if on_change is not None:
            self.router.add_listener(on_change)
        try:
            await self.router.run_forever(stop)
        finally:
            if on_change is not None:
                self.router.remove_listener(on_change)

    async def _ensure_document(self, *, for_request: bool = True) -> dict[str, Any] | None:
        """The current document; read it now when no subscriber keeps it current.

        While the subscriber runs it owns reads and polling, so a status check never waits on
        the network; a request that finds no document at all still tries one read.
        """

        router = self.router
        if router is None:
            return None
        if not router.running or (router.doc is None and for_request):
            await router.refresh()
        return router.doc

    def select_model(
        self,
        *,
        vision: bool = False,
        exclude: Iterable[str] = (),
        pinned_service: str | None = None,
    ) -> RouterSelection:
        """Choose the service for one request from the current document (no network).

        ``pinned_service`` is an account's Creative Direction model. It serves the request
        whenever the router publishes it, it is available, and it can do what the request needs.
        Otherwise the automatic choice answers for this request, marked as a fallback so the panel
        can explain it, and the account's choice stays in place for the next request. While the
        router drains or is in maintenance the request waits instead, on no model at all.
        """

        doc = self.router.doc if self.router else None
        excluded = tuple(exclude)
        automatic = self._automatic_selection(doc, vision=vision, exclude=excluded)
        return self._honor_pinned_service(
            automatic, doc, vision=vision, exclude=excluded, pinned_service=pinned_service
        )

    def _automatic_selection(
        self, source: Mapping[str, Any] | None, *, vision: bool, exclude: tuple[str, ...]
    ) -> RouterSelection:
        """The instance's own choice, decided over the published catalog.

        ``source`` is either a capabilities document or the catalog this application stored from
        one: both answer the same way, so the service the control panel offers as automatic is the
        service the next request uses.
        """

        require = ("vision",) if vision else ()
        excluded = exclude
        configuration_id = _source_configuration_id(source)
        preference = self.settings.ollama_nsfw
        named = self.settings.ollama_selection == "named"
        names = self.settings.ollama_named_models
        if named:
            preferred = names[0] if names else ""
            if source is None:
                # No capabilities document read yet: send the preferred name and let the request's
                # own error answer decide, exactly like the reference client.
                service = preferred if preferred and preferred not in excluded else UNAVAILABLE
            else:
                service = (
                    resolve_from_catalog(
                        source, preferred, names[1:], require=require, exclude=excluded
                    )
                    if preferred
                    else UNAVAILABLE
                )
        else:
            wanted = {"prefer": True, "require": True, "avoid": False, "any": None}[preference]
            service = pick_from_catalog(
                source,
                nsfw=wanted,
                require=require,
                exclude=excluded,
                fallback_any=preference == "prefer",
            )
        if service == WAIT:
            return RouterSelection(
                "wait",
                reason="router_maintenance" if _source_maintenance(source) else "router_draining",
                configuration_id=configuration_id,
            )
        if service == UNAVAILABLE:
            return RouterSelection(
                "unavailable",
                reason=self._unavailable_reason(source, require),
                configuration_id=configuration_id,
            )
        model = model_for(source, service)
        declared = model.get("nsfw") if model else None
        nsfw = declared if isinstance(declared, bool) else None
        if named:
            fallback = service != names[0]
            reason = "named_fallback" if fallback else "preferred"
        elif preference == "prefer":
            fallback = nsfw is not True
            reason = (
                self._prefer_fallback_reason(source, require) if fallback else "most_capable_nsfw"
            )
        else:
            fallback = False
            reason = {
                "require": "most_capable_nsfw",
                "avoid": "most_capable_non_nsfw",
                "any": "most_capable",
            }[preference]
        return RouterSelection(
            "selected",
            service=service,
            nsfw=nsfw,
            fallback=fallback,
            reason=reason,
            configuration_id=configuration_id,
            model=model,
        )

    def _honor_pinned_service(
        self,
        automatic: RouterSelection,
        source: Mapping[str, Any] | None,
        *,
        vision: bool,
        exclude: tuple[str, ...],
        pinned_service: str | None,
    ) -> RouterSelection:
        """Put an account's chosen service in front of the automatic choice when it can serve."""

        pinned = pinned_service.strip() if isinstance(pinned_service, str) else ""
        if not pinned:
            return automatic
        if automatic.outcome == "wait":
            # Draining or maintenance: the request waits rather than moving to another model,
            # pinned or otherwise.
            return replace(automatic, pinned_service=pinned)
        if source is None:
            # Nothing has been read from the router yet: send the chosen service and let the
            # router's own error answer decide, as a configured name does.
            return RouterSelection(
                "selected", service=pinned, reason="pinned_service", pinned_service=pinned
            )
        excluded = pinned in exclude
        status = (
            PIN_ABSENT
            if excluded
            else pin_status(source, pinned, require=("vision",) if vision else ())
        )
        if status == PIN_OK:
            model = model_for(source, pinned)
            declared = model.get("nsfw") if model else None
            return RouterSelection(
                "selected",
                service=pinned,
                nsfw=declared if isinstance(declared, bool) else None,
                reason="pinned_service",
                configuration_id=automatic.configuration_id,
                pinned_service=pinned,
                model=model,
            )
        if automatic.outcome != "selected":
            # The automatic choice found nothing usable either; its own reason says what is
            # missing, and the pinned service is kept for the next request.
            return replace(automatic, pinned_service=pinned)
        reason = (
            "pinned_service_failed"
            if excluded
            else PIN_FALLBACK_REASONS.get(status, "pinned_service_cannot_serve")
        )
        return replace(automatic, fallback=True, pinned_service=pinned, reason=reason)

    def _available_entries(self, source: Mapping[str, Any] | None) -> list[Mapping[str, Any]]:
        """Catalog entries the router currently takes requests for, from either source shape."""

        return [entry for entry in catalog_models(source) if entry.get("available")]

    def _unavailable_reason(self, source: Mapping[str, Any] | None, require: Sequence[str]) -> str:
        if source is None:
            return "router_unreachable"
        available = self._available_entries(source)
        if not available:
            return "no_available_model"
        if require and not any(entry_has_features(entry, require) for entry in available):
            return "no_vision_model"
        if self.settings.ollama_selection == "named":
            return "named_models_unavailable"
        if self.settings.ollama_nsfw == "require":
            return "no_nsfw_model"
        if self.settings.ollama_nsfw == "avoid":
            return "no_non_nsfw_model"
        return "no_usable_model"

    def _prefer_fallback_reason(
        self, source: Mapping[str, Any] | None, require: Sequence[str]
    ) -> str:
        nsfw_models = [
            entry for entry in self._available_entries(source) if entry.get("nsfw") is True
        ]
        if not nsfw_models:
            return "no_nsfw_model_available"
        if require and not any(entry_has_features(entry, require) for entry in nsfw_models):
            return "no_nsfw_model_with_vision"
        return "nsfw_model_failed"

    def _note_selection(self, purpose: str, selection: RouterSelection) -> None:
        """Log every change of the chosen model with its reason."""

        key = (
            selection.outcome,
            selection.service,
            selection.fallback,
            selection.reason,
            selection.pinned_service,
        )
        previous = self._last_selection.get(purpose)
        if previous == key:
            return
        self._last_selection[purpose] = key
        degraded = selection.outcome != "selected" or selection.fallback
        (logger.warning if degraded else logger.info)(
            "llm_router_model_changed",
            extra={
                "service": "llm_router",
                "operation": "selection",
                "router_purpose": purpose,
                "router_outcome": selection.outcome,
                "router_service": selection.service,
                "router_previous_service": previous[1] if previous else None,
                "router_selection_reason": selection.reason,
                "router_pinned_service": selection.pinned_service,
                "router_fallback": selection.fallback,
                "router_nsfw": selection.nsfw,
                "router_configuration_id": selection.configuration_id,
                "router_selection": self.settings.ollama_selection,
                "router_nsfw_preference": self.settings.ollama_nsfw,
            },
        )

    def _service_slots(self, service: str) -> int:
        model = model_for(self.router.doc if self.router else None, service)
        slots = model.get("slots") if model else None
        return slots if isinstance(slots, int) and not isinstance(slots, bool) and slots > 0 else 1

    async def _wait_for_router(self, seconds: float) -> float | None:
        """Sleep up to ``seconds``, waking early when the capabilities document changes."""

        router = self.router
        revision = router.revision if router else None
        started = time.monotonic()
        deadline = started + seconds
        while (remaining := deadline - time.monotonic()) > 0:
            await asyncio.sleep(min(remaining, 0.5))
            if router is not None and router.revision != revision:
                return time.monotonic() - started
        return None

    async def _pause_for_router(self, budget: _RouterWaitBudget) -> None:
        waited = await self.router_waiter(budget.delay)
        budget.waited += budget.delay if waited is None else max(0.0, waited)
        budget.delay = min(budget.delay * 2, ROUTER_WAIT_MAX_SECONDS)

    async def _choose(
        self,
        *,
        vision: bool,
        exclude: Iterable[str],
        budget: _RouterWaitBudget,
        pinned_service: str | None = None,
    ) -> RouterSelection:
        """Choose a service, waiting (without switching) while the router drains."""

        excluded = tuple(exclude)
        while True:
            await self._ensure_document()
            selection = self.select_model(
                vision=vision, exclude=excluded, pinned_service=pinned_service
            )
            self._note_selection("vision" if vision else "text", selection)
            if selection.outcome != "wait" or budget.exhausted:
                return selection
            logger.info(
                "llm_router_waiting",
                extra={
                    "service": "llm_router",
                    "operation": "selection",
                    "router_selection_reason": selection.reason,
                    "backoff_seconds": budget.delay,
                },
            )
            await self._pause_for_router(budget)
            # The configuration may have changed while draining: exclusions no longer apply.
            excluded = ()

    def _selection_message(self, selection: RouterSelection, *, vision: bool = False) -> str:
        reason = selection.reason
        if selection.outcome == "wait":
            if reason == "router_maintenance":
                return "The LLM Router is in maintenance; Prompt Assistant resumes when it ends."
            return (
                "The LLM Router is switching configuration; Prompt Assistant resumes when it "
                "finishes."
            )
        messages = {
            "router_unreachable": (
                "Prompt Assistant is unavailable because the LLM Router's capabilities could "
                "not be read."
            ),
            "no_available_model": (
                "Prompt Assistant is unavailable because the LLM Router has no available model."
            ),
            "no_vision_model": "No available model on the LLM Router can inspect images.",
            "named_models_unavailable": (
                "Prompt Assistant's configured models ("
                + ", ".join(self.settings.ollama_named_models)
                + ") are unavailable on the LLM Router."
            ),
            "no_nsfw_model": (
                "Prompt Assistant requires an NSFW model, and none is available on the LLM "
                "Router right now."
            ),
            "no_non_nsfw_model": (
                "Prompt Assistant requires a non-NSFW model, and none is available on the LLM "
                "Router right now."
            ),
        }
        return messages.get(
            reason,
            "Prompt Assistant is temporarily unavailable because no suitable model is available "
            "on the LLM Router.",
        )

    def _fallback_notice(self, selection: RouterSelection, *, vision: bool = False) -> str | None:
        if selection.outcome != "selected" or not selection.fallback:
            return None
        name = _service_label(selection.service)
        if selection.pinned_service:
            return self._pinned_notice(selection, name, vision=vision)
        if self.settings.ollama_selection == "named":
            preferred = _service_label(self.settings.ollama_named_models[0])
            return f"{preferred} is unavailable, so Prompt Assistant is using {name} instead."
        # §4: `nsfw` is an attestation, not a forecast. Say what has not been attested and what is
        # answering; do not predict a refusal from a `false`, and do not soften the fallback.
        lacking = (
            "No published model that can inspect images is attested for NSFW"
            if selection.reason == "no_nsfw_model_with_vision"
            else "No published model is attested for NSFW"
        )
        purpose = "Image checks are" if vision else "Prompt Assistant is"
        return f"{lacking}, so {purpose} using {name}."

    def _pinned_notice(self, selection: RouterSelection, name: str, *, vision: bool) -> str:
        """Why the model an account chose did not answer, and what answered instead."""

        pinned = _service_label(selection.pinned_service)
        subject = "image checks are" if vision else "Creative Direction is"
        actor = "image checks" if vision else "Creative Direction"
        if selection.reason == "pinned_service_failed":
            return f"{pinned} did not answer this request, so {actor} used {name} instead."
        if selection.reason == "pinned_service_absent":
            return (
                f"{pinned} is not in the LLM Router's current catalog, so {subject} "
                f"using {name} instead."
            )
        if selection.reason == "pinned_service_offline":
            return (
                f"{pinned} is not available on the LLM Router right now, so {subject} "
                f"using {name} instead."
            )
        what = "inspect images" if vision else "answer this request"
        return f"{pinned} cannot {what} right now, so {subject} using {name} instead."

    async def status(self) -> tuple[bool, str | None]:
        if not self._client:
            return False, "Prompt Assistant is not configured."
        doc = await self._ensure_document(for_request=False)
        if doc is None:
            selection = RouterSelection("unavailable", reason="router_unreachable")
        else:
            selection = self.select_model()
        self._note_selection("text", selection)
        if selection.outcome == "selected":
            return True, None
        return False, self._selection_message(selection)

    async def capabilities(self) -> dict[str, Any]:
        """The chosen models and their capabilities, for the Prompt Assistant status row.

        Everything comes from the current capabilities document: image input is the chosen
        vision model's ``image`` modality, never inferred from a model name.
        """

        if not self._client:
            return {"vision": False, "capabilities": [], "router": None, "catalog": None}
        doc = await self._ensure_document(for_request=False)
        text = (
            self.select_model()
            if doc is not None
            else RouterSelection("unavailable", reason="router_unreachable")
        )
        vision = (
            self.select_model(vision=True)
            if doc is not None
            else RouterSelection("unavailable", reason="router_unreachable")
        )
        self._note_selection("vision", vision)
        capabilities = text.model.get("capabilities") if text.model else None
        return {
            "vision": vision.outcome == "selected",
            "capabilities": sorted(
                {item for item in capabilities if isinstance(item, str)}
                if isinstance(capabilities, list)
                else set()
            ),
            # The published catalog, in the small form the control panel's model list is built
            # from: service IDs, the router's own labels, and what each service can do. It is
            # replaced whole when the router publishes a new one, so a new model appears here as
            # soon as the subscriber sees the change.
            "catalog": catalog_view(doc),
            "router": self.router_status(doc, text, vision),
        }

    def router_status(
        self,
        doc: Mapping[str, Any] | None,
        text: RouterSelection,
        vision: RouterSelection,
    ) -> dict[str, Any]:
        """Public description of the current choice: service IDs only, no canonical IDs."""

        return self._router_status_block(doc, text, vision)

    def model_status(
        self, catalog: Mapping[str, Any] | None, pinned_service: str | None
    ) -> dict[str, Any] | None:
        """What one account's Creative Direction uses, answered from the stored catalog.

        No router call: the catalog the subscriber persisted already carries every service the
        router publishes right now, and it changes whenever the router publishes a new one. The
        selection rules are the request-time rules, so the service named here is the service the
        next request uses — the account's choice when the router can serve it, and otherwise the
        automatic service with an explanation the panel can show.
        """

        if not isinstance(catalog, Mapping):
            return None
        pinned = pinned_service.strip() if isinstance(pinned_service, str) else ""
        text = self._automatic_selection(catalog, vision=False, exclude=())
        # The model the application would consider appropriate for this account, before its own
        # choice is taken into account: the panel names it next to "Automatic", and that stays the
        # automatic answer while a chosen service is being served instead.
        automatic_service = text.service
        text = self._honor_pinned_service(
            text, catalog, vision=False, exclude=(), pinned_service=pinned
        )
        vision = self._automatic_selection(catalog, vision=True, exclude=())
        vision = self._honor_pinned_service(
            vision, catalog, vision=True, exclude=(), pinned_service=pinned
        )
        block = self._router_status_block(catalog, text, vision)
        block["automatic_service"] = automatic_service
        if pinned:
            block["pinned_service"] = pinned
            block["pin_honored"] = text.reason == "pinned_service"
        return block

    def _router_status_block(
        self,
        source: Mapping[str, Any] | None,
        text: RouterSelection,
        vision: RouterSelection,
    ) -> dict[str, Any]:
        """Shared description of a pair of selections, over a document or a stored catalog."""

        state = {"selected": "ready", "wait": "waiting", "unavailable": "unavailable"}[text.outcome]
        return {
            "selection": self.settings.ollama_selection,
            "nsfw_preference": self.settings.ollama_nsfw,
            "state": state,
            "service": text.service,
            "nsfw": text.nsfw,
            "fallback": text.fallback,
            "reason": text.reason,
            "configuration_id": text.configuration_id,
            "pinned_service": text.pinned_service,
            "exclusive": _source_exclusive(source),
            "accepting_requests": accepting_requests(source) if source is not None else None,
            "vision_service": vision.service,
            "vision_nsfw": vision.nsfw,
            "vision_fallback": vision.fallback,
            "notice": (
                self._selection_message(text)
                if text.outcome == "wait"
                else self._fallback_notice(text)
                or (self._fallback_notice(vision, vision=True) if vision.service else None)
            ),
            "subscribed": bool(self.router and self.router.connected),
        }

    async def compose(
        self,
        *,
        mode: Literal["refine", "create"],
        prompt: str,
        direction: str,
        think: bool = True,
        excluded_prompts: Sequence[str] = (),
        instructions: str | None = None,
        chained: bool = False,
        pinned_service: str | None = None,
    ) -> ComposeResult:
        """Compose one prompt.

        ``excluded_prompts`` are earlier results the candidate must not repeat. In create mode
        they are past outputs for the same direction; in refine mode they are the recent prompts
        of a chained automatic sequence, which keeps the chain from alternating between two
        prompts. ``chained`` selects the warmer sampling schedule for that sequence.
        ``pinned_service`` is the account's Creative Direction model, used when the router can
        serve it and explained in the result when it cannot.
        """
        if not self._client:
            raise AppError(
                "ollama_unavailable", "Prompt Assistant is not configured.", status_code=503
            )
        # The model is chosen per request inside _generate, from the current capabilities
        # document; an unavailable router fails there before any generation is sent.
        started = time.monotonic()
        # One user choice, resolved to an effort here and nowhere else: checked is the extra-high
        # effort, unchecked is the model's default effort (see requested_effort).
        effort = requested_effort(think)
        budget_clock = _OutputBudgetClock(limit=OUTPUT_BUDGET_WALL_CLOCK_SECONDS)
        budget_clock_exhausted = False
        response_diagnostics: list[dict[str, Any]] = []
        candidate_budget_failures: list[dict[str, Any]] = []
        excluded = (
            _create_excluded_prompts(prompt, direction, excluded_prompts)
            if mode == "create"
            else {}
        )
        # The input itself is compared separately so its rejection keeps the distinct
        # ``unchanged_prompt`` reason.
        refine_history = _distinct_prompts(excluded_prompts) if mode == "refine" else {}
        refine_rejections = 0
        maximum_attempts = MAX_CREATE_ATTEMPTS if mode == "create" else MAX_REFINE_ATTEMPTS
        direction_echo_attempts = 0
        candidate_seed = self.seed_resolver(
            0,
            CANDIDATE_SEED_MAXIMUM - (maximum_attempts - 1),
        )
        if (
            not isinstance(candidate_seed, int)
            or isinstance(candidate_seed, bool)
            or not 0 <= candidate_seed <= CANDIDATE_SEED_MAXIMUM - (maximum_attempts - 1)
        ):
            raise RuntimeError("candidate seed resolver returned an out-of-range value")
        for attempt in range(maximum_attempts):
            instruction = _instruction(
                mode=mode,
                prompt=prompt,
                direction=direction,
                instructions=instructions,
                # Tell the model why its previous candidate was rejected instead of only
                # redrawing the same request with another seed.
                feedback=REFINE_RETRY_FEEDBACK if refine_rejections else None,
            )
            candidate, budget_failure = await self._compose_candidate(
                mode=mode,
                instruction=instruction,
                effort=effort,
                attempt=attempt,
                seed=candidate_seed + attempt,
                chained=chained,
                pinned_service=pinned_service,
                budget_clock=budget_clock,
            )
            if candidate is None:
                # The candidate produced no usable structured prompt after its
                # bounded escalation (and, with thinking enabled, its no-thinking
                # fallback). Budget exhaustion is recoverable: advance to the
                # next candidate instead of terminating the composition, unless the
                # whole request has already spent its wall-clock allowance.
                if budget_failure is None:
                    raise RuntimeError("Ollama candidate failure returned no budget diagnostics")
                candidate_budget_failures.append(budget_failure)
                if budget_clock.exhausted:
                    # Every rung this candidate tried cost the router its whole allowance.
                    # Another candidate would repeat the ladder and spend minutes more on the
                    # same answer, so report the exhaustion instead of trying again.
                    budget_clock_exhausted = True
                    break
                continue
            final, selected_field, data, received_status = (
                candidate.final,
                candidate.selected_field,
                candidate.data,
                candidate.status,
            )
            effective_model = data.get("model")
            if not isinstance(effective_model, str) or not effective_model.strip():
                diagnostics = self._with_candidate_budget_diagnostics(
                    _response_diagnostics(
                        data,
                        status=received_status,
                        validation_stage="model_metadata",
                        selected_field=selected_field,
                    ),
                    candidate,
                )
                raise AppError(
                    "ollama_invalid_response",
                    "Prompt Assistant did not identify the Ollama model that produced its "
                    "response.",
                    details=diagnostics,
                )
            generated = candidate.generated
            if generated is not None and _may_decline(generated) and _looks_like_refusal(final):
                # A non-NSFW model answered with a refusal instead of a prompt. Report it
                # plainly; never redraw it, and never send the refusal to ComfyUI.
                raise self._declined_error(
                    generated,
                    details=self._with_candidate_budget_diagnostics(
                        _response_diagnostics(
                            data,
                            status=received_status,
                            validation_stage="refusal",
                            selected_field=selected_field,
                        ),
                        candidate,
                    ),
                    purpose="compose",
                )
            warnings = []
            if think and not candidate.used_no_thinking_fallback and not _has_thinking_output(data):
                warnings.append("thinking_output_missing")
            selected_stage = (
                "no_thinking_fallback"
                if candidate.used_no_thinking_fallback
                else "prompt_validation"
            )
            selected_diagnostic = {
                **_response_diagnostics(
                    data,
                    status=received_status,
                    validation_stage=selected_stage,
                    selected_field=selected_field,
                    warnings=warnings,
                ),
                "output_budget": candidate.selected_budget,
                "output_budget_attempt": candidate.selected_budget_attempt,
            }
            if candidate.used_no_thinking_fallback:
                selected_diagnostic["used_no_thinking_fallback"] = True
            diagnostics = self._with_candidate_budget_diagnostics(
                _response_diagnostics(
                    data,
                    status=received_status,
                    validation_stage="prompt_validation",
                    selected_field=selected_field,
                    warnings=warnings,
                ),
                candidate,
                selected_attempt=candidate.selected_budget_attempt,
                attempt_diagnostics=(
                    [*candidate.budget_diagnostics, selected_diagnostic]
                    if candidate.budget_diagnostics
                    else None
                ),
            )
            if candidate.used_no_thinking_fallback:
                diagnostics["used_no_thinking_fallback"] = True
            if warnings:
                logger.warning(
                    "ollama_thinking_output_missing",
                    extra={
                        "service": "ollama",
                        "operation": "generate",
                        "assistant_mode": mode,
                        "thinking_enabled": think,
                        "thinking_effort": effort,
                        **diagnostics,
                    },
                )
            normalized_final = _normalize_prompt(final)
            # Metadata only: the sampling temperature and a digest of the normalized candidate
            # let an operator tell an echoed input from a changed prompt without storing text.
            diagnostics["temperature"] = _candidate_temperature(mode, attempt, chained=chained)
            diagnostics["candidate_sha256"] = hashlib.sha256(
                normalized_final.encode("utf-8")
            ).hexdigest()
            if mode == "refine" and _same_prompt(final, prompt):
                diagnostics["validation_stage"] = "refinement_comparison"
                diagnostics["rejection_reason"] = "unchanged_prompt"
                response_diagnostics.append(diagnostics)
                refine_rejections += 1
                self._log_candidate_rejected(
                    mode=mode,
                    effort=effort,
                    attempt=attempt,
                    maximum_attempts=maximum_attempts,
                    reason="unchanged_prompt",
                )
                continue
            if mode == "refine" and normalized_final in refine_history:
                # A chained sequence that returns an earlier prompt alternates between two
                # prompts and queues duplicate images; treat it like an unchanged result.
                diagnostics["validation_stage"] = "refinement_comparison"
                diagnostics["rejection_reason"] = "repeated_prompt"
                response_diagnostics.append(diagnostics)
                refine_rejections += 1
                self._log_candidate_rejected(
                    mode=mode,
                    effort=effort,
                    attempt=attempt,
                    maximum_attempts=maximum_attempts,
                    reason="repeated_prompt",
                )
                continue
            if mode == "create" and _is_direction_echo(final, direction):
                # Create mode must expand the direction. A candidate that only repeats
                # (or truncates) it is a degenerate sample, not a new prompt: reject it
                # and redraw with the next seed instead of accepting it.
                diagnostics["validation_stage"] = "creation_comparison"
                direction_echo_attempts += 1
                response_diagnostics.append(diagnostics)
                self._log_candidate_rejected(
                    mode=mode,
                    effort=effort,
                    attempt=attempt,
                    maximum_attempts=maximum_attempts,
                    reason="direction_echo",
                )
                excluded.setdefault(normalized_final, final.strip())
                continue
            diagnostics["validation_stage"] = "complete"
            response_diagnostics.append(diagnostics)
            if mode != "create" or normalized_final not in excluded:
                raw_response = (
                    dict(diagnostics)
                    if len(response_diagnostics) == 1
                    else {
                        "attempts": response_diagnostics,
                        "selected_attempt": len(response_diagnostics),
                    }
                )
                served = generated.selection if generated is not None else None
                if generated is not None:
                    raw_response["router"] = _router_diagnostics(generated)
                return ComposeResult(
                    prompt=final,
                    model=effective_model.strip(),
                    raw_response=raw_response,
                    duration_ms=int((time.monotonic() - started) * 1000),
                    service=served.service if served else None,
                    fallback=bool(served and served.fallback),
                    nsfw=served.nsfw if served else None,
                    selection_reason=served.reason if served else None,
                    pinned_service=served.pinned_service if served else None,
                    notice=self._recovery_notice(effort, reason=candidate.fallback_reason)
                    if candidate.used_no_thinking_fallback
                    else None,
                )
            self._log_candidate_rejected(
                mode=mode,
                effort=effort,
                attempt=attempt,
                maximum_attempts=maximum_attempts,
                reason="excluded_prompt",
            )
            excluded.setdefault(normalized_final, final.strip())
        if candidate_budget_failures and (
            budget_clock_exhausted or len(candidate_budget_failures) == maximum_attempts
        ):
            # Every candidate spent its allowance schedule (with thinking requested, each also
            # failed its no-thinking fallback), or its requests failed in transport all the way
            # down. Say which effort, which allowances were tried, for how long, and which of
            # those causes ended it: an allowance that ran out, an engine that returned nothing,
            # and a router that never answered are three different sentences.
            last_failure = candidate_budget_failures[-1]
            spent = round(budget_clock.elapsed)
            # Every cause any candidate hit, not just the last one's: a candidate that stopped on
            # the wall clock says nothing about why the request failed.
            causes = sorted(
                {
                    kind
                    for item in candidate_budget_failures
                    for kind in (item.get("failure_kinds") or [])
                }
            )
            exhausted = {
                **(last_failure["output_budget_attempt_diagnostics"][-1]),
                "validation_stage": "output_budget_exhausted",
                "thinking_effort": effort,
                "thinking_enabled": effort != RECOVERY_EFFORT,
                "output_budget_attempts": last_failure["output_budget_attempts"],
                "output_budgets": last_failure["output_budgets"],
                "failure_kinds": causes,
                "attempted_no_thinking_fallback": last_failure["attempted_no_thinking_fallback"],
                "output_budget_attempt_diagnostics": (
                    last_failure["output_budget_attempt_diagnostics"]
                ),
                "candidate_budget_diagnostics": candidate_budget_failures,
                "wall_clock_seconds": spent,
                "wall_clock_limit_seconds": round(budget_clock.limit),
                "wall_clock_exhausted": budget_clock_exhausted,
            }
            if causes and all(kind in TRANSPORT_FAILURE_KINDS for kind in causes):
                # No rung ever answered: this is the router's failure, not the allowance's, so
                # the request keeps the error it would have raised before the ladder existed --
                # now after every candidate and every rung were tried, with that history kept.
                retained = last_failure.get("transport_failure")
                if isinstance(retained, Mapping):
                    raise AppError(
                        str(retained["code"]),
                        str(retained["message"]),
                        status_code=int(retained["status_code"]),
                        details={
                            **(retained.get("details") or {}),
                            "candidate_budget_diagnostics": candidate_budget_failures,
                            "wall_clock_seconds": spent,
                            "wall_clock_limit_seconds": round(budget_clock.limit),
                        },
                    )
            largest = max(last_failure["output_budgets"], default=0)
            raise AppError(
                "ollama_output_budget_exhausted",
                (
                    f"The model returned nothing at the {effort} effort (largest allowance "
                    f"tried: {largest:,} tokens in {_format_duration(spent)}), and the "
                    "no-reasoning retry returned nothing either. Shorten the Creative "
                    "Direction, or try again."
                )
                if effort != RECOVERY_EFFORT and _EMPTY_ANSWER_FAILURE_KIND in causes
                else (
                    f"The model spent its whole generated-token allowance on reasoning at the "
                    f"{effort} effort without reaching the end of the prompt "
                    f"(largest allowance tried: {largest:,} tokens in "
                    f"{_format_duration(spent)}). Untick Thinking mode, or shorten the "
                    "Creative Direction."
                )
                if effort != RECOVERY_EFFORT
                else (
                    "Prompt Assistant exhausted its output-token budget before completing "
                    "a structured prompt after bounded retries."
                ),
                status_code=503,
                details=exhausted,
            )
        if mode == "refine":
            raise AppError(
                "prompt_refinement_unchanged",
                "Prompt Assistant repeated the current prompt instead of applying the Creative "
                "Direction after retrying. Check the Creative Direction for unfilled placeholders "
                "or rules that conflict with the prompt.",
                status_code=422,
                details={
                    **(response_diagnostics[-1] if response_diagnostics else {}),
                    "validation_stage": "refinement_distinctness",
                    "attempt_diagnostics": response_diagnostics,
                },
            )
        if mode == "create" and direction_echo_attempts == maximum_attempts:
            raise AppError(
                "prompt_creation_unchanged",
                "Prompt Assistant could not expand the creative direction into a new prompt. "
                "Add more detail to the Creative Direction or try again.",
                status_code=422,
                details={
                    **(response_diagnostics[-1] if response_diagnostics else {}),
                    "validation_stage": "create_distinctness",
                    "attempt_diagnostics": response_diagnostics,
                },
            )
        raise AppError(
            "ollama_invalid_response",
            "Prompt Assistant could not produce a distinct new prompt after retrying.",
            details={
                **(response_diagnostics[-1] if response_diagnostics else {}),
                "validation_stage": "create_distinctness",
                "attempt_diagnostics": response_diagnostics,
            },
        )

    async def evaluate_image(
        self,
        *,
        image_data_url: str,
        expectations: Sequence[str],
        threshold: int,
        think: bool = True,
        instructions: str | None = None,
        pinned_service: str | None = None,
    ) -> VisionEvaluationResult:
        """Score one image against numbered expectations with the vision model.

        The image travels as an inline ``data:`` URL in ``messages[].images``; the
        router forwards that form unchanged to llama.cpp. The evaluator never sees
        the prompt that produced the image. Output-budget escalation and the
        no-thinking recovery mirror composition (the requested effort across the sized
        allowance ladder, then :data:`RECOVERY_EFFORT` at the base allowance). An unchecked
        image check asks for :data:`RECOVERY_EFFORT` outright -- a score sheet is not a
        reasoning-quality task. A structurally invalid score sheet is redrawn with the next
        seed. ``pinned_service`` is the account's chosen model: an image check uses it when it
        can inspect images, and the best vision-capable model otherwise.
        """

        if not self._client:
            raise AppError(
                "ollama_unavailable", "Prompt Assistant is not configured.", status_code=503
            )
        # The reviewer is chosen per request with the vision requirement: only a model with
        # "image" in input_modalities is a candidate (see _generate and select_model).
        started = time.monotonic()
        instruction = vision_instruction(
            instructions or DEFAULT_VISION_CHECK_INSTRUCTIONS, expectations
        )
        schema = evaluation_schema(len(expectations))
        seed = self.seed_resolver(0, CANDIDATE_SEED_MAXIMUM - (MAX_VISION_CANDIDATES - 1))
        if (
            not isinstance(seed, int)
            or isinstance(seed, bool)
            or not 0 <= seed <= CANDIDATE_SEED_MAXIMUM - (MAX_VISION_CANDIDATES - 1)
        ):
            raise RuntimeError("candidate seed resolver returned an out-of-range value")
        diagnostics: list[dict[str, Any]] = []
        last_generated: GenerateResult | None = None
        # The same two-step recovery as composition: the effort the user asked for across the
        # allowance ladder sized for this instruction, then the recovery effort (no reasoning) at
        # the base allowance. A score sheet is short; only the trace can outgrow the allowance.
        # An image check is not the Creative Direction checkbox: its job is a bounded score
        # sheet, and it runs inside a compose-generate-score loop, so minutes of reasoning per
        # score multiplies a wait that buys nothing. An unrequested effort here is the
        # application's own no-reasoning effort, not the model's default one.
        effort = THINKING_EFFORT if think else RECOVERY_EFFORT
        budget_clock = _OutputBudgetClock(limit=OUTPUT_BUDGET_WALL_CLOCK_SECONDS)
        plan: list[tuple[str, int]] = [
            (effort, budget) for budget in _allowance_ladder(instruction, effort)
        ]
        if effort != RECOVERY_EFFORT:
            plan.append((RECOVERY_EFFORT, OUTPUT_TOKEN_BUDGETS[0]))
        for candidate in range(MAX_VISION_CANDIDATES):
            for request_effort, budget in plan:
                if budget_clock.exhausted:
                    break
                payload: dict[str, Any] = {
                    "messages": [
                        {"role": "user", "content": instruction, "images": [image_data_url]}
                    ],
                    "stream": False,
                    "think": request_effort,
                    "format": schema,
                    "options": {
                        "temperature": VISION_TEMPERATURE,
                        "seed": seed + candidate,
                        "num_predict": budget,
                    },
                    "seed": seed + candidate,
                }
                try:
                    received = await self._generate(
                        payload,
                        mode="vision",
                        effort=request_effort,
                        vision=True,
                        pinned_service=pinned_service,
                    )
                    budget_clock.record_attempt()
                except AppError as exc:
                    if exc.code == "ollama_generate_rejected":
                        raise AppError(
                            "vision_unavailable",
                            "The Creative Direction model rejected the image. Expectations need "
                            "a model with vision enabled on the LLM Router.",
                            status_code=502,
                            details=exc.details,
                        ) from exc
                    if exc.code not in RUNG_TRANSPORT_CODES:
                        raise
                    # This rung's request never answered: record it and try the next rung,
                    # exactly as composition does, instead of ending the whole image check.
                    budget_clock.record_attempt()
                    failed = _response_diagnostics(
                        {},
                        status=exc.details.get("upstream_status")
                        if isinstance(exc.details.get("upstream_status"), int)
                        else None,
                        validation_stage="vision_evaluation",
                    )
                    failed.update(
                        candidate_attempt=candidate + 1,
                        output_budget=budget,
                        thinking_enabled=request_effort != RECOVERY_EFFORT,
                        thinking_effort=request_effort,
                        image_bytes=len(image_data_url),
                        failure_kind=str(exc.details.get("failure_kind") or "transport"),
                    )
                    diagnostics.append(failed)
                    continue
                last_generated = received
                data = received.data if isinstance(received.data, dict) else {}
                diagnostic = _response_diagnostics(
                    data, status=received.status, validation_stage="vision_evaluation"
                )
                diagnostic.update(
                    candidate_attempt=candidate + 1,
                    output_budget=budget,
                    thinking_enabled=request_effort != RECOVERY_EFFORT,
                    thinking_effort=request_effort,
                    image_bytes=len(image_data_url),
                )
                if diagnostic["done_reason"] == _EMPTY_ANSWER_DONE_REASON:
                    # Name the cause as composition does, so an image check that answers nothing
                    # is distinguishable in its run record from one that ran out of room.
                    diagnostic["failure_kind"] = _EMPTY_ANSWER_FAILURE_KIND
                elif diagnostic["done_reason"] == _LENGTH_DONE_REASON:
                    diagnostic["failure_kind"] = _LENGTH_DONE_REASON
                parsed, selected_field = (
                    (None, None) if received.incomplete else _response_object_with_source(data)
                )
                if (
                    parsed is None
                    and _may_decline(received)
                    and diagnostic["done_reason"]
                    not in (_LENGTH_DONE_REASON, _EMPTY_ANSWER_DONE_REASON)
                ):
                    # A non-NSFW reviewer that answers without a score sheet declined the image;
                    # report it instead of redrawing it.
                    diagnostics.append(diagnostic)
                    raise self._declined_error(
                        received,
                        details={"attempt_diagnostics": diagnostics[-12:]},
                        purpose="vision",
                    )
                if parsed is not None:
                    try:
                        evaluation = validate_evaluation(parsed, expectations, threshold)
                    except ValueError as exc:
                        # Metadata only: the fault class, never the reviewer's text.
                        diagnostic["rejection_reason"] = str(exc)
                        diagnostics.append(diagnostic)
                        logger.info(
                            "ollama_vision_candidate_rejected",
                            extra={
                                "service": "ollama",
                                "operation": "vision",
                                "candidate_attempt": candidate + 1,
                                "rejection_reason": str(exc),
                            },
                        )
                        break
                    effective_model = data.get("model")
                    diagnostic["selected_field"] = selected_field
                    if _may_decline(received) and _looks_like_refusal(evaluation.summary):
                        diagnostic["validation_stage"] = "refusal"
                        diagnostics.append(diagnostic)
                        raise self._declined_error(
                            received,
                            details={"attempt_diagnostics": diagnostics[-12:]},
                            purpose="vision",
                        )
                    diagnostic["validation_stage"] = "complete"
                    diagnostics.append(diagnostic)
                    served = received.selection
                    return VisionEvaluationResult(
                        evaluation=evaluation,
                        model=effective_model.strip()
                        if isinstance(effective_model, str) and effective_model.strip()
                        else (served.service if served and served.service else "unknown"),
                        diagnostics={
                            "attempts": diagnostics,
                            "selected_attempt": len(diagnostics),
                            "router": _router_diagnostics(received),
                        },
                        duration_ms=int((time.monotonic() - started) * 1000),
                        service=served.service if served else None,
                        fallback=bool(served and served.fallback),
                        selection_reason=served.reason if served else None,
                        pinned_service=served.pinned_service if served else None,
                    )
                diagnostics.append(diagnostic)
                if diagnostic["done_reason"] not in (
                    _LENGTH_DONE_REASON,
                    _EMPTY_ANSWER_DONE_REASON,
                ):
                    # Only an answer that ran out of allowance, or one that carried nothing,
                    # earns another rung; anything else is this reviewer's answer and not a
                    # reason to spend another allowance.
                    break
        details: dict[str, Any] = {"attempt_diagnostics": diagnostics[-12:]}
        if last_generated is not None:
            details["router"] = _router_diagnostics(last_generated)
        raise AppError(
            "vision_check_invalid_response",
            "The vision model did not return a usable score for every expectation.",
            status_code=502,
            details=details,
        )

    @staticmethod
    def _with_candidate_budget_diagnostics(
        diagnostics: dict[str, Any],
        candidate: _CandidateCompose,
        *,
        selected_attempt: int | None = None,
        attempt_diagnostics: Sequence[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        # The candidate's actual allowance history, including the reset to the
        # base allowance when the no-thinking fallback produced the prompt.
        enriched = _with_output_budget_diagnostics(
            diagnostics,
            attempts=len(candidate.budget_diagnostics) + 1,
            allowances=[entry["output_budget"] for entry in candidate.budget_diagnostics]
            + [candidate.selected_budget],
            selected_attempt=selected_attempt,
            attempt_diagnostics=attempt_diagnostics,
        )
        # Name every rung this candidate spent and what ended each one, so the run record says
        # which allowance overflowed and which upstream answer carried nothing.
        enriched["failure_kinds"] = _rung_failure_kinds(candidate.budget_diagnostics)
        return enriched

    async def _compose_candidate(
        self,
        *,
        mode: str,
        instruction: str,
        effort: str,
        attempt: int,
        seed: int,
        chained: bool = False,
        pinned_service: str | None = None,
        budget_clock: _OutputBudgetClock | None = None,
    ) -> tuple[_CandidateCompose | None, dict[str, Any] | None]:
        """Run one candidate's bounded output-budget escalation.

        The requested effort is preserved across the whole allowance ladder, which starts at the
        rung sized for this instruction (see :func:`_allowance_ladder`) and ends at
        ``OUTPUT_TOKEN_BUDGETS[-1]``. A reasoning trace is unbounded on a resident with
        ``reasoning_budget_tokens: -1``, so it can always outgrow that ceiling; when every rung
        ends over-length -- reported either as an accepted ``done_reason: "length"`` or as a
        rejected over-length structured output (:func:`_over_length_output`), or as an upstream
        answer that carried nothing at all (:func:`_empty_upstream_answer`, ``done_reason:
        "empty"``) -- one extra attempt runs at :data:`RECOVERY_EFFORT` with the base allowance,
        because the deliverable is the short structured prompt (the reasoning trace is never
        submitted to ComfyUI) and a composition without a trace fits far below the shared
        allowance. A rung whose request failed in transport (:data:`RUNG_TRANSPORT_CODES`) is this
        rung's failure and not the request's, so it is recorded and the plan advances too: one bad
        rung must not cost the other rungs, the recovery rung, or the other candidates.

        Returns ``(candidate, None)`` when a usable structured prompt was produced, otherwise
        ``(None, candidate_budget_diagnostics)`` so the caller can advance to the next candidate
        instead of terminating the composition.
        """
        ladder = _allowance_ladder(instruction, effort)
        plan: list[tuple[str, int, str]] = [
            (effort, budget, "structured_prompt") for budget in ladder
        ]
        if effort != RECOVERY_EFFORT:
            plan.append((RECOVERY_EFFORT, OUTPUT_TOKEN_BUDGETS[0], "no_thinking_fallback"))
        budget_diagnostics: list[dict[str, Any]] = []
        allowances_tried: list[int] = []
        attempted_no_thinking_fallback = False
        transport_failures: list[AppError] = []

        def _failure_diagnostics() -> dict[str, Any]:
            sent = [
                entry["output_budget"] for entry in budget_diagnostics if "output_budget" in entry
            ]
            retained = transport_failures[-1] if transport_failures else None
            return {
                "candidate_attempt": attempt + 1,
                "attempted_no_thinking_fallback": attempted_no_thinking_fallback,
                "output_budget_attempts": len(sent),
                "output_budgets": sent,
                "failure_kinds": _rung_failure_kinds(budget_diagnostics),
                "transport_failure": (
                    {
                        "code": retained.code,
                        "message": retained.message,
                        "status_code": retained.status_code,
                        "details": retained.details,
                    }
                    if retained is not None
                    else None
                ),
                "output_budget_attempt_diagnostics": list(budget_diagnostics),
            }

        for plan_index, (request_effort, output_budget, stage) in enumerate(plan):
            if stage == "no_thinking_fallback":
                attempted_no_thinking_fallback = True
            output_budget_attempt = len(allowances_tried) + 1
            if budget_clock is not None and budget_clock.exhausted:
                # The router has spent this request's whole wall-clock allowance on rungs that
                # overflowed. Another allowance of any size is minutes more of the same answer,
                # so stop escalating and let the caller report what was tried.
                exhausted = _response_diagnostics(
                    {}, status=None, validation_stage="wall_clock_exhausted"
                )
                exhausted.update(
                    # No allowance is claimed here: this rung was reached and deliberately not
                    # sent, which is exactly what `output_budgets` next to it must not claim.
                    output_budget_stopped_before=output_budget,
                    output_budget_attempt=output_budget_attempt,
                    thinking_effort=request_effort,
                    wall_clock_seconds=round(budget_clock.elapsed),
                    wall_clock_limit_seconds=round(budget_clock.limit),
                )
                budget_diagnostics.append(exhausted)
                return None, _failure_diagnostics()
            allowances_tried.append(output_budget)
            payload = _generate_payload(
                mode=mode,
                instruction=instruction,
                effort=request_effort,
                attempt=attempt,
                seed=seed,
                output_budget=output_budget,
                chained=chained,
            )
            try:
                received = await self._generate(
                    payload, mode=mode, effort=request_effort, pinned_service=pinned_service
                )
            except AppError as exc:
                if exc.code not in RUNG_TRANSPORT_CODES:
                    # Not this rung's failure to absorb: no service could answer, the model
                    # declined, or the request itself was wrong.
                    raise
                if budget_clock is not None:
                    budget_clock.record_attempt()
                transport_failures.append(exc)
                failed = _response_diagnostics(
                    {},
                    status=exc.details.get("upstream_status")
                    if isinstance(exc.details.get("upstream_status"), int)
                    else None,
                    validation_stage=stage,
                )
                failed["output_budget"] = output_budget
                failed["output_budget_attempt"] = output_budget_attempt
                failed["thinking_effort"] = request_effort
                failed["failure_kind"] = str(exc.details.get("failure_kind") or "transport")
                if isinstance(exc.details.get("router_code"), str):
                    failed["upstream_rejection_code"] = exc.details["router_code"]
                budget_diagnostics.append(failed)
                self._log_rung_failed(
                    mode=mode,
                    effort=request_effort,
                    stage=stage,
                    output_budget=output_budget,
                    output_budget_attempt=output_budget_attempt,
                    failure=exc,
                )
                if stage == "no_thinking_fallback":
                    # The recovery rung failed in transport too: this candidate is exhausted and
                    # the caller advances to the next candidate.
                    return None, _failure_diagnostics()
                continue
            if budget_clock is not None:
                budget_clock.record_attempt()
            if not isinstance(received.data, dict):
                diagnostics = _with_output_budget_diagnostics(
                    _response_diagnostics(
                        {},
                        status=received.status,
                        validation_stage="response_envelope",
                    ),
                    attempts=output_budget_attempt,
                    allowances=allowances_tried,
                )
                raise AppError(
                    "ollama_invalid_response",
                    "Prompt Assistant returned an invalid response envelope.",
                    details=diagnostics,
                )
            data = received.data
            # A router answer marked incomplete (it reached the output limit) is never a
            # completed prompt, even when its text happens to parse.
            final, selected_field = (
                ("", None) if received.incomplete else _response_prompt_with_source(data)
            )
            if final:
                return (
                    _CandidateCompose(
                        final=final,
                        selected_field=selected_field,
                        data=data,
                        status=received.status,
                        budget_diagnostics=tuple(budget_diagnostics),
                        selected_budget_attempt=output_budget_attempt,
                        selected_budget=output_budget,
                        used_no_thinking_fallback=stage == "no_thinking_fallback",
                        fallback_reason=_last_rung_reason(budget_diagnostics),
                        generated=received,
                    ),
                    None,
                )
            diagnostics = _response_diagnostics(
                data,
                status=received.status,
                validation_stage=stage,
            )
            diagnostics["output_budget"] = output_budget
            diagnostics["output_budget_attempt"] = output_budget_attempt
            diagnostics["thinking_effort"] = request_effort
            if received.rejection_code is not None:
                # The answer arrived as a rejection (an over-length structured output on a
                # resident with output_limit_policy "reject", or an upstream answer that carried
                # nothing) rather than a truncated success.
                diagnostics["upstream_rejection_code"] = received.rejection_code
            if diagnostics["done_reason"] == _EMPTY_ANSWER_DONE_REASON:
                # Name the cause explicitly: the run record has to say which rung returned
                # nothing, and "empty" next to a rejection code is the only evidence a client
                # gets until the router publishes a code of its own.
                diagnostics["failure_kind"] = _EMPTY_ANSWER_FAILURE_KIND
            elif diagnostics["done_reason"] == _LENGTH_DONE_REASON:
                # The same for an answer that ran out of room, so every rung that ended
                # permanently says which of the two it was.
                diagnostics["failure_kind"] = _LENGTH_DONE_REASON
            budget_diagnostics.append(diagnostics)
            if stage == "no_thinking_fallback":
                # The single no-thinking attempt produced no usable prompt
                # (overflowed the base allowance, returned nothing, or returned malformed
                # output). Thinking overflow plus a failed fallback exhausts the
                # candidate; the caller advances to the next candidate.
                return None, _failure_diagnostics()
            if diagnostics["done_reason"] in (
                _LENGTH_DONE_REASON,
                _EMPTY_ANSWER_DONE_REASON,
            ):
                # The rung answered permanently for this payload -- it ran out of allowance or
                # produced nothing -- so the next rung is a genuinely different request and the
                # plan advances. The identical payload at this allowance is never sent again.
                if plan_index + 1 < len(plan):
                    if plan[plan_index + 1][2] == "no_thinking_fallback":
                        self._log_no_thinking_fallback(
                            mode=mode,
                            effort=effort,
                            attempt=attempt,
                            output_budget_attempt=output_budget_attempt,
                            reason=str(diagnostics["done_reason"]),
                        )
                    else:
                        logger.info(
                            "ollama_output_budget_retry"
                            if diagnostics["done_reason"] == _LENGTH_DONE_REASON
                            else "ollama_empty_answer_retry",
                            extra={
                                "service": "ollama",
                                "operation": "generate",
                                "assistant_mode": mode,
                                "thinking_enabled": effort != RECOVERY_EFFORT,
                                "thinking_effort": request_effort,
                                "candidate_attempt": attempt + 1,
                                "output_budget_attempt": output_budget_attempt,
                                "output_budget": output_budget,
                                "next_output_budget": plan[plan_index + 1][1],
                                "done_reason": diagnostics["done_reason"],
                                "upstream_rejection_code": received.rejection_code,
                            },
                        )
                    continue
                # Thinking is disabled for this candidate, so the schedule was
                # the only recovery path; the candidate is exhausted.
                return None, _failure_diagnostics()
            has_output_text = any(
                isinstance(data.get(source), str) and bool(data[source].strip())
                for source in ("response", "thinking")
            )
            invalid = _with_output_budget_diagnostics(
                diagnostics,
                attempts=output_budget_attempt,
                allowances=allowances_tried,
            )
            if _may_decline(received):
                # A non-NSFW model that answers without a structured prompt most likely
                # declined the direction; say so instead of a generic schema failure.
                raise self._declined_error(received, details=invalid, purpose="compose")
            raise AppError(
                "ollama_invalid_response",
                (
                    "Prompt Assistant returned malformed structured prompt output."
                    if has_output_text
                    else "Prompt Assistant returned no usable prompt."
                ),
                details=invalid,
            )
        raise RuntimeError("Ollama output-budget retry loop exited unexpectedly")

    @staticmethod
    def _log_no_thinking_fallback(
        *,
        mode: str,
        effort: str,
        attempt: int,
        output_budget_attempt: int,
        reason: str = "length",
    ) -> None:
        # Metadata only: which candidate drops reasoning, why, and at which allowance.
        # No prompt, Creative Direction, or reasoning text is ever logged.
        logger.info(
            "ollama_output_budget_no_thinking_fallback",
            extra={
                "service": "ollama",
                "operation": "generate",
                "assistant_mode": mode,
                "thinking_enabled": effort != RECOVERY_EFFORT,
                "thinking_effort": effort,
                "fallback_thinking_enabled": False,
                "fallback_thinking_effort": RECOVERY_EFFORT,
                "candidate_attempt": attempt + 1,
                "output_budget_attempt": output_budget_attempt + 1,
                "output_budget": OUTPUT_TOKEN_BUDGETS[0],
                "done_reason": reason,
            },
        )

    @staticmethod
    def _log_rung_failed(
        *,
        mode: str,
        effort: str,
        stage: str,
        output_budget: int,
        output_budget_attempt: int,
        failure: AppError,
    ) -> None:
        # Metadata only: which rung's request failed and why, never the prompt text. A rung that
        # failed in transport is recorded here and the ladder advances, so this is the evidence
        # that a candidate spent an allowance without an answer.
        logger.warning(
            "ollama_generate_rung_failed",
            extra={
                "service": "ollama",
                "operation": "generate",
                "assistant_mode": mode,
                "thinking_enabled": effort != RECOVERY_EFFORT,
                "thinking_effort": effort,
                "validation_stage": stage,
                "candidate_failure_code": failure.code,
                "failure_kind": str(failure.details.get("failure_kind") or "transport"),
                "output_budget_attempt": output_budget_attempt,
                "output_budget": output_budget,
                "upstream_status": failure.details.get("upstream_status"),
                "router_code": failure.details.get("router_code"),
            },
        )

    @staticmethod
    def _recovery_notice(effort: str, *, reason: str | None = None) -> str:
        """The plain sentence for a prompt that arrived without the reasoning it was asked for.

        The recovery is deliberate — a prompt composed at :data:`RECOVERY_EFFORT` is worth more
        to the user than a failed request — but it is not what the checkbox asked for, and the
        wait they just spent is the reason, so it is said out loud rather than only recorded in
        the run's diagnostics. The reason names what ended the reasoning rung, because the advice
        differs: an allowance that ran out is answered by shortening the direction, while an
        engine that returned nothing is answered by trying a different request (measured
        2026-12-06: the empty stop struck at both reasoning efforts on both published engines and
        only the no-reasoning effort avoided it, so ticking Thinking mode is a workaround and not
        a reliable path).
        """

        if reason == _EMPTY_ANSWER_DONE_REASON:
            return (
                f"The model returned nothing at the {effort} effort, so this prompt was composed "
                "without reasoning. Tick Thinking mode or shorten the Creative Direction if you "
                "want the reasoned version."
            )
        if reason not in (None, "", _LENGTH_DONE_REASON):
            return (
                f"Reasoning at the {effort} effort did not produce a complete answer, so this "
                "prompt was composed without reasoning. Tick Thinking mode or shorten the "
                "Creative Direction if you want the reasoned version."
            )
        return (
            f"Reasoning at the {effort} effort ran out of room before it reached the end of the "
            "prompt, so this prompt was composed without reasoning. A long Creative Direction "
            "can take several minutes with Thinking mode on; untick it to answer without "
            "reasoning instead."
        )

    async def _generate(
        self,
        payload: dict[str, Any],
        *,
        mode: str,
        effort: str,
        vision: bool = False,
        pinned_service: str | None = None,
    ) -> GenerateResult:
        """Send one ``/api/chat`` request to the service chosen for it, per the contract.

        The model is chosen from the current capabilities document for this request and the
        requested ``effort`` is resolved to that model's published wire value (never an effort it
        does not list). Errors are classified by the router's ``error.code`` first (contract
        section 10): SERVICE_OFFLINE, BACKEND_UNAVAILABLE and MODEL_NOT_FOUND choose again at
        once without the failed service and consume no retries; BACKEND_DRAINING and
        MAINTENANCE_MODE wait with backoff, then choose again; other 5xx, 408, 429 and connection
        failures retry the same service; other 4xx fail. A read timeout is not resubmitted,
        because that would lose the request's place in the router's queue.

        Two 5xx wordings are not transient, and both are permanent for the payload that produced
        them, so both are returned to the caller as an incomplete answer instead of being retried
        at the allowance that just failed: a resident with ``output_limit_policy: "reject"``
        answers an over-length structured output with 502 ``UPSTREAM_REQUEST_FAILED`` carrying
        ``finish_reason=length`` (:func:`_over_length_output`, ``done_reason: "length"``), and an
        engine that emits nothing at all answers with the same code and a message describing its
        own failed parse of an empty string (:func:`_empty_upstream_answer`,
        ``done_reason: "empty"``). The allowance ladder escalates on either.
        """

        if not self._client:
            raise RuntimeError("Ollama client is not configured")
        purpose = "vision" if vision else "compose"
        budget = _RouterWaitBudget(limit=self.settings.ollama_router_wait_seconds)
        exclude: set[str] = set()
        attempt = 1
        while True:
            selection = await self._choose(
                vision=vision, exclude=exclude, budget=budget, pinned_service=pinned_service
            )
            if selection.outcome != "selected" or selection.service is None:
                raise self._unavailable_error(selection, purpose=purpose, waited=budget.waited)
            service = selection.service
            request_payload = {
                **payload,
                "model": service,
                "think": thinking_value(selection.model, payload.get("think")),
            }
            fitted = _fit_output_limit(payload, selection.model)
            if fitted is not None:
                request_payload["options"] = fitted
            sent_think = request_payload["think"]
            router_code: str | None = None
            try:
                async with self._slots.hold(
                    service, functools.partial(self._service_slots, service)
                ):
                    response = await self._client.post("/api/chat", json=request_payload)
                response.raise_for_status()
            except httpx.HTTPStatusError as exc:
                upstream_status = exc.response.status_code
                response_data = _safe_json_object(exc.response)
                router_code = error_code(response_data)
                if _over_length_output(response_data):
                    # The router rejected the request because generation reached the output limit
                    # before the answer was complete. This is the answer for this payload at this
                    # allowance, not a transient fault: hand it to the caller as an incomplete
                    # ``done_reason: "length"`` result so the allowance escalates instead of the
                    # identical request going out again.
                    logger.warning(
                        "ollama_output_budget_rejected",
                        extra={
                            "service": "ollama",
                            "operation": "generate",
                            "assistant_mode": mode,
                            "thinking_enabled": effort != RECOVERY_EFFORT,
                            "thinking_effort": effort,
                            "sent_thinking_effort": sent_think,
                            "attempt": attempt,
                            "failure_kind": "over_length_output",
                            "upstream_status": upstream_status,
                            "router_service": service,
                            "router_code": router_code,
                            "output_budget": (payload.get("options") or {}).get("num_predict"),
                        },
                    )
                    return GenerateResult(
                        data=_over_length_as_incomplete(response_data),
                        status=upstream_status,
                        selection=selection,
                        think=sent_think,
                        incomplete=True,
                        requested_effort=effort,
                        rejection_code=router_code,
                    )
                if router_code not in DECLINE_CODES and _empty_upstream_answer(response_data):
                    # The upstream produced nothing at all: no content and no reasoning, so the
                    # router's own parse of an empty string is what its message describes. This is
                    # the answer for this payload at this allowance rather than a transient fault
                    # (:func:`_empty_upstream_answer`), so it is handed to the caller as an
                    # incomplete ``done_reason: "empty"`` result and the ladder advances to the
                    # next rung instead of resubmitting these identical bytes.
                    logger.warning(
                        "ollama_empty_answer_rejected",
                        extra={
                            "service": "ollama",
                            "operation": "generate",
                            "assistant_mode": mode,
                            "thinking_enabled": effort != RECOVERY_EFFORT,
                            "thinking_effort": effort,
                            "sent_thinking_effort": sent_think,
                            "attempt": attempt,
                            "failure_kind": _EMPTY_ANSWER_FAILURE_KIND,
                            "upstream_status": upstream_status,
                            "router_service": service,
                            "router_code": router_code,
                            "output_budget": (payload.get("options") or {}).get("num_predict"),
                        },
                    )
                    return GenerateResult(
                        data=_empty_answer_as_incomplete(response_data),
                        status=upstream_status,
                        selection=selection,
                        think=sent_think,
                        incomplete=True,
                        requested_effort=effort,
                        rejection_code=router_code,
                    )
                action = classify_error(upstream_status, response_data)
                if action == FALLBACK:
                    alternative = self.select_model(
                        vision=vision, exclude={*exclude, service}, pinned_service=pinned_service
                    )
                    if alternative.outcome == "unavailable" and router_code == (
                        "BACKEND_UNAVAILABLE"
                    ):
                        # Nothing to fall back to: an unhealthy backend is retried with backoff.
                        action = RETRY
                retryable = action == RETRY and (
                    upstream_status in RETRYABLE_GENERATE_STATUS_CODES or upstream_status >= 500
                )
                self._log_generate_failure(
                    exc,
                    mode=mode,
                    effort=effort,
                    attempt=attempt,
                    failure_kind="http_status",
                    retryable=retryable or action in {FALLBACK, WAIT},
                    upstream_status=upstream_status,
                    service=service,
                    router_code=router_code,
                    router_action=action,
                )
                if action == FALLBACK:
                    if router_code == "MODEL_NOT_FOUND":
                        logger.warning(
                            "llm_router_model_not_found",
                            extra={
                                "service": "llm_router",
                                "operation": "selection",
                                "router_service": service,
                                "router_code": router_code,
                            },
                        )
                    # The document lagged the router; refresh it, then choose again at once
                    # without the failed service. This consumes no retry attempt.
                    exclude.add(service)
                    await self._refresh_after_router_error()
                    continue
                if action == WAIT:
                    if budget.exhausted:
                        raise self._unavailable_error(
                            RouterSelection(
                                "wait",
                                reason="router_maintenance"
                                if router_code == "MAINTENANCE_MODE"
                                else "router_draining",
                                configuration_id=selection.configuration_id,
                            ),
                            purpose=purpose,
                            waited=budget.waited,
                        ) from exc
                    await self._pause_for_router(budget)
                    await self._refresh_after_router_error()
                    exclude.clear()
                    continue
                details = _generate_error_details(
                    attempt=attempt,
                    failure_kind="http_status",
                    effort=effort,
                    upstream_status=upstream_status,
                    response_data=response_data,
                    router_code=router_code,
                    selection=selection,
                    sent_think=sent_think,
                )
                if router_code in DECLINE_CODES and _selection_may_decline(selection):
                    raise self._declined_error(
                        GenerateResult(
                            data=response_data, status=upstream_status, selection=selection
                        ),
                        details=details,
                        purpose=purpose,
                    ) from exc
                if action == RETRY:
                    if attempt < MAX_GENERATE_ATTEMPTS:
                        await self._wait_before_generate_retry(attempt)
                        attempt += 1
                        continue
                    raise AppError(
                        "ollama_generate_unavailable",
                        "The Ollama router could not complete prompt composition after retrying.",
                        status_code=503,
                        details=details,
                    ) from exc
                if router_code == "context_length_exceeded":
                    raise AppError(
                        "ollama_context_exceeded",
                        "The request does not fit the context window of the model serving it on "
                        "the LLM Router. Shorten the instructions or Creative Direction.",
                        status_code=422,
                        details=details,
                    ) from exc
                raise AppError(
                    "ollama_generate_rejected",
                    "The Ollama router rejected the prompt composition request.",
                    status_code=502,
                    details=details,
                ) from exc
            except httpx.TimeoutException as exc:
                # Only a connection that never opened is retried. A read timeout means the
                # request may still be queued or running; resubmitting it would lose its place.
                retryable = isinstance(exc, httpx.ConnectTimeout)
                self._log_generate_failure(
                    exc,
                    mode=mode,
                    effort=effort,
                    attempt=attempt,
                    failure_kind="timeout",
                    retryable=retryable,
                    service=service,
                )
                if retryable and attempt < MAX_GENERATE_ATTEMPTS:
                    await self._wait_before_generate_retry(attempt)
                    attempt += 1
                    continue
                raise AppError(
                    "ollama_generate_timeout",
                    "The Ollama router timed out while composing the prompt.",
                    status_code=504,
                    details=_generate_error_details(
                        attempt=attempt,
                        failure_kind="timeout",
                        effort=effort,
                        selection=selection,
                        sent_think=sent_think,
                    ),
                ) from exc
            except httpx.HTTPError as exc:
                self._log_generate_failure(
                    exc,
                    mode=mode,
                    effort=effort,
                    attempt=attempt,
                    failure_kind="transport",
                    retryable=True,
                    service=service,
                )
                if attempt < MAX_GENERATE_ATTEMPTS:
                    await self._wait_before_generate_retry(attempt)
                    attempt += 1
                    continue
                raise AppError(
                    "ollama_generate_transport_error",
                    "Prompt Assistant lost its connection to the Ollama router after retrying.",
                    status_code=503,
                    details=_generate_error_details(
                        attempt=attempt,
                        failure_kind="transport",
                        effort=effort,
                        selection=selection,
                        sent_think=sent_think,
                    ),
                ) from exc
            try:
                raw = response.json()
            except ValueError as exc:
                self._log_generate_failure(
                    exc,
                    mode=mode,
                    effort=effort,
                    attempt=attempt,
                    failure_kind="invalid_json",
                    retryable=True,
                    upstream_status=response.status_code,
                    service=service,
                )
                if attempt < MAX_GENERATE_ATTEMPTS:
                    await self._wait_before_generate_retry(attempt)
                    attempt += 1
                    continue
                raise AppError(
                    "ollama_generate_invalid_json",
                    "The Ollama router returned malformed JSON for prompt composition.",
                    status_code=502,
                    details=_generate_error_details(
                        attempt=attempt,
                        failure_kind="invalid_json",
                        effort=effort,
                        upstream_status=response.status_code,
                        selection=selection,
                        sent_think=sent_think,
                    ),
                ) from exc
            received: Any = _normalize_chat_response(raw)
            incomplete, incomplete_code = _router_incomplete(received)
            if (
                incomplete
                and (incomplete_code or "") not in DECLINE_CODES
                and _empty_upstream_answer(received)
            ):
                # The same nothing as the rejected form above, arriving as an answer the router
                # accepted and marked incomplete. It is permanent for this payload, so it goes to
                # the caller as an incomplete ``done_reason: "empty"`` result and the ladder
                # advances instead of resubmitting these bytes at the same allowance.
                logger.warning(
                    "ollama_empty_answer_rejected",
                    extra={
                        "service": "ollama",
                        "operation": "generate",
                        "assistant_mode": mode,
                        "thinking_enabled": effort != RECOVERY_EFFORT,
                        "thinking_effort": effort,
                        "sent_thinking_effort": sent_think,
                        "attempt": attempt,
                        "failure_kind": _EMPTY_ANSWER_FAILURE_KIND,
                        "upstream_status": response.status_code,
                        "router_service": service,
                        "router_code": incomplete_code,
                        "output_budget": (payload.get("options") or {}).get("num_predict"),
                    },
                )
                return GenerateResult(
                    data=_empty_answer_as_incomplete(received),
                    status=response.status_code,
                    selection=selection,
                    think=sent_think,
                    incomplete=True,
                    requested_effort=effort,
                    rejection_code=incomplete_code,
                )
            if incomplete and not (
                isinstance(received, dict) and received.get("done_reason") == "length"
            ):
                # Contract section 9: an incomplete answer is never a completed one, even
                # with text. Classify it like the transient upstream failure it reports.
                failure = AppError(
                    "ollama_generate_incomplete",
                    "The Ollama router ended prompt composition without a complete answer.",
                    status_code=502,
                    details=_generate_error_details(
                        attempt=attempt,
                        failure_kind="incomplete",
                        effort=effort,
                        upstream_status=response.status_code,
                        response_data=received if isinstance(received, dict) else None,
                        router_code=incomplete_code,
                        selection=selection,
                        sent_think=sent_think,
                    ),
                )
                self._log_generate_failure(
                    failure,
                    mode=mode,
                    effort=effort,
                    attempt=attempt,
                    failure_kind="incomplete",
                    retryable=True,
                    upstream_status=response.status_code,
                    service=service,
                    router_code=incomplete_code,
                    router_action=RETRY,
                )
                if incomplete_code in DECLINE_CODES and _selection_may_decline(selection):
                    raise self._declined_error(
                        GenerateResult(
                            data=received, status=response.status_code, selection=selection
                        ),
                        details=failure.details,
                        purpose=purpose,
                    )
                if attempt < MAX_GENERATE_ATTEMPTS:
                    await self._wait_before_generate_retry(attempt)
                    attempt += 1
                    continue
                raise failure
            if attempt > 1:
                logger.info(
                    "ollama_generate_recovered",
                    extra={
                        "service": "ollama",
                        "operation": "generate",
                        "assistant_mode": mode,
                        "thinking_enabled": effort != RECOVERY_EFFORT,
                        "thinking_effort": effort,
                        "attempt": attempt,
                        "max_attempts": MAX_GENERATE_ATTEMPTS,
                    },
                )
            return GenerateResult(
                data=received,
                status=response.status_code,
                selection=selection,
                think=sent_think,
                incomplete=incomplete,
                requested_effort=effort,
            )

    async def _refresh_after_router_error(self) -> None:
        router = self.router
        if router is not None and not router.connected:
            await router.refresh()

    def _unavailable_error(
        self, selection: RouterSelection, *, purpose: str, waited: float = 0.0
    ) -> AppError:
        details: dict[str, Any] = {
            "operation": "generate",
            "failure_kind": "router_selection",
            "router": selection.public(),
        }
        if selection.outcome == "wait":
            details["router_wait_seconds"] = round(waited, 1)
            message = (
                "The LLM Router is still switching configuration after "
                f"{max(1, round(waited / 60))} minutes of waiting; try again shortly."
                if selection.reason != "router_maintenance"
                else "The LLM Router is still in maintenance; try again shortly."
            )
        else:
            message = self._selection_message(selection)
        if purpose == "vision" and selection.reason == "no_vision_model":
            return AppError(
                "vision_unavailable",
                "No available model on the LLM Router can inspect images, so expectations "
                "can't be verified. Apply Creative Direction still works without the check.",
                status_code=503,
                details=details,
            )
        suffix = " Manual prompting still works." if purpose == "compose" else ""
        return AppError(
            "ollama_unavailable", f"{message}{suffix}", status_code=503, details=details
        )

    def _declined_error(
        self, generated: GenerateResult, *, details: dict[str, Any], purpose: str
    ) -> AppError:
        """A non-NSFW model declined: say so plainly, with no retry (contract section 5)."""

        selection = generated.selection
        name = _service_label(selection.service if selection else None)
        if selection is not None and selection.fallback:
            if self.settings.ollama_selection == "named":
                preferred = _service_label(self.settings.ollama_named_models[0])
                prefix = f"{preferred} is unavailable; "
            else:
                prefix = "No NSFW model is available; "
        else:
            prefix = ""
        action = (
            "Edit the expectations or verify the image yourself."
            if purpose == "vision"
            else "Edit the Creative Direction or write the prompt manually."
        )
        logger.warning(
            "llm_router_model_declined",
            extra={
                "service": "llm_router",
                "operation": purpose,
                "router_service": selection.service if selection else None,
                "router_fallback": bool(selection and selection.fallback),
                "router_nsfw": selection.nsfw if selection else None,
            },
        )
        return AppError(
            "ollama_model_declined",
            f"{prefix}{name} declined this request. {action}",
            status_code=422,
            details={**details, "router": _router_diagnostics(generated)},
        )

    async def _wait_before_generate_retry(self, failed_attempt: int) -> None:
        await self.retry_sleeper(GENERATE_RETRY_BASE_SECONDS * (2 ** (failed_attempt - 1)))

    @staticmethod
    def _log_candidate_rejected(
        *,
        mode: str,
        effort: str,
        attempt: int,
        maximum_attempts: int,
        reason: str,
    ) -> None:
        # Candidate text is deliberately not logged; only the redrew-the-sample metadata
        # is recorded so operators can see distinctness retries without exposing prompts.
        logger.info(
            "ollama_candidate_rejected",
            extra={
                "service": "ollama",
                "operation": "generate",
                "assistant_mode": mode,
                "thinking_enabled": effort != RECOVERY_EFFORT,
                "thinking_effort": effort,
                "candidate_attempt": attempt + 1,
                "max_candidate_attempts": maximum_attempts,
                "rejection_reason": reason,
            },
        )

    @staticmethod
    def _log_generate_failure(
        exc: Exception,
        *,
        mode: str,
        effort: str,
        attempt: int,
        failure_kind: str,
        retryable: bool,
        upstream_status: int | None = None,
        service: str | None = None,
        router_code: str | None = None,
        router_action: str | None = None,
    ) -> None:
        logger.warning(
            "ollama_generate_attempt_failed",
            extra={
                "service": "ollama",
                "operation": "generate",
                "assistant_mode": mode,
                "thinking_enabled": effort != RECOVERY_EFFORT,
                "thinking_effort": effort,
                "attempt": attempt,
                "max_attempts": MAX_GENERATE_ATTEMPTS,
                "failure_kind": failure_kind,
                "retryable": retryable,
                "upstream_status": upstream_status,
                "exception_class": type(exc).__name__,
                "router_service": service,
                "router_code": router_code,
                "router_action": router_action,
            },
        )


def _service_label(service: str | None) -> str:
    """A service ID as a display name: ``daytime`` becomes ``Daytime``."""

    return service[:1].upper() + service[1:] if service else "The fallback model"


def _source_configuration_id(source: Mapping[str, Any] | None) -> str | None:
    """The configuration a capabilities document or a stored catalog was published from."""

    if not isinstance(source, Mapping):
        return None
    published = source.get("configuration_id")
    if isinstance(published, str) and published:
        return published
    configuration = source.get("configuration")
    if isinstance(configuration, Mapping) and isinstance(configuration.get("id"), str):
        identity: str = configuration["id"]
        return identity
    return None


def _source_maintenance(source: Mapping[str, Any] | None) -> bool:
    """Whether the router says it is in maintenance, in either catalog shape."""

    if not isinstance(source, Mapping):
        return False
    if source.get("maintenance") is True:
        return True
    router = source.get("router")
    return bool(isinstance(router, Mapping) and router.get("maintenance") is True)


def _source_exclusive(source: Mapping[str, Any] | None) -> bool | None:
    """Whether the published configuration is exclusive, in either catalog shape."""

    if not isinstance(source, Mapping):
        return None
    published = source.get("exclusive")
    if isinstance(published, bool):
        return published
    configuration = source.get("configuration")
    if isinstance(configuration, Mapping) and isinstance(configuration.get("exclusive"), bool):
        exclusive: bool = configuration["exclusive"]
        return exclusive
    return None


def _selection_may_decline(selection: RouterSelection | None) -> bool:
    # Only a model not declared NSFW is expected to refuse; an abliterated model is not.
    return selection is not None and selection.nsfw is not True


def _may_decline(generated: GenerateResult | None) -> bool:
    return generated is not None and _selection_may_decline(generated.selection)


def _looks_like_refusal(text: str) -> bool:
    """Whether a candidate opens like a refusal rather than an image prompt or review."""

    normalized = " ".join(text.replace("\u2019", "'").split()).casefold().lstrip("\"'*_ ")
    return normalized.startswith(_REFUSAL_OPENINGS)


def _estimated_input_tokens(payload: Mapping[str, Any]) -> int:
    """A deliberately high estimate of a request's formatted input tokens.

    Three UTF-8 bytes per token overestimates English text and JSON; each inline image is
    counted at 2048 tokens, above what a 1024 px JPEG costs a llama.cpp vision encoder.
    """

    total = 64
    messages = payload.get("messages")
    for message in messages if isinstance(messages, list) else []:
        if not isinstance(message, Mapping):
            continue
        content = message.get("content")
        if isinstance(content, str):
            total += -(-len(content.encode("utf-8")) // 3) + 8
        images = message.get("images")
        total += 2048 * (len(images) if isinstance(images, list) else 0)
    schema = payload.get("format")
    if schema is not None:
        total += -(-len(json.dumps(schema)) // 3)
    return total


def _format_duration(seconds: float) -> str:
    """A wall-clock duration in the unit a user reads it in."""

    return f"{max(1, round(seconds))} seconds" if seconds < 90 else f"{round(seconds / 60)} minutes"


def requested_effort(think: bool) -> str:
    """The reasoning effort the Creative Direction checkbox asks for, in either state.

    Checked asks for the extra-high effort. Unchecked asks for the model's **default** effort:
    the checkbox chooses how much the model reasons, not whether it reasons at all, so leaving
    it unticked is not a request for no reasoning. Only :data:`RECOVERY_EFFORT` — the
    composition ladder's final fallback and the vision scorer's redraws — means "no reasoning",
    and those are the application's own recovery steps rather than a user's choice.
    """

    return THINKING_EFFORT if think else UNCHECKED_EFFORT


def _allowance_ladder(instruction: str, effort: str) -> tuple[int, ...]:
    """Generated-token allowances to try for one candidate, from a sized start to the ceiling.

    Thinking shares one generated-token allowance with the final object, and on a resident whose
    ``reasoning_budget_tokens`` is ``-1`` nothing this client can read bounds how long the trace
    runs. The first rung is therefore sized from the request
    (:data:`REASONING_ALLOWANCE_MULTIPLIER`) instead of always starting at the smallest
    allowance: a rung that overflows costs its whole
    allowance, so starting small only makes the failure expensive, while a generous allowance
    costs nothing on a request that would have completed anyway. A no-thinking request needs room
    for the answer alone, so it keeps the base allowance.
    """

    if effort == RECOVERY_EFFORT:
        return (OUTPUT_TOKEN_BUDGETS[0],)
    estimated = _estimated_input_tokens({"messages": [{"role": "user", "content": instruction}]})
    needed = estimated * REASONING_ALLOWANCE_MULTIPLIER
    for index, allowance in enumerate(OUTPUT_TOKEN_BUDGETS):
        if allowance >= needed or index == len(OUTPUT_TOKEN_BUDGETS) - 1:
            return OUTPUT_TOKEN_BUDGETS[index:]
    return (OUTPUT_TOKEN_BUDGETS[-1],)


def _over_length_output(data: Any) -> bool:
    """Whether an upstream answer says generation ran out of allowance before it was complete.

    A resident with ``metadata.reasoning.output_limit_policy: "reject"`` does not return the
    truncated success contract section 9 describes (``done_reason: "length"``); it fails the
    request with HTTP 502 ``UPSTREAM_REQUEST_FAILED``, which :func:`classify_error` cannot tell
    from a transient upstream fault. The only length evidence that answer carries is
    ``finish_reason=length`` — in a field, or in the English message until the router publishes
    a code of its own (asked of its maintainer 2026-11-24) — because ``x_router.status:
    "incomplete"`` on its own marks every incomplete answer, including the malformed and empty
    ones this client must not escalate.

    Whatever the wording, the answer is permanent for the payload that produced it: resubmitting
    it unchanged can only fail the same way, so the allowance has to grow first.
    """

    if not isinstance(data, Mapping):
        return False
    body: Mapping[str, Any] = data
    router_value: Any = body.get("x_router")
    router: Mapping[str, Any] = router_value if isinstance(router_value, Mapping) else {}
    if any(source.get(key) == "length" for source in (body, router) for key in _LENGTH_FIELDS):
        return True
    error_value: Any = body.get("error")
    message = error_value.get("message") if isinstance(error_value, Mapping) else None
    return isinstance(message, str) and "finish_reason=length" in message.replace(" ", "")


def _empty_upstream_answer(data: Any) -> bool:
    """Whether an upstream answer carried no content at all, in either shape.

    The engines behind the router can answer a long instruction with nothing: an HTTP 502
    ``UPSTREAM_REQUEST_FAILED`` whose message describes the router's own failed JSON parse of an
    empty string, with ``partial_response.content`` and ``partial_response.reasoning_content``
    both empty (measured 2026-12-06 on ``qwen4-abl-two-engine-256k``, where the empty-stop rate is
    a named tripwire of the serving engine). The same nothing can arrive as an accepted answer the
    router marks incomplete. Either way the engine produced no text, so there is nothing to parse,
    nothing to escalate the allowance *for*, and nothing to retry at the same allowance: like an
    over-length rejection this is permanent for the payload that produced it, which is why it is
    returned to the caller as an incomplete answer instead of being classified as a transient
    upstream fault. It is intermittent across submissions of the same payload, so the recovery is
    the next rung -- a genuinely different request -- and not a resubmission of these bytes.

    A decline code is not checked here: :data:`DECLINE_CODES` answers keep their documented
    "reported plainly, never retried" behaviour (contract sections 5 and 9).
    """

    if not isinstance(data, Mapping):
        return False
    body: Mapping[str, Any] = data
    # The router reports what the upstream did produce in ``partial_response`` (a rejected
    # request) or in ``message`` / ``response`` / ``thinking`` (an accepted answer). A body that
    # carries none of those shapes says nothing about the upstream, so at least one has to be
    # present before "no text" can mean "the upstream produced nothing" rather than "this error
    # body has no answer field" -- otherwise every SERVICE_OFFLINE or BACKEND_DRAINING answer,
    # which carries only an error, would look like an empty completion.
    shapes = (
        body.get("partial_response"),
        body.get("message"),
        body.get("response"),
        body.get("thinking"),
    )
    if not any(isinstance(shape, (Mapping, str)) for shape in shapes):
        return False
    for container, key in _ANSWER_TEXT_SOURCES:
        holder: Any = body.get(container) if container else body
        if not isinstance(holder, Mapping):
            continue
        text = holder.get(key)
        if isinstance(text, str) and text.strip():
            return False
    return True


def _empty_answer_as_incomplete(data: Any) -> dict[str, Any]:
    """An empty upstream answer in the shape the escalation ladder already understands.

    The mirror of :func:`_over_length_as_incomplete`: the ladder escalates on an answer that
    reported a reached limit, and an answer that reported nothing is reported to it the same way
    so one code path advances the plan for both. ``done_reason`` stays ``"empty"`` rather than
    ``"length"`` because the two mean different things and the user is told which one happened.
    """

    result = dict(data) if isinstance(data, Mapping) else {}
    router = dict(result["x_router"]) if isinstance(result.get("x_router"), Mapping) else {}
    router.setdefault("status", "incomplete")
    router.setdefault("stop_reason", _EMPTY_ANSWER_DONE_REASON)
    result["x_router"] = router
    result["done_reason"] = _EMPTY_ANSWER_DONE_REASON
    return result


def _over_length_as_incomplete(data: Any) -> dict[str, Any]:
    """An over-length rejection in the shape the escalation ladder already understands.

    The ladder escalates on an accepted answer that reported ``done_reason: "length"``. A
    rejection with the same meaning is reported to it the same way, so one code path grows the
    allowance for both, and the reason it was rejected stays visible in the diagnostics.
    """

    result = dict(data) if isinstance(data, Mapping) else {}
    router = dict(result["x_router"]) if isinstance(result.get("x_router"), Mapping) else {}
    router.setdefault("status", "incomplete")
    router.setdefault("stop_reason", "length")
    result["x_router"] = router
    result["done_reason"] = "length"
    return result


def _fit_output_limit(
    payload: Mapping[str, Any], model: Mapping[str, Any] | None
) -> dict[str, Any] | None:
    """Options with ``num_predict`` reduced to fit the serving model's context, or None.

    The router admits a request when formatted input + requested output +
    ``metadata.context_safety_reserve`` fits ``context_window`` (contract section 8). The
    limits always come from the model chosen for this request, never a hard-coded size; a
    request that cannot fit at all is sent unchanged so the router's exact
    ``context_length_exceeded`` arithmetic is reported.
    """

    options = payload.get("options")
    window = model.get("context_window") if isinstance(model, Mapping) else None
    if not isinstance(options, Mapping) or not isinstance(window, int) or window <= 0:
        return None
    requested = options.get("num_predict")
    if not isinstance(requested, int) or isinstance(requested, bool) or requested <= 0:
        return None
    metadata = model.get("metadata") if isinstance(model, Mapping) else None
    reserve = metadata.get("context_safety_reserve") if isinstance(metadata, Mapping) else None
    reserve = reserve if isinstance(reserve, int) and reserve >= 0 else 1024
    room = window - reserve - _estimated_input_tokens(payload)
    if room < 1 or requested <= room:
        return None
    logger.warning(
        "llm_router_output_limit_reduced",
        extra={
            "service": "llm_router",
            "operation": "generate",
            "output_budget": requested,
            "next_output_budget": room,
        },
    )
    return {**options, "num_predict": room}


def _router_incomplete(data: Any) -> tuple[bool, str | None]:
    """Whether the router marked an answer incomplete, and the code it gave (section 9)."""

    if not isinstance(data, dict):
        return False, None
    router = data.get("x_router")
    status = router.get("status") if isinstance(router, dict) else None
    if status != "incomplete" and data.get("done_reason") != "error":
        return False, None
    code = router.get("stop_reason") if isinstance(router, dict) else None
    if not isinstance(code, str) or not code:
        code = error_code(data)
    return True, code if isinstance(code, str) and code else None


def _router_diagnostics(generated: GenerateResult) -> dict[str, Any]:
    """Which service served a request and how: service IDs only, never canonical IDs."""

    selection = generated.selection
    diagnostics: dict[str, Any] = {
        **(selection.public() if selection else {}),
        "thinking_effort": generated.think,
    }
    data = generated.data if isinstance(generated.data, dict) else {}
    router = data.get("x_router")
    record_id = router.get("record_id") if isinstance(router, dict) else None
    if isinstance(record_id, str) and record_id:
        diagnostics["record_id"] = record_id[:100]
    return diagnostics


def _normalize_chat_response(data: Any) -> Any:
    if not isinstance(data, dict) or not isinstance(data.get("message"), dict):
        return data
    # Keep the existing structured-output parser and bounded diagnostics shared across
    # final content and parser-compatible thinking, without retaining raw reasoning.
    normalized = {key: value for key, value in data.items() if key != "message"}
    message = data["message"]
    normalized["response"] = message.get("content", "")
    if "thinking" in message:
        normalized["thinking"] = message["thinking"]
    return normalized


def _json_object(raw_text: str) -> dict[str, Any] | None:
    text = raw_text.strip()
    if text.startswith("```") and text.endswith("```"):
        text = "\n".join(text.splitlines()[1:-1]).strip()
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def _response_object_with_source(data: dict[str, Any]) -> tuple[dict[str, Any] | None, str | None]:
    # Like prompt composition: final content first, then a schema object a thinking
    # parser left in ``thinking``. Unstructured reasoning is never accepted.
    for source in ("response", "thinking"):
        value = data.get(source)
        parsed = _json_object(value) if isinstance(value, str) else None
        if parsed is not None and "results" in parsed:
            return parsed, source
    return None, None


def _generate_error_details(
    *,
    attempt: int,
    failure_kind: str,
    effort: str,
    upstream_status: int | None = None,
    response_data: dict[str, Any] | None = None,
    router_code: str | None = None,
    selection: RouterSelection | None = None,
    sent_think: bool | str | None = None,
) -> dict[str, Any]:
    details: dict[str, Any] = {
        "operation": "generate",
        "failure_kind": failure_kind,
        "attempts": attempt,
        "thinking_enabled": effort != RECOVERY_EFFORT,
        "thinking_effort": effort,
    }
    if upstream_status is not None:
        details["upstream_status"] = upstream_status
    details.update(
        _response_diagnostics(
            response_data or {},
            status=upstream_status,
            validation_stage=failure_kind,
        )
    )
    if router_code is not None:
        details["router_code"] = router_code[:100]
    if selection is not None:
        details["router"] = {**selection.public(), "thinking_effort": sent_think}
    return details


def _safe_json_object(response: httpx.Response) -> dict[str, Any] | None:
    try:
        value = response.json()
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def _safe_metadata_string(value: Any, *, maximum: int) -> str | None:
    if not isinstance(value, str):
        return None
    stripped = value.strip()
    return stripped[:maximum] if stripped else None


def _rung_failure_kinds(diagnostics: Sequence[dict[str, Any]]) -> list[str]:
    """What ended each rung of one candidate, in order.

    Either the cause recorded on that rung (``length``, ``empty``, or the failure kind of a
    request that never answered), ``"wall_clock"`` for a rung the ceiling stopped before it was
    sent, or ``"unknown"`` when the record says nothing. This is what lets the caller tell a
    candidate that ran out of allowance from one whose requests all failed in transport, so the
    terminal error names the cause that actually happened.
    """

    kinds: list[str] = []
    for entry in diagnostics:
        kind = entry.get("failure_kind")
        if isinstance(kind, str) and kind:
            kinds.append(kind)
            continue
        reason = entry.get("done_reason")
        if isinstance(reason, str) and reason:
            kinds.append(reason)
            continue
        if entry.get("validation_stage") == "wall_clock_exhausted":
            kinds.append("wall_clock")
            continue
        kinds.append("unknown")
    return kinds


def _last_rung_reason(diagnostics: Sequence[dict[str, Any]]) -> str | None:
    """Why the rung before the recovery rung gave up, in the wording the notice uses."""

    if not diagnostics:
        return None
    last = diagnostics[-1]
    kind = last.get("failure_kind")
    if isinstance(kind, str) and kind:
        # The empty-answer rung is recorded with its cause under ``failure_kind``; the notice
        # keys off the same token the diagnostics use for it.
        return _EMPTY_ANSWER_DONE_REASON if kind == _EMPTY_ANSWER_FAILURE_KIND else kind
    reason = last.get("done_reason")
    return reason if isinstance(reason, str) and reason else None


def _response_diagnostics(
    data: dict[str, Any],
    *,
    status: int | None,
    validation_stage: str,
    selected_field: str | None = None,
    warnings: Sequence[str] = (),
) -> dict[str, Any]:
    response_text = data.get("response")
    thinking_text = data.get("thinking")
    diagnostics: dict[str, Any] = {
        "model": _safe_metadata_string(data.get("model"), maximum=255),
        "status": status,
        "field_presence": {
            "response": "response" in data,
            "thinking": "thinking" in data,
        },
        "response_length": len(response_text) if isinstance(response_text, str) else 0,
        "thinking_length": len(thinking_text) if isinstance(thinking_text, str) else 0,
        "done_reason": _safe_metadata_string(data.get("done_reason"), maximum=100),
        "validation_stage": validation_stage,
    }
    if selected_field is not None:
        diagnostics["selected_field"] = selected_field
    if warnings:
        diagnostics["warnings"] = list(warnings)
    router = data.get("x_router")
    if isinstance(router, dict):
        # The router's own completion state and archive record, for tracing (section 9).
        for key, source in (
            ("router_status", "status"),
            ("router_stop_reason", "stop_reason"),
            ("router_record_id", "record_id"),
        ):
            value = _safe_metadata_string(router.get(source), maximum=100)
            if value is not None:
                diagnostics[key] = value
    return diagnostics


def _with_output_budget_diagnostics(
    diagnostics: dict[str, Any],
    *,
    attempts: int,
    allowances: Sequence[int],
    selected_attempt: int | None = None,
    attempt_diagnostics: Sequence[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    enriched = {
        **diagnostics,
        "output_budget_attempts": attempts,
        "output_budgets": list(allowances),
    }
    if selected_attempt is not None:
        enriched["selected_output_budget_attempt"] = selected_attempt
        enriched["selected_output_budget"] = allowances[selected_attempt - 1]
    if attempt_diagnostics is not None:
        enriched["output_budget_attempt_diagnostics"] = list(attempt_diagnostics)
    return enriched


def _instruction(
    *,
    mode: str,
    prompt: str,
    direction: str,
    instructions: str | None = None,
    feedback: str | None = None,
) -> str:
    prefix = DEFAULT_PROMPT_INSTRUCTIONS[mode] if instructions is None else instructions.strip()
    if mode == "refine":
        instruction = f"{prefix}\n\nCurrent prompt:\n{prompt}\n\nCreative direction:\n{direction}"
        return f"{instruction}\n\nCorrection:\n{feedback}" if feedback else instruction
    return f"{prefix}\n\n{direction}"


def _extract_prompt(raw_text: str) -> str:
    text = raw_text.strip()
    structured = _extract_structured_prompt(text)
    return structured or text


def _same_prompt(first: str, second: str) -> bool:
    return _normalize_prompt(first) == _normalize_prompt(second)


def _normalize_prompt(value: str) -> str:
    return " ".join(value.split()).casefold()


def _distinct_prompts(prompts: Sequence[str]) -> dict[str, str]:
    distinct: dict[str, str] = {}
    for prompt in prompts:
        normalized = _normalize_prompt(prompt)
        if normalized:
            distinct.setdefault(normalized, prompt.strip())
    return distinct


def _create_excluded_prompts(
    current_prompt: str,
    direction: str,
    excluded_prompts: Sequence[str],
) -> dict[str, str]:
    # Create mode must return a prompt distinct from the current prompt and from past
    # outputs for the same direction, and it must expand the direction itself: a
    # candidate that only repeats the direction is a degenerate sample, not a new
    # prompt, so the normalized direction is part of the forbidden set.
    return _distinct_prompts((current_prompt, direction, *excluded_prompts))


def _is_direction_echo(candidate: str, direction: str) -> bool:
    # Deterministic create-mode rule: a candidate is a direction echo when its
    # normalized text is contained in the normalized direction, which covers
    # case/whitespace-variant verbatim echoes, truncated directions, and fragments.
    # A genuine expansion or paraphrase is always strictly longer than the direction
    # or not a substring of it, so it is never classified as an echo.
    normalized_direction = _normalize_prompt(direction)
    if not normalized_direction:
        return False
    return _normalize_prompt(candidate) in normalized_direction


def _candidate_temperature(mode: str, attempt: int, *, chained: bool = False) -> float:
    if mode == "refine":
        schedule = CHAINED_REFINE_TEMPERATURES if chained else REFINE_TEMPERATURES
        return schedule[min(attempt, len(schedule) - 1)]
    return min(0.9, 0.5 + (attempt * 0.2))


def _generate_payload(
    *,
    mode: str,
    instruction: str,
    effort: str = THINKING_EFFORT,
    attempt: int = 0,
    seed: int | None = 0,
    output_budget: int = OUTPUT_TOKEN_BUDGETS[0],
    chained: bool = False,
) -> dict[str, Any]:
    if (
        not isinstance(seed, int)
        or isinstance(seed, bool)
        or not 0 <= seed <= CANDIDATE_SEED_MAXIMUM
    ):
        raise ValueError(f"{mode} sampling requires an in-range integer seed")
    options = {
        "temperature": _candidate_temperature(mode, attempt, chained=chained),
        "seed": seed,
        "num_predict": output_budget,
    }
    return {
        "messages": [{"role": "user", "content": instruction}],
        "stream": False,
        # The requested effort, resolved to the wire value of the model that serves it by
        # _generate. "off" here means the application's own recovery step, never the Creative
        # Direction checkbox's unchecked state: that is "default" (see requested_effort).
        "think": effort,
        "format": {
            "type": "object",
            "properties": {"prompt": {"type": "string"}},
            "required": ["prompt"],
            "additionalProperties": False,
        },
        "options": options,
        # The llama.cpp router forwards only a top-level seed; Ollama reads options.seed and
        # ignores this field. Sending both keeps candidate sampling reproducible on either.
        "seed": seed,
    }


def _response_prompt(data: dict[str, Any]) -> str:
    return _response_prompt_with_source(data)[0]


def _response_prompt_with_source(data: dict[str, Any]) -> tuple[str, str | None]:
    raw_text = data.get("response")
    final = _extract_structured_prompt(raw_text) if isinstance(raw_text, str) else ""
    if final:
        return final, "response"
    # Thinking-capable Ollama parsers can place a schema-constrained final object in
    # `thinking` while leaving `response` empty. Only accept a structured prompt from
    # that field so internal reasoning can never become the visible image prompt.
    thinking_text = data.get("thinking")
    final = _extract_structured_prompt(thinking_text) if isinstance(thinking_text, str) else ""
    return (final, "thinking") if final else ("", None)


def _has_thinking_output(data: dict[str, Any]) -> bool:
    thinking_text = data.get("thinking")
    return isinstance(thinking_text, str) and bool(thinking_text.strip())


def _extract_structured_prompt(raw_text: str) -> str:
    text = raw_text.strip()
    try:
        parsed = json.loads(text)
        prompt = parsed.get("prompt") if isinstance(parsed, dict) else None
        if isinstance(prompt, str):
            return prompt.strip()
    except json.JSONDecodeError:
        pass
    if text.startswith("```") and text.endswith("```"):
        lines = text.splitlines()
        text = "\n".join(lines[1:-1]).strip()
        try:
            parsed = json.loads(text)
            prompt = parsed.get("prompt") if isinstance(parsed, dict) else None
            if isinstance(prompt, str):
                return prompt.strip()
        except json.JSONDecodeError:
            pass
    return ""
