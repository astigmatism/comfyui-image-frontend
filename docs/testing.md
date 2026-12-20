# Testing and validation

## Complete validation

Install backend extras, frontend packages, Playwright Chromium, and Docker, then run:

```sh
python3 -m pip install -e '.[dev]'
cd frontend && npm install && npx playwright install chromium && cd ..
make validate
```

`make validate` executes:

1. Ruff formatting/lint for backend source/tests.
2. Frontend whitespace/static safety checks.
3. Strict mypy for `backend/app`.
4. Generated requirement/publication traceability check.
5. Complete pytest suite.
6. Node frontend unit/component tests.
7. Python bytecode compile, production frontend build, and Python wheel build.
8. Playwright loopback principal journeys against deterministic network fake services.
9. Playwright TLS-edge browser journeys over `https://` — the real Compose stack when a Docker daemon is reachable, otherwise a local Caddy edge in front of the in-process app (`make e2e-tls`).
10. Production Docker build/start/health smoke.

A constrained environment can run all available checks while printing explicit skips:

```sh
make validate-available
```

## Publication fixtures

`backend/tests/publication_fixtures.py` builds exact-byte three-file bundles with two different public interfaces. Hashes are calculated after deliberate fixture mutation so tests can distinguish a valid changed publication from raw-byte corruption. The fixtures include:

- the seven-input Krea-compatible shape with five Basic fields, an Advanced finite LoRA choice plus companion strength, a large random seed range, workflow metadata attachment, and three connected publishers (`base`, `second_pass`, `final`);
- a different generic source with independently bound publisher declarations;
- two text publications of one shape, `Fixture Prompt Generator` then `Fixture Prompt Writer`, whose display order keeps the first the default and gives a browser a second source to prove a draft carries across a prompt-source switch;
- exact manifest/workflow/API paths and recorded/observed hashes, warning-only artifact drift, node count, dependencies, bindings, public metadata, warnings, and runtime policy;
- mutation hooks for invalid paths/schemas/IDs/bindings/hashes/count/dependencies and republish behavior.

Tests must remain general: they may prove the Krea compatibility target but cannot make its publication ID, hashes, node IDs, dependency count, or control set the catalog implementation.

## Unit and domain coverage

The publication/registry/adapter/compiler/result tests cover:

- strict JSON, schemas, size limits, safe `workflows/` paths, adjacent stems/source agreement, warning-only workflow/API byte drift, observed API revision identity, and fail-closed API graph node count/structure;
- typed/lossless generation-source and technical-inventory recognition, legacy absence, open-ended values/entries/warnings/fields, six distinct node counts and diagnostic arithmetic, fixed/public-choice LoRAs, and non-executable artifact basenames;
- recursive preferred/fallback userdata listing, `Comfy-User`, whole-path single-segment encoding, and bounded listing/object-info/artifact/history/output responses;
- multi-instance JSON parsing, unique IDs, explicit/default selection, optional instance fields, global concurrency inheritance, and legacy single-instance synthesis;
- image-worker pool configuration: delimited and JSON URL lists, derived stable IDs/labels, inherited user/concurrency, opt-in membership for already-configured instances, membership derived after a settings copy, hashed identities for long hosts, and refusal of unknown members, the prompt service, credentialed URLs, and colliding derived IDs;
- pool occupancy counting (idle, busy, offline, free slots, unassigned queue) with the legacy default health fallback, and the claim predicate: revision-carrying workers only, survival of republication, pre-publication rows staying with their catalog, and pinned rows staying with their worker;
- adapter lookup by execution ID, refusal to fall back for an unknown pin, and public instance-status projection without private URLs/users/capacity;
- empty and multiple-source catalogs, independent candidate failures, safe diagnostics, warning readiness, missing dependencies, last-valid cache, bad republish retention, and revision retirement;
- all six v1 input types, finite choice membership/labels/default-strength hints, public IDs, defaults/ranges/steps, required/optional rules, one positive prompt, and trusted CIF binding/class matching;
- unknown/private-field rejection, choice-specific companion-strength precedence, canonical large seed strings, random seed bounds, exact effective values, multi-binding patching, cached-graph immutability, and compilation isolation;
- exact list-shaped publisher history normalization, authoritative `artifacts[].batch_index`, multiple declared roles and batches, untouched node-keyed nonpublisher results, runtime independence from `native_outputs`, publisher mismatch errors, status/error/warning preservation, and public removal of only top-level native prompt/extra-data graph envelopes;
- file-reference allowlists, asset path safety, status transitions, and owner-specific event serialization.

Estimator tests cover native timestamp units and identity, invalid/missing/cached evidence,
verified execution duration rather than application wall time, restart persistence, deduplication,
bounded retention, batch precedence, prompt-length boundaries and sparse/conflicting samples.
Projection tests cover serial heterogeneous queues, independent recorded runtimes, account privacy,
unknown blockers, stale observations, shared preparation and overdue deadlines. Browser tests in
`generation-countdowns.spec.mjs` verify the compact pair, title, focus preservation, photo-viewer
mirror, responsive layout and immediate idle hiding. Frontend unit/render tests cover source-driven control ordering and
defaults, Advanced disclosure, all input types, finite single-select choices, stale-option
reconciliation, absence of invented controls, BigInt-safe seed behavior, revision-aware request
payloads, runtime-selector placement/loading/default/availability/error states,
pinned runtime labels in status/history/detail, field errors,
loading/ready/warning/offline/unavailable/empty source states, multiple artifacts,
unmapped output provenance, recall, favorites, accessible markup, nested ETA rendering, and a local
absolute-timestamp countdown that does not require server timer ticks or restart on stale rerenders.
Collection unit/render coverage includes ancestry, depth, subtree and display-tree helpers; escaped
fixed-slot tiles and four-image previews; breadcrumbs and the persisted switch; required-name,
recursive-delete, and move-dialog markup; and collection-specific empty states.

## Integration coverage

Integration tests run the real FastAPI lifespan against temporary SQLite/data directories and deterministic fake ComfyUI/LLM Router HTTP/WebSocket services. The fake router (`backend/tests/fake_services.py`, documents from `backend/tests/router_fixtures.py`) serves `/v1/router/capabilities` with an ETag, a `/v1/router/events` Server-Sent Events stream with keepalives, switchable `paired`/`solo` configurations, draining and maintenance, unhealthy services, a refusing non-NSFW service, and the router's `/api/chat` error codes (`SERVICE_OFFLINE`, `BACKEND_UNAVAILABLE`, `MODEL_NOT_FOUND`, `BACKEND_DRAINING`, `MAINTENANCE_MODE`, `INVALID_THINK_VALUE`, `MALFORMED_STRUCTURED_OUTPUT`, `TOO_MANY_SUBSCRIBERS`). Relevant scenarios include:

- the [LLM Router client contract](llm-router-contract.md): selection by capability (paired → `nighttime`, solo → `daytime`, unhealthy NSFW model → `daytime`, two NSFW models → the higher score, a vision check where only a non-NSFW model has `image` → that model), `CIF_OLLAMA_NSFW=require`/`avoid`/`any`, named selection with and without fallback, waiting without switching while draining, returning to the NSFW model as soon as it is back, every error code and its action, `SERVICE_OFFLINE` costing no retry, at least ten minutes of 2 → 30 second drain backoff, incomplete answers never accepted, an upstream answer that carried no text advancing the allowance ladder instead of being resubmitted (and staying distinguishable from an over-length answer in the run record and in what the user is told), a rung whose request never answered costing neither the recovery rung nor the other candidates, plain non-retried declines from a non-NSFW fallback, the reasoning-effort check, `X-Client-Name` on every router request, per-service slot admission, the subscriber's startup read, event stream, `If-None-Match` polling, 3 → 30 second reconnect backoff and 60 second idle limit, and an unreachable router at startup (`backend/tests/unit/test_llm_router.py`, `backend/tests/unit/test_ollama_router.py`, `backend/tests/integration/test_llm_router_contract.py`);

- startup/administrator discovery through publication bundles and precise diagnostics, including both current sources surviving editable-only drift as `ready_with_warnings` across refresh;
- preferred and fallback userdata route compatibility plus nested retrieval;
- exact source descriptor privacy (no bindings, graphs, node IDs, paths, or dependencies);
- revision mismatch and invalid republish behavior;
- validate/accept with dynamic parameters, random/fixed maximum seed, workflow `extra_pnginfo`, and native prompt ID;
- durable acceptance, rapid submissions, per-user FIFO and round-robin fairness;
- per-instance publication discovery and diagnostics, deduplicated catalogs, exact-copy text routing with independent image selection, per-instance health and lanes, and unavailable/unconfigured target rejection;
- multi-worker image execution against two or three live fake ComfyUI servers: concurrent execution with one image per worker while further work queues unassigned, a freed worker claiming the next image, an offline worker never holding queued work and claiming again after recovery, a worker without the publication never receiving that source, a failed submission releasing the job to another worker, a queued row pinned to a removed worker returning to the pool at startup, pool counters in both status routes, no disclosure of worker URLs/users, refusal of client-supplied runtimes, acceptance while the whole pool is offline, and byte-for-byte single-worker behavior including recall;
- generation pinning across input upload, prompt submission, history monitoring, result retrieval, cancellation, and independent target outages;
- pre-submission WebSocket readiness, structured node-local progress with legacy fallback,
  coalescing, prompt/client isolation, and delayed/missing-event history reconciliation;
- passive successful-run ETA learning, profile persistence/reload, matching-cohort reuse,
  terminal clearing, and idle-only legacy audit behavior;
- complete multiple-node/multiple-publisher history with compact final-batch retention, ordinary publisher-image mirror de-duplication, untouched unmapped outputs, optional retrieval warnings, one-best partial/failure/interruption retention, and terminal ComfyUI source cleanup/retry;
- restart/outage recovery and cached source availability;
- automatic full catalog refresh on offline-to-online recovery, including empty-cache startup, without continuous online refetch;
- last-valid cached catalogs queue only on their assigned service during outages and resume on recovery;
- exact recall and unavailable/republished source behavior;
- per-generation Prompt Assistant snapshots: run-derived values for linked runs, submitted drafts for manual rows, blank-instruction normalization to `null`, recall preference with the linked-run fallback (gaining the run's thinking mode) for legacy `null` rows, batch-item snapshot coverage without linked runs, and schema mode/instruction-boundary validation;
- migration up/down/up with old rows, execution-ID/label backfill, nullable execution columns for late binding, per-instance health, and instance-queue indexes;
- authentication, CSRF, IDOR/admin content denial, uploads, favorites/preferences, deletion, and Ollama provenance regressions.
- collection CRUD/name/depth/cycle/subtree rules — including a hand-edited parent cycle, which is
  measured instead of misread as a depth conflict — owner isolation, direct counts/previews, scoped
  cursor pagination, generation filing/moves, preview preference migration/defaults, terminal and
  active recursive deletion, content-free audits, file cleanup, and bounded scoped/list queries;
- progressive browser bootstrap with optional-service delay/failure, named safe-method deadlines, and mutation single-send behavior;
- cached Prompt Assistant status with no request-time router probe and its `router` service/fallback/configuration fields, stale-success rejection, response-only and thinking-only structured output, unchanged-refinement redraw and bounded exhaustion with escalating temperature and an appended correction, chained-refinement repeat rejection, restart from the starting prompt before blocking, the visible blocked/retrying reason and Creative Direction placeholder warning, transient generate recovery, thinking-enabled `done_reason: length` budget escalation for Create and Refine, the single no-thinking fallback after a candidate's rungs end permanently and its distinctness rejection advancing to the next candidate, the empty-answer advance and the wall-clock ceiling that bounds it, stable seed/temperature/schema semantics across escalation, distinctness-attempt separation, bounded privacy-safe exhaustion after every candidate is exhausted, precise terminal failure diagnostics, authoritative final ComfyUI prompt replacement, and the server-side minor-safety boundary;
- constant-query gallery pages, forbidden detail-JSON SQL assertions, summary parity, artifact precedence, and owner isolation;
- event-loop responsiveness while artifact/upload filesystem or metadata operations are deliberately blocked;
- more live SSE subscriptions than the former pool capacity with zero retained pool checkouts;
- slow ComfyUI startup discovery and restart reconciliation while local session, health, and retained-history requests remain responsive;
- safe request-duration logs and timing headers without query/body/private content.

The fake ComfyUI service implements both userdata listings/retrieval, object info, prompt
accept/reject, queue/interrupt, realistic non-replayed WebSocket `progress_state`/legacy/terminal
events, history timing/status, `/view`, bounded output/temp deletion, retrieval/cleanup failure,
and outage modes. Production code never
silently uses the fake service.

## Browser journeys

`frontend/e2e/gallery-hover.spec.mjs` exercises production card markup, styles, and the shared
hover controller with a controlled clock. It covers dwell/movement/exit timing, scrim visibility,
stable geometry, redraw and focus continuity, keyboard-to-pointer transitions, scroll cancellation,
small-card action placement, active progress/cancel visibility, touch targets, and reduced motion.

`frontend/e2e/gallery-selection.spec.mjs` covers starting selection from the hover toolkit,
range selection, incoming cards, clearing selection, shared Move / Copy controls, rejected
operations, and toolbar/dialog bounds at 320–1024px. The principal journeys also exercise a real
mixed folder/image copy, bulk move, and bulk delete, verifying that deleting copies preserves
the originals and their image files. Backend gallery-selection integration tests cover ownership,
overlapping subtrees, independent artifacts and recall, copy rollback, and folder depth limits.

`frontend/e2e/gallery-checkpoint-selection.spec.mjs` covers handing a selection's checkpoints to
the generation panel: two images made by different workflows with one shared checkpoint identity
check the panel's workflow's own choice of it while its previous choice goes unchecked, the picker's
status line names the model that workflow does not offer and the image that recorded no checkpoint,
Cancel leaves the panel and the selection untouched, Apply writes exactly that workflow's stored
selection while the ranks, the other workflow's selection, and the panel's current value follow the
hand-over, a selection the workflow cannot answer is reported without opening the picker, and a
folder-only selection disables the tool. `frontend/test/gallery-checkpoints.test.mjs` covers the
identity match itself — across workflows, deduplicated when two choices carry one identity, immune
to a relabelled choice, and never guessed from a workflow name or an image with no recorded
identity — together with the report's name cap and its notice and summary sentences.
`frontend/test/gallery-selection.test.mjs` covers the tool's enabled/disabled states and the reason
it names, and `frontend/test/render.test.mjs` covers the picker's status line as escaped,
optional markup.

Household-shared checkpoint tags are covered at every layer too.
`backend/tests/integration/test_checkpoint_tags.py` covers the vocabulary's name validation and
case-insensitive uniqueness, membership replacement, the pruning of a tag that loses its last
member, revision conflicts, and cascade deletion. `frontend/test/checkpoint-tags.test.mjs` covers
the same rules client-side — clamping a malformed grouping, sidebar counts, and local membership
edits — and `frontend/e2e/checkpoint-tags.spec.mjs` walks the whole journey: the tag editor
composes and removes tags on checkpoint cards, the sidebar separates the tier board by tag and
falls back to All checkpoints when its tag is pruned, a selection survives the sidebar switch, and
the vocabulary survives a reload because the server owns it.

Prompt Re-run is covered at every layer. `backend/tests/unit/test_prompt_rerun.py` covers prompt
planning (oldest first, blank prompts skipped, exact-text deduplication), original resolution and
seed extraction, step/range fallback, prompt-then-variant-then-repeat expansion, and the 1024-item
cap. `backend/tests/integration/test_prompt_rerun.py` covers the preview counts, folder creation
with the exact prompts, idempotent replay, receipt lookup and key conflict, kept resolution and
original seeds, rejections that create nothing (empty selection, cap, stale revision, auto
generation), owner scoping, and checkpoint fan-out. `frontend/test/prompt-rerun.test.mjs` covers
the draft built from the control panel without aliasing it, the planned total, the request body,
form updates, validation messages, source switching, and escaped markup.
`frontend/test/generation-submissions.test.mjs` covers lost-reply recovery for the endpoint. The
Playwright journey `frontend/e2e/prompt-rerun.spec.mjs` selects two real generations, fans out
over two checkpoints with kept resolution, and checks that the new folder holds the exact prompts.
It also exercises stacked source/LoRA dialogs, draft isolation and focus restoration, LoRA order
and strengths, resolution keyboard/pointer/preset/recent controls, seed restrictions, unique DOM
IDs, desktop/mobile bounds, delayed previews, source failures, and cancelled asynchronous loads.

`frontend/e2e/principal-journeys.spec.mjs` starts `backend/tests/e2e_server.py` and exercises the built frontend against live deterministic fake network services. The suite covers bootstrap/account flow, manifest-driven source selection, Basic/Advanced fields, warning-enabled generation, progressive/complete card/detail behavior, favorites, Prompt Assistant, cursor-aware voice transcription in standard and focused editors, exact recall, scale persistence, cancellation/deletion, retained failures, backend field-error disclosure, submission-time source locking, and stale cross-source composition rejection. It also covers collection creation/rename/navigation, in-collection generation, preview preference persistence, moving a completed card, recursive collection deletion, and recall restoring the Creative Direction panel (direction, mode, instructions, thinking mode) from the generation snapshot while preserving the current thinking mode when a snapshot carries none. Auto-generate journeys verify recoverable composition retry without parallel requests, pending-timer cancellation, stale-fingerprint invalidation, one generation after recovery, visible terminal pause, and explicit restart with reset backoff. Runtime-selector placement, unavailable-state blocking, and execution labels are covered by the frontend render suite; cross-runtime network routing is covered by the backend integration fake services.

`frontend/e2e/image-worker-pool.spec.mjs` stubs the pool routes and verifies the idle-worker readout beside **Generate**: its text and per-worker tooltip, in-place updates when occupancy changes, the absence of any runtime selector or banner while the pool is only partially degraded, and that a one-worker deployment renders no readout at all. Real multi-worker execution is proven by `backend/tests/integration/test_image_worker_pool.py`, because the first appliance has a single GPU instance.

`frontend/e2e/auto-generation-prefetch.spec.mjs` independently controls composition responses, queue acceptance, image completion events, and activity reads. It verifies one-prompt lookahead for single images and quantity × checkpoint batches, both completion orders, edits and restored values, off/on versions, source and session changes, retries, partial acceptance, and single-use composition provenance.

`frontend/e2e/tls-edge.spec.mjs` is a second, standalone Playwright project that runs the principal journeys against a **real TLS origin**. Its global setup (`scripts/e2e-tls-stack.sh up`) starts the real Compose stack (`cif-tls-edge` + app) when a Docker daemon is reachable, otherwise a local Caddy edge in front of the in-process app, then waits for the edge to answer a 200 over `https://` with a valid, hostname-matching leaf. The suite uses an untrusted-CA-tolerant browser context (equivalent to an operator's one-time trust-store import) and verifies: the edge terminates TLS and proxies to the app over plaintext (the app receives no client-address / `X-Forwarded-For` header from the browser); the session cookie is `Secure` and is actually sent by a real browser over `https://`; and the clipboard-paste and microphone APIs are present in the secure context (the `mediaDevices` guard mirrors the app's own availability check, so the suite stays honest on browser builds without a media pipeline).

Run the loopback browser journeys alone:

```sh
cd frontend
npx playwright test
```

Run the TLS-edge journeys alone (the runner auto-selects the Compose stack or a local Caddy, and cleans the stack on exit):

```sh
cd frontend
npx playwright test -c playwright.tls.config.mjs
```

## Focused commands

```sh
PYTHONPATH=backend pytest -q backend/tests/unit/test_comfyui_instances.py
PYTHONPATH=backend pytest -q backend/tests/unit/test_comfyui_adapter.py
PYTHONPATH=backend pytest -q backend/tests/unit/test_workflow_registry.py
PYTHONPATH=backend pytest -q backend/tests/unit/test_compiler.py
PYTHONPATH=backend pytest -q backend/tests/unit/test_results.py
PYTHONPATH=backend pytest -q backend/tests/unit/test_collections.py
PYTHONPATH=backend pytest -q backend/tests/integration/test_workflows_and_prompt_assistant.py
PYTHONPATH=backend pytest -q backend/tests/integration/test_generation_lifecycle.py
PYTHONPATH=backend pytest -q backend/tests/unit/test_worker_pool.py
PYTHONPATH=backend pytest -q backend/tests/integration/test_comfyui_instance_routing.py
PYTHONPATH=backend pytest -q backend/tests/integration/test_image_worker_pool.py
PYTHONPATH=backend pytest -q backend/tests/integration/test_queue_and_recovery.py
PYTHONPATH=backend pytest -q backend/tests/integration/test_gallery_query_performance.py
PYTHONPATH=backend pytest -q backend/tests/integration/test_collections.py
PYTHONPATH=backend pytest -q backend/tests/integration/test_storage_and_sse_responsiveness.py
PYTHONPATH=backend pytest -q backend/tests/integration/test_shutdown_observability.py
cd frontend && node --test test/*.test.mjs
cd frontend && node scripts/build.mjs
python3 scripts/generate_traceability.py --check
./scripts/container-smoke.sh
```

## Optional live ComfyUI verification

Automated tests never require household services. The container smoke test inspects settings inside the built image and fails unless an overridden stable primary identity is extended by `worker-2`; it also verifies that a full operator list remains authoritative and that an explicit empty additional list opts out cleanly. For this multi-runtime deployment, live verification is intentionally limited to `GET /system_stats` and `GET /object_info` from inside the frontend container. These calls verify HTTP reachability, device identity, and compatible node counts without uploading inputs, submitting a prompt, inspecting or changing either queue, interrupting work, reading history, or retrieving outputs:

```sh
docker compose -f compose.example.yml exec -T comfyui-image-frontend python - <<'PY'
import json
import socket
import urllib.request

targets = {
    "primary": ("local-ai-comfyui", "http://local-ai-comfyui:8188"),
    "worker-2": ("local-ai-comfyui-worker-2", "http://local-ai-comfyui-worker-2:8188"),
}
for label, (host, base_url) in targets.items():
    addresses = sorted(
        {
            item[4][0]
            for item in socket.getaddrinfo(host, 8188, type=socket.SOCK_STREAM)
        }
    )
    with urllib.request.urlopen(f"{base_url}/system_stats", timeout=5) as response:
        system_stats = json.load(response)
        assert response.status == 200
    with urllib.request.urlopen(f"{base_url}/object_info", timeout=20) as response:
        object_info = json.load(response)
        assert response.status == 200 and isinstance(object_info, dict)
    devices = [item.get("name", "unknown") for item in system_stats.get("devices", [])]
    print(label, "dns=", ",".join(addresses), "nodes=", len(object_info), "devices=", devices)
PY
```

Expect HTTP 200, 2,659 node types from each target, and device names identifying the RTX 3090 and RTX 3080. Report the exact command and result. A real generation requires separate explicit approval; do not use `/prompt` or any other generation, mutation, queue, history, or output endpoint as part of this verification.

## Optional live LLM Router verification

The opt-in live suite exercises create and refine with thinking both enabled and disabled, plus repeated-create behavior through the production `OllamaAdapter`, choosing the model from the live capabilities document exactly as production does. Two read-only cases check that the chosen services equal the reference rule `pick_service(doc, nsfw=True, fallback_any=True)` on the router's current document and that the event stream delivers that document. The suite never switches AI Runtime configurations; never switch them to test. Successful cases require a schema-constrained final object in chat `message.content` or `message.thinking` (normalized into response/thinking diagnostics); create cases verify the requested concept without requiring the model to copy the Creative Direction verbatim. The same adapter uses the production output-budget policy — a ladder sized from the instruction, escalating past an answer that ran out of room or carried nothing at all — so a schema-incomplete length or empty response may make bounded follow-up calls. It is excluded from ordinary deterministic validation. Run it only against the LLM Router:

```sh
CIF_RUN_LIVE_OLLAMA_TESTS=1 \
CIF_OLLAMA_BASE_URL=http://192.168.1.23:11434 \
PYTHONPATH=backend pytest -q backend/tests/live/test_ollama_integration.py
```

The repeated-create case carries each generated prompt forward as the current prompt and requires four distinct results for the same Creative Direction. Two additional live cases exercise the authenticated application composition API, persistence, and generation preparation with a fake ComfyUI service and temporary storage.

### Production release tooling

`make test-deployment` (also included in `make test` and validation) runs the
standard-library tests in `scripts/tests`. They use temporary deployment fixtures,
a local Git repository, and real SQLite archives to cover installation, restored
image tags, external TLS paths, source ancestry, app-only Compose operations,
preparation failures, stopped-backup ordering, database rollback, lock contention,
and the portal's verified-result/exit-code contract. No production host is contacted.

With a local Docker daemon, opt in to the runner/entrypoint and isolated image
startup regressions:

```sh
CIF_RUN_DOCKER_TESTS=1 python3 -m unittest discover -s scripts/tests -q
```

The Docker fixtures use unique image/container names and disposable tmpfs data.
They verify both the installed entrypoint under the portal's mount contract and
application startup as non-root numeric users. Live Samus installation, button
visibility, trusted HTTPS, and the 16-LoRA generation acceptance are separate
operator checks in [the installation guide](production-service-portal.md).

Fixed-stage routing coverage verifies that both runtime selectors are absent, stale
preferences and recalled records cannot select a runtime, and conflicting API targets
are rejected. Catalog tests use independent GPU/CPU copies with missing dependencies,
drift, retirement, outages and recovery. Automation tests normalize both old pins before
new cycles while preserving accepted work and receipt replay. Browser journeys verify
CPU prompt generation, GPU image generation, saved controls and stable synchronization.


The standard `container-smoke` validation also runs `scripts/portal-image-smoke.py`
against the built image. This invokes the unchanged smoke function from the runner
installed on Samus (`c4227cd0b312477a11df779e42c0ec23efd390f3`), not just the current
source runner. It verifies non-root, read-only, network-isolated startup, migrations,
worker readiness and served assets. `test_portal_image_contract.py` reproduces the
installed runner's environment with actual Dockerfile defaults and validates the
explicit two-stage production assignments; an unknown explicit text ID still fails.

## LoRA gallery and shared groups

`backend/tests/integration/test_lora_groups.py` covers authenticated reads, administrator/CSRF writes, empty groups, normalized names, shared single membership, family isolation, permanent Uncategorized, atomic group deletion, shared display ordering, invalid order permutations, and concurrent revision conflicts. Migration up/down/up coverage includes the grouping tables; ordering migration coverage preserves existing groups, membership, and revision. Existing LoRA administration and thumbnail suites retain their operation and image-conflict checks.

`frontend/test/lora-stack.test.mjs` verifies independent gallery/application ordering, reconciliation after library edits, and that the subject comes from the topmost enabled entry publishing a trigger word rather than the strongest one. `frontend/e2e/lora-gallery-admin.spec.mjs` exercises group CRUD, reassignment, move controls and explicit conflict retry, install/edit/delete refresh reconciliation, management mode, and blocked Apply after refresh failure. `frontend/e2e/lora-stack.spec.mjs` checks the smaller desktop bounds, live thumbnail scale/reflow, browser persistence, mobile layout, image save/recovery, sidebar strengths, and the enabled entry's icon copying its published trigger word or title fallback without touching the stack, including the clipboard-failure report; a separate journey shows a LoRA publishing no trigger word never fills Subject name, at any strength or position in the application order. The principal LoRA journey copies that same phrase through the real clipboard, and the retained-prompt rerun journey verifies its independent strength controls. `frontend/e2e/prompt-generation.spec.mjs` proves the draft subject carries to a newly chosen prompt source and generates from it there, and the principal LoRA journey verifies the published trigger word outranks a subject typed by hand across that switch. These suites use local fakes and do not change household ComfyUI or AI Runtime settings.

## Demo Reel coverage

`backend/tests/integration/test_demo_reels.py` exercises the real application and
fake image worker: shared eligibility and slot/checkpoint ordering, five-minute
admission, random seeds, strength/resolution changes, prompt/tier invalidation,
concurrent admission, restart and queued cancellation, late-output discard,
persisted failure backoff, pause revision conflicts, and personal prompt re-runs.
The "generate now" override is covered end to end: it starts the worker before the
quiet period has run, reported input refreshes the timer without interrupting it
while real work retires the in-progress attempt and ends it, "back to automatic"
hands the reel back to a fresh full quiet period, a paused worker resumes and
generates in one act, both acts refuse a stale revision, the override round-trips
through the settings document, and a restart keeps it while discarding the
unfinished attempt. A reel's wall is tested as the fixed order it reads in: prompt slot first, then the
reel's checkpoint order, whatever order the images arrived in, a checkpoint graded
later sliding its images into their rank position rather than the top, and cursor
paging keeping that same order across pages. Browsing is covered at the doors the
browser actually uses: a reel's images arrive through the paged gallery read and the
view inventory, and a favorite or a hidden rank filters that same view differently for
the two accounts in it, because the rows are the system account's and the answers
about the viewer are not. Favoriting, copying, and downloading a reel image stay the actor's own
rows — with file independence from the original and a halfway failure leaving neither rows nor
files behind — while moving one is not offered, and retiring an image is the
administrator's act on the reel: one from its own card, or a whole selection at a time through
the actions route, an entry still running retired like any other, and each emptied slot asking
the idle loop for another picture that it then fills. The index and status
reads are tested for what each account may see of them, including that a LoRA taken out of the
Demo Reel leaves the index and its images with it. The display-order migration is tested for its
slot-major backfill per reel and for a downgrade that simply forgets the order.

`backend/tests/integration/test_lora_thumbnails.py` derives the pictures themselves: first-slot
derivation and the end of uploading, the earliest favorite keeping a picture, no later slot ever
supplying one, fallback when a source image disappears, a hand-uploaded file being replaced once, a
second library leaving the shared row alone, and a LoRA taken out of the reel losing its picture.
The library-wide checkpoint choice is covered there too: a named checkpoint supplies every picture
and clearing the choice returns them, a favorite still wins, a checkpoint with no image in the slot
waits for one, settings list only the graded checkpoints in rank order and reject anything else, and
one shared row takes the merged choice of every reel of a LoRA. Migration coverage adds the column
without a backfill and lets a downgrade forget the preference without touching an image.

`frontend/test/demo-reels.test.mjs` covers literal subject substitution, slot
ordering, editor controls, and activity coalescing, and
pins that every `data-demo-action` the settings markup emits is one its click
handler dispatches on, because a header drawn with a stray name renders a button
that does nothing at all. The reel's own views are tested as the pure functions they are: which
collection is a reel, what each unfinished entry is waiting for with the rest counted rather than
listed, the controls an administrator is offered against the sentence anybody else is — including
the generate-now and back-to-automatic pair the strip offers over the quiet period, and the
countdown that formats in minutes and seconds and appears only while the automatic wait is what
stands in the way — "switched
off" against "waiting", the index and its letter placeholder, the action row a shared image
carries, the tools a reel's toolbar withholds, the scope a reel's Prompt Re-run sends, and an
unapplied LoRA selection that survives the walk to a reel and back only for the workflow it was
made in. The settings markup is pinned to render the generate-now switch from the saved
position beside the pause one, with the help text saying when the switch ends.
`frontend/e2e/demo-reels.spec.mjs` saves settings through the real API, checks keyboard
reordering, the slot header's own reorder and delete buttons with a declined and an
accepted confirmation, and mobile layout, and preserves picker drafts across the walk into a
reel. Browsing is then checked against a faked appliance whose entries are blocked, which is what
makes its narration something an assertion can quote: the top-bar entry exists only once there is
a reel to open, the index is a wall of tiles in the gallery's own viewport with the paging
sentinel out of it, the index opens under the LoRA dialog's group headings in the dialog's order
with each heading's rule spanning the viewport and the alphabetical wall one click away and kept
in the browser that chose it, a tile opens the collection read in the reel's fixed order as
sections headed by the prompt slots' titles with the layout control stepped aside
and the strip above its grid, the strip fits the
viewport at phone width, an ordinary account is offered no pause and no retry, and an
administrator's pause and retry quote the revision the strip just read. A separate journey watches
the strip answer "why am I waiting" both ways: the quiet period counts down on the summary as a
live tick while the automatic wait runs, the administrator's generate-now switch leads the row and
quotes the revision it read, and once the override is set the countdown stands aside and the
switch offers back to automatic, which quotes the revision the same way. Copy is offered as copy
alone, an administrator's selection deletes the reel's images in one act through the reel's own
actions route while an ordinary account is offered no delete at all, Prompt Re-run previews
through the reel and runs into the account doing it, the polling
stops when the view leaves the reel, the reel's collection never appears among the account's own,
and a LoRA taken out of the reel takes its tile and its narration with it. A separate journey grades two checkpoints, chooses one of them for every
LoRA picture, saves, and reopens the settings to find that choice waiting.
Screenshots cover the mobile editor, the index, and a reel at desktop and phone widths.
"Home" in a reel's breadcrumb means the personal view the viewer walked in from, so both directions
of that are pinned: a fresh load on a reel's own route leaves Home meaning Home rather than the reel
the viewer is already looking at — the memory is settled once the reel index contradicts it — while a
walk into the viewer's own folder and then into a reel still has Home lead back to that folder.
