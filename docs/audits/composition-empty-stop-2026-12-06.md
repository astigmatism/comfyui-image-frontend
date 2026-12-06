# Creative Direction empty-stop audit — December 6, 2026

A Creative Direction refinement failed twice on the deployed application with

> The Ollama router could not complete prompt composition after retrying.

and the run record said `ollama_generate_unavailable`. The upstream was not overloaded and was
not out of room: the engine answered **nothing at all**. This audit records what was measured,
why the application could not recover on its own, and what changed.

The Samus-side investigation is `~/docs/comfyui-image-frontend-composition-empty-stop-20261206.md`
on Samus; this file is the record for this repository.

## The two failed runs

Production image `local/comfyui-image-frontend:d1ededa2bb727ec4e142869a278add96bdf2fcdd`,
Prompt Assistant runs `8b2979b7-df67-45ba-b93c-a37e1e14aa85` (06:52:08) and
`ba0ac4ec-763f-4a9b-91c9-07538a43fca3` (06:53:22), both `mode: refine`, both
`thinking_enabled: 0` — an unchecked Thinking mode, i.e. the model's **default** effort, not
reasoning switched off.

Both stored the same error details:

| Field | Value |
| --- | --- |
| `code` | `ollama_generate_unavailable` (HTTP 503) |
| `failure_kind` | `http_status` |
| `attempts` | 3 |
| `thinking_effort` | `default` |
| `upstream_status` | 502 |
| `router` | `nighttime`, `most_capable_nsfw`, configuration `fake-paired`-shaped diagnostics |

The upstream answer that produced it, measured directly against the router behind that
configuration:

| Field | Value |
| --- | --- |
| HTTP status | 502 |
| `error.code` | `UPSTREAM_REQUEST_FAILED` |
| `error.message` | `model did not return valid JSON: Expecting value: line 1 column 1 (char 0)` |
| `x_router.status` | `incomplete` |
| `partial_response.content` | `""` |
| `partial_response.reasoning_content` | `""` |
| `finish_reason=length` | **absent** |

The router's own message is the parse failure of an empty string: the engine emitted no content
and no reasoning, and the router reported that as a failed upstream request. There is no length
evidence anywhere in the body.

## Why the application could not recover

Three independent decisions compounded:

1. `_over_length_output()` reads `finish_reason` / `stop_reason` / `done_reason` for the literal
   `"length"`. With no length evidence it returned `False`, so the empty answer was not
   recognised as the permanent, payload-specific failure it was.
2. `classify_error(502, …)` with an unknown code returns `RETRY`, so
   `MAX_GENERATE_ATTEMPTS = 3` resubmitted **byte-identical** payloads at the **same** allowance.
   Three attempts bought the same empty answer three times.
3. When the third attempt raised, the `AppError` escaped `_compose_candidate`, which had no
   handler for it. `MAX_REFINE_ATTEMPTS = 3` candidates therefore collapsed into one failure, and
   the no-reasoning rung — the one that answers in about three seconds, measured 5/5 on 2026-12-06
   — was never reached.

The 2026-11-24 diagnosis (`~/docs/comfyui-image-frontend-thinking-502-20261124.md`) was
structurally right and named the wrong trigger: it described an over-length answer, while this is
an empty one. Both are the same class of failure — *an answer that is permanent for the payload
it was sent to* — and both were fixed as one class rather than as two patches.

## What changed

All of it in `backend/app/services/ollama.py`; no new error code, so no retryable-code set
changed and no frontend change was needed.

- **An empty answer is detected and advanced past.** `_empty_upstream_answer()` is true only when
  a body carries an answer shape (`partial_response`, `message`, `response` or `thinking`) and
  none of its text fields holds anything but whitespace — a body that carries only an `error`,
  such as `SERVICE_OFFLINE`, still classifies as before. Both the 5xx path and the 2xx incomplete
  path return it as an incomplete result with `done_reason: "empty"` and
  `x_router.stop_reason: "empty"`, logged as `ollama_empty_answer_rejected` with
  `failure_kind: "empty_answer"`. The check runs **before** the decline check and is guarded by
  `router_code not in DECLINE_CODES`, so `EMPTY_UPSTREAM_RESPONSE` and
  `MALFORMED_STRUCTURED_OUTPUT` keep their documented decline behaviour (§5) even though the
  published models here attest `nsfw: false`.
- **One rung's transport failure no longer ends the request.** `RUNG_TRANSPORT_CODES`
  (`ollama_generate_unavailable`, `ollama_generate_timeout`,
  `ollama_generate_transport_error`) are caught inside the rung loop, recorded as that rung's
  failure, and the plan advances. A rung that *answered* with something unusable
  (`ollama_generate_invalid_json`, `ollama_generate_incomplete`) keeps reporting itself, because
  that is an answer about the payload rather than a request that went nowhere.
- **Empty and over-length stay distinguishable.** Every rung that ends permanently records a
  `failure_kind` (`length`, `empty_answer`, or the failure kind of a request that never answered),
  the candidate record carries `failure_kinds` for every rung it spent, and the terminal error and
  the user's notice branch on the cause: an over-length answer says the reasoning ran out of room,
  an empty one says the model returned nothing.
- **The wall-clock ceiling still bounds it.** `OUTPUT_BUDGET_WALL_CLOCK_SECONDS` (420 s) stops the
  ladder on the new path exactly as on the old one; a rung the ceiling stopped before it was sent
  is recorded as `wall_clock`.
- **Vision parity.** `evaluate_image` advances past an empty answer and past a rung that never
  answered, and stamps the same `failure_kind` on its diagnostics.

## Measurement: the unchecked Thinking mode's effort

`UNCHECKED_EFFORT = REASONING_DEFAULT` has been under question since 2026-11-24, because an
unchecked box used to mean "no reasoning". The question is whether the model's default effort is
worth its cost on a production-sized instruction, and it was re-measured rather than assumed.

Method: the production instruction from Prompt Assistant run `66db2b3a` — 247-char instructions, an
876-char prompt, a 5,144-char Creative Direction, **6,307 characters**, whose allowance ladder is
the single 32,768 rung — shaped exactly as `_generate_payload` shapes it (the CIF `format` schema,
temperature 0.1, seed 0, `num_predict: 32768`), sent eight times per effort and **interleaved round
by round** so engine state and queue position cannot be mistaken for an effort effect. Both
services the router publishes were measured, because with `nsfw: false` on both,
`pick_service(doc, nsfw=True, fallback_any=True)` chooses `daytime` and the account's
`nighttime` preference is not what answers.

| Effort | `daytime` (`qwen4-regular-daytime`) | `nighttime` (`qwen4-abl-nighttime`) | Wall clock when it answered | Generated tokens |
|---|---|---|---|---|
| `default` | 4 of 8 usable | 2 of 8 usable | 7–168 s | 982–2,953 |
| `xhigh` | 3 of 8 usable | 5 of 8 usable | 12–50 s | 2,243–10,596 |
| `off` | **8 of 8 usable** | **8 of 8 usable** | 2.4–4.1 s | 609–729 |

Every one of the 18 unusable samples was the same 502, confirmed by dumping the body:
`UPSTREAM_REQUEST_FAILED`, `model did not return valid JSON: Expecting value: line 1 column 1
(char 0)`, `x_router.status: "incomplete"`, `partial_response.content: ""`,
`partial_response.reasoning_content: ""`, no `finish_reason=length`, arriving in 10–20 s. The first
`default` sample on `daytime` took 167.6 s (a cold engine); every later answer took 7–50 s.

**What this says.** The empty stop is not an effort effect and not an allowance effect: it struck
at `default` and at `xhigh`, on both published engines, and only `off` avoided it — 16 of 16
samples, in about 2.6 seconds each. Ticking Thinking mode is therefore a workaround for an engine
fault, not a reliable path, and the operator's "tick it and retry" advice should be read as such.

**What was decided.** `UNCHECKED_EFFORT` stays `REASONING_DEFAULT`. The checkbox's documented
meaning is "the model's default effort", the 2026-11-24 change moved it away from "no reasoning"
deliberately, and the empty stop is now handled as a rung-level failure the ladder advances past
rather than something a constant can fix. The measurement is recorded because it is the evidence
for revisiting that constant: if the empty-stop rate stays where it is, the state a person reaches
for by default is the unreliable one, and `off` is the only measured effort that never empties.

## Verification

- `backend/tests/unit/test_ollama_router.py`: the ladder advances past an empty answer and the
  no-reasoning rung answers; the identical payload is never resubmitted at the same allowance;
  one candidate's empty answers do not cost the next candidate's; a rung that never answers does
  not end the request; when no rung ever answers the router's own error surfaces with every rung
  recorded; empty and over-length stay distinguishable in the record and in the notice; a decline
  is still a decline.
- `backend/tests/unit/test_ollama.py`: the empty-answer ladder still stops at its wall-clock
  ceiling, and a read timeout is still never resubmitted.
- `backend/tests/unit/test_expectations.py`: an image check advances past an empty answer.
- `backend/tests/integration/test_workflows_and_prompt_assistant.py`: one rung's transient failure
  does not end the composition, and a router that never answers reports its own error with the
  per-candidate history attached.

## Asked of the router maintainer

Unanswered since 2026-11-24 and restated in `docs/llm-router-contract.md` as ask 7: could an
upstream answer that produced nothing carry its own error code, so a client does not have to infer
it from an empty `partial_response` and a parse-failure message?