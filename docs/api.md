# Application API

All routes are same-origin and served beneath `/api`. The application never injects ComfyUI/Ollama credentials or URLs, raw workflow/API graphs, private manifest input bindings, or discovery userdata paths into browser responses. Native output node keys and arbitrary fields actually emitted by ComfyUI remain visible in `unmapped_outputs` and graph-envelope-safe raw history so results are not flattened. Interactive OpenAPI is available at `/api/docs`; `backend/app/schemas.py` is the response-model source of truth.

## Authentication and errors

`GET /api/auth/session` returns an anonymous signed login-CSRF token or the authenticated user and session CSRF token. The opaque session token is an `HttpOnly` cookie. Every authenticated mutation includes:

```http
X-CSRF-Token: <csrf_token>
```

Generation, upload, and gallery content lookups are scoped to the current owner. Cross-user requests, including administrator attempts, return not found rather than revealing existence. LoRA thumbnails are a deliberate exception: they are shared with all signed-in users and with every workflow that lists the same LoRA.

Errors use a safe machine-readable envelope:

```json
{
  "error": {
    "code": "parameter_validation_failed",
    "message": "One or more published parameters are invalid.",
    "fields": {"width": "Value must be at most 2048."},
    "details": {},
    "request_id": "..."
  }
}
```

Application-internal traces, secrets, cookies, private manifest bindings, and executable graphs are not returned. Raw ComfyUI history/status is treated as authored result data and may itself contain custom diagnostics or paths; operators must trust the local workflow/custom nodes they publish.

Every response carries a sanitized `X-Request-ID` that matches the structured `http_request_completed` log record. A safe `Server-Timing` metric reports application time to response headers. Logs use normalized route templates rather than query strings or caller-provided content.

## ComfyUI execution instances

`GET /api/comfyui-instances` requires a fully initialized authenticated session and returns the read-only stage assignments and configured instances plus cached per-instance health. It never returns `base_url`, `ws_url`, `user`, credentials, or concurrency:

```json
{
  "default_instance_id": "primary",
  "text_instance_id": "promptgen",
  "configuration_mode": "explicit",
  "image_pool": {
    "worker_count": 2,
    "available_count": 2,
    "idle_count": 1,
    "busy_count": 1,
    "free_slot_count": 1,
    "unassigned_queued_count": 3
  },
  "image_pool_instance_ids": ["primary", "w-192-168-1-21-8189"],
  "items": [
    {
      "id": "primary",
      "label": "Primary",
      "description": null,
      "is_default": true,
      "available": true,
      "message": null,
      "checked_at": "2026-08-06T20:00:00Z",
      "role": "image",
      "in_image_pool": true,
      "busy": true
    },
    {
      "id": "w-192-168-1-21-8189",
      "label": "ComfyUI 192.168.1.21:8189",
      "description": null,
      "is_default": false,
      "available": true,
      "message": null,
      "checked_at": "2026-08-06T20:00:00Z",
      "role": "image",
      "in_image_pool": true,
      "busy": false
    },
    {
      "id": "promptgen",
      "label": "CPU Prompt Generator",
      "description": null,
      "is_default": false,
      "available": false,
      "message": "ComfyUI is unreachable.",
      "checked_at": "2026-08-06T20:00:00Z",
      "role": "text",
      "in_image_pool": false,
      "busy": false
    }
  ]
}
```

Items follow deployment-configuration order. `configuration_mode` is `explicit` when `CIF_COMFYUI_INSTANCES` supplied the catalog, when `CIF_COMFYUI_ADDITIONAL_INSTANCES` was supplied (including an empty deliberate opt-out), or when an image-worker pool was named, and `legacy` when the backend synthesized only the one-item **Primary** fallback. Before the first background check, an item is unavailable with a null `checked_at` and an explicit not-yet-checked message. This route is a database/configuration projection, not a request-time external probe. Clients cannot select runtimes. `default_instance_id` fixes the primary, which owns the authoritative publication catalog and is always image worker one. `text_instance_id` fixes the prompt service; a null text assignment disables prompt generation.

`role` is `image` for image-pool members, `text` for the assigned prompt service, and `unused` for a configured instance that executes neither. `in_image_pool` and `image_pool_instance_ids` report opt-in membership: a configured instance receives image work only when the deployment names it through `CIF_COMFYUI_IMAGE_WORKERS` or `CIF_COMFYUI_IMAGE_WORKER_IDS`. `busy` means that worker currently holds at least one dispatching, running, or cancel-requested generation of any account.

`image_pool` is an aggregate occupancy summary for the user-facing idle-worker readout. `idle_count` counts available workers with at least one free slot and `free_slot_count` sums those slots, so aggregate capacity is deliberately disclosed while per-entry `concurrency`, `base_url`, `ws_url`, `user`, and credentials remain private. `unassigned_queued_count` is the number of queued images no worker has claimed yet, across all accounts. Validated cached publications may queue while every worker is offline; a dispatched job waits for the worker recorded on it.

## Published generation sources

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/workflows` | List current ready, cached/offline, and known unavailable publication summaries |
| `GET` | `/api/workflows/{source_key}` | Get the selected source's allowlisted public interface |
| `GET` | `/api/workflows/{source_key}/lora-images/{control_id}` | Get versioned shared images for one published `lora_stack` control |
| `GET` | `/api/workflows/{source_key}/lora-images/{control_id}/{item_id}/content?v={version}` | Read one authenticated WebP thumbnail (kept for open editors; serves the library image) |
| `GET` | `/api/lora-library/images/{lora_identity}/content?v={version}` | Read the shared WebP thumbnail of one LoRA identity |
| `GET` | `/api/services` | Restrained ComfyUI/Ollama availability state |
| `POST` | `/api/admin/workflows/refresh` | Administrator: rediscover and atomically validate publications |
| `GET` | `/api/admin/workflows/diagnostics` | Administrator: safe per-transport/per-candidate diagnostics |
| `GET` | `/api/admin/lora-library` | Administrator: inspect the shared LoRA libraries, their member workflows, sync state, and eligibility |
| `POST` | `/api/admin/lora-operations` | Administrator: reserve a conditional library install, metadata edit, removal, or sync |
| `PUT` | `/api/admin/lora-operations/{id}/file` | Administrator: stream one raw `.safetensors` body for a reserved install |
| `GET` | `/api/admin/lora-operations/{id}` | Administrator: read operation progress and result |
| `POST` | `/api/admin/lora-operations/{id}/cancel` | Administrator: cancel an install that is still awaiting its file |

The historical route name `workflows` is retained, but objects now represent deliberately published sources.

### Administrator LoRA operations

The management routes require an administrator session and the session CSRF header on mutations. The browser sends no request to ComfyUI. These routes are unavailable until the application and every participating ComfyUI companion have the backend-only management secret configured. They expose public IDs and labels, never private model filenames, graph bindings, or model paths. See [Administrator LoRA management](lora-administration.md) for ownership and failure behavior.

The library GET returns `{libraries, active_operation}`. Every current image workflow with exactly one supported published `lora_stack` belongs to the library of its base-model family (`generation_source.base_model.family`, for example `krea2`); one library never mixes model families. Each library has a `key`, `label`, `members` (`source_key`, `display_name`, four-part `revision`, `in_sync`, `missing_count`, `item_count`), `items` (published `id`, `label`, optional `description`, optional `trigger_word`, and the opaque shared `lora_identity`), `in_sync`, `conflicts`, `eligible` and a safe `reason`, `can_sync`, and `expected_library` — the member revisions a change must name. Members are in sync when they list the same items (ID, title, trigger, description, private file) in the same order. Install, edit, and removal require a synced, conflict-free library; `can_sync` reports when **sync** is available instead. Conflicts (one ID naming different files, or one file listed under different IDs) block every change until the workflows are republished consistently.

To install, first reserve an operation with `POST /api/admin/lora-operations`:

```json
{
  "kind": "install",
  "library": "krea2",
  "expected_library": [
    {"source_key": "<64-hex>", "revision": {"publication_id": "...", "workflow_sha256": "...", "api_sha256": "...", "manifest_sha256": "..."}}
  ],
  "idempotency_key": "<uuid>",
  "filename": "portrait.safetensors",
  "display_name": "Portrait",
  "trigger_word": "portrait subject"
}
```

`expected_library` must list exactly the library's current members and revisions, otherwise the request returns `library_changed`; reload the library and retry. The `filename` is the name of the local file being uploaded; it is not a destination path. `display_name` is nonblank text of at most 120 characters and `trigger_word` nonblank text of at most 1000 characters — a trigger word is commonly a whole phrase describing the character, and it is published verbatim as the Prompt Generation subject when that LoRA is applied. The server assigns the public catalog ID, which is the same in every member. A successful reservation returns an operation ID and `awaiting_upload` status. Send the file once as the raw `application/octet-stream` body of `PUT /api/admin/lora-operations/{id}/file` with a bounded `Content-Length`. The application streams it to the authorized ComfyUI model writer; neither the browser nor the app chooses a model directory. Poll the operation GET until it reports `succeeded`, `failed`, or `repair_required`.

To change an existing title or trigger word, use the same POST with `kind: "edit"`, `library`, `expected_library`, `idempotency_key`, the published `lora_id`, `display_name`, and `trigger_word`. The title must be nonblank; send an empty trigger word to clear it, otherwise it takes the same 1000-character maximum as installation. An edit has no file PUT: it preserves the catalog ID, private filename, model bytes, and description while publishing a new revision of every member on every replica. The request is rejected if neither normalized field changes. A trigger word longer than the installed ComfyUI companion accepts returns `409 trigger_word_too_long` naming that limit: the application ceiling is the shortest one its companions report on their capability routes, and a companion that reports none applies the earlier 120 characters.

Removal uses the same POST with `kind: "remove"` and the published `lora_id`; there is no file PUT. It removes the LoRA from every member and then deletes the weight once. The library's own members never block their shared LoRA's removal. A removal can still report `failed` with safe `blockers` when the file is referenced by a publication outside the library, an active job, native ComfyUI work, or an authoring workflow.

A blocked change reports a short `message` that summarises the blocked action ("Removal was blocked.") and puts the reason in `blockers`; the two never repeat each other, and the browser renders the summary followed by the reason. Only a publication outside the library and a non-empty native ComfyUI queue block a removal. A successful removal reports what it had to set aside in its `result`: `cancelled_generations` and `cancelled_generations_message` name every accepted generation whose frozen graph still referenced the file (the Demo Reel, the requesting account, or another account), and `authoring_references` lists every ComfyUI authoring workflow outside the operation that still names it. Those are consequences, never refusals, and the browser shows them beside the success message.

`kind: "sync"` takes no LoRA fields. It republishes only the out-of-sync members with the library catalog (the ordered union of every member's LoRAs; the newest publication supplies titles and triggers). Sync never removes a LoRA from a workflow.

Only one LoRA operation runs at a time. Reusing the same idempotency key for a different request is a conflict. A `repair_required` operation needs operator reconciliation before further changes. Each operation needs the version 2 (multi-source) ComfyUI companion; an older companion reports `lora_companion_upgrade_required`.

### Shared LoRA images

Image metadata is separate from the public workflow interface and generation parameters. A signed-in user may read the images of the LoRAs in the selected workflow's published `lora_stack` catalog. The lookup returns every published item in catalog order:

```json
{
  "items": [
    {"id": "tifa", "lora_identity": "lr1_<64-hex>", "version": "<opaque-version-token>", "image_url": "/api/lora-library/images/lr1_<64-hex>/content?v=<opaque-version-token>"},
    {"id": "claire", "version": "<opaque-version-token>", "image_url": null}
  ]
}
```

Nothing is uploaded. A LoRA's image is derived from that LoRA's [Demo Reel](demo-reel.md): the earliest favorited image of the reel's first prompt slot; otherwise that slot's image of the checkpoint named by `thumbnail_checkpoint_id` in `PUT /api/admin/demo-reels`; and when that checkpoint has no image in the slot, or none was named, the slot's first image. Whichever image that is, its picture is encoded from that image's full-resolution file at up to `CIF_LORA_PICTURE_MAX_EDGE` long edge, never from that image's own gallery thumbnail, which would compress the same pixels twice; raising the cap re-derives the pictures lazily on the sweeps that follow and changes no original. A checkpoint the settings do not develop has no image to be derived, so naming one is kept and simply stops matching. `services/lora_thumbnails.py` is the only writer of `lora_library_images`; the Demo Reel idle loop reconciles every LoRA, and favoriting inside a reel refreshes that LoRA immediately. An item stays `image_url: null` until its reel's first slot holds an image, and its `version` is an opaque token that changes exactly when the image does, so a replaced picture reaches already open browsers without a reload hint. Content URLs require authentication and use a versioned private cache policy. Images belong to the LoRA's shared identity (a hash of its private model file), so every workflow that lists the LoRA shows the same image. Republishing never hides an image; only a verified LoRA removal does.

The `instance_id` on a workflow summary identifies its authoritative catalog and execution service: the image assignment for `/api/workflows`, the prompt assignment for `/api/workflows?output_kind=text`. Other copies appear only in safe `replicas` metadata. Old source keys may resolve to the authoritative profile by logical identity; controls and submitted revisions are checked against that profile.

### Source summary

The selector portion of this example uses the current Moody Krea 2 public values. Revision hashes and the remaining catalog/inventory fields are illustrative; clients must use the values returned by their own publication.

```json
{
  "source_key": "<opaque-sha256>",
  "display_name": "Moody Krea 2 Mix V4",
  "instance_id": "home",
  "readiness": "ready",
  "available": true,
  "cached": false,
  "warnings": [],
  "revision": {
    "publication_id": "<publication-id>",
    "workflow_sha256": "...",
    "api_sha256": "...",
    "manifest_sha256": "..."
  },
  "model_selectors": [
    {
      "parameter_id": "checkpoint",
      "label": "Checkpoint",
      "description": "Selects the Moody Krea 2 diffusion checkpoint. V4 INT8 remains the default; V5 BF16 is the highest-precision V5 option and is substantially heavier on VRAM/RAM.",
      "default": "v4_int8",
      "choices": [
        {"value": "v4_int8", "label": "Moody Krea 2 V4 INT8 ConvRot", "released_month": "2026-07"},
        {"value": "tyjr_mxfp8", "label": "Moody Krea 2 TYJR MXFP8", "released_month": "2026-07"},
        {"value": "v4_bf16", "label": "Moody Krea 2 V4 BF16", "released_month": "2026-07"},
        {"value": "cutie_x_int8", "label": "Moody Krea 2 Cutie X INT8", "released_month": "2026-07"},
        {"value": "v5_bf16", "label": "Moody Krea 2 V5 BF16", "released_month": null}
      ]
    }
  ],
  "generation_source": {
    "schema_version": "comfyui-image-frontend.generation-source/v1",
    "inference_method": "deterministic_graph_analysis",
    "generation_type": "text_to_image",
    "prompt_guided": true,
    "input_media": ["text"],
    "output_media": ["image"],
    "dimension_policy": "explicit",
    "summary": "Prompt-guided image generation.",
    "base_model": {
      "family": "krea2",
      "family_label": "Krea 2",
      "architecture": "krea2",
      "architecture_label": "Krea 2",
      "primary_artifacts": ["model.safetensors"],
      "timeline": {
        "architecture": {
          "introduced_month": "2026-05",
          "source": {
            "source_type": "official_announcement",
            "publisher": "Krea",
            "title": "Introducing Krea 2",
            "url": "https://www.krea.ai/blog/krea-2-image-model"
          }
        },
        "model_variants": [
          {
            "parameter_id": "checkpoint",
            "value": "v4_int8",
            "label": "Moody Krea 2 V4 INT8 ConvRot",
            "released_month": "2026-07",
            "source": {"source_type": "creator_release", "publisher": "Creator", "title": "V4 INT8 release", "url": "https://publisher.example/v4-int8"}
          },
          {
            "parameter_id": "checkpoint",
            "value": "tyjr_mxfp8",
            "label": "Moody Krea 2 TYJR MXFP8",
            "released_month": "2026-07",
            "source": {"source_type": "creator_release", "publisher": "Creator", "title": "TYJR release", "url": "https://publisher.example/tyjr"}
          },
          {
            "parameter_id": "checkpoint",
            "value": "v4_bf16",
            "label": "Moody Krea 2 V4 BF16",
            "released_month": "2026-07",
            "source": {"source_type": "creator_release", "publisher": "Creator", "title": "V4 BF16 release", "url": "https://publisher.example/v4-bf16"}
          },
          {
            "parameter_id": "checkpoint",
            "value": "cutie_x_int8",
            "label": "Moody Krea 2 Cutie X INT8",
            "released_month": "2026-07",
            "source": {"source_type": "creator_release", "publisher": "Creator", "title": "Cutie X release", "url": "https://publisher.example/cutie-x"}
          }
        ]
      }
    },
    "technologies": [],
    "tags": ["text-to-image"]
  },
  "technical_inventory": {
    "schema_version": "comfyui-image-frontend.technical-inventory/v1",
    "node_counts": {
      "editable_root": 120,
      "subgraph_definitions": 5,
      "editable_subgraph_nodes": 43,
      "compiled_api": 71,
      "output_reachable": 63,
      "compiled_orphans": 8
    },
    "models": [],
    "loras": [],
    "text_encoders": [],
    "vaes": [],
    "upscalers": [],
    "detectors": [],
    "samplers": [],
    "technologies": [],
    "reachable_class_types": [],
    "orphan_class_types": [],
    "unclassified_loaders": [],
    "warnings": []
  }
}
```

`readiness` is `loading` before health is known, `ready`, `ready_with_warnings`, `cached_offline`, or a safe unavailable state such as `dependency_missing`. Recorded/observed workflow or API hash drift remains available as `ready_with_warnings`; the revision's `api_sha256` identifies the exact observed, validated graph used for execution. A last-valid cached/offline entry remains available from its frozen graph; dispatch waits for an image worker that carries the accepted revision, as reported by `image_pool` in `/api/comfyui-instances`.

Recognized v1 `generation_source` and `technical_inventory` objects are typed, additive, and returned on both summary and detail responses so clients can plan later catalog/dropdown behavior without refetching every source. Older manifests and unrecognized/malformed section schemas return `null` for that section while the raw manifest remains retained server-side. Unknown v1 values, array entries, warning strings, and extra fields are preserved. Artifact basenames, class types, and counts are descriptive only and are never accepted as request selectors. `output_reachable + compiled_orphans = compiled_api` and the accepted API count are checked diagnostically, not as queue gates.

`model_selectors` is an additive, safe projection of executable public choice inputs for the prominent checkpoint control and source-picker use. It is derived after publication and is not an authored manifest section. A choice with canonical `semantic_role: "model"` is included; `semantic_role: "checkpoint"`, the exact historical parameter ID `checkpoint`, and an exact timeline `(parameter_id, value)` match are compatibility signals. The validated interface remains authoritative for selector IDs, labels, defaults, ordering, and the complete option inventory. Timeline metadata may add only a matching option's `released_month`; it never creates, removes, renames, or rebinds an option. Bindings, filenames, paths, `options_json`, node IDs, and timeline-only values are excluded. Sources without a recognized selector return an empty list, including older publications. Unavailable dependency-backed catalog entries retain this safe projection so the picker can explain their published options without making them executable.

The optional `generation_source.base_model.timeline` keeps three clocks distinct. `architecture.introduced_month` is the base architecture's `YYYY-MM` introduction, `default_model.released_month` is the exact fixed/default model release when known, and top-level `published_at` is the workflow-bundle publication time. Timeline dates include inert provenance objects that are returned losslessly and are never fetched during discovery. `model_variants` identify selectable releases only by public `parameter_id` plus `value`; they do not expose or require a private filename, binding, node ID, or filesystem path. A malformed timeline makes generation-source metadata unavailable with a nonfatal diagnostic, but does not reject or disable the executable source.

Ordinary source responses describe missing dependencies generically. `technical_inventory.reachable_class_types` and `orphan_class_types` are publisher-declared public inventory; current runtime dependency failures and exact missing classes remain restricted to administrator diagnostics.

During client migration, summaries also carry legacy `profile_id`, workflow/version/hash, contract-schema, and adapter fields. They are compatibility metadata, not the logical source/revision API; new clients use `source_key` and `revision`.

A source detail adds only its public interface projection. The independent example below uses an ordinary LoRA choice to show that non-checkpoint choices remain scalar; it is not the Moody summary above:

```json
{
  "interface": {
    "schema": "comfyui-image-frontend.interface/v1",
    "inputs": [
      {
        "id": "prompt",
        "type": "string",
        "label": "Prompt",
        "description": "The positive image prompt.",
        "semantic_role": "positive_prompt",
        "required": true,
        "advanced": false,
        "group": "Basic",
        "order": 10,
        "default": "mountain lake"
      },
      {
        "id": "lora",
        "type": "choice",
        "label": "LoRA",
        "description": "Selects the primary model-only LoRA.",
        "semantic_role": "lora",
        "required": false,
        "advanced": true,
        "group": "Advanced",
        "order": 55,
        "default": "knp_v4_1",
        "choices": [
          {"value": "knp_v4_1", "label": "KNP v4.1", "default_strength": 1.0},
          {"value": "knp_v3_1", "label": "KNP v3.1", "default_strength": 0.5}
        ]
      }
    ],
    "outputs": [
      {
        "id": "first_pass",
        "role": "preview",
        "kind": "image",
        "cardinality": "many",
        "label": "First pass",
        "description": "Early prototype image."
      },
      {
        "id": "final",
        "role": "final",
        "kind": "image",
        "cardinality": "many",
        "label": "Final",
        "description": "Authoritative final image."
      }
    ],
    "unmapped_outputs_policy": "collect"
  }
}
```

Numeric fields additionally include `minimum`, `maximum`, and `step`; seeds include `default_mode` and use a decimal-string default when fixed (or `null` when random). A choice contains only its stable public values, labels, and optional finite `default_strength` hints. A `lora_stack` carries `minimum`, `maximum`, and `step` for a range that spans zero — a negative strength subtracts that LoRA from the model — and public `items` with `id`, `label`, and optional `description`, `trigger_word`, and `preferred_strength` (the strength the frontend starts that LoRA at when a visitor enables it). Private option mappings, `options_json`, filenames, bindings, and destination nodes are never projected. Published manifests declare output `type: "image"`, but this public interface intentionally exposes the normalized field `kind: "image"`. Output descriptions contain public `id`, `role`, `kind`, `cardinality`, `label`, and `description`. Bindings, instance UUIDs, class types, node IDs, dependencies, paths, and graphs are never copied into the public source projection.

Administrator refresh returns diagnostic records with `basename`, `accepted`, optional source/revision hints, `code`, safe `message`, and `checked_at`. Important codes include transport failures (`server_unreachable`, `listing_failed`), candidate fetch/validation failures, `dependency_missing`, `ready_with_warnings`, and `ready`. Accepted warning details distinguish manifest-recorded and observed workflow/API hashes and include metadata diagnostic codes when optional sections cannot be recognized or their node counts are inconsistent.

## Validate and create a generation

| Method | Route | Purpose |
|---|---|---|
| `POST` | `/api/generations/validate` | Validate parameters and compile a request without queuing |
| `POST` | `/api/generations` | Durably accept and queue a generation |

The independent request and validation examples below continue that ordinary LoRA source. A Moody checkpoint request has the same envelope but sends one scalar `checkpoint` value per fan-out request.

Canonical request:

```json
{
  "source_key": "<opaque-source-key>",
  "revision": {
    "publication_id": "<publication-id>",
    "workflow_sha256": "...",
    "api_sha256": "...",
    "manifest_sha256": "..."
  },
  "parameters": {
    "prompt": "mist over a mountain lake",
    "width": 1024,
    "height": 1024,
    "seed": "1125899906842624",
    "lora": "knp_v3_1",
    "enable_upscale": false
  },
  "prompt_assistant_run_id": null
}
```

New clients omit `comfyui_instance_id`. This deprecated compatibility field is an assertion only: it accepts the primary ID from `GET /api/comfyui-instances` and any conflicting value is rejected with `runtime_assignment_conflict` (409). It never selects a worker. An accepted image records no runtime; the dispatcher durably records the winning image worker in the same transaction that claims the job, before anything is sent to ComfyUI. A worker may claim a queued image only when it carries that exact accepted publication revision, so a source published on the primary alone always executes there. Prompt requests follow the same rule against `text_instance_id`. Missing prompt configuration returns `prompt_runtime_not_configured` (503). Unfinished discovery returns retryable `source_catalog_loading` (503); a validated cached publication can be accepted while its service is offline. Submission receipts are checked before these new-request rules, so accepted retries return their original result after configuration changes.

`revision` is optional for a fresh caller but recommended for a UI selection. If the selected source was republished, a mismatch returns HTTP 409 with `source_republished`; the backend never compiles against a silently changed graph.

`parameters` accepts only IDs in the accepted public interface. Unknown parameters and arbitrary graph/binding/path payloads fail. Optional non-seed values use manifest defaults. Optional choices treat omission or `null` as default selection, but reject empty strings, labels, private filenames, and values absent from the current publication. A `lora_stack` takes one ordered array of `{id, strength}` naming every published item exactly once, where the strength is a finite, step-aligned value inside the published range and may be negative; 0 is the only strength that leaves that LoRA out of the model. If a companion strength is omitted, the selected option's `default_strength` wins before the numeric input's ordinary default; an explicit non-null numeric value always wins. Random seeds may be omitted, `null`, empty, or the string `random`; fixed seeds should be canonical decimal strings so the full declared integer range survives JavaScript serialization. Seeds are returned as strings. A required image parameter is `{ "asset_id": "opaque-owner-scoped-id" }`; missing assets, unauthorized assets, paths, URLs, and ComfyUI locators fail validation.

A generation accepts one scalar value for each model selector. The first recognized selector per source is promoted to checkboxes immediately beneath **Generation source** and mirrored in the source-picker row; it is omitted from Advanced. Later model choices remain ordinary scalar Advanced controls, avoiding an implicit cross-product. Selecting several checkpoints queues one generation request per selected source/checkpoint pair. Same-source requests clone all other parameters, resolve a Random seed once, and reuse that concrete seed so only the checkpoint value changes. Timeline arrays and request arrays are not multi-checkpoint execution inputs.

Successful validation:

```json
{
  "valid": true,
  "effective_parameters": {
    "prompt": "mist over a mountain lake",
    "width": 1024,
    "height": 1024,
    "seed": "793486291720513",
    "lora": "knp_v3_1",
    "lora_strength": 0.5,
    "enable_upscale": false
  },
  "resolved_seeds": {"seed": "793486291720513"},
  "errors": {},
  "compiled_graph_sha256": "..."
}
```

Invalid compilation returns the standard error envelope with field errors rather than queuing. `POST /api/generations` returns HTTP 201 and a generation summary only after the generation/source snapshot, selected execution ID/current label, effective parameters, graph, instance-specific queue item, and initial event are committed. That execution ID pins input upload, prompt submission, WebSocket progress, queue/history polling, `/view` result retrieval, interruption/cancellation, and related errors. Changing the browser selector after HTTP 201 affects only later requests.

`collection_id` is an optional nullable field in the canonical generation request. A non-null value
must identify a collection owned by the current user and is frozen into the accepted row in the
same transaction as the request snapshot; omitted or null means unfiled at the gallery root.
Temporary migration aliases `profile_id`, `controls`, `preset_id`, `requested_outputs`, and
`expected_identity` remain in the envelope for the pre-publication browser. New clients must not use
them. They resolve only to current validated publications and do not restore legacy discovery.

## Collections and gallery scope

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/collections` | Flat owner collection list with direct counts and up to four direct image previews |
| `POST` | `/api/collections` | Create a named top-level or child collection |
| `PATCH` | `/api/collections/{id}` | Rename, move, toggle previews, and/or mark a collection as for review |
| `PUT` | `/api/collections/order` | Rewrite the order of one parent's direct children from a complete permutation |
| `DELETE` | `/api/collections/{id}` | Recursively delete a collection subtree and its generations; `202` while active deletion reconciles |
| `POST` | `/api/generations/{id}/move` | Move an owned generation to a collection or to unfiled root |
| `GET` | `/api/gallery/items?collection_id=&favorites_only=&unfavorited_only=&checkpoint_key=` | Whole-view inventory of one gallery view, for selecting everything including unloaded items |
| `GET` | `/api/gallery/checkpoints?collection_id=&favorites_only=&unfavorited_only=` | How many generations each checkpoint holds in one gallery view, newest activity first |
| `POST` | `/api/gallery/transfer` | Move or copy a mixed selection of generations and collection subtrees |
| `POST` | `/api/gallery/delete` | Delete a mixed selection using the existing cancellation and cleanup lifecycle |
| `POST` | `/api/gallery/favorite` | Add explicitly selected image and folder cards to Favorites |
| `POST` | `/api/gallery/download` | Download selected images and recursive folder contents as one ZIP |
| `POST` | `/api/gallery/push-to-comfyui` | Copy selected images and recursive folder contents into ComfyUI's input folder |
| `POST` | `/api/gallery/prompt-rerun/preview` | Count and excerpt the retained prompts of a selection for Prompt Re-run |
| `POST` | `/api/gallery/prompt-rerun` | Queue the selection's exact prompts again with new settings into a new folder |

Collections are returned as a flat list ordered by `position, created_at, id`; clients construct
the tree from `parent_id` and render each parent's children in the order received. Names are
trimmed and must contain 1–100 characters. Duplicate sibling names are allowed. Parents are
owner-scoped, nesting is limited to 25 collection levels, and moves reject
self-parenting, descendants, and any placement that would push the moved subtree below level 25.
That limit gates placement alone: listing, downloading, deleting, and filing loose images into a
folder work whatever depth that folder already reached. Cross-owner collection, parent, generation,
and move-target IDs return `not_found`/404 even for administrators.

A collection response includes `generation_count` for direct, non-pending-delete generations and
`previews` containing at most four newest direct image artifact thumbnails. Descendant contents do
not contribute to either field. Collection deletion removes descendants deepest-first, reuses the
normal generation deletion lifecycle (including owned artifact/upload cleanup), and writes one
content-free `collection_deleted` audit record per removed collection.

`position` is the owner's chosen order among the siblings sharing one `parent_id`, counted from
zero. A created collection, one that `PATCH` files under a different parent, and a moved or copied
folder from `/api/gallery/transfer` all append after their new siblings; renaming or toggling
previews never changes it.

`PUT /api/collections/order` takes `{"parent_id": <id|null>, "collection_ids": [...]}` and returns
the same flat list as `GET /api/collections`. The array must be a complete permutation of that
parent's direct children: 1–500 identifiers, each appearing once (otherwise 422). A set that is
incomplete, carries an unknown identifier, names a child of another parent, or names another
owner's folder returns 409 `collection_order_stale` and writes nothing, so a browser holding a
stale view reloads instead of dropping folders; another owner's identifier is deliberately
indistinguishable from a missing one. An unowned `parent_id` returns `not_found`/404. Reordering
never changes nesting.

`PATCH` distinguishes an omitted `parent_id` from explicit null: omission leaves the parent
unchanged, while `{"parent_id": null}` moves the collection to the top level. `GenerationMove`
uses the same explicit null as the unfiled root destination.

Gallery listing has three compatibility-preserving modes:

- omitted `collection_id`: the historical unscoped owner timeline;
- present but empty `collection_id=`: only unfiled root generations;
- non-empty `collection_id=<id>`: only direct generations in that owned collection.

The two scoped modes exclude `pending_delete` rows and preserve the existing newest-first
`(accepted_at, id)` cursor. The unscoped mode retains its prior pending-row behavior for existing
consumers.

### Bulk selection operations

All gallery endpoints require a ready authenticated user and `X-CSRF-Token`. The selection
contains `generation_ids` and `collection_ids` arrays, with at least one ID and at most 500
explicitly selected IDs in total. Repeated IDs are deduplicated. Every ID is checked for ownership
before any mutation or download; inaccessible IDs return 404, including for administrators.
For transfer, delete, and download, a selected folder
subsumes its descendants and separately selected generations inside it, so overlapping Favorites
selections affect each item once.

`GET /api/gallery/items` returns the inventory of one gallery view — `generations` (id,
`collection_id`, `checkpoint_id`, `status`, `image_count`, `is_favorite`) and `collection_ids` — so a client can
select an entire view, including items it has not paged in yet. `collection_id` follows the same
empty-versus-absent convention as the listing above. `favorites_only=true` restricts the inventory
to favorited generations and `unfavorited_only=true` to generations with no favorite; requesting
both returns 422 `invalid_scope`. Either filtered mode returns an empty `collection_ids`, because a
filtered gallery view shows generation cards only: a folder would carry contents that ignore the
filter. New arrivals are never added to a selection retroactively; the snapshot is what the client
selected.

`GET /api/gallery/checkpoints` answers the same membership question per checkpoint: it returns
`[{ "checkpoint_key": "cp1_…", "generation_count": 26 }, …]`, ordered by each checkpoint's newest
generation, under exactly the filters the query names — so a section's count never claims more than
the view it is drawn in, and a checkpoint with nothing left in the view is absent rather than zero.
`checkpoint_key` is the `checkpoint_id` recorded when a generation was accepted: `cp1_` plus the
`sha256` of the workflow's resolved private checkpoint binding, so one model stays one section
across every published workflow that offered it and whatever label that workflow gave it, while two
checkpoints offered by one workflow are two sections. A generation accepted before checkpoint
identity existed has none and groups under `unkeyed`, which is that absence rather than a model
guess. Both forms are valid `checkpoint_key` filters on gallery pages, view inventories,
prompt-group member pages, and selection scopes, where they restrict the view to that one
checkpoint; anything else returns 422 `invalid_scope`. A key is never a label: the name a section
shows comes from the cards, and renaming a published choice cannot split or merge a section.

Gallery pages (`GET /api/generations`), view inventories, and prompt-group member pages accept
repeated `excluded_checkpoint_ranks` query parameters, for example
`excluded_checkpoint_ranks=C&excluded_checkpoint_ranks=D&excluded_checkpoint_ranks=F`.
The same field is an array in prompt-group lookup bodies and selection scopes. Only A, B, C, D,
and F are accepted; omission or an empty list excludes nothing, and all five excludes every image.
Ranks use the saved checkpoint tiers of the account looking at the view, which is not necessarily
the account that owns the images: a [Demo Reel](#lora-demo-reels) read this way is filtered by the
viewer's own grades and their own favorites. Unassigned checkpoints and missing identities
are C. Rank and Favorites predicates intersect before pagination; all filtered views omit folders.
Prompt groups retain their original boundaries and comparisons while reporting matching counts
and returning matching members. Group selection's 500-card limit applies to matching members.

A selection may carry that view as an explicit `scope` (`collection_id`, `favorites_only`,
`unfavorited_only`, `checkpoint_key`, `excluded_checkpoint_ranks`). The server re-validates the snapshot before mutating anything and returns 409
`selection_changed` when an item has moved, is pending delete, no longer matches the scope's
favorite, checkpoint, or rank filter, or — for any filtered scope — when the request names a folder at all. A scope
requesting both filters is rejected as 422.

`POST /api/gallery/transfer` also takes `operation` (`"move"` or `"copy"`) and `collection_id`
(destination folder ID, or null for Home). The destination cannot be inside a selected subtree;
the 25-level collection limit also applies to copies. Success returns 200 with `operation`,
`generation_ids`, and `collection_ids`. Move returns the directly moved generation and root folder
IDs; copy returns all new generation IDs and new root folder IDs. Both preserve the request's
`collection_ids` order: root folders append to the destination's own order in that sequence, and a
folder already filed in the destination keeps the position it had.

Copy duplicates all retained artifacts into independent files, preserves controls, recall data,
folder structure, preview preferences, sibling order inside the copied subtree, and favorites, and
does not submit a new ComfyUI job.
Input uploads retain the existing reference-counted lifetime. Active or pending-delete generations
anywhere in the selection reject the copy with 409 `copy_generation_active`. Move permits active
generations. Transfers commit once; a failed copy rolls back new rows and removes newly copied files.

`POST /api/gallery/delete` returns 200 with an `items` array, each containing `kind`
(`"generation"` or `"collection"`), `id`, and `status` (`"deleted"`, `"pending"`, or `"failed"`).
Failed items include a safe `message`; clients retain those items for retry. Pending items have
entered the existing active-generation cancellation/deletion lifecycle. Deletion is permanent
and applies to whole generation cards (all their images), including all contents of selected folders.

`POST /api/gallery/favorite` bookmarks each explicitly selected image or folder card, including
children selected alongside a parent. It does not favorite unselected folder contents. Existing
favorites remain set. The operation commits once and returns the deduplicated `generation_ids`
and `collection_ids` with status 200.

`POST /api/gallery/download` returns `application/zip` with attachment filename
`gallery-selection.zip`. The archive contains all currently stored image outputs, including every
batch image and nested folder contents, with overlapping selections included once. Every entry is a
flat `image-<artifact-id><ext>` file at the archive root: the archive holds no directories, so
extracting it places the images directly in the chosen location regardless of the folders or
generations they came from. The artifact ID prevents filename collisions. Cards without
images contribute no files; a selection with no images returns 409 `download_empty`. Active
generations contribute only images already available. An image whose stored file is missing is
skipped; when nothing remains the response is 409 `download_empty`.

`POST /api/gallery/push-to-comfyui` resolves the selection exactly like the download — one copy per
image, folder contents included, overlapping selections counted once — and copies those images into
ComfyUI's own `input` folder instead of packing them for the browser. See
[Sending gallery images to ComfyUI](#sending-gallery-images-to-comfyui) for the destination rules,
the per-image response, and the failure codes.

### Prompt Re-run

Prompt Re-run generates the exact retained prompts (`final_prompt`) of selected generations again,
with new settings, into a new folder. It never runs Creative Direction or the prompt generator. The
server reads the prompts; the browser sends only the selection and the new settings.

`POST /api/gallery/prompt-rerun/preview` takes a selection (with the same ownership, scope, and
recursive folder rules as the other bulk operations) and returns `generation_count`,
`prompt_count` (generations with a non-blank prompt), `unique_prompt_count`, `duplicate_count`,
`skipped_count` (generations with no prompt), and `prompts`: up to 50 entries of
`generation_id`, a short `excerpt`, the original `width`/`height` when recorded, and `has_seed`.
Prompts are ordered oldest first and deduplicated by exact text.

`POST /api/gallery/prompt-rerun` is a generation submission. It requires
`X-CIF-Generation-Protocol: 3`, an `Idempotency-Key` UUID, and `X-CSRF-Token`, and is rejected
with 409 while server auto generation is enabled. The body extends the selection with:

| Field | Meaning |
|---|---|
| `folder_name` | 1–100 characters after trimming; the new folder's name |
| `parent_collection_id` | Owned folder to create it inside, or null for Home |
| `source_key`, `revision` | Target image source; a stale revision returns 409 `source_republished` |
| `parameters` | Shared settings; any prompt or seed value here is ignored |
| `model_variants` | 1–64 distinct parameter overlays, one per checkpoint (default `[{}]`); overlays cannot set the prompt |
| `quantity` | Generations per prompt and variant, 1–16 |
| `keep_original_resolution` | Use each original's width/height when the target accepts it |
| `seed_mode` | `"random"` (default) or `"original"` (requires `quantity` 1) |
| `skip_duplicates` | Queue each distinct prompt once (default true) |

The plan is prompts × variants × quantity, ordered prompt, then variant, then repeat, and may not
exceed 1024 items (422 `prompt_rerun_too_large` with `details.planned` and `details.limit`). A
selection without prompts returns 422 `prompt_rerun_empty`. A kept resolution that is missing or
outside the target's minimum, maximum, or step falls back to the shared value and is counted in
`resolution_fallback_count`.

Success returns 201 with `collection` (the new folder), `items` (one per planned item, each with
`generation` or `error`, as in `/api/generations/batch`), `prompt_count`, `planned_count`, and
`resolution_fallback_count`. The folder, accepted generations, and receipt commit together. When
every item fails, nothing commits and the first error is returned. Replaying the same key returns
the original result, and `GET /api/generation-submissions/{key}` recovers it. A replay whose folder
was deleted returns 410.

The archive is assembled on disk under `CIF_TEMP_DIR` (default `$CIF_DATA_DIR/tmp`), not the
container `/tmp`, and the temporary file is removed after the response, if archive creation fails,
or on the next startup when a disconnected client abandoned it. Images are stored uncompressed, so
the archive needs approximately the sum of the selected image sizes. A selection larger than
`CIF_DOWNLOAD_MAX_BYTES`, or one that would not leave `CIF_DOWNLOAD_FREE_SPACE_MARGIN_BYTES` free in
the staging filesystem, returns 507 `download_too_large` before any file is written, with
`details.required_bytes`. Running out of space while writing returns 507 `download_failed`. The
database session is released before assembly begins, so a large archive does not hold a connection.

## Generation summaries and detail

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/generations?limit=40&cursor=...&collection_id=` | Newest-first page of the viewer's own images, or of one collection's; the parameter also names a [Demo Reel's](#lora-demo-reels) collection, whose images the viewer reads but does not own. A Demo Reel's collection pages in the reel's fixed order — prompt slot first, then the reel's checkpoint order — with a cursor that resumes that order, never in acceptance order |
| `GET` | `/api/generations/{id}` | Complete detail of an image the viewer owns or may read in a Demo Reel |
| `GET` | `/api/generations/{id}/recall` | Exact current-publication recall payload |
| `POST` | `/api/generations/{id}/cancel` | Request running cancellation, or cancel and delete a queued item (`204`) |
| `POST` | `/api/generations/{id}/move` | Move to an owned collection; null unfiles to root |
| `DELETE` | `/api/generations/{id}` | Delete owned history/files; may return 202 while active deletion reconciles |

A summary contains lifecycle status, source display name, `checkpoint_label` (null when the
source exposes no selectable checkpoint), `comfyui_instance_id` and the snapshotted
`comfyui_instance_label` (both null while an image waits for an image worker, and set
durably when the dispatcher claims it), acceptance/stage state, one optional
active `progress` snapshot, total artifact count, image count, final-image count, one optional
`display_artifact`, expected dimensions, safe error text, recall/favorite/cancel state, native
`prompt_id`, `source_key`, and `publication_id`. The active snapshot may include a cached completion
estimate under `progress.eta`. The display artifact is a gallery convenience selected from the
workflow-authored final when available. `collection_id` is null for unfiled generations and otherwise
identifies the generation's current collection.

Determinate progress is explicitly local to the current ComfyUI node:

```json
{
  "progress": {
    "kind": "node",
    "node_id": "54",
    "display_node_id": "54",
    "real_node_id": "54",
    "parent_node_id": null,
    "label": "Main sampling",
    "value": 12,
    "maximum": 24,
    "fraction": 0.5,
    "eta": {
      "remaining_seconds": 18.4,
      "completion_at": "2026-07-17T12:35:15.189Z",
      "lower_seconds": 14.2,
      "upper_seconds": 25.8,
      "confidence": "high",
      "basis": "batch",
      "sample_count": 5,
      "model_version": 3,
      "updated_at": "2026-07-17T12:34:56.789Z"
    },
    "updated_at": "2026-07-17T12:34:56.789Z"
  }
}
```

Nodes without a valid positive maximum use `kind: "indeterminate"` with null numeric fields.
`eta` is independently optional: a running generation can have node progress without enough safe
historical evidence for a completion estimate. `remaining_seconds` is the point estimate at
`eta.updated_at`; `lower_seconds` and `upper_seconds` are the estimated remaining-time interval at
that same instant and bound the point estimate. `completion_at` is the corresponding absolute
timestamp, `confidence` is `low`, `medium`, or `high`, and `basis` is a safe diagnostic label for
the historical fallback selected by the estimator. `basis` values are additive diagnostic text;
clients must not branch on exact strings.

Confidence reflects sample count and variability. `sample_count` reports retained evidence and
`model_version` identifies the timing model. Version 3 uses verified native execution durations:
`batch`, `historical_exact`, or `historical_nearby`. One verified batch sample is usable at low
confidence. Similar history requires at least three samples. Broad runtime/checkpoint and node
landmark fallbacks are not used.

Clients count down toward the absolute `completion_at`, keeping a stable server/client clock
mapping. Replay must not restart the countdown. After an overrun, remaining seconds clamp to zero;
clients show “Taking longer than expected” and invalidate dependent totals.

The server does not write or broadcast timer-only ticks. Node fractions remain local to the current
node and must never be promoted into a workflow-wide percentage or used by the client to extrapolate
completion time. `progress` is null for fair-queued and terminal generations; requeue clears the old
attempt's ETA, and every terminal outcome clears both progress and its nested ETA.

List pages are bounded summary projections. They do not fetch generation compiled/submitted graphs, raw history, full result diagnostics, or full workflow-profile JSON. Related artifact, image-count, favorite, exact-revision, dependency-health data is resolved in a low constant number of batched statements while preserving owner and cursor ordering.

Generation detail adds:

```json
{
  "comfyui_instance_id": "w-192-168-1-21-8189",
  "comfyui_instance_label": "ComfyUI 192.168.1.21:8189",
  "generation_source": {
    "source_key": "...",
    "instance_id": "home",
    "publication_id": "...",
    "workflow_sha256": "...",
    "api_sha256": "...",
    "manifest_sha256": "..."
  },
  "prompt_id": "native-comfyui-prompt-id",
  "requested_parameters": {"prompt": "...", "seed": "random"},
  "effective_parameters": {"prompt": "...", "seed": "793486291720513"},
  "input_definitions": [
    {"id": "prompt", "type": "string", "label": "Prompt", "semantic_role": "positive_prompt"},
    {"id": "width", "type": "integer", "label": "Width", "semantic_role": "width"}
  ],
  "resolved_seeds": {"seed": "793486291720513"},
  "declared_outputs": [
    {
      "id": "final",
      "label": "Final",
      "role": "final",
      "kind": "image",
      "cardinality": "many",
      "description": "Authoritative final image.",
      "artifacts": [
        {
          "batch_index": 0,
          "filename": "result-00001.png",
          "subfolder": "example",
          "type": "output",
          "artifact": {
            "id": "artifact-id",
            "output_id": "final",
            "role": "final",
            "kind": "image",
            "state": "final",
            "sequence": 4002,
            "batch_index": 0,
            "width": 1024,
            "height": 1024,
            "canonical": true,
            "best_available": true,
            "content_url": "/api/artifacts/artifact-id/content",
            "thumbnail_url": "/api/artifacts/artifact-id/thumbnail",
            "available_at": "2026-07-13T20:00:00Z"
          }
        }
      ]
    }
  ],
  "unmapped_outputs": {"156": {"images": [{"filename": "..."}]}},
  "raw_history": {"outputs": {}, "status": {}},
  "warnings": [],
  "errors": [],
  "comfyui_status": {},
  "artifacts": [],
  "events": []
}
```

`input_definitions` is the frozen, public-only presentation subset of the inputs used by that generation. It preserves labels and semantic roles for history UI while excluding private graph bindings. The complete response also carries compatibility `workflow`, `requested_controls`, and `effective_controls` fields so old stored rows remain readable, plus `final_prompt`, `error_code`, and `delete_pending`.

`declared_outputs` is an ordered list following the frozen manifest. Each item contains both `id` and the compatibility alias `output_id`, plus label, role, kind, `cardinality: "many"`, description, and authoritative ordered logical references. Each reference retains its native locator and nests a matching application-owned `artifact` summary when archival succeeded; `artifact` is `null` when no archive is available. Publisher `artifacts[].batch_index` determines logical batch order; the publisher's mirrored ordinary `images` field is retained in `raw_history` but is not counted again. Publisher node IDs and instance UUIDs are private declaration bindings, although their native history payload remains part of raw result metadata.

`unmapped_outputs` remains node-keyed and copies every nonpublisher node result without field or class filtering. `interface.native_outputs` never filters runtime history. Public `raw_history` removes only top-level submitted graph envelopes such as `prompt` and `extra_data`; it retains the actual node results, publisher metadata, raw status/messages/errors, and execution metadata. Top-level `artifacts` is the compact downloadable set: the latest semantic stage while active, the authored final batch after success, or one best eligible image after cancellation/failure/interruption. Pruned image references remain in declared/unmapped/raw metadata with no application artifact summary. If optional retrieval fails, its logical locator likewise remains and the response carries a warning.

Recall returns `available`, an unavailable reason when relevant, and—when exact—the `source_key`, full `revision`, and effective `parameters`. It also returns `comfyui_instance_id`, the historical `comfyui_instance_label`, `comfyui_instance_configured`, `comfyui_instance_available`, `comfyui_pool_available`, and an optional `comfyui_instance_warning`. The historical worker is reported for provenance and is never restored as a selection, so a removed or offline historical worker is not a warning; `comfyui_instance_warning` is set only when `comfyui_pool_available` is false, meaning no image worker can currently execute new work. Recall never changes the server assignments, substitutes a newer publication, or submits automatically.

## Artifact, upload, and result access

| Method | Route | Purpose |
|---|---|---|
| `POST` | `/api/uploads/images` | Decode/store owner-scoped source image |
| `POST` | `/api/uploads/reference-images` | Validate and preserve a static PNG/JPEG/WebP reference image |
| `POST` | `/api/uploads/reference-images/from-artifact/{artifact_id}` | Copy an authorized retained gallery image into an owner-scoped reference asset |
| `POST` | `/api/uploads/masks` | Decode/store owner-scoped mask |
| `GET` | `/api/uploads/{upload_id}/content` | Authorized source preview/original |
| `GET` | `/api/artifacts/{artifact_id}/content` | Authorized retained output, a Demo Reel image included |
| `GET` | `/api/artifacts/{artifact_id}/thumbnail` | Authorized WebP derivative, under the same rule |
| `POST` | `/api/artifacts/{artifact_id}/push-to-comfyui` | Copy an owned image into an image service's input folder |

Upload multipart field name is `file`. Uploads return opaque ID, kind, dimensions, SHA-256, MIME type, and `preview_url`. Published interface v1 currently has no public upload input type; these routes remain for historical records and unrelated application behavior.

### Sending gallery images to ComfyUI

`POST /api/gallery/push-to-comfyui` is the gallery's selection action. It takes the same
`GallerySelection` body as the bulk favourite, download, and transfer routes — explicit
`generation_ids` and `collection_ids`, folders resolved to their contents — and copies every image
it finds, one file at a time, into ComfyUI's `input` folder, which is where a workflow's
file-upload widget looks. `POST /api/artifacts/{artifact_id}/push-to-comfyui` is the same copy for
a single image, used by the full-screen viewer. Both are CSRF-guarded; the per-image body may be
`{}`, `{"instance_id": "...", "filename": "..."}`.

The receiving service is chosen by the server, never by the browser: an explicitly named instance
must be configured and must execute images (`409 comfyui_input_instance_required` for the assigned
prompt/dataset service, `404` when it is not configured), otherwise the image's own generating
service is used when it is an image worker, and otherwise the default image service. Two image
services therefore mean two input folders, which is why a batch reports the labels it wrote to.

A selection answers `{requested, sent, instance_labels, warning, failures}`. A batch that starts
finishes: one unreachable service costs that image and not the rest, and each miss arrives in
`failures` with its own `code` and `message`. `CIF_COMFYUI_PUSH_MAX_FILES` refuses a selection that
is too large with `422 comfyui_push_too_many` before a single copy starts, and a selection whose
items hold no image at all is refused with `409 comfyui_push_no_images`.

The single-image answer is `{artifact_id, instance_id, instance_label, name, subfolder, mime_type,
byte_size, readable_as_input, warning}`. `name` is what ComfyUI actually wrote: a name clash is
resolved by the runtime with a counter suffix rather than by replacing a file, and that returned
name is the one an input node offers. `readable_as_input` then re-reads the file exactly the way an
image input does — `GET /view` with `type=input` — because the copy is only useful once the service
will serve it back; a service that gives no clear answer yields `null`, and only a positive miss
(`false`) adds a `warning`. The response carries no ComfyUI URL.

Refusals stay distinguishable: `404` for another owner's or absent image, `413
comfyui_push_too_large` above `CIF_COMFYUI_PUSH_MAX_BYTES` (checked against the stored size before
the file is read, and again against its bytes), `502 comfyui_upload_failed` when the service answers
4xx or returns a reference the application cannot trust, and `503 comfyui_unavailable` for a 5xx or
an unreachable service.

A pushed file belongs to ComfyUI from then on: it lives in that service's `input` folder, is never
included in the companion `output`/`temp` cleanup, and is not removed when the gallery card is
deleted. Each accepted copy writes one `comfyui_input_pushed` audit row.

ComfyUI file references are never accepted from callers. The worker extracts only bounded `filename` / `subfolder` / `type` tuples from history, with type restricted to `input`, `output`, or `temp`, retrieves them through `/view`, and archives selected bytes before exposing application URLs. Once terminal result processing is durable, successfully transferred `output`/`temp` sources are removed through the installed companion route; `input` files are never included. This backend-to-ComfyUI route is not part of the browser API.

## Prompt Assistant

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/prompt-assistant/status` | Availability without exposing server/model inventory |
| `POST` | `/api/prompt-assistant/compose` | Explicit `refine` or `create` operation |
| `POST` | `/api/prompt-assistant/checks` | Start verifying Creative Direction against expectations with vision |
| `GET` | `/api/prompt-assistant/checks/latest` | The account's most recent expectation check, or `null` |
| `GET` | `/api/prompt-assistant/checks/{id}` | One owner-scoped expectation check with its attempts |
| `POST` | `/api/prompt-assistant/checks/{id}/stop` | Stop an expectation check (idempotent) |

Composition accepts `mode`, `prompt`, `creative_direction`, and an optional boolean `think` that defaults to `true` for compatibility. It selects the **reasoning effort**, not whether the model reasons: `true` asks for the extra-high effort and `false` for the model's default effort, and the value sent to the router is the one that model publishes for it (`metadata.reasoning.efforts`; see [the contract map](llm-router-contract.md)). The API stays boolean on purpose — the two states a person can choose are two efforts, and the application's own no-reasoning recovery is not a caller choice. It returns `composition_id`, final prompt, a plain `notice` when the prompt did not arrive the way it was asked for (today: the requested reasoning effort could not finish — it either ran out of room or the model returned nothing — so the prompt was recovered without reasoning; the sentence names which of the two happened, and it is shown in the panel beside the Creative Direction field, `null` normally), the model the router reported (information only), template version, the LLM Router `service` the request was sent to (`nighttime`, `daytime`), `fallback` (true when no NSFW model was available, when a later `named` service served it, or when the model this account chose could not answer), `pinned_service` (the service this account chose, when it chose one), and `selection_reason` (why that service answered, from the same list the status route reports). Pass the owner-scoped ID as `prompt_assistant_run_id` when accepting a generation; the backend then replaces the source's positive-prompt parameter with that run's stored successful output before compilation, regardless of a stale caller-supplied prompt value. Prompt Assistant is never invoked implicitly by generation or recall. Refine requests redraw a normalized unchanged candidate with a new seed, stronger sampling (temperature `0.1 → 0.7 → 1.0`), and an appended correction stating that the previous answer repeated the prompt, up to three candidates before failing. Automatic chained refinement (Auto-generate refining its own previous output) uses `0.7 → 1.0 → 1.0` and also rejects the chain's recent prompts as `repeated_prompt`. Create requests reject any candidate whose normalized text is contained in the normalized Creative Direction (a verbatim echo, truncation, or fragment) and likewise redraw up to three bounded seeds before failing; a candidate must also stay distinct from the current prompt and prior successful outputs for the same direction. The application does not moderate or restrict prompt content.

The status route reads the background health monitor's cached row and never contacts the router. A missing or stale check reports unavailable; an old success is not trusted indefinitely. Compose remains authoritative. The health monitor follows the LLM Router's capabilities document and change events ([contract](llm-router-contract.md)) and rewrites the row as soon as the document changes, so the response also carries `router`, or `null` before the first check:

```json
{
  "selection": "capability",
  "nsfw_preference": "prefer",
  "state": "ready",
  "service": "daytime",
  "nsfw": false,
  "fallback": true,
  "reason": "no_nsfw_model_available",
  "configuration_id": "flash-next-solo-128k",
  "pinned_service": null,
  "vision_service": "daytime",
  "vision_nsfw": false,
  "vision_fallback": true,
  "notice": "No published model is attested for NSFW, so Prompt Assistant is using Daytime."
}
```

`state` is `ready`, `waiting` (the router is draining for a configuration switch or in maintenance; requests wait instead of switching), or `unavailable` (with `available: false` and a `message`). `service` and `vision_service` are the service IDs the next composition and the next vision check would use; canonical model IDs are never exposed. `fallback` is true while the assistant runs on a non-NSFW model under `CIF_OLLAMA_NSFW=prefer` (or a later service under `CIF_OLLAMA_SELECTION=named`), and `notice` is the explanation the Creative Direction panel shows. `reason` is one of `most_capable_nsfw`, `no_nsfw_model_available`, `no_nsfw_model_with_vision`, `nsfw_model_failed`, `most_capable_non_nsfw`, `most_capable`, `preferred`, `named_fallback`, `router_draining`, `router_maintenance`, `router_unreachable`, `no_available_model`, `no_vision_model`, `no_nsfw_model`, `no_non_nsfw_model`, or `named_models_unavailable`.

Alongside `router` the status response carries the LLM Router's current catalog and this account's place in it, both answered from the same cached row: `models` lists the services the router is publishing, best capable first, each as `{service, label, available, aliases, nsfw, vision, thinking, tools, context_window, capability_score, slots, offline_reason}` — service IDs and the router's own words, never a canonical model ID, with an opt-in service such as `trial` and any model the catalog gives no service ID left out, and a service the router stopped still listed with `available: false` so an account's chosen model can be explained — and `pinned_model` is the service this account chose, or `null` when it lets the application choose. `router.pinned_service` repeats that choice and `router.pin_honored` says whether it can answer now; when it cannot, `router.service` is the model this application would have chosen anyway, `reason` is `pinned_service_absent`, `pinned_service_offline`, `pinned_service_cannot_serve`, or `pinned_service_failed`, and `notice` names the model that answered and why. `router.automatic_service` is that last model on its own — what this application would choose for this account with no choice of its own — and unlike `router.service` it does not move while a chosen service is being served; the panel names it beside "Automatic". The choice is an ordinary saved preference (`settings.assistant_model`: a service ID, or `null`, `""`, `"auto"` for the application's own choice); an account may name a service the router is not publishing, and it is kept, answering again when the router publishes it. The Creative Direction block offers this list as its model choice, above the Creative Direction input it shapes and in the focused prompt editor too, refreshed from the router's published catalogs without a reload. Choosing from it saves the preference on the spot, in either place, so the periodic refresh of this status response — which rewrites every model list from the saved state — never moves the choice back to Automatic.

The model is chosen for every request from the current document; router error codes are handled as the contract requires: `SERVICE_OFFLINE`, `BACKEND_UNAVAILABLE`, and `MODEL_NOT_FOUND` choose again at once without the failed service and consume no retry; `BACKEND_DRAINING` and `MAINTENANCE_MODE` wait with 2 → 30 second backoff for at least `CIF_OLLAMA_ROUTER_WAIT_SECONDS` (ten minutes), then choose again; other errors follow the policy below. Transient generate statuses (other `5xx`, `408`, `425`, `429`), connection failures, malformed JSON, and answers the router marks incomplete receive bounded retries; a read timeout is not resubmitted, because that would lose the request's place in the router's queue. Because Ollama's `num_predict` allowance covers both thinking and final output, a schema-incomplete response with `done_reason: "length"` receives bounded `2048 → 4096 → 8192` budget escalation. Each escalation preserves the requested thinking value, schema, instruction, temperature, and candidate seed; only `num_predict` changes. When thinking is enabled and all three escalations end in `length`, the candidate makes one extra attempt with `think: false` at the base `2048` allowance, reusing the candidate's seed and temperature; the fallback prompt still passes the same distinctness validation, and a failed fallback advances to the next candidate. A complete structured prompt in `response` or the compatibility `thinking` field is accepted even when the done reason is `length`, unless the router marks the answer incomplete (`x_router.status: "incomplete"`), which always escalates.

Terminal generate errors distinguish no usable model or a router still switching after the wait (`ollama_unavailable`, HTTP 503, with `details.router`), a non-NSFW model that declined or answered outside the schema (`ollama_model_declined`, HTTP 422, for example *"No NSFW model is available; Daytime declined this request."*; it is never retried), a request that does not fit the serving model's context window (`ollama_context_exceeded`, HTTP 422), an answer the router ended incomplete (`ollama_generate_incomplete`, HTTP 502), rejection (`ollama_generate_rejected`, with the router's `router_code`), exhausted transient status (`ollama_generate_unavailable`), timeout (`ollama_generate_timeout`), transport failure (`ollama_generate_transport_error`), malformed JSON (`ollama_generate_invalid_json`), output-budget exhaustion (`ollama_output_budget_exhausted`, HTTP 503, whose message names the reasoning effort, the largest allowance tried and the wall-clock time spent, and says what to do — untick Thinking mode and shorten the Creative Direction when the answer ran out of room, shorten the Creative Direction or try again when the model returned nothing; `details.failure_kinds` records which cause ended each rung), three exhausted normalized-unchanged Refine candidates (`prompt_refinement_unchanged`, HTTP 422), and three Create candidates that never expanded the Creative Direction (`prompt_creation_unchanged`, HTTP 422). Safe `details` include the service that served the request (`router`: service ID, `nsfw`, `fallback`, `reason`, configuration ID, and and the `thinking_effort` actually sent, which reads `"default"` for an unchecked Thinking mode and never the `false` that used to mean reasoning was switched off), the router's `router_code` and `router_record_id` when it gives them, model, HTTP status, `response`/`thinking` presence and lengths, done reason, validation stage, each distinctness candidate's `temperature`, `rejection_reason`, and `candidate_sha256` (a digest of the normalized candidate, which distinguishes an echoed input without retaining text), output-budget attempt count, allowances used, the selected allowance when successful, the `failure_kinds` each rung ended with (`length`, `empty_answer`, `wall_clock`, or the failure kind of a request that never answered), and the no-thinking fallback flag with per-candidate budget history when every candidate is exhausted; failed-run prompt, Creative Direction, and raw reasoning text are not retained.

### Creative Direction expectations

An expectation check verifies Creative Direction with the vision model before its prompt counts as
refined. `POST /api/prompt-assistant/checks` is a generation submission: it requires CSRF,
`X-CIF-Generation-Protocol: 3`, and an account-scoped UUID `Idempotency-Key`, and it writes a
receipt (`endpoint: "expectation"` in `GET /api/generation-submissions/{key}`). The body is:

```json
{
  "purpose": "apply",
  "assistant": {"mode": "refine", "prompt": "…", "creative_direction": "…", "think": true},
  "expectations": ["The keeper wears a red raincoat", "A lit lighthouse beam is visible"],
  "threshold": 80,
  "max_attempts": 5,
  "items": [{"source_key": "…", "revision": {…}, "parameters": {…}, "collection_id": null}]
}
```

`expectations` holds 1–12 nonblank entries of at most 300 characters (leading list bullets are
stripped). `threshold` is 1–100 and `max_attempts` 1–10. `items` are the image requests exactly as
Generate would submit them, sharing one source, revision, and folder; `apply` sends exactly one and
no item may carry `prompt_assistant_run_id`. The first item is the probe template for every
attempt. With `generate`, a pass queues the remaining items with the qualified prompt; the passing
probe counts as the first item.

Each attempt composes a prompt (attempt 1 uses the Creative Direction plus every expectation;
later attempts refine the previous prompt with the reviewer's per-expectation feedback, rejecting
earlier prompts), queues one probe image, and sends that image — re-encoded as a JPEG of at most
1024 px inside a `data:` URL in `messages[].images` — with the numbered expectations to the
configured model. The reviewer never sees the prompt. It returns a schema-constrained score from 0
to 100 and one observation per expectation; an attempt passes only when every expectation reaches
`threshold`, and its headline score is the lowest expectation score. A Refine check with a blank
direction verifies the current prompt as written on attempt 1.

The 202 response and the read routes return the check: `id`, `status` (`composing`, `generating`,
`evaluating`, then terminal `passed`, `not_met`, `failed`, or `stopped`), `purpose`, `mode`,
`expectations`, `threshold`, `max_attempts`, `starting_prompt`, `collection_id`, `planned_count`,
`attempts` (each with `number`, `status`, `prompt`, `composition_id`, `generation` with thumbnail and
content URLs, `score`, `passed`, `results`, `summary`, and `error`), `best_attempt`,
`final_prompt`, `final_composition_id`, `queued` (`generation_ids` and per-item `errors`), `error`,
and timestamps. The `expectation_check.updated` event announces every transition.

The check runs on the server, survives restarts, and continues with the browser closed. One check
may be active per account. Starting fails with `auto_generation_enabled` (409) while automation is
on, `expectation_check_active` (409) while another check runs, `vision_unavailable` (503) when the
model does not advertise image input, and `prompt_required` for a Refine check without a prompt;
enabling automation during a check also returns `expectation_check_active`. Transient Ollama or
image-pool outages retry with backoff; a failed or interrupted probe ends the check as `failed`
(`expectation_check_image_failed`), a cancelled or deleted probe ends it as `stopped`, a model that
rejects the image ends it as `failed` with `vision_unavailable`, and an unusable score sheet after
bounded redraws ends it with `vision_check_invalid_response`. A revision that can no longer change
the prompt ends as `not_met` with the best attempt reported. Stopping keeps already accepted images.

`GET /api/prompt-assistant/status` adds `vision_available`, read from the health monitor's cached
router state: true when an available model has `image` in `input_modalities`. The reviewer is
chosen per check like composition, with the vision requirement (`router.vision_service`): an
account's chosen model inspects images when it advertises image input, and the best vision-capable
model otherwise, which `router.notice` explains.
Preferences store the panel's expectations under `settings.creative_direction_expectations`
(`enabled`, raw `text`, `threshold`, `max_attempts`), and recall returns
`prompt_assistant.expectations` for images accepted by a check or submitted with expectations.

## Speech to text

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/speech-to-text/status` | Authenticated voice-input configuration status |
| `POST` | `/api/speech-to-text/transcriptions` | CSRF-protected browser audio transcription |

The transcription request is multipart with one `file` field whose media type is `audio/*` or `video/webm`. The application rejects empty audio and recordings over `CIF_SPEECH_TO_TEXT_MAX_BYTES`, then forwards the bytes to the configured OpenAI-compatible endpoint. A successful response is `{ "text": "..." }`. Audio is held only for the request and is not persisted; the upstream URL, API key, and raw upstream response remain server-side.

## Favorites and preferences

| Method | Route | Purpose |
|---|---|---|
| `PUT` | `/api/generations/{id}/favorite` | Idempotently bookmark an owned generation |
| `DELETE` | `/api/generations/{id}/favorite` | Remove bookmark without deleting history |
| `PUT` | `/api/collections/{id}/favorite` | Idempotently bookmark an owned collection; returns updated `Collection` |
| `DELETE` | `/api/collections/{id}/favorite` | Remove collection bookmark; returns `204` |
| `GET` | `/api/preferences` | Read owner gallery scale/layout and checkpoint tiers; legacy source rating/color fields remain for stored-data compatibility |
| `PUT` | `/api/preferences` | Persist a scale from 0 through 100, a by-prompt, by-checkpoint, or by-sequence layout, and/or account-wide checkpoint ranks; legacy source rating/color updates remain accepted |

`gallery_scale` and `settings.gallery_layout` are the account's copy of the Home gallery view, which
seeds a browser that has never chosen a Home view; while a browser holds no Home view of its own it
echoes those values back rather than restating them. Collection views are browser-local: each
collection's size and layout live in the browser's own storage under its collection id, so a second
browser on the same account keeps its own views and a collection that browser has never chosen for
opens on the default view.

Favorites are private, binary bookmarks. List endpoints expose them as an `is_favorite` boolean:
every `GenerationSummary` (gallery pages and single-generation reads) and every `Collection`
response carry the flag, and the client filters the current view with it rather than fetching a
separate feed. All collection responses include `is_favorite` (default false).

Repeated PUTs are idempotent; removing and re-adding creates a new bookmark. Pending-delete
generations are omitted from collection-scoped gallery pages.
Both collection favorite writes require a ready authenticated user and CSRF token, and return 404
for missing or cross-owner IDs, including for administrators. Removing a bookmark preserves all
content; bookmarking a folder does not bookmark its children or generations. Deleting the target or
its owner cascades the bookmark.

`checkpoint_tiers` maps `A`, `B`, `C`, `D`, and `F` to ordered arrays of opaque
`checkpoint_id` strings (`cp1_` plus 64 hexadecimal characters). Missing checkpoints
have rank C. Each identity may occur only once across all five arrays. Writes require
`expected_revision`; stale or missing revisions return 409. The rank is private to the
signed-in account and shared across workflows. Concurrent rank-board changes use the
existing settings conflict flow rather than merging individual tier arrays.

Model selector choices and generation summaries expose `checkpoint_id`. The server derives
it from normalized private model bindings, independent of public labels, choice aliases,
workflow publication versions, and worker assignment. Unresolvable bindings use a source-local
fallback instead of joining models by name; images with no identifiable model return null.
The client resolves the current rank by identity on every appearance, including older images.
Picker changes commit on Apply; Cancel discards them. Fullscreen arrows move one grade and
save immediately, showing saving/saved feedback or rolling back with a Retry action on failure.

## Checkpoint tags

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/checkpoint-tags` | Read the household tag vocabulary and the checkpoint identities each tag covers |
| `POST` | `/api/checkpoint-tags` | Create a tag; the body carries the trimmed name and the current revision |
| `PATCH` | `/api/checkpoint-tags/{tag_id}` | Rename a tag |
| `DELETE` | `/api/checkpoint-tags/{tag_id}` | Delete a tag together with its memberships |
| `PUT` | `/api/checkpoint-tags/memberships/{identity}` | Replace one checkpoint identity's tag set; an empty list untags it |

A response is `{ "revision": N, "tags": [{ "id": "...", "name": "...", "identities": ["cp1_..."] }] }`
ordered alphabetically. Tags are household-shared curation over the same opaque `checkpoint_id`
the generation history records, so a tag follows a model into every workflow that offers it; a
choice that recorded no identity carries none. Names are trimmed and unique per household after
case folding, 1–24 characters. The vocabulary is exactly the tags in use: untagging a checkpoint's
last member deletes the tag, while a tag created empty keeps its place until it is filled or
deleted. Every write carries `revision` and returns 409 `checkpoint_tag_conflict` when it is
stale, so two browsers cannot lose each other's edits; the client rolls its optimistic edit back
and re-reads on a conflict. Tag writes require a ready authenticated user and CSRF token, and are
not part of the picker draft: they save when the owner makes them, and cancelling the picker
leaves them untouched.

## Authentication and account routes

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/auth/session` | Anonymous/authenticated state and CSRF token |
| `POST` | `/api/auth/login` | Local login; signed login-CSRF required |
| `POST` | `/api/auth/logout` | Revoke current session |
| `POST` | `/api/auth/password` | Forced or voluntary password change |
| `GET` | `/api/admin/users` | Administrator: account records only |
| `POST` | `/api/admin/users` | Administrator: create ordinary account |
| `POST` | `/api/admin/users/{id}/reset-password` | Administrator: temporary password and revocation |
| `DELETE` | `/api/admin/users/{id}` | Administrator: cancel/reconcile and delete user data |

Administrator routes never return another user's prompts, parameters, uploads, results, or history.

## Generation activity

`GET /api/generation-activity` returns the signed-in owner's latest combined run and
activity across all of their execution runtimes, independent of gallery pagination.
`run` is null before the first run. Otherwise it includes `id`, `total_count`,
`resolved_count`, `remaining_count`, `succeeded_count`, `failed_count`,
`cancelled_count`, and `completed_at` (null while work remains). Failed submissions,
failed/interrupted jobs, and cancellations resolve planned work without counting as
successful generation. Deleting a card preserves its outcome and original denominator.

`worker_pool` repeats the aggregate image-pool occupancy from
`GET /api/comfyui-instances` (`worker_count`, `available_count`, `idle_count`,
`busy_count`, `free_slot_count`, `unassigned_queued_count`) so the browser can keep
the idle-worker readout current on the same event-driven refresh that ages the
countdowns. It is global, not owner-scoped, and contains no connection details.

The top-level `remaining_count` includes queued, dispatching, running and
cancel-requested generations. `collection_remaining_counts` maps every owned folder
ID to its remaining jobs including descendants. `collection_generation_counts`
contains direct non-pending-delete item counts; absent entries mean zero. Stopping
jobs continue to count as remaining until cancellation reconciles.

`POST /api/generations/batch` accepts `{ "items": [GenerationCreate, ...] }` with
1–1024 items and requires the same authentication and CSRF protection as individual
submission. That ceiling — `MAX_BATCH_GENERATION_ITEMS` in `backend/app/schemas.py`, mirrored in
`frontend/src/lib.mjs` — is one shared bound per submission: the batch endpoint,
`POST /api/generation-preparations` items, an automatic cycle's variants × quantity, and a Prompt
Re-run plan all use it. ComfyUI imposes no such bound; each accepted generation is submitted on
its own `POST /prompt`. It returns `201` with ordered `items`, each containing either a
`generation` summary or an `error` (`code`, `message`, `fields`, `details`, `status`).
Each item is validated independently. The full planned total, accepted jobs and
submission failures commit together before queued events are published. An unexpected
transaction failure rolls back the entire batch. Both submission endpoints require
`X-CIF-Generation-Protocol: 3` and a UUID `Idempotency-Key`. Older clients receive
`409 client_reload_required`; a missing or malformed key receives
`400 idempotency_key_required`. Authentication and CSRF remain required.

The key is unique within an account across both endpoints. Canonical validated
payloads and endpoint identity determine the receipt digest. Repeating a key with
the same payload returns the original accepted IDs and item failures without choosing
new seeds or consuming another prompt composition. A different payload or endpoint
returns `409 idempotency_conflict`. Receipts commit with all accepted generation rows,
run membership, batch failures, and durable events. Deleting generation results
retains the receipt; replay returns `410 submission_result_unavailable`. Account
deletion cascades its receipts.

`GET /api/generation-submissions/{key}` requires authentication and returns
`{ "key": "UUID", "endpoint": "single" | "batch", "result": ... }`. An unknown
account-scoped receipt returns `404 submission_not_found` and creates no work. Deleted
results return `410 submission_result_unavailable`. Summaries reflect current job
status; identity, seeds, and recorded item failures remain unchanged.

The browser persists the frozen payload and key in account-scoped session storage,
checks for a receipt after reload, and retries a submission at most five times within
60 seconds. Expired budgets retain the key with a visible unknown-status action.
Other mutations retain their existing retry behavior.
The single-generation endpoint preserves its existing contract and joins the same run.

New requests append to the current run while any member remains active; the first
request after completion starts a new run. Adding accepted work extends the total completion estimate. A run survives browser and server restarts. Migration adopts already
active generations into one run per owner without including historical completions.

## Server-Sent Events

`GET /api/events` is an authenticated `text/event-stream`. Reconnection passes `Last-Event-ID` or `?last_event_id=N`. The route replays durable owner events and then subscribes to owner-only live fan-out.

Authentication and replay are materialized in a short-lived database session before streaming begins. The long-lived iterator retains no ORM objects or checked-out database connection; keep-alive session validation uses fresh short-lived sessions.

```text
id: 123
event: generation.running
data: {"id":123,"type":"generation.running","generation_id":"...","created_at":"...","payload":{...}}
```

Events cover queue, dispatch, running/progress, artifact availability, persistence failure,
cancellation/reconciliation, terminal completion/error, requeue, and deletion. Coalesced
`generation.progress` events include the safe current snapshot under `payload.progress` and update
the affected card directly. Node transitions/final counters are durable replay events; intermediate
ticks may be live-only because the same latest snapshot is durable on the generation. Other
lifecycle and artifact events continue to trigger a single-generation fetch. When present, the
nested ETA travels with that same coalesced snapshot; a local countdown does not create additional
SSE traffic.


## Admission and overload

Ordinary API metadata work admits eight active requests, with at most four media
requests and 64 queued requests. Admission precedes authentication and waits at most
five seconds. Queue overflow or expiration returns `503 service_busy` with
`Retry-After: 1`. Cancelled/disconnected waiters release capacity. Long-lived file
and SSE responses release admission and all metadata database sessions before
streaming. Large request bodies retain ASGI transport backpressure while waiting.

`GET /api/health` bypasses admission and uses one coalesced, read-only database probe
with a one-second response deadline. Database or worker readiness failure returns
503. The `load` object exposes aggregate request activity, rejection and wait counts,
connection checkout pressure and duration, and event-loop lag, with no credentials,
request bodies, or SQL parameters. The `worker` object additionally reports each
process-lifetime monitor — `health_monitor`, the external service probes whose cached rows the
Prompt Assistant reads, `router_subscriber`, the LLM Router event subscription, and
`orphan_reconciliation`, the sweep that settles in-flight generations no monitor owns — as
`{started, running, last_activity_at, consecutive_failures, last_failure_at, last_exception_class, restart_count}`.
A monitor that ended leaves those rows frozen without making anything else in this answer look
wrong, so `running: false` or an old `last_activity_at` is the signal to look for.
`orphan_reconciliations`, `last_orphan_at` and `last_orphan_reason` count the rows this process has
settled because it no longer owned their work, and why it noticed the last one; the count only
ever goes up, so a value that climbs across a day says the runtime is losing work rather than
that the appliance is broken. Browser safe reads and thumbnails make at most
four attempts, honoring `Retry-After` and their original overall deadline.


## Generation time projection

`GET /api/generation-activity` retains `run`, `remaining_count` and collection counts for compatibility.
It adds `current_eta` and `queue_eta` (nullable `GenerationEta` objects), `current_generation_id`,
`current_state`, `running_count`, `queued_count`, and `snapshot_at`. Counts and IDs are scoped to the
signed-in account. Estimates cover all accepted image work across pages/collections, including
preparing images, but exclude hypothetical future automatic cycles. Prompt-only work is not image
activity; an unmeasured shared preparation blocks the total without multiplying its duration.

A numeric total requires known durations and scheduling for every blocking stage. Offline services,
unknown external jobs, stale queue observations, cancellation or overdue work yield a null total.
Serial native queues use their actual order and the application's owner fairness; independent
recorded runtime pins are projected in parallel. For multiple executing images `current_eta` means
the next expected finish, labeled Next. No private blocking-job details are exposed.

The compact toolbar uses `Current ~1:24 | All ~8:12`; the browser title uses
`1:24 now · 8:12 all · ImageGen`. Unknown estimates use Estimating…, queued-only work uses Waiting,
and no accepted work hides the badge/title timing immediately. `generation_duration_seconds` uses
verified execution time for new measured successes, retaining the legacy interval for older rows.

## Shared LoRA groups

Signed-in, password-ready users can read `/api/workflows/{source_key}/lora-groups/{control_id}` or `/api/lora-library/{library_key}/groups`. Responses include `library_key`, integer `revision`, ordered `groups` (`id`, `name`, `system`), and an `assignments` map from shared LoRA identity to group ID. Uncategorized is always present with ID `uncategorized` and `system: true`.

Administrator mutations require CSRF and the last observed `revision` in the JSON body:

- `POST /api/admin/lora-library/{library_key}/groups`: `{revision, name}` creates a group.
- `PATCH /api/admin/lora-library/{library_key}/groups/{group_id}`: `{revision, name}` renames it.
- `DELETE /api/admin/lora-library/{library_key}/groups/{group_id}`: `{revision}` deletes the custom group and returns its members to Uncategorized.
- `PUT /api/admin/lora-library/{library_key}/group-order`: `{revision, group_ids}` saves the display order. Include every group ID exactly once, including `uncategorized`; incomplete, duplicate, unknown, or cross-family IDs return 422. Uncategorized can move but remains the permanent fallback.
- `PUT /api/admin/lora-library/{library_key}/group-memberships/{lora_identity}`: `{revision, group_id}` assigns the LoRA, including moving it back to `uncategorized`.

Each mutation returns the updated grouping snapshot. Stale revisions return HTTP 409 with `lora_group_conflict`; callers reload and require explicit review/retry. Names are 1–80 trimmed characters, case-insensitively unique within the library; Uncategorized is reserved. An unknown LoRA, library, or custom group returns 404. Before any explicit reorder, custom groups are alphabetical followed by Uncategorized. Saved order survives renaming/deletion; new groups are inserted before Uncategorized. Group changes do not republish workflows or alter generation payloads. Weight-file installation/edit/deletion continue through the existing administrator operation API, now exposed in the gallery.

## LoRA Demo Reels

[Demo Reel behavior and setup](demo-reel.md) describe shared slots, idle execution,
replacement, and access. A reel's images are ordinary generations in a collection the reel
owns, and that collection is the whole of how they are read: the personal gallery routes
accept its `collection_id` and answer with the reel's images. What is left here is the
configuration an administrator owns, the two reads that make a reel reachable, and the acts
only the reel can perform.

| Method | Route | Purpose |
|---|---|---|
| `GET`, `PUT` | `/api/admin/demo-reels` | Administrator configuration: slots, recipes, the grading account, the checkpoints the reel develops (`qualifying_checkpoint_ids`; `null` is automatic, which is every checkpoint the grading account ranks A or B), the library-wide checkpoint that supplies LoRA pictures (`thumbnail_checkpoint_id`), and the appliance's one switch `paused`. "Generate now" is not here: it is a request about one
collection rather than a fact the appliance shares, and it travels the reel's own actions route.
GET offers the graded checkpoints as `thumbnail_checkpoint_choices` in the grading account's order, each with the family publishing it, its tier, its image count, whether it is being developed, and why a developed one may still produce nothing. PUT replaces the whole document, refuses a checkpoint outside the grades with `demo_reel_checkpoints_invalid`, and requires CSRF and `revision` |
| `PUT` | `/api/admin/lora-library/{library}/demo-reel/{identity}` | Administrator takes one LoRA out of the reel, deleting what it produced, or returns it; requires CSRF |
| `POST` | `/api/activity` | Authenticated CSRF-protected user interaction signal; returns 204. It restarts the quiet period and preempts an idle attempt like any other input — unless a collection has asked to be generated now, in which case it only refreshes the durable timer, because the appliance was told to keep making images while the user is around. A report of genuine input never ends the request; real work does, on every reel that made it |
| `GET` | `/api/demo-reels` | Every LoRA currently developing a reel: its names, its shared picture, `image_count`, `can_manage`, the `collection_id` its images are read through, and the LoRA dialog's grouping — `group_id`, `group_name`, and `group_order`, the position the group holds in the dialog's order — so the index can open in the dialog's order instead of alphabetically |
| `GET` | `/api/demo-reels/{library}/{identity}/status` | What the reel is producing: the slot-by-checkpoint entries with each one's state, error, and image, the same `slots` the settings hold, progress counts, a one-word status, whether this reel has asked to be generated now (`on_demand`), `idle_seconds`, `idle_remaining_seconds` (the seconds left in the automatic quiet period, or `null` when that wait is not what stands in the way — this reel is being generated on demand, paused, off, no rating account, or nothing configured), and the `revision` the acts require |
| `POST` | `/api/demo-reels/{library}/{identity}/actions` | Administrator's acts on the reel itself — `delete`/`regenerate` one image or a whole selection's worth (up to 1000 ids per request; an entry still running is retired like any other), `retry` the entries that stopped before finishing, and `pause`/`resume` and `generate_now`/`back_to_auto`, each with `revision`; a non-administrator gets 403. `pause`/`resume` govern the appliance's one idle worker, while `generate_now`/`back_to_auto` govern the request the reel this route names made to be generated without the quiet period: `generate_now` un-pauses the worker and makes this collection's missing pictures the ones generated first, and `back_to_auto` takes the request back off it. Together the four present three mutually exclusive positions — off, automatic, now — so the state two independent appliance-wide switches could reach, in which the worker generated nothing at all, is no longer expressible. A missing reel is 404 for the two that name one |
| `POST` | `/api/demo-reels/{library}/{identity}/prompt-rerun/preview` | Preview retained prompts before a personal re-run |

Reading a reel is the gallery: `GET /api/generations?collection_id=…` — which pages the reel's
images in the reel's fixed order, prompt slot first and then the reel's checkpoint order — the
detail, recall, artifact content and thumbnail routes, `GET /api/gallery/items`,
`/api/gallery/checkpoints`, the prompt-group routes, and `POST /api/gallery/download` all accept
the reel's collection and its images. The rows stay the system account's, so the reads that
answer *about the viewer* — `is_favorite`, the favorites filter, and the hidden checkpoint ranks
— stay the viewer's own. The prompt-group lookup names each of a reel's runs with the prompt
slot's title (`slot_title`, or its "Prompt N" fallback), which is how the reel's gallery heads
each of its sections; a personal collection has no slots and is named nothing.
Writes are allowed where the result is the viewer's own: favoriting, downloading, and copying
into one of their collections. Moving a reel image is not offered, because it would move what
everybody is looking at; deleting is the administrator's exception, taken to the reel itself
with the `actions` route — from an image's own controls, or from the selection toolbar, whose
**Delete** an administrator alone is offered — which retires each named entry and asks for a
replacement.

Configuration contains ordered `slots` (`id`, optional `title`, `prompt`, optional
per-family `resolutions`), family-keyed `recipes` (`source_key`, `parameters`,
`strength`), per-family/per-LoRA `strengths`, `rating_user_id`, and `paused`. Replies include
the configuration revision, workflow choices, and progress counts. Concurrent configuration edits
return 409 and require explicit reload/review.

Actions on the reel itself take `action`, explicit `generation_ids`, and the `revision` a status
read returned, and only an administrator may call them: `delete` and `regenerate` retire the
named images — a selection's worth at once, up to 1000 ids per request, and an entry still
running is cancelled like any other — and leave each entry asking the idle loop for another,
`retry` offers the entries that stopped before finishing to the next idle period, and
`pause`/`resume` — one switch for every reel, because it is the idle worker that stops rather than
one LoRA — refuse a stale `revision` with 409. `generate_now` and `back_to_auto` are a pair over
the quiet period, and they belong to the reel this route names rather than to the appliance:
`generate_now` makes this collection's missing pictures the ones generated first and un-pauses the
worker in the same act, because "show me progress" is one intent, and `back_to_auto` takes the
request back off the collection, retiring any in-progress attempt and requiring a full quiet period
again; both refuse a stale `revision` with 409, and a reel that does not exist is 404. A reel's collection
is not somewhere a viewer can put things: a gallery transfer refuses it as a destination, which is
why browsing a reel offers **Copy…** instead of **Move / Copy…**.

A LoRA an administrator has taken out of the reel answers its status with
`status: "off"`, `demo_reel_enabled: false`, no entries, and a message saying so, and its images are
gone rather than hidden; it holds
no work, so the family's progress counts the LoRAs still taking part. The `PUT` accepts
`enabled` and replies with the new `demo_reel_enabled`, how many images were
`images_removed`, and whether the choice `changed`; disabling returns 200 whether or not
the LoRA had produced anything. Configuration replies report how many LoRAs are out as
`disabled_reels`, and every item of `GET /api/admin/lora-library` carries
`demo_reel_enabled`.

`POST /api/gallery/prompt-rerun` additionally accepts optional `demo_reel` containing
`library_key` and `lora_identity`. It allows explicit current reel generation IDs
only, validates shared access again at acceptance, and creates the destination and
work under the acting user. Its existing submission protocol, receipts, optional
refinement, and personal destination checks still apply. The preview of those same images goes to
the reel's own `prompt-rerun/preview`, which answers about rows the viewer does not own; the run is
the personal route, because the new images belong to whoever asked for them.
