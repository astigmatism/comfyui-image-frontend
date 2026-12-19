# Database and storage

## Migration policy

Alembic migrations live in `backend/alembic/versions`. Startup runs `upgrade head` under a process migration lock before bootstrap or worker startup. Migration tests exercise `base → head → base → head` against a temporary SQLite database.

Publication integration is additive. Migration `b84f2d6a91c3_add_published_source_results.py` does not rewrite or delete historical generations:

- `workflow_profiles` gains ComfyUI instance/source identity, publication UUID/schema/time, manifest hash, warnings, readiness, and source/revision indexes.
- `generations` gains source identity plus complete raw/normalized result JSON.
- New JSON columns use empty object/array defaults so old rows remain readable.
- Legacy profile identity/graph/contract columns remain because generations reference immutable profile rows and historical APIs still project them.

A successful authoritative publication refresh marks embedded-contract profiles non-current/stale; it does not delete their rows or application assets. Old generations remain viewable and deletable. Exact recall is available only if a matching current published revision exists and recompiles identically.

Migration `4f2a8c1d9e70_add_generation_progress_snapshot.py` adds nullable
`generations.progress_json`. Existing and terminal generations remain null. While a request is
active, the column contains only the latest safe node-local progress snapshot and, when historical
evidence is sufficient, its nested cached ETA. It is cleared when the request is requeued or reaches
its history-backed terminal state.

Migration `a8d4e6f2c901_add_generation_timing_profiles.py` adds bounded timing profiles, a small
versioned audit cursor, and the successful-run audit index. It performs no synchronous history
backfill; the estimator incorporates eligible legacy rows later in idle-only batches.

Migration `d72f6a8c9e10_add_comfyui_execution_instances.py` adds independent execution routing without rewriting publication identity. It creates `comfyui_instance_health`, adds non-null `generations.comfyui_instance_id` and `generations.comfyui_instance_label`, and adds the instance/status/queue index. Existing rows derive the ID from the retained generation source, then workflow profile, then the legacy `default` fallback; their initial display label is that ID. The migration does not contact, restart, or mutate ComfyUI.

Migration `82bc14d6e9a0_record_prompt_instructions.py` adds nullable `prompt_assistant_runs.instructions`. Successful compositions store the effective pre-processor instructions and expose them on recall. Historical and failed rows retain `null`; raw custom instructions are excluded from failure diagnostics. Per-mode editing drafts are stored in the browser under the signed-in user's ID, independently of saved composition history.

Migration `f3a91c7d2b64_record_prompt_assistant_thinking.py` adds non-null `prompt_assistant_runs.thinking_enabled`. Historical rows are backfilled to `true`, matching the only behavior available before the focused-editor toggle. New failed runs retain bounded model/status, field-presence, response/thinking-length, done-reason, validation-stage, and output-budget attempt/allowance details in `raw_response_json`. Their prompt and creative-direction columns are left empty, and raw reasoning is never copied into diagnostics, so failed composition content is not retained by default.

Migration `b1e7c4a92d60_add_collections.py` adds the owner-scoped `collections` tree,
nullable `generations.collection_id`, and the per-owner collection-preview preference. Existing
generation rows are not rewritten and therefore remain unfiled at the gallery root. The generation
foreign key uses `SET NULL` as a safety net; normal recursive collection deletion explicitly routes
every contained generation through the established generation deletion lifecycle before removing
collection rows deepest-first.

Migration `a4e1c7b9d206_add_collection_order.py` adds non-null `collections.position`, the owner's
chosen order among the siblings sharing one `parent_id`. It is additive: existing folders are
numbered from zero within each `(owner_id, parent_id)` group by `created_at, id`, which is exactly
the order their owners already saw, so no listing changes on upgrade. Created, reparented, moved,
and copied folders append after their new siblings; `PUT /api/collections/order` rewrites one
parent's numbering from a complete permutation. The existing `ix_collections_owner_parent` index
already covers the sibling lookup, so no index is added. Its downgrade drops the column and loses
only the chosen order.

Migration `b6d2f8a4c917_collection_for_review.py` adds non-null `collections.for_review`, the
owner's review bookmark: a folder set aside for a later favorites pass. It is per folder and never
propagates to descendants; every existing collection starts unmarked, so no row is rewritten. The
flag rides `PATCH /api/collections/{id}` like the other per-folder settings, and its downgrade
drops the column and loses only the bookmarks.

Migration `2f8d6a1c4b90_add_checkpoint_tiers.py` introduced workflow-local checkpoint tiers.
Migration `c73e2a9140bd_shared_checkpoint_ranks.py` replaces their contents with account-wide
A/B/C/D/F rank arrays. It resets the old preference to `{}` once (all checkpoints default to C)
and increments the settings revision so old clients cannot overwrite it with a stale revision.
It adds nullable `generations.checkpoint_id` and backfills identities in bounded batches from
frozen contracts, effective controls, and private compiled graphs. Historical image data and
source settings remain intact. New generations store the same opaque identity at acceptance;
copies retain it. Rank changes update only the owner's preference, so older images show the
current rank without rewriting generation rows. Re-running an already-applied migration does
not reset grades again. Downgrade removes the identity column and clears rank preferences.

Migration `4b9d2e6f8a1c_add_generation_prompt_assistant_snapshot.py` adds nullable
`generations.prompt_assistant_json`, a point-in-time snapshot of the Creative Direction inputs used
when a generation is accepted. Run-linked rows store the linked run's mode, instructions, creative
direction, and thinking mode; manual rows store the submitted pre-processor draft. The column is
added nullable with no row rewrites, so the upgrade is zero-downtime. Recall prefers the snapshot
and falls back to the linked run for legacy `null` rows, whose recall now also reports the run's
thinking mode.

Migration `5e1b9c7d4a20_add_lora_images.py` adds shared LoRA thumbnail metadata. Each row is
identified by logical workflow key, published control ID, and catalog item ID. A publication
binding hash prevents an old image from silently attaching to a different catalog member after
republishing. The per-item revision supports conditional updates, including removal. The database
stores only an opaque relative path; normalized small WebP files live beneath the application data
root. Personal LoRA order, enabled states, and remembered strengths remain in each user's settings.

Migration `946b609a5db1_shared_lora_library.py` introduces the shared LoRA library. A LoRA's
identity is `lr1_` plus the SHA-256 of `["lora-binding-v1", <normalized private filename>]`
(`app/domain/lora_identity.py`; keep the algorithm stable). The migration:

- adds `lora_library_images` (one thumbnail per identity, with a revision for conditional
  updates) and fills it from `lora_images` by resolving each legacy binding hash through the
  stored publication graphs; when several workflows had an image for the same LoRA, the newest
  wins. The legacy table is kept, read-only, so a downgrade loses nothing;
- adds `lora_operations.scope` (`source` for older single-workflow records, `library` for new ones)
  and `lora_operation_targets`, one row per publication changed by a library operation with its
  expected and candidate revisions. Older records without target rows still recover.

The downgrade drops only these objects.

Migration `5e2c9a7d4b13_expectation_checks.py` adds durable Creative Direction expectation checks.
`expectation_checks` stores one owner-scoped check (status, purpose, the frozen request including
the probe template and batch items, destination folder, best attempt, qualified prompt and its
composition, queued batch outcomes, error, and retry backoff). `expectation_check_attempts` stores
each attempt's status, prompt, composition, probe generation, structured vision evaluation (scores,
observations, summary, reviewer model, and metadata-only diagnostics), and headline score, unique
per check and number. Probe images remain ordinary `generations` rows; deleting one sets the
attempt's reference to `NULL`. No existing table changes, and the downgrade drops only the two new
tables.

Migration `b2f4d8a6c931_remove_lora_ranks.py` removes the LoRA ranking feature added by
`946b609a5db1_shared_lora_library.py`. It drops the `generation_loras` table and its identity
index, and the `user_preferences.lora_tiers_json` column. Accepted generations no longer record
the LoRAs they used, and per-account LoRA ranks no longer exist; checkpoint ranks and the shared
LoRA library are unchanged. The downgrade re-creates the empty table, index, and column.

## Main tables

| Table | Ownership and purpose |
|---|---|
| `users` | Local account, role, forced-change state, session epoch |
| `sessions` | HMAC token ID, CSRF, expiry/revocation, privacy-safe client metadata |
| `login_throttles` | Username/IP-keyed attempt windows and temporary blocks |
| `user_preferences` | Owner gallery scale, persisted checkpoint tier layout, and retained legacy source rating/color data |
| `workflow_profiles` | Immutable accepted publication revisions plus retained legacy snapshots |
| `workflow_diagnostics` | Safe latest transport/candidate discovery diagnostics |
| `service_health` | Last known ComfyUI/Ollama state and catalog capability summary |
| `comfyui_instance_health` | Last bounded availability result for each configured ComfyUI execution ID |
| `uploads` | Owner-scoped application source/mask metadata |
| `lora_library_images` | One shared thumbnail path and revision per LoRA identity, used by every workflow |
| `lora_images` | Legacy workflow-scoped LoRA thumbnail rows, retained read-only since the shared library |
| `lora_operation_targets` | Publications changed by a library-wide LoRA operation |
| `collections` | Owner-scoped, self-referencing gallery collection tree (maximum depth 25) carrying the owner's sibling order and per-folder review bookmark |
| `generations` | Immutable accepted request/source/graph plus lifecycle and complete results |
| `favorites` | Owner bookmark linking one owned generation |
| `collection_favorites` | Owner bookmark linking one owned collection; unique owner/collection pair |
| `generation_uploads` | Historical parameter-to-upload/hash links |
| `prompt_assistant_runs` | Owner-scoped Ollama input/output, thinking mode, safe failure diagnostics, and provenance, optionally linked to a generation |
| `artifacts` | Every retained image/file batch member with owner-mediated URLs and presentation state |
| `generation_events` | Durable owner event timeline and SSE replay source |
| `scheduler_state` / `app_locks` | Fair queue cursor/sequence and SQLite coordination |
| `audit_logs` | Non-content actor/target/action records for account/destructive operations |

## Published source rows

For publication-based rows discovered through the configured default catalog adapter, `workflow_profiles` stores:

- logical identity: `instance_id`, opaque `source_key`, private `source_id`;
- revision identity: `publication_id`, the manifest-recorded editable-workflow SHA-256, exact observed API/manifest SHA-256 values, schema and publication time;
- immutable parsed snapshots: the accepted editable document plus its separately observed hash, observed validated API graph, full manifest (including lossless optional source metadata), and private resolved interface/runtime data;
- readiness, warning list, state/current flag, validation/last-seen times.

`identity_key` distinguishes immutable published revisions. Republishing the same logical source creates or reactivates the exact matching revision and marks a different prior current revision stale only after complete validation. Current editable-byte drift does not change that identity: it refreshes readiness/warning metadata while the stored API and manifest snapshot remain immutable. Observed API-byte drift does change identity because execution uses that exact graph. A rejected replacement does not partially update the accepted row.

Private `source_id`, the raw manifest, graph, bindings, and runtime dependency state never appear wholesale in the ordinary public source API. Only recognized safe generation-source/technical-inventory sections are projected from the retained manifest. Keeping the snapshots in the trusted database allows compilation without refetching a mutable server artifact for each request.

## Generation snapshots and rich results

At acceptance, a generation stores its profile foreign key, nullable owner-validated
`collection_id`, display/compatibility identity fields, resolved interface, requested/effective
parameter maps, seed map, final prompt, and compiled graph/hash. `comfyui_instance_id` and its
`comfyui_instance_label` snapshot are null for a newly accepted image and are written durably by
the claim transaction, so the row records the image worker that actually ran it before anything is
sent to ComfyUI. It also stores a compact publication `generation_source_json` with:

```text
source_key, instance_id, publication_id,
workflow_sha256, api_sha256, manifest_sha256
```

The publication `instance_id` inside `generation_source_json` identifies where the source catalog was discovered; it need not equal the selected execution ID. The separate execution columns are the durable adapter-routing key and historical display label. Together with `comfyui_prompt_id`, they ensure recovery, polling, retrieval, and cancellation return to the same independent ComfyUI queue even if a user changes the current selector. Removing an execution ID from deployment configuration never rewrites or redirects terminal or in-flight rows. On startup, a never-submitted queued job pinned to a removed ID is released back to the image pool when a configured worker still carries its revision, and fails explicitly only when none does; an in-flight prompt without its exact adapter is marked interrupted because it cannot be safely recovered, but the application does not send a remote cancellation. The source snapshot prevents later republishing from changing an in-flight or historical record. Seed values are stored as decimal strings in the public/effective maps to preserve integers beyond JavaScript's safe integer range.

After ComfyUI history reconciliation, these columns retain the result without flattening it into one image:

| Column | Contents |
|---|---|
| `raw_history_json` | Complete bounded JSON-safe server-side history entry; API projection removes top-level prompt/extra-data graphs |
| `declared_outputs_json` | CIF publisher declarations keyed internally by public output ID, with cardinality and authoritative ordered logical batch references |
| `unmapped_outputs_json` | Every nonpublisher native result copied untouched and keyed by node ID |
| `result_warnings_json` | Publication and normalization warnings |
| `result_errors_json` | Safe execution/publisher/normalization errors |
| `comfyui_status_json` | Native bounded status/error metadata |
| `progress_json` | Coalesced active current-operation label, safe node identity, counter/fraction, timestamp, and optional nested ETA; never a workflow-wide percentage |

`comfyui_prompt_id` is meaningful only together with `comfyui_instance_id`; native prompt IDs and queues are not merged across instances. Migration `e7b13c9a5d42_pooled_image_execution.py` makes both execution columns nullable for late binding and indexes `workflow_profiles` on `(instance_id, is_current, source_id)` for the claim-time revision check; existing rows keep their recorded runtime, and its downgrade refuses to run while a generation still awaits a worker. `artifacts` is the compact retrievable binary index: advancing stages replace older image rows/files, success keeps the final batch, and cancellation/failure keeps one best image. Logical publisher references remain in `declared_outputs_json` even when their binary was pruned or `/view` retrieval failed, so normalization is not reduced to the locally retained set. `canonical` / `best_available` and generation artifact pointers select that set without rewriting declared/unmapped/raw result structures. `internal_diagnostics_json` durably records transferred ComfyUI source locators and whether their terminal cleanup completed, allowing failed cleanup to retry after restart.

## Completion timing profiles

Completion estimates are learned passively from successful generations after their history-backed
terminal commit. Training uses the already retained source revision, requested/effective technical
controls, resolution, and `started_at`/`completed_at` interval. Cancelled, failed, and interrupted
runs do not become successful-completion samples. Prompt text, seeds, user identity, upload names or
contents, executable graphs, and result payloads are never copied into timing profiles.

The estimator retains bounded, privacy-safe robust profiles and loads them into an in-process lookup
cache. Profiles contain only normalized technical cohort keys, capped timing observations or
statistics, confidence inputs, and maintenance timestamps. Point estimates and intervals are based
on robust distributions so one unusually cold or stalled run cannot dominate later estimates. The
cache may back off from an exact source revision and control cohort to broader compatible cohorts
when evidence is sparse; that fallback is reflected by lower confidence and a safe `basis` string.
Total-duration and progress-landmark rows have independent fixed quotas so high-cardinality node
history cannot evict all useful source fallbacks.

Timing feature version 2 includes a coarse prompt-length band in exact profiles and their node
landmarks as well as checkpoint profiles. Checkpoint history includes instance, source, model,
prompt band, and normalized resolution, and deliberately survives API republishing. A feature-version
change resets the existing audit watermark and rebuilds profiles from retained successful rows;
no schema migration is required and generation history is preserved.

Successful terminal commits publish feature-tagged durations into a bounded in-memory window
immediately, so continuous generation can learn without waiting for database maintenance. The idle
audit advances a versioned completion-time/ID watermark transactionally with each batch. Applying
the committed result removes incorporated live observations and prevents duplicate training.
Maintenance uses bounded lifecycle/source/control projections, per-generation progress-event caps,
independent profile quotas, short time/lock budgets, and cooperative shutdown.

The worker also retains bounded feature-tagged same-run durations. Dispatch/recovery restores at
most 64 recent successful members with timing-only projections; lookup separates matching settings
from otherwise-compatible checkpoints and excludes different runtimes or workloads. Acceptance and
the progress path do not scan history. Completing a generation clears `progress_json` and its ETA,
while its lifecycle interval remains available for durable training. A running snapshot's ETA retains
its original deadline after expiry and across restart; requeue clears it for the new attempt.

## Files and deletion

Uploads, original artifacts, and thumbnails are normal files, not database blobs. Paths are relative to the configured data root and filenames are opaque. Every open/delete resolves the target and rejects paths outside the root. LoRA display images are normalized static WebP files derived from the full-resolution image a Demo Reel names, at up to `CIF_LORA_PICTURE_MAX_EDGE` long edge; writing one updates its shared row and removes the superseded file after the metadata transaction commits. A picture encoded under a smaller cap is rewritten from that same original instead of being kept, so raising the cap needs no migration and converts nothing in one go.

Migration `6e4b9c2a7d15_add_collection_favorites.py` revises `2f8d6a1c4b90` and adds UUID bookmarks with `owner_id`, `collection_id`, and `created_at`. Both foreign keys use `ON DELETE CASCADE`. The unique owner/collection constraint enforces binary favorites; `(owner_id, created_at, id)` supports the mixed feed, and a collection index supports target deletion. Collection and user deletion remove their collection bookmarks automatically; generation favorites likewise cascade on generation or user deletion.

Removing a favorite deletes only its bookmark. Generation deletion removes exclusive generation rows/files and deletes an upload only when no retained generation references it. User deletion revokes sessions, reconciles active jobs, collects paths, deletes all owner rows, commits, then deletes application files. Normal terminal reconciliation—not later gallery/user deletion—removes frontend-generated `output`/`temp` files from ComfyUI. Userdata publications and ComfyUI history are unchanged.

Deleting a collection collects its whole subtree, however deep, invokes the same generation deletion
service for every direct or descendant generation, and records one content-free audit row per
collection. Terminal contents and their owned files are removed immediately. Active contents are
marked pending deletion and cancelled; the collection rows can then disappear through the nullable
foreign key without making those pending rows visible at the root, and normal worker reconciliation
finishes their deletion.

## Time, indexes, and operations

UTC timestamps are returned as timezone-aware ISO values. Indexes cover owner/newest pagination,
queue status/order per execution instance, owner/collection/newest gallery pagination,
owner/parent collection traversal, native prompt ID recovery, artifact timelines, events, sessions,
publication instance/source/revision lookup, and bounded successful-run timing maintenance.

Gallery and favorites reads use explicit scalar projections and batched auxiliary queries. Detail-only JSON columns such as compiled/submitted graphs, raw history, diagnostics, and normalized result documents are not transferred to or deserialized by Python for gallery cards. Expected dimensions and source identifiers are extracted in SQLite, while display artifacts, image counts, favorite membership, exact-current revision availability, and dependency status are resolved once per page rather than once per generation. Collection listing likewise resolves all direct generation counts in one aggregate and all preview quadrants in one windowed batch query, independent of collection count. One additional membership query supplies `is_favorite`. The mixed favorites feed pages a tagged `UNION ALL` first, then loads only the selected generation and collection projections in batches.

Long-lived SSE iterators never own a SQLAlchemy session. Authentication finishes in one short scope, then the iterator subscribes before loading replay in another short scope so connection setup cannot lose a durable event; queued events through the replay high-water mark are deduplicated. Periodic authorization checks likewise create and close a fresh session. CPU-heavy image work and durable filesystem writes run in worker threads; their short metadata transactions open thread-confined sessions only after the file operation completes.

Run one application instance against one SQLite file. Keep database and files on a reliable local persistent volume. Back up the entire data directory while the service is stopped; restoring only `app.db` or only media can create dangling metadata. ComfyUI publication bundles are external and require a separate server backup policy.

## Generation runs

`generation_runs` stores an owner-scoped run ID, original total, submission-failure
count, deleted success/failure/cancellation counters, and created/updated timestamps.
`generation_run_members` maps each generation to its run with indexed `run_id`.
Deleting a generation cascades its membership after preserving the terminal outcome;
deleting the owner cascades both run history and memberships. Ordinary completion
is aggregated from durable generation statuses, so worker recovery needs no additional
progress state transitions. Migration `3ab76df901e2` adopts existing active work into
one run per owner. Historical completed generations remain outside new runs.


## Generation submission receipts

`generation_submissions` uses `(owner_id, key)` as its primary key. `owner_id`
references users with delete cascade. Each row stores endpoint identity, a SHA-256
canonical request digest, creation time, and ordered generation IDs or item failures.
Generation deletion does not remove receipts. The receipt, accepted jobs, run
membership, item failures and durable events commit atomically; writers serialize
before looking up a receipt. Migration `a12c39e781b4` adds this table without modifying
existing generations. Receipts contain no copied prompt bodies.

The application pool has 15 connections with no overflow. Async runtime work runs
session-owning operations off the event loop, bounded to eight request operations
and four background operations. Sessions close before external awaits or response
streaming. A separate single-thread read-only health probe cannot queue an unbounded
executor backlog. Cancellation waits for an already-started transaction to finish;
generation and automatic-cycle claims reconcile before their coordinator exits.

## Shared LoRA gallery groups

Migration `f3b7d9a1c602_lora_group_order.py` adds `group_order_json` to the library's grouping revision row. Existing rows start with an empty list, retaining alphabetical custom groups followed by Uncategorized until an administrator reorders them. An explicit order includes every group, including the movable permanent fallback. Creation inserts missing groups before Uncategorized, and deletion prunes obsolete IDs; revisions protect ordering and all other grouping edits together.

Migration `e8c6a4b2d901_lora_groups.py` adds `lora_grouping_revisions` (one optimistic edit revision per model-family library), `lora_groups` (names unique after trimming and case folding within a family), and `lora_group_memberships`. A membership's composite primary key `(library_key, lora_identity)` enforces one group per LoRA in that family. Its composite foreign key keeps the group in the same family and cascades membership deletion when a group is deleted. Missing membership means the virtual, permanent Uncategorized group, so legacy catalogs need no backfill and discovery remains read-only. A completed LoRA removal prunes its memberships. These tables contain presentation metadata only; executable catalogs and generation settings retain their existing storage and contracts.

## Shared checkpoint tags

Migration `a3c7e9b1d542_checkpoint_tags.py` adds `checkpoint_tag_revisions` (one global optimistic edit revision), `checkpoint_tags` (names unique after trimming and case folding), and `checkpoint_tag_memberships` (a composite primary key of `(tag_id, checkpoint_identity)` whose foreign key cascades membership deletion when a tag is deleted). A membership's `checkpoint_identity` is the same opaque `cp1_` identity the generation history records, so a tag follows a model into every workflow that offers it and no row is needed for a choice that recorded no identity. The vocabulary is exactly the tags in use: untagging a checkpoint's last member deletes the tag, while a tag created empty keeps its row until it is filled or deleted. Every write carries the revision and is rejected with a conflict when it is stale, so two browsers cannot lose each other's edits. These tables contain presentation metadata only; executable catalogs and generation settings retain their existing storage and contracts.

## Demo Reels

Migration `c43d89e12a70` adds `users.is_system` and the Demo Reel configuration,
hidden collection mapping, unique per-combination entry, and transfer receipt
tables. Existing users default to ordinary accounts. The protected internal owner
is created after normal administrator bootstrap and is excluded from sign-in,
session resolution, user listings, password resets, and deletion.

Slots, family recipes, and strength overrides are revision-checked JSON in the
singleton `demo_reel_config`. `last_activity_at` survives restart; startup resets
the quiet period and discards unfinished attempts before worker recovery.
`demo_reel_entries` uniquely constrains `(reel_id, slot_id, checkpoint_id)` and its
current generation; signatures determine invalidation independently of ordering.
Failure counts and retry timestamps persist. Actor/key transfer receipts make
cross-owner copy/move replay safe. Copies explicitly replace both generation and
artifact ownership and retain independent files.

Migration `7d1a4c8e5b32` adds `derived_generation_id` and `derived_artifact_id` to
`lora_library_images`. A LoRA's picture is now the Demo Reel first-slot image named by
that pair; the columns are a derivation marker, not a reference — reconciliation resolves
the current source image again and replaces the row when the marker no longer matches, so
deleting an image, invalidating a slot, or removing a LoRA needs no cascade. A row whose
marker is empty holds a hand-uploaded file from before derivation, which the first
reconciliation replaces or clears and whose file it then removes.

Migration `3f9c2a7d5b14` adds `demo_reels.disabled`. It keeps one LoRA out of the reel
universe: reconciliation stops offering it work, and everything it had produced is retired
through the same path a removed LoRA takes, which is why the flag lives on the reel row and
not in `demo_reel_config` — a per-LoRA switch must not invalidate the shared configuration
revision, and it must not survive the LoRA leaving the library, when the reel row itself is
collected. The row and its hidden collection stay while a LoRA is out so that enabling it
again has somewhere to return; a downgrade simply forgets the choice and the LoRA takes part
again.

Migration `9c5b27e0a416` adds `demo_reel_config.thumbnail_checkpoint_id`: the one checkpoint an
administrator allows to supply LoRA pictures. It lives in the singleton configuration because the
picture is shared per LoRA and the choice is library-wide, and it is nullable because NULL is a
meaning — no preference, which is how every existing row behaved — rather than a value to backfill
from whatever checkpoint happened to rank first at migration time. Nothing derives from it, so no
entry, signature, image, or file is read or rewritten by the upgrade, and a downgrade simply forgets
the preference and returns every picture to the highest-ranked first-slot image.

Migration `b5d1e8a3c092` adds `demo_reel_config.qualifying_checkpoint_ids`: which of the graded
checkpoints the reel develops at all. NULL is a meaning — every checkpoint the rating account ranks
A or B, which is what every existing row had been doing — and is therefore not backfilled from the
grades of the moment: that would record a choice nobody made, and a checkpoint graded the following
week would silently stop being developed. An empty list is the opposite choice and is stored as
itself, not folded back into NULL. It is a JSON list on the singleton rather than a table of rows
because it is one small ordered document read and written whole with the rest of the configuration,
and because its meaning depends on the grades it narrows: the checkpoint identities in it are the
same `lr1_…` identities the grading account stores, and a checkpoint that leaves the grades leaves
this list's meaning with it rather than orphaning a row. Like the picture column it enters no
signature and no file name; it decides only how many `demo_reel_entries` the matrix asks for, so
reconcile discards what a narrower list excludes and a downgrade simply forgets the list.

Migration `c8f1a4d70e25` drops `demo_reel_transfers`. The receipts it held existed because
copying an image out of a reel went through a reel-specific endpoint of its own; a reel's images
are read through the gallery now, so a copy is an ordinary gallery copy with the gallery's own
retry behaviour, and nothing writes a receipt any more. The table held no state anybody reads
back, so the upgrade reads and rewrites nothing, and a downgrade simply recreates the empty table.

Migration `f2a9c4d7e615` adds `demo_reel_entries.display_order`: the position an entry holds in
the reel's fixed display order — prompt slot first, then the reel's checkpoint order — which is
the order a reel's collection pages in, never acceptance order, so adding, removing, or
re-ranking a checkpoint re-sequences the wall by rank position rather than putting the newest
images at the top. Reconciliation rewrites it on every pass it runs, so it stays current with the
matrix, and the upgrade backfills existing entries slot-major in checkpoint-id order — a
deterministic placeholder the first reconciliation replaces with the rating account's real A/B
order — numbering each reel on its own, because the order only means anything within one. No
image and no file is read or rewritten by it, the entry signature does not include it, and a
downgrade simply forgets the order and the wall returns to the gallery's acceptance order.

Migration `d4e8f2a6b193` adds `demo_reel_config.generate_now`: the administrator's "generate
now", the override that makes the idle worker dispatch without waiting out the quiet period. It
lives in the singleton configuration beside `paused` because the idle worker is one appliance-wide
switch rather than one per LoRA, and it is a durable FALSE-defaulted boolean because the decision
to generate now is not a decision that expires with the process: a restart keeps it and the worker
begins again at once. Nothing derives from it — no entry, signature, image, or file is read or
rewritten by the upgrade — so a downgrade simply forgets the override and every installation
returns to waiting out the quiet period, with the images an in-progress override had produced
staying where they are.

Shared artifacts remain ordinary generation artifacts under the internal owner, and a reel's
collection is the whole of the sharing rule. `services/shared_reads.py` answers, out of
`demo_reels` alone, whether the collection a viewer is reading is a reel's; every read that takes
an owner and a collection — the gallery pages, the view inventory, the checkpoint counts, the
prompt-group runs, an image detail, an artifact file — resolves which rows to read through it, and
keeps the viewer's own rows for everything that answers about the viewer, such as favorites and
hidden checkpoint ranks.
Personal queries do not include system content. Invalidation first revokes shared
access and marks old generations for cleanup; terminal cleanup uses the existing
artifact deletion path. Downgrade refuses initialized system ownership and requires
backup recovery. See [Demo Reels](demo-reel.md).
