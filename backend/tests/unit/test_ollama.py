from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from pathlib import Path

import httpx
import pytest
from app.config import Settings
from app.errors import AppError
from app.main import JsonFormatter
from app.services.ollama import (
    OUTPUT_TOKEN_BUDGETS,
    RECOVERY_EFFORT,
    REFINE_RETRY_FEEDBACK,
    THINKING_EFFORT,
    UNCHECKED_EFFORT,
    OllamaAdapter,
    _allowance_ladder,
    _create_excluded_prompts,
    _extract_prompt,
    _generate_payload,
    _has_thinking_output,
    _instruction,
    _is_direction_echo,
    requested_effort,
)
from tests.router_fixtures import (
    CAPABILITIES_PATH,
    RECOVERY_EFFORT_WIRE,
    UNCHECKED_EFFORT_WIRE,
    capabilities_response,
    empty_answer_rejection,
)


def _settings(tmp_path: Path) -> Settings:
    return Settings(
        data_dir=tmp_path,
        session_secret="test-session-secret-material-0123456789",
        ollama_base_url="http://ollama.test",
        ollama_model=None,
        test_mode=True,
    )


def test_refine_instruction_only_defines_the_outcome_and_inputs() -> None:
    current = (
        "Two scarlet macaws on a rain-dark branch, one facing left, 85mm lens, "
        "shallow depth of field, no flowers"
    )
    direction = "Change the rain to snow."

    instruction = _instruction(mode="refine", prompt=current, direction=direction)

    assert instruction == (
        "You are an expert prompt writer for Krea 2 and other current text-to-image models. "
        "Refine the current prompt according to the creative direction. The returned prompt "
        "must incorporate that direction and must not repeat the current prompt unchanged.\n\n"
        f"Current prompt:\n{current}\n\nCreative direction:\n{direction}"
    )


def test_create_instruction_only_defines_the_outcome_and_direction() -> None:
    instruction = _instruction(
        mode="create",
        prompt="this existing prompt is deliberately irrelevant",
        direction="a ceramic robot",
    )

    assert instruction == (
        "You are an expert prompt writer for Krea 2 and other current text-to-image models. "
        "Create one complete, polished, directly usable image prompt from this creative "
        "direction. Expand the direction: keep its subject and intent, and add concrete "
        "subject details, setting, lighting, camera, and style or quality terms. Never "
        "return the direction verbatim or unchanged:\n\na ceramic robot"
    )


def test_extract_prompt_supports_structured_and_plain_text_responses() -> None:
    assert _extract_prompt(json.dumps({"prompt": "  a detailed scene  "})) == "a detailed scene"
    assert _extract_prompt('```json\n{"prompt": "a fenced response"}\n```') == ("a fenced response")
    assert _extract_prompt("  a plain response  ") == "a plain response"


def test_thinking_output_must_be_a_nonempty_string() -> None:
    assert _has_thinking_output({"thinking": "considered the constraints"}) is True
    assert _has_thinking_output({"thinking": "  "}) is False
    assert _has_thinking_output({"response": '{"prompt":"portrait"}'}) is False


def test_duplicate_create_retry_changes_sampling_without_adding_instructions() -> None:
    instruction = _instruction(mode="create", prompt="", direction="a ceramic robot")
    payload = _generate_payload(mode="create", instruction=instruction, attempt=1, seed=90210)

    assert payload["messages"][0]["content"] == instruction
    assert payload["options"] == {
        "temperature": 0.7,
        "seed": 90210,
        "num_predict": OUTPUT_TOKEN_BUDGETS[0],
    }
    assert payload["think"] == "xhigh"


def test_refine_retry_changes_sampling() -> None:
    payload = _generate_payload(
        mode="refine",
        instruction="refine this",
        attempt=2,
        seed=90210,
    )

    # A replayed production echo stayed unchanged at 0.1 and 0.5 and changed at 1.0, so the
    # final redraw reaches 1.0.
    assert payload["options"] == {
        "temperature": 1.0,
        "seed": 90210,
        "num_predict": OUTPUT_TOKEN_BUDGETS[0],
    }
    # The llama.cpp router forwards only a top-level seed.
    assert payload["seed"] == 90210


def test_refine_sampling_escalates_and_chained_refinement_starts_warmer() -> None:
    def temperatures(*, chained: bool) -> list[object]:
        return [
            _generate_payload(
                mode="refine", instruction="refine this", attempt=attempt, seed=1, chained=chained
            )["options"]["temperature"]
            for attempt in range(3)
        ]

    assert temperatures(chained=False) == [0.1, 0.7, 1.0]
    assert temperatures(chained=True) == [0.7, 1.0, 1.0]


def test_refine_correction_is_appended_only_when_supplied() -> None:
    plain = _instruction(mode="refine", prompt="a portrait", direction="warmer")
    corrected = _instruction(
        mode="refine", prompt="a portrait", direction="warmer", feedback=REFINE_RETRY_FEEDBACK
    )

    assert corrected == f"{plain}\n\nCorrection:\n{REFINE_RETRY_FEEDBACK}"
    assert _instruction(mode="create", prompt="", direction="a fox", feedback="ignored") == (
        _instruction(mode="create", prompt="", direction="a fox")
    )


def test_thinking_mode_selects_an_effort_and_never_switches_reasoning_off() -> None:
    """The Creative Direction checkbox chooses how much the model reasons, not whether."""

    checked = _generate_payload(
        mode="refine", instruction="refine this", effort=requested_effort(True)
    )
    unchecked = _generate_payload(
        mode="refine", instruction="refine this", effort=requested_effort(False)
    )
    recovery = _generate_payload(mode="refine", instruction="refine this", effort=RECOVERY_EFFORT)

    assert requested_effort(True) == THINKING_EFFORT == "xhigh"
    assert requested_effort(False) == UNCHECKED_EFFORT == "default"
    assert checked["think"] == THINKING_EFFORT
    # Unchecked is the model's default effort, never the absence of reasoning: only the
    # application's own recovery steps ask for that.
    assert unchecked["think"] == UNCHECKED_EFFORT
    assert unchecked["think"] != RECOVERY_EFFORT
    assert recovery["think"] == RECOVERY_EFFORT


def test_allowance_ladder_starts_where_the_instruction_needs_it() -> None:
    """A short instruction keeps the cheap ladder; a production one needs the ceiling."""

    short = _instruction(mode="refine", prompt="a portrait", direction="warmer light")
    long_instruction = _instruction(
        mode="refine",
        prompt="a portrait " * 60,
        direction="Keep the subject's face consistent. " * 300,
    )

    assert _allowance_ladder(short, THINKING_EFFORT) == OUTPUT_TOKEN_BUDGETS
    # The production instruction measured 20,180 generated tokens of trace on 2026-11-24, so a
    # ladder for it starts at the ceiling instead of burning four allowances that must overflow.
    assert _allowance_ladder(long_instruction, THINKING_EFFORT) == (OUTPUT_TOKEN_BUDGETS[-1],)
    # A recovery attempt needs room for the answer only, never the ladder.
    assert _allowance_ladder(long_instruction, RECOVERY_EFFORT) == (OUTPUT_TOKEN_BUDGETS[0],)


def test_response_only_structured_output_is_accepted_with_a_capability_warning(
    tmp_path: Path,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            return httpx.Response(
                200,
                json={
                    "model": "response-only-model",
                    "response": json.dumps({"prompt": "a portrait in warm window light"}),
                    "done": True,
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 500,
        )
        try:
            result = await adapter.compose(
                mode="refine",
                prompt="a portrait",
                direction="use warm window light",
            )
        finally:
            await adapter.close()

        assert result.prompt == "a portrait in warm window light"
        assert result.model == "response-only-model"
        assert result.raw_response == {
            "model": "response-only-model",
            "status": 200,
            "field_presence": {"response": True, "thinking": False},
            "response_length": len('{"prompt": "a portrait in warm window light"}'),
            "thinking_length": 0,
            "done_reason": "stop",
            "validation_stage": "complete",
            "selected_field": "response",
            "warnings": ["thinking_output_missing"],
            "output_budget_attempts": 1,
            "output_budgets": [OUTPUT_TOKEN_BUDGETS[0]],
            "selected_output_budget_attempt": 1,
            "selected_output_budget": OUTPUT_TOKEN_BUDGETS[0],
            # No rung of this candidate ended permanently, so there is no cause to name.
            "failure_kinds": [],
            "temperature": 0.1,
            "candidate_sha256": hashlib.sha256(b"a portrait in warm window light").hexdigest(),
            # The service the router served it on: a service ID, never a canonical model ID.
            "router": {
                "service": "nighttime",
                "nsfw": True,
                "fallback": False,
                "reason": "most_capable_nsfw",
                "configuration_id": "fake-paired",
                "thinking_effort": "xhigh",
            },
        }
        assert "warm window light" not in json.dumps(result.raw_response)
        assert result.service == "nighttime"
        assert result.fallback is False

    asyncio.run(scenario())


def test_thinking_only_structured_output_remains_supported(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": "",
                    "thinking": json.dumps(
                        {"prompt": "a fox beneath moonlit pines, snow drifting in cold blue night"}
                    ),
                    "done": True,
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 42,
        )
        try:
            result = await adapter.compose(
                mode="create",
                prompt="",
                direction="a fox beneath moonlit pines",
            )
        finally:
            await adapter.close()

        assert result.prompt == "a fox beneath moonlit pines, snow drifting in cold blue night"
        assert result.raw_response["selected_field"] == "thinking"
        assert "warnings" not in result.raw_response

    asyncio.run(scenario())


def test_thinking_create_retries_length_with_only_a_larger_output_budget(
    tmp_path: Path,
) -> None:
    payloads: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            if len(payloads) == 1:
                return httpx.Response(
                    200,
                    json={
                        "model": "thinking-model",
                        "response": "",
                        "thinking": "private partial reasoning that is not structured output",
                        "done": True,
                        "done_reason": "length",
                        "eval_count": OUTPUT_TOKEN_BUDGETS[0],
                    },
                )
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": json.dumps(
                        {"prompt": "a fox beneath moonlit pines, snow drifting in cold blue night"}
                    ),
                    "thinking": "completed private reasoning",
                    "done": True,
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 90210,
        )
        try:
            result = await adapter.compose(
                mode="create",
                prompt="old prompt",
                direction="a fox beneath moonlit pines",
                think=True,
            )
        finally:
            await adapter.close()

        assert result.prompt == "a fox beneath moonlit pines, snow drifting in cold blue night"
        assert result.duration_ms >= 0
        assert result.raw_response["output_budget_attempts"] == 2
        assert result.raw_response["output_budgets"] == list(OUTPUT_TOKEN_BUDGETS[:2])
        assert result.raw_response["selected_output_budget_attempt"] == 2
        assert result.raw_response["selected_output_budget"] == OUTPUT_TOKEN_BUDGETS[1]
        assert "private partial reasoning" not in json.dumps(result.raw_response)

    asyncio.run(scenario())

    assert len(payloads) == 2
    first, second = payloads
    assert first["think"] == "xhigh"
    assert second["think"] == "xhigh"
    assert first["format"] == second["format"]
    assert first["messages"][0]["content"] == second["messages"][0]["content"]
    assert first["options"] == {
        "temperature": 0.5,
        "seed": 90210,
        "num_predict": OUTPUT_TOKEN_BUDGETS[0],
    }
    assert second["options"] == {
        "temperature": 0.5,
        "seed": 90210,
        "num_predict": OUTPUT_TOKEN_BUDGETS[1],
    }


def test_output_budget_retry_does_not_consume_create_distinctness_attempt(
    tmp_path: Path,
) -> None:
    payloads: list[dict[str, object]] = []
    responses = [
        {
            "model": "thinking-model",
            "response": "",
            "thinking": "partial reasoning",
            "done": True,
            "done_reason": "length",
        },
        {
            "model": "thinking-model",
            "response": json.dumps({"prompt": "old prompt"}),
            "thinking": "complete reasoning",
            "done": True,
            "done_reason": "stop",
        },
        {
            "model": "thinking-model",
            "response": json.dumps({"prompt": "a distinct fox portrait"}),
            "thinking": "complete reasoning",
            "done": True,
            "done_reason": "stop",
        },
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            return httpx.Response(200, json=responses.pop(0))
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 500,
        )
        try:
            result = await adapter.compose(
                mode="create",
                prompt="old prompt",
                direction="a fox portrait",
            )
        finally:
            await adapter.close()
        assert result.prompt == "a distinct fox portrait"

    asyncio.run(scenario())

    assert [payload["options"]["num_predict"] for payload in payloads] == [
        OUTPUT_TOKEN_BUDGETS[0],
        OUTPUT_TOKEN_BUDGETS[1],
        OUTPUT_TOKEN_BUDGETS[0],
    ]
    assert [payload["options"]["seed"] for payload in payloads] == [500, 500, 501]
    assert [payload["options"]["temperature"] for payload in payloads] == [0.5, 0.5, 0.7]
    assert len({payload["messages"][0]["content"] for payload in payloads}) == 1


def test_refine_retries_length_with_deterministic_sampling(tmp_path: Path) -> None:
    payloads: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            if len(payloads) == 1:
                return httpx.Response(
                    200,
                    json={
                        "model": "thinking-model",
                        "response": "",
                        "thinking": "partial reasoning",
                        "done_reason": "length",
                    },
                )
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": "",
                    "thinking": json.dumps({"prompt": "a warmer detailed portrait"}),
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 500,
        )
        try:
            result = await adapter.compose(
                mode="refine",
                prompt="a portrait",
                direction="make it warmer",
            )
        finally:
            await adapter.close()
        assert result.prompt == "a warmer detailed portrait"

    asyncio.run(scenario())

    assert [payload["options"] for payload in payloads] == [
        {"temperature": 0.1, "seed": 500, "num_predict": budget}
        for budget in OUTPUT_TOKEN_BUDGETS[:2]
    ]


def test_complete_structured_prompt_is_accepted_even_when_done_reason_is_length(
    tmp_path: Path,
) -> None:
    generate_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal generate_calls
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            generate_calls += 1
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": json.dumps({"prompt": "a complete warm portrait"}),
                    "thinking": "reasoning reached a valid answer",
                    "done_reason": "length",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(_settings(tmp_path), transport=httpx.MockTransport(handler))
        try:
            result = await adapter.compose(
                mode="refine",
                prompt="a portrait",
                direction="make it warmer",
            )
        finally:
            await adapter.close()
        assert result.prompt == "a complete warm portrait"
        assert result.raw_response["done_reason"] == "length"
        assert result.raw_response["selected_output_budget_attempt"] == 1

    asyncio.run(scenario())
    assert generate_calls == 1


def test_repeated_length_exhaustion_is_bounded_and_privacy_safe(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    payloads: list[dict[str, object]] = []
    private_reasoning = "private direction and prompt fragments must not be retained"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            if payloads[-1]["think"] == RECOVERY_EFFORT_WIRE:
                # The no-thinking fallback still fits the shared allowance.
                return httpx.Response(
                    200,
                    json={
                        "model": "thinking-model",
                        "response": json.dumps({"prompt": "a warmer detailed portrait"}),
                        "done": True,
                        "done_reason": "stop",
                    },
                )
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": "",
                    "thinking": private_reasoning,
                    "done": True,
                    "done_reason": "length",
                    "eval_count": payloads[-1]["options"]["num_predict"],
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(_settings(tmp_path), transport=httpx.MockTransport(handler))
        try:
            with caplog.at_level(logging.INFO, logger="app.services.ollama"):
                result = await adapter.compose(
                    mode="refine",
                    prompt="private original prompt",
                    direction="private creative direction",
                )
        finally:
            await adapter.close()

        assert result.prompt == "a warmer detailed portrait"
        assert result.raw_response["used_no_thinking_fallback"] is True
        assert result.raw_response["validation_stage"] == "complete"
        assert result.raw_response["output_budget_attempts"] == len(OUTPUT_TOKEN_BUDGETS) + 1
        assert result.raw_response["output_budgets"] == [
            *OUTPUT_TOKEN_BUDGETS,
            OUTPUT_TOKEN_BUDGETS[0],
        ]
        assert result.raw_response["selected_output_budget_attempt"] == (
            len(OUTPUT_TOKEN_BUDGETS) + 1
        )
        assert result.raw_response["selected_output_budget"] == OUTPUT_TOKEN_BUDGETS[0]
        fallback_diagnostic = result.raw_response["output_budget_attempt_diagnostics"][-1]
        assert fallback_diagnostic["validation_stage"] == "no_thinking_fallback"
        assert fallback_diagnostic["used_no_thinking_fallback"] is True
        serialized = json.dumps(result.raw_response)
        assert private_reasoning not in serialized
        assert "private original prompt" not in serialized
        assert "private creative direction" not in serialized
        retry_records = [
            record.__dict__
            for record in caplog.records
            if record.getMessage() == "ollama_output_budget_retry"
        ]
        assert len(retry_records) == len(OUTPUT_TOKEN_BUDGETS) - 1
        fallback_records = [
            record.__dict__
            for record in caplog.records
            if record.getMessage() == "ollama_output_budget_no_thinking_fallback"
        ]
        assert len(fallback_records) == 1
        fallback_record = fallback_records[0]
        assert fallback_record["service"] == "ollama"
        assert fallback_record["operation"] == "generate"
        assert fallback_record["assistant_mode"] == "refine"
        assert fallback_record["thinking_enabled"] is True
        assert fallback_record["fallback_thinking_enabled"] is False
        assert fallback_record["candidate_attempt"] == 1
        assert fallback_record["output_budget"] == OUTPUT_TOKEN_BUDGETS[0]
        assert fallback_record["done_reason"] == "length"
        serialized_logs = json.dumps([*retry_records, *fallback_records], default=str)
        assert private_reasoning not in serialized_logs
        assert "private original prompt" not in serialized_logs
        assert "private creative direction" not in serialized_logs

    asyncio.run(scenario())
    assert [payload["options"]["num_predict"] for payload in payloads] == [
        *OUTPUT_TOKEN_BUDGETS,
        OUTPUT_TOKEN_BUDGETS[0],
    ]
    assert [payload["think"] for payload in payloads] == [THINKING_EFFORT] * len(
        OUTPUT_TOKEN_BUDGETS
    ) + [RECOVERY_EFFORT_WIRE]
    # The fallback reuses the candidate's seed and temperature.
    assert payloads[-1]["options"]["seed"] == payloads[0]["options"]["seed"]
    assert payloads[-1]["options"]["temperature"] == payloads[0]["options"]["temperature"]


def test_thinking_overflow_falls_back_to_no_thinking_on_first_candidate(
    tmp_path: Path,
) -> None:
    payloads: list[dict[str, object]] = []
    fallback_prompt = "a fox beneath moonlit pines, snow drifting in cold blue night"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            if payloads[-1]["think"] == RECOVERY_EFFORT_WIRE:
                return httpx.Response(
                    200,
                    json={
                        "model": "thinking-model",
                        "response": json.dumps({"prompt": fallback_prompt}),
                        "done": True,
                        "done_reason": "stop",
                    },
                )
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": "",
                    "thinking": "reasoning that outgrows every allowance",
                    "done": True,
                    "done_reason": "length",
                    "eval_count": payloads[-1]["options"]["num_predict"],
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 90210,
        )
        try:
            result = await adapter.compose(
                mode="create",
                prompt="old prompt",
                direction="a fox beneath moonlit pines",
                think=True,
            )
        finally:
            await adapter.close()

        assert result.prompt == fallback_prompt
        assert result.raw_response["used_no_thinking_fallback"] is True
        assert result.raw_response["validation_stage"] == "complete"
        assert "attempts" not in result.raw_response
        assert result.raw_response["selected_output_budget_attempt"] == (
            len(OUTPUT_TOKEN_BUDGETS) + 1
        )

    asyncio.run(scenario())

    # Three thinking escalations plus one no-thinking attempt, all on candidate 1.
    assert len(payloads) == len(OUTPUT_TOKEN_BUDGETS) + 1
    assert [payload["options"]["num_predict"] for payload in payloads] == [
        *OUTPUT_TOKEN_BUDGETS,
        OUTPUT_TOKEN_BUDGETS[0],
    ]
    assert [payload["think"] for payload in payloads] == [THINKING_EFFORT] * len(
        OUTPUT_TOKEN_BUDGETS
    ) + [RECOVERY_EFFORT_WIRE]
    # No candidate was skipped: every attempt kept candidate 1's seed,
    # temperature, and instruction.
    assert all(payload["options"]["seed"] == 90210 for payload in payloads)
    assert all(payload["options"]["temperature"] == 0.5 for payload in payloads)
    assert all(
        payload["messages"][0]["content"] == payloads[0]["messages"][0]["content"]
        for payload in payloads
    )


def _attempts_by_candidate(
    payloads: list[dict[str, object]],
) -> list[tuple[object, list[dict[str, object]]]]:
    """The requests grouped by the candidate (seed) that sent them, in order."""

    groups: list[tuple[object, list[dict[str, object]]]] = []
    for payload in payloads:
        seed = payload["options"]["seed"]  # type: ignore[index]
        if not groups or groups[-1][0] != seed:
            groups.append((seed, []))
        groups[-1][1].append(payload)
    return groups


def test_budget_exhaustion_advances_candidates_before_raising(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    payloads: list[dict[str, object]] = []
    private_reasoning = "private reasoning must not be retained"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": "",
                    "thinking": private_reasoning,
                    "done": True,
                    "done_reason": "length",
                    "eval_count": payloads[-1]["options"]["num_predict"],
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 700,
        )
        try:
            with (
                caplog.at_level(logging.INFO, logger="app.services.ollama"),
                pytest.raises(AppError) as raised,
            ):
                await adapter.compose(
                    mode="refine",
                    prompt="a portrait",
                    direction="warm light",
                )
        finally:
            await adapter.close()

        error = raised.value
        assert error.code == "ollama_output_budget_exhausted"
        assert error.status_code == 503
        assert error.details["validation_stage"] == "output_budget_exhausted"
        assert error.details["done_reason"] == "length"
        assert error.details["output_budget_attempts"] == len(OUTPUT_TOKEN_BUDGETS) + 1
        assert error.details["output_budgets"] == [*OUTPUT_TOKEN_BUDGETS, OUTPUT_TOKEN_BUDGETS[0]]
        assert error.details["attempted_no_thinking_fallback"] is True
        assert len(error.details["output_budget_attempt_diagnostics"]) == (
            len(OUTPUT_TOKEN_BUDGETS) + 1
        )
        candidates = error.details["candidate_budget_diagnostics"]
        assert [item["candidate_attempt"] for item in candidates] == [1, 2, 3]
        assert all(item["attempted_no_thinking_fallback"] is True for item in candidates)
        assert all(
            len(item["output_budget_attempt_diagnostics"]) == len(OUTPUT_TOKEN_BUDGETS) + 1
            for item in candidates
        )
        serialized = json.dumps(error.details)
        assert private_reasoning not in serialized
        fallback_records = [
            record
            for record in caplog.records
            if record.getMessage() == "ollama_output_budget_no_thinking_fallback"
        ]
        assert [record.candidate_attempt for record in fallback_records] == [1, 2, 3]

    asyncio.run(scenario())

    # Every candidate exhausted its thinking schedule and its no-thinking
    # fallback before the terminal error fired.
    assert len(payloads) == 3 * (len(OUTPUT_TOKEN_BUDGETS) + 1)
    assert [payload["options"]["num_predict"] for payload in payloads] == [
        *OUTPUT_TOKEN_BUDGETS,
        OUTPUT_TOKEN_BUDGETS[0],
    ] * 3
    attempts = len(OUTPUT_TOKEN_BUDGETS) + 1
    assert [payload["options"]["seed"] for payload in payloads] == (
        [700] * attempts + [701] * attempts + [702] * attempts
    )
    assert [payload["options"]["temperature"] for payload in payloads] == (
        [0.1] * attempts + [0.7] * attempts + [1.0] * attempts
    )
    # Budget exhaustion is not a distinctness rejection, so no correction is added.
    assert all(
        "Correction:" not in payload["messages"][0]["content"]  # type: ignore[index]
        for payload in payloads
    )


def test_no_thinking_fallback_prompt_still_passes_distinctness_validation(
    tmp_path: Path,
) -> None:
    payloads: list[dict[str, object]] = []
    direction = "a red fox"
    expansion = "a red fox stalking through snowy pines, low viewpoint, pale winter sunrise"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            if payloads[-1]["think"] == RECOVERY_EFFORT_WIRE:
                # Candidate 1's fallback echoes the direction; candidate 2's
                # fallback expands it.
                candidate = direction if payloads[-1]["options"]["seed"] == 700 else expansion
                return httpx.Response(
                    200,
                    json={
                        "model": "thinking-model",
                        "response": json.dumps({"prompt": candidate}),
                        "done": True,
                        "done_reason": "stop",
                    },
                )
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": "",
                    "thinking": "reasoning that outgrows every allowance",
                    "done": True,
                    "done_reason": "length",
                    "eval_count": payloads[-1]["options"]["num_predict"],
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 700,
        )
        try:
            result = await adapter.compose(
                mode="create",
                prompt="an existing prompt",
                direction=direction,
            )
        finally:
            await adapter.close()

        assert result.prompt == expansion
        assert result.raw_response["selected_attempt"] == 2
        rejected = result.raw_response["attempts"][0]
        assert rejected["validation_stage"] == "creation_comparison"
        assert rejected["used_no_thinking_fallback"] is True
        accepted = result.raw_response["attempts"][1]
        assert accepted["validation_stage"] == "complete"
        assert accepted["used_no_thinking_fallback"] is True

    asyncio.run(scenario())

    assert len(payloads) == 2 * (len(OUTPUT_TOKEN_BUDGETS) + 1)
    attempts = len(OUTPUT_TOKEN_BUDGETS) + 1
    assert [payload["options"]["seed"] for payload in payloads] == (
        [700] * attempts + [701] * attempts
    )
    assert [payload["think"] for payload in payloads] == (
        [THINKING_EFFORT] * len(OUTPUT_TOKEN_BUDGETS) + [RECOVERY_EFFORT_WIRE]
    ) * 2


def test_no_thinking_fallback_unchanged_refine_advances_to_next_candidate(
    tmp_path: Path,
) -> None:
    payloads: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            if payloads[-1]["think"] == RECOVERY_EFFORT_WIRE:
                # Candidate 1's fallback is a case-insensitive unchanged repeat;
                # candidate 2's fallback actually refines the prompt.
                candidate = (
                    "A PORTRAIT"
                    if payloads[-1]["options"]["seed"] == 500
                    else "a portrait in warm window light"
                )
                return httpx.Response(
                    200,
                    json={
                        "model": "active-model",
                        "response": json.dumps({"prompt": candidate}),
                        "done": True,
                        "done_reason": "stop",
                    },
                )
            return httpx.Response(
                200,
                json={
                    "model": "active-model",
                    "response": "",
                    "thinking": "reasoning that outgrows every allowance",
                    "done": True,
                    "done_reason": "length",
                    "eval_count": payloads[-1]["options"]["num_predict"],
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 500,
        )
        try:
            result = await adapter.compose(
                mode="refine",
                prompt="a portrait",
                direction="use warm window light",
            )
        finally:
            await adapter.close()

        assert result.prompt == "a portrait in warm window light"
        assert result.raw_response["selected_attempt"] == 2
        rejected = result.raw_response["attempts"][0]
        assert rejected["validation_stage"] == "refinement_comparison"
        assert rejected["used_no_thinking_fallback"] is True

    asyncio.run(scenario())

    groups = _attempts_by_candidate(payloads)
    assert [seed for seed, _ in groups] == [500, 501]
    for _, attempts in groups:
        # Every rung keeps the requested effort; only the last one is the recovery effort.
        assert [attempt["think"] for attempt in attempts] == (
            [THINKING_EFFORT] * (len(attempts) - 1) + [RECOVERY_EFFORT_WIRE]
        )
        allowances = [attempt["options"]["num_predict"] for attempt in attempts]
        assert allowances[-1] == OUTPUT_TOKEN_BUDGETS[0]
        assert allowances[:-1] == sorted(set(allowances[:-1]))
    first, second = (attempts for _, attempts in groups)
    # The second candidate's instruction carries the "your previous answer repeated the prompt"
    # correction, so its sized allowance ladder starts higher: it is a suffix of the first
    # candidate's, and both end in the same recovery allowance.
    first_allowances = [attempt["options"]["num_predict"] for attempt in first]
    second_allowances = [attempt["options"]["num_predict"] for attempt in second]
    assert second_allowances == first_allowances[len(first_allowances) - len(second_allowances) :]


def test_unchecked_thinking_exhaustion_names_the_effort_that_ran_out(tmp_path: Path) -> None:
    """Unchecked is the model's default effort, so it escalates and recovers like any effort."""

    payloads: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": "",
                    "done": True,
                    "done_reason": "length",
                    "eval_count": payloads[-1]["options"]["num_predict"],
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 400,
        )
        try:
            with pytest.raises(AppError) as raised:
                await adapter.compose(
                    mode="refine",
                    prompt="a portrait",
                    direction="warm light",
                    think=False,
                )
        finally:
            await adapter.close()

        error = raised.value
        assert error.code == "ollama_output_budget_exhausted"
        assert error.status_code == 503
        # The message says which effort ran out, how long it was given, and what to do about it.
        assert "default effort" in error.message
        assert "Untick Thinking mode" in error.message
        assert error.details["thinking_effort"] == "default"
        assert error.details["thinking_enabled"] is True
        assert error.details["attempted_no_thinking_fallback"] is True
        assert error.details["output_budget_attempts"] == len(OUTPUT_TOKEN_BUDGETS) + 1
        assert error.details["output_budgets"] == [*OUTPUT_TOKEN_BUDGETS, OUTPUT_TOKEN_BUDGETS[0]]
        assert len(error.details["candidate_budget_diagnostics"]) == 3

    asyncio.run(scenario())

    attempts = len(OUTPUT_TOKEN_BUDGETS) + 1
    assert len(payloads) == 3 * attempts
    # The default effort across the ladder, then the recovery effort once.
    assert [payload["think"] for payload in payloads] == (
        [UNCHECKED_EFFORT_WIRE] * len(OUTPUT_TOKEN_BUDGETS) + [RECOVERY_EFFORT_WIRE]
    ) * 3
    assert [payload["options"]["seed"] for payload in payloads] == (
        [400] * attempts + [401] * attempts + [402] * attempts
    )


@pytest.mark.parametrize(
    ("response_text", "thinking_text", "expected_message"),
    [
        ("{not-json", "", "Prompt Assistant returned malformed structured prompt output."),
        ("", "", "Prompt Assistant returned no usable prompt."),
    ],
)
def test_malformed_or_empty_structured_output_is_rejected_with_safe_diagnostics(
    tmp_path: Path,
    response_text: str,
    thinking_text: str,
    expected_message: str,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            return httpx.Response(
                200,
                json={
                    "model": "malformed-model",
                    "response": response_text,
                    "thinking": thinking_text,
                    "done": True,
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(_settings(tmp_path), transport=httpx.MockTransport(handler))
        try:
            with pytest.raises(AppError) as raised:
                await adapter.compose(
                    mode="refine",
                    prompt="a portrait",
                    direction="warm light",
                )
        finally:
            await adapter.close()

        assert raised.value.code == "ollama_invalid_response"
        assert raised.value.message == expected_message
        assert raised.value.details == {
            "model": "malformed-model",
            "status": 200,
            "field_presence": {"response": True, "thinking": True},
            "response_length": len(response_text),
            "thinking_length": len(thinking_text),
            "done_reason": "stop",
            "validation_stage": "structured_prompt",
            "output_budget": OUTPUT_TOKEN_BUDGETS[0],
            "output_budget_attempt": 1,
            "thinking_effort": THINKING_EFFORT,
            "output_budget_attempts": 1,
            "output_budgets": [OUTPUT_TOKEN_BUDGETS[0]],
        }
        if response_text:
            assert response_text not in json.dumps(raised.value.details)

    asyncio.run(scenario())


def test_refine_redraws_an_unchanged_candidate_and_returns_the_changed_prompt(
    tmp_path: Path,
) -> None:
    payloads: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            candidate = "A PORTRAIT" if len(payloads) == 1 else "a portrait in warm window light"
            return httpx.Response(
                200,
                json={
                    "model": "active-model",
                    "response": json.dumps({"prompt": candidate}),
                    "thinking": "considered the request",
                    "done": True,
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 700,
        )
        try:
            result = await adapter.compose(
                mode="refine",
                prompt="a portrait",
                direction="use warm window light",
            )
        finally:
            await adapter.close()

        assert result.prompt == "a portrait in warm window light"
        assert result.raw_response["selected_attempt"] == 2
        assert result.raw_response["attempts"][0]["validation_stage"] == ("refinement_comparison")
        assert result.raw_response["attempts"][1]["validation_stage"] == "complete"

    asyncio.run(scenario())

    assert [payload["options"]["seed"] for payload in payloads] == [700, 701]
    assert [payload["options"]["temperature"] for payload in payloads] == [0.1, 0.7]
    contents = [payload["messages"][0]["content"] for payload in payloads]  # type: ignore[index]
    assert REFINE_RETRY_FEEDBACK not in contents[0]
    assert contents[1].endswith(f"Correction:\n{REFINE_RETRY_FEEDBACK}")


def test_refine_rejects_unchanged_output_only_after_bounded_redraws(
    tmp_path: Path,
) -> None:
    payloads: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            return httpx.Response(
                200,
                json={
                    "model": "active-model",
                    "response": json.dumps({"prompt": "  A   PORTRAIT  "}),
                    "thinking": "considered the request",
                    "done": True,
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 800,
        )
        try:
            with pytest.raises(AppError) as raised:
                await adapter.compose(
                    mode="refine",
                    prompt="a portrait",
                    direction="make it better",
                )
        finally:
            await adapter.close()

        assert raised.value.code == "prompt_refinement_unchanged"
        assert raised.value.status_code == 422
        assert "after retrying" in raised.value.message
        assert raised.value.details["validation_stage"] == "refinement_distinctness"
        attempts = raised.value.details["attempt_diagnostics"]
        assert len(attempts) == 3
        assert [item["rejection_reason"] for item in attempts] == ["unchanged_prompt"] * 3
        assert [item["temperature"] for item in attempts] == [0.1, 0.7, 1.0]
        # Every candidate normalizes to the input; the digest shows it without storing text.
        assert {item["candidate_sha256"] for item in attempts} == {
            hashlib.sha256(b"a portrait").hexdigest()
        }
        assert "portrait" not in json.dumps(raised.value.details)

    asyncio.run(scenario())

    assert [payload["options"]["seed"] for payload in payloads] == [800, 801, 802]
    assert [payload["options"]["temperature"] for payload in payloads] == [0.1, 0.7, 1.0]
    contents = [payload["messages"][0]["content"] for payload in payloads]  # type: ignore[index]
    assert ["Correction:" in content for content in contents] == [False, True, True]


def test_chained_refine_rejects_a_recent_chain_prompt_and_redraws(tmp_path: Path) -> None:
    payloads: list[dict[str, object]] = []
    candidates = iter(["  A portrait at   DUSK ", "a portrait at dawn"])

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            return httpx.Response(
                200,
                json={
                    "model": "active-model",
                    "response": json.dumps({"prompt": next(candidates)}),
                    "done": True,
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 900,
        )
        try:
            result = await adapter.compose(
                mode="refine",
                prompt="a portrait at noon",
                direction="change the time of day",
                think=False,
                excluded_prompts=["a portrait at noon", "a portrait at dusk"],
                chained=True,
            )
        finally:
            await adapter.close()

        # Returning the previous cycle's prompt would alternate between two prompts.
        assert result.prompt == "a portrait at dawn"
        assert result.raw_response["selected_attempt"] == 2
        rejected = result.raw_response["attempts"][0]
        assert rejected["validation_stage"] == "refinement_comparison"
        assert rejected["rejection_reason"] == "repeated_prompt"

    asyncio.run(scenario())

    assert [payload["options"]["temperature"] for payload in payloads] == [0.7, 1.0]
    contents = [payload["messages"][0]["content"] for payload in payloads]  # type: ignore[index]
    assert ["Correction:" in content for content in contents] == [False, True]


def test_direction_echo_rule_covers_variants_and_not_expansions() -> None:
    direction = "a red fox beneath moonlit pines"
    assert _is_direction_echo(direction, direction) is True
    assert _is_direction_echo("  A   Red Fox Beneath Moonlit Pines  ", direction) is True
    assert _is_direction_echo("a red fox beneath moonlit", direction) is True
    assert _is_direction_echo("beneath moonlit pines", direction) is True
    assert _is_direction_echo("a red fox beneath moonlit pines, at dawn", direction) is False
    assert _is_direction_echo("a crimson fox beneath moonlit pines", direction) is False
    assert _is_direction_echo(direction, "") is False


def test_create_exclusion_set_contains_the_normalized_direction() -> None:
    excluded = _create_excluded_prompts(
        "old prompt",
        "  A   Gorgeous 19 Year Old Korean Girl  ",
        ["previous output"],
    )

    assert set(excluded) == {
        "old prompt",
        "a gorgeous 19 year old korean girl",
        "previous output",
    }


def test_create_retries_a_direction_echo_and_returns_the_expansion(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    payloads: list[dict[str, object]] = []
    direction = "a gorgeous 19 year old Korean girl"
    expansion = (
        "a gorgeous 19-year-old Korean girl, soft natural beauty, delicate features, "
        "luminous skin, gentle smile, long dark hair flowing naturally, soft diffused "
        "daylight, shallow depth of field, 85mm lens, photorealistic, warm tones"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            # Attempt 1 returns a case/whitespace variant of the direction verbatim,
            # modelling the degenerate echo observed in the incident.
            candidate = (
                "  A   Gorgeous 19 Year Old Korean Girl  " if len(payloads) == 1 else expansion
            )
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": "",
                    "thinking": json.dumps({"prompt": candidate}),
                    "done": True,
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 1394240140,
        )
        try:
            with caplog.at_level(logging.INFO, logger="app.services.ollama"):
                result = await adapter.compose(
                    mode="create",
                    prompt="an existing prompt that create mode must ignore",
                    direction=direction,
                )
        finally:
            await adapter.close()

        assert result.prompt == expansion
        assert result.raw_response["selected_attempt"] == 2
        assert result.raw_response["attempts"][0]["validation_stage"] == "creation_comparison"
        assert result.raw_response["attempts"][1]["validation_stage"] == "complete"

    asyncio.run(scenario())

    # One rejected candidate produced exactly one retry, with the next seed and temperature.
    assert len(payloads) == 2
    assert [payload["options"]["seed"] for payload in payloads] == [1394240140, 1394240141]
    assert [payload["options"]["temperature"] for payload in payloads] == [0.5, 0.7]
    retry_records = [
        record for record in caplog.records if record.getMessage() == "ollama_candidate_rejected"
    ]
    assert len(retry_records) == 1
    retry_record = retry_records[0]
    assert retry_record.__dict__["candidate_attempt"] == 1
    assert retry_record.__dict__["max_candidate_attempts"] == 3
    assert retry_record.__dict__["rejection_reason"] == "direction_echo"
    assert direction not in json.dumps(retry_record.__dict__, default=str)

    # The operator-visible JSON line must carry the same metadata; a formatter
    # whitelist regression must fail this test, not only the record-level asserts.
    formatted = json.loads(JsonFormatter().format(retry_record))
    assert formatted["message"] == "ollama_candidate_rejected"
    assert formatted["service"] == "ollama"
    assert formatted["operation"] == "generate"
    assert formatted["assistant_mode"] == "create"
    assert formatted["thinking_enabled"] is True
    assert formatted["thinking_effort"] == "xhigh"
    assert formatted["candidate_attempt"] == 1
    assert formatted["max_candidate_attempts"] == 3
    assert formatted["rejection_reason"] == "direction_echo"


def test_create_direction_echo_on_every_attempt_raises_prompt_creation_unchanged(
    tmp_path: Path,
) -> None:
    payloads: list[dict[str, object]] = []
    direction = "a gorgeous 19 year old Korean girl"
    variants = [
        direction,
        "  A   Gorgeous 19 Year Old Korean Girl  ",
        "A GORGEOUS 19 YEAR OLD KOREAN GIRL",
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": "",
                    "thinking": json.dumps({"prompt": variants[len(payloads) - 1]}),
                    "done": True,
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 7,
        )
        try:
            with pytest.raises(AppError) as raised:
                await adapter.compose(
                    mode="create",
                    prompt="an unrelated existing prompt",
                    direction=direction,
                )
        finally:
            await adapter.close()

        error = raised.value
        assert error.code == "prompt_creation_unchanged"
        assert error.status_code == 422
        assert error.details["validation_stage"] == "create_distinctness"
        attempts = error.details["attempt_diagnostics"]
        assert len(attempts) == 3
        assert all(item["validation_stage"] == "creation_comparison" for item in attempts)
        # Candidate text is metadata-only; the direction itself must not be retained.
        serialized = json.dumps(error.details).casefold()
        for candidate in [direction, *variants]:
            assert candidate.casefold() not in serialized

    asyncio.run(scenario())

    assert len(payloads) == 3
    assert [payload["options"]["seed"] for payload in payloads] == [7, 8, 9]
    assert [payload["options"]["temperature"] for payload in payloads] == [0.5, 0.7, 0.9]


def test_create_rejects_a_truncated_direction_and_returns_the_expansion(tmp_path: Path) -> None:
    payloads: list[dict[str, object]] = []
    direction = "a red fox beneath moonlit pines, standing on a snowy ledge"
    truncated = "a red fox beneath moonlit pines"
    expansion = "a red fox beneath moonlit pines, standing on a snowy ledge at dawn"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            candidate = truncated if len(payloads) == 1 else expansion
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": json.dumps({"prompt": candidate}),
                    "done": True,
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 11,
        )
        try:
            result = await adapter.compose(
                mode="create",
                prompt="",
                direction=direction,
            )
        finally:
            await adapter.close()

        assert result.prompt == expansion
        assert result.raw_response["selected_attempt"] == 2
        assert result.raw_response["attempts"][0]["validation_stage"] == "creation_comparison"

    asyncio.run(scenario())
    assert len(payloads) == 2


def test_create_accepts_an_expansion_that_starts_with_the_direction(tmp_path: Path) -> None:
    payloads: list[dict[str, object]] = []
    direction = "a red fox"
    expansion = "a red fox stalking through snowy pines, low viewpoint, pale winter sunrise"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": json.dumps({"prompt": expansion}),
                    "done": True,
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 21,
        )
        try:
            result = await adapter.compose(
                mode="create",
                prompt="",
                direction=direction,
            )
        finally:
            await adapter.close()

        assert result.prompt == expansion
        # A single accepted candidate: no retry, no attempt wrapper.
        assert result.raw_response["validation_stage"] == "complete"
        assert "attempts" not in result.raw_response

    asyncio.run(scenario())
    assert len(payloads) == 1


def test_create_exhaustion_with_non_echo_duplicates_keeps_the_generic_error(tmp_path: Path) -> None:
    payloads: list[dict[str, object]] = []
    direction = "a red fox"
    current = "an existing prompt"
    candidates = [direction, "  A   RED FOX  ", current]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payloads.append(json.loads(request.content))
            return httpx.Response(
                200,
                json={
                    "model": "thinking-model",
                    "response": json.dumps({"prompt": candidates[len(payloads) - 1]}),
                    "done": True,
                    "done_reason": "stop",
                },
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            seed_resolver=lambda minimum, maximum: 31,
        )
        try:
            with pytest.raises(AppError) as raised:
                await adapter.compose(
                    mode="create",
                    prompt=current,
                    direction=direction,
                )
        finally:
            await adapter.close()

        error = raised.value
        # Only direction-echo exhaustion earns the distinct 422; a mix of duplicates
        # keeps the generic distinctness failure.
        assert error.code == "ollama_invalid_response"
        assert error.status_code == 400
        assert error.details["validation_stage"] == "create_distinctness"
        stages = [item["validation_stage"] for item in error.details["attempt_diagnostics"]]
        assert stages == ["creation_comparison", "creation_comparison", "complete"]

    asyncio.run(scenario())
    assert len(payloads) == 3


def test_read_timeout_is_classified_without_retrying_or_retaining_prompt_text(
    tmp_path: Path,
) -> None:
    """A read timeout is this rung's failure: the ladder advances, and the rung is not resubmitted.

    Resubmitting a request that may still be running would lose its place in the router's queue,
    so one timeout costs one request -- but it no longer costs the whole composition, because the
    next rung and the next candidate are different requests.
    """

    generate_calls: list[tuple[object, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            payload = json.loads(request.content)
            generate_calls.append((payload["think"], payload["options"]["num_predict"]))
            raise httpx.ReadTimeout("private prompt must not be retained", request=request)
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def scenario() -> None:
        adapter = OllamaAdapter(_settings(tmp_path), transport=httpx.MockTransport(handler))
        try:
            with pytest.raises(AppError) as raised:
                await adapter.compose(
                    mode="refine",
                    prompt="private prompt must not be retained",
                    direction="warm light",
                )
        finally:
            await adapter.close()

        assert raised.value.code == "ollama_generate_timeout"
        assert raised.value.status_code == 504
        assert raised.value.details["status"] is None
        assert raised.value.details["validation_stage"] == "timeout"
        assert "private prompt" not in json.dumps(raised.value.details)

    asyncio.run(scenario())
    # Every rung of every candidate is tried -- the requested effort across the whole allowance
    # ladder, then the no-reasoning recovery -- and not one request is sent twice at the same
    # allowance: a read timeout is never resubmitted, so the threefold repetition of each request
    # is the three candidates and nothing else.
    assert len(generate_calls) == 3 * (len(OUTPUT_TOKEN_BUDGETS) + 1)
    assert generate_calls.count((THINKING_EFFORT, OUTPUT_TOKEN_BUDGETS[0])) == 3
    assert generate_calls.count((RECOVERY_EFFORT_WIRE, OUTPUT_TOKEN_BUDGETS[0])) == 3
    assert max(generate_calls.count(pair) for pair in set(generate_calls)) == 3


def test_malformed_generate_json_is_retried_and_classified(tmp_path: Path) -> None:
    generate_calls = 0
    retry_delays: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal generate_calls
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        if request.url.path == "/api/chat":
            generate_calls += 1
            return httpx.Response(
                200,
                content=b"not-json",
                headers={"Content-Type": "application/json"},
            )
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    async def record_retry_delay(delay: float) -> None:
        retry_delays.append(delay)

    async def scenario() -> None:
        adapter = OllamaAdapter(
            _settings(tmp_path),
            transport=httpx.MockTransport(handler),
            retry_sleeper=record_retry_delay,
        )
        try:
            with pytest.raises(AppError) as raised:
                await adapter.compose(
                    mode="refine",
                    prompt="a portrait",
                    direction="warm light",
                    think=False,
                )
            assert raised.value.code == "ollama_generate_invalid_json"
            assert raised.value.status_code == 502
            assert raised.value.details == {
                "operation": "generate",
                "failure_kind": "invalid_json",
                "attempts": 3,
                # An unchecked Thinking mode is reasoning at the model's default effort, so the
                # run record says "default" and never the "false" that meant "no reasoning".
                "thinking_enabled": True,
                "thinking_effort": "default",
                "upstream_status": 200,
                "model": None,
                "status": 200,
                "field_presence": {"response": False, "thinking": False},
                "response_length": 0,
                "thinking_length": 0,
                "done_reason": None,
                "validation_stage": "invalid_json",
                "router": {
                    "service": "nighttime",
                    "nsfw": True,
                    "fallback": False,
                    "reason": "most_capable_nsfw",
                    "configuration_id": "fake-paired",
                    "thinking_effort": "default",
                },
            }
        finally:
            await adapter.close()

    asyncio.run(scenario())
    assert generate_calls == 3
    assert retry_delays == [0.25, 0.5]


def test_the_allowance_ladder_stops_at_its_wall_clock_ceiling(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Minutes of overflow at ever-larger allowances stop, they do not double.

    The router publishes no output ceiling of its own and its reasoning budget is uncapped, so
    the only honest bound on how long one composition may escalate is time.
    """

    payloads: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        payloads.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "model": "thinking-model",
                "response": "",
                "thinking": "a trace that never reaches the end of the prompt",
                "done": True,
                "done_reason": "length",
                "eval_count": payloads[-1]["options"]["num_predict"],
            },
        )

    monkeypatch.setattr("app.services.ollama.OUTPUT_BUDGET_WALL_CLOCK_SECONDS", 0.0)

    async def scenario() -> AppError:
        adapter = OllamaAdapter(_settings(tmp_path), transport=httpx.MockTransport(handler))
        try:
            with pytest.raises(AppError) as raised:
                await adapter.compose(
                    mode="refine",
                    prompt="a portrait",
                    direction="warm light",
                )
        finally:
            await adapter.close()
        return raised.value

    error = asyncio.run(scenario())

    assert error.code == "ollama_output_budget_exhausted"
    assert error.details["wall_clock_exhausted"] is True
    # One allowance was sent; the next rung was reached and deliberately not sent.
    assert error.details["output_budgets"] == [OUTPUT_TOKEN_BUDGETS[0]]
    assert len(payloads) == 1
    stopped = error.details["candidate_budget_diagnostics"][0]["output_budget_attempt_diagnostics"][
        -1
    ]
    assert stopped["validation_stage"] == "wall_clock_exhausted"
    assert stopped["thinking_effort"] == THINKING_EFFORT
    assert stopped["output_budget_stopped_before"] == OUTPUT_TOKEN_BUDGETS[1]
    assert "Untick Thinking mode" in error.message


def test_the_empty_answer_ladder_still_stops_at_its_wall_clock_ceiling(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An engine that answers nothing is bounded by time exactly as an overflow is.

    The empty-answer advance must not become an unbounded loop: the same ceiling stops it, and
    the error that surfaces says the model returned nothing rather than that it ran out of room.
    """

    payloads: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == CAPABILITIES_PATH:
            return capabilities_response(request)
        payloads.append(json.loads(request.content))
        return empty_answer_rejection()

    monkeypatch.setattr("app.services.ollama.OUTPUT_BUDGET_WALL_CLOCK_SECONDS", 0.0)

    async def scenario() -> AppError:
        adapter = OllamaAdapter(_settings(tmp_path), transport=httpx.MockTransport(handler))
        try:
            with pytest.raises(AppError) as raised:
                await adapter.compose(
                    mode="refine",
                    prompt="a portrait",
                    direction="warm light",
                )
        finally:
            await adapter.close()
        return raised.value

    error = asyncio.run(scenario())

    assert error.code == "ollama_output_budget_exhausted"
    assert error.details["wall_clock_exhausted"] is True
    # One allowance was sent per candidate; the next rung was reached and deliberately not sent.
    assert error.details["output_budgets"] == [OUTPUT_TOKEN_BUDGETS[0]]
    assert len(payloads) == 1
    candidates = error.details["candidate_budget_diagnostics"]
    # The first candidate spent its one allowance on an empty answer; the clock then stopped the
    # other two before they sent anything, which is why the ceiling names the cause it did see.
    assert error.details["failure_kinds"] == ["empty_answer", "wall_clock"]
    assert candidates[0]["failure_kinds"] == ["empty_answer", "wall_clock"]
    empty = candidates[0]["output_budget_attempt_diagnostics"][0]
    assert empty["failure_kind"] == "empty_answer"
    assert empty["done_reason"] == "empty"
    assert "returned nothing" in error.message
