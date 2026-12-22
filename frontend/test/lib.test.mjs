import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

import {
  createCoalescedTaskQueue,
  AUTO_GENERATE_COMPOSITION_MAX_ATTEMPTS,
  AUTO_GENERATE_COMPOSITION_RETRY_MAX_MS,
  DEFAULT_OPEN_CONTROL_SECTION_KINDS,
  DEFAULT_GALLERY_SCALE,
  GALLERY_VIEWS_ROOT_KEY,
  MAX_GENERATION_QUANTITY,
  MIN_GENERATION_QUANTITY,
  activeSourceStorageKey,
  applyChoiceStrengthDefaults,
  applyCollectionOrder,
  applyRecallSeedMode,
  autoGenerateCompositionRetryDelayMs,
  autoGenerationPromptAssistantFingerprint,
  clampGenerationQuantity,
  clientValidate,
  choiceStrengthCompanion,
  collectionAncestors,
  collectionDepth,
  collectionSiblingIds,
  collectionSubtree,
  orderWorkflowsByCapability,
  workflowCapability,
  workflowPipelineSummary,
  workflowShortName,
  collectionTreeRows,
  controlPresentation,
  controlSectionStorageKey,
  createLatestRequestGate,
  creativeDirectionStorageKey,
  defaultsForContract,
  defaultsForInterface,
  directionSignalNextStatus,
  formatTimelineMonth,
  formatGalleryView,
  formatGalleryViews,
  galleryViewRouteKey,
  normalizeGalleryScale,
  normalizeGalleryLayout,
  normalizeThumbnailScale,
  parseGalleryView,
  parseGalleryViews,
  generationSourceModelVariant,
  hasActiveGeneration,
  insertTranscription,
  creativeDirectionPlaceholder,
  creativeDirectionWarningText,
  isRetryablePromptAssistantError,
  latestCompletedImageGeneration,
  mapModelChoiceValue,
  mapModelSelections,
  migrateInterfaceState,
  normalizeCheckpointTierLayout,
  normalizeExpectationSettings,
  normalizeSourceModelSelections,
  normalizeInputValue,
  normalizeStoredActiveSource,
  normalizeStoredControlSections,
  normalizeStoredCreativeDirectionDraft,
  normalizeStoredParameterState,
  overwriteWithRecall,
  parametersForRequest,
  parameterStateStorageKey,
  photoViewerImageLayout,
  loadRecentResolutions,
  recentResolutionKey,
  recentResolutionsForInterface,
  recordRecentResolution,
  RECENT_RESOLUTIONS_LIMIT,
  RESOLUTION_PRESET_GROUPS,
  recalledComfyuiInstanceState,
  removeRecentResolution,
  reconcileInterfaceValues,
  reorderedCollectionIds,
  resolutionConstraints,
  resolutionGridConstraints,
  resolutionPresetForValue,
  resolutionPresets,
  resolutionSummary,
  scaleToLayout,
  seedAllowsRandom,
  seedFormValue,
  snapResolutionValue,
  sortGenerationsNewestFirst,
  sortInterfaceInputs,
  sourceModelParameterVariants,
  sourceModelSelectors,
  validTimelineMonth,
} from "../src/lib.mjs";

test("collection tree helpers resolve ancestry, subtree membership, depth, and display rows", () => {
  const collections = [
    { id: "alpha", parent_id: null, name: "Alpha" },
    { id: "beta", parent_id: "alpha", name: "Beta" },
    { id: "gamma", parent_id: "beta", name: "Gamma" },
    { id: "other", parent_id: null, name: "Other" },
  ];
  assert.deepEqual(
    collectionAncestors(collections, "gamma").map((item) => item.id),
    ["alpha", "beta", "gamma"],
  );
  assert.equal(collectionDepth(collections, "gamma"), 3);
  assert.deepEqual(
    collectionSubtree(collections, "alpha").map((item) => item.id),
    ["alpha", "beta", "gamma"],
  );
  assert.deepEqual(
    collectionTreeRows(collections).map(({ collection, depth }) => [
      collection.id,
      depth,
    ]),
    [
      ["alpha", 1],
      ["beta", 2],
      ["gamma", 3],
      ["other", 1],
    ],
  );
});

test("folder reorder helpers move one sibling and leave every other entry in place", () => {
  const collections = [
    { id: "alpha", parent_id: null, name: "Alpha" },
    { id: "child", parent_id: "alpha", name: "Child" },
    { id: "beta", parent_id: null, name: "Beta" },
    { id: "gamma", parent_id: null, name: "Gamma" },
  ];
  assert.deepEqual(collectionSiblingIds(collections, null), ["alpha", "beta", "gamma"]);
  assert.deepEqual(collectionSiblingIds(collections, "alpha"), ["child"]);
  assert.deepEqual(collectionSiblingIds(collections, "child"), []);
  assert.deepEqual(collectionSiblingIds(undefined, null), []);

  const ids = ["alpha", "beta", "gamma"];
  assert.deepEqual(reorderedCollectionIds(ids, "gamma", "alpha"), ["gamma", "alpha", "beta"]);
  assert.deepEqual(reorderedCollectionIds(ids, "alpha", "gamma"), ["beta", "alpha", "gamma"]);
  assert.deepEqual(reorderedCollectionIds(ids, "alpha", null), ["beta", "gamma", "alpha"]);
  // Dropping a folder where it already is, onto itself, or naming an unknown neighbour
  // returns the very same array, so the caller can skip the request.
  for (const [moved, before] of [
    ["alpha", "beta"],
    ["beta", "gamma"],
    ["gamma", null],
    ["beta", "beta"],
    ["beta", "missing"],
    ["missing", "alpha"],
  ]) {
    assert.equal(reorderedCollectionIds(ids, moved, before), ids);
  }

  const reordered = applyCollectionOrder(collections, null, ["gamma", "alpha", "beta"]);
  assert.deepEqual(
    reordered.map((item) => item.id),
    ["gamma", "child", "alpha", "beta"],
  );
  assert.equal(reordered[1], collections[1]);
  // A length or membership mismatch is refused rather than silently dropping folders.
  assert.equal(applyCollectionOrder(collections, null, ["gamma", "alpha"]), collections);
  assert.equal(applyCollectionOrder(collections, null, ["gamma", "alpha", "child"]), collections);
  assert.deepEqual(
    applyCollectionOrder(collections, "alpha", ["child"]).map((item) => item.id),
    ["alpha", "child", "beta", "gamma"],
  );
});

test("timeline months validate exactly and format without a local-midnight shift", () => {
  assert.equal(validTimelineMonth("2026-01"), "2026-01");
  assert.equal(formatTimelineMonth("2026-01", "en-US"), "January 2026");
  for (const malformed of ["2026", "2026-00", "2026-13", "2200-01", " 2026-01 ", 202601]) {
    assert.equal(validTimelineMonth(malformed), "");
    assert.equal(formatTimelineMonth(malformed, "en-US"), "");
  }
});

test("model variants match only the public parameter id and value", () => {
  const first = {
    parameter_id: "checkpoint",
    value: "v4_int8",
    label: "Fixture V4 INT8",
    released_month: "2026-07",
  };
  const generationSource = {
    base_model: {
      timeline: {
        model_variants: [
          first,
          { parameter_id: "secondary_checkpoint", value: "v4_int8", label: first.label },
        ],
      },
    },
  };

  assert.equal(generationSourceModelVariant(generationSource, "checkpoint", "v4_int8"), first);
  assert.equal(generationSourceModelVariant(generationSource, "checkpoint", first.label), null);
  assert.equal(generationSourceModelVariant(generationSource, "unknown", "v4_int8"), null);
  assert.equal(generationSourceModelVariant(generationSource, "secondary_checkpoint", "v4_int8")?.parameter_id, "secondary_checkpoint");
  assert.doesNotMatch(JSON.stringify(first), /binding|filename|path|safetensors/);
});

test("source model selectors normalize one published fanout parameter into scalar variants", () => {
  const source = {
    model_selectors: [
      {
        parameter_id: "checkpoint",
        label: "Checkpoint",
        default: "v2",
        choices: [
          { value: "v1", label: "Version 1", released_month: "2026-01" },
          { value: "v2", label: "Version 2" },
          { value: "v2", label: "Duplicate ignored" },
        ],
      },
      {
        parameter_id: "refiner",
        label: "Refiner",
        default: "r1",
        choices: [{ value: "r1", label: "Refiner 1" }],
      },
    ],
  };

  assert.deepEqual(
    sourceModelSelectors(source).map((selector) => selector.parameter_id),
    ["checkpoint"],
  );
  assert.deepEqual(normalizeSourceModelSelections(source), { checkpoint: ["v2"] });
  assert.deepEqual(
    normalizeSourceModelSelections(source, { checkpoint: ["missing"] }, { checkpoint: "v1" }),
    { checkpoint: ["v1"] },
  );
  assert.deepEqual(
    sourceModelParameterVariants(source, { checkpoint: ["v2", "v1"] }),
    [{ checkpoint: "v1" }, { checkpoint: "v2" }],
  );
  assert.equal(
    Array.isArray(sourceModelParameterVariants(source, { checkpoint: ["v1", "v2"] })[0].checkpoint),
    false,
  );
});

test("source model selectors derive directly from a canonical checkpoint detail", () => {
  const source = {
    model_selectors: [
      {
        parameter_id: "stale_model",
        label: "Stale model selector",
        default: "stale",
        choices: [{ value: "stale", label: "Stale" }],
      },
      {
        parameter_id: "checkpoint",
        label: "Projected checkpoint label",
        default: "v4_int8",
        choices: [
          {
            value: "v4_int8",
            label: "Projected V4 label",
            released_month: "2026-07",
          },
        ],
      },
    ],
    interface: {
      inputs: [
        {
          id: "checkpoint",
          type: "choice",
          label: "Checkpoint",
          description: "Selects the Moody Krea 2 diffusion checkpoint.",
          semantic_role: "model",
          advanced: true,
          default: "v4_int8",
          choices: [
            { value: "v4_int8", label: "Moody Krea 2 V4 INT8 ConvRot" },
            { value: "v5_bf16", label: "Moody Krea 2 V5 BF16" },
          ],
        },
      ],
    },
  };

  assert.deepEqual(sourceModelSelectors(source), [
    {
      parameter_id: "checkpoint",
      label: "Checkpoint",
      description: "Selects the Moody Krea 2 diffusion checkpoint.",
      default: "v4_int8",
      choices: [
        {
          value: "v4_int8",
          label: "Moody Krea 2 V4 INT8 ConvRot",
          released_month: "2026-07",
        },
        { value: "v5_bf16", label: "Moody Krea 2 V5 BF16" },
      ],
    },
  ]);
});

test("source model selectors ignore projected metadata when detail has no model input", () => {
  assert.deepEqual(
    sourceModelSelectors({
      model_selectors: [
        {
          parameter_id: "stale_model",
          label: "Stale model selector",
          default: "stale",
          choices: [{ value: "stale", label: "Stale" }],
        },
      ],
      interface: {
        inputs: [
          { id: "sampler", type: "choice", label: "Sampler", default: "euler", choices: [] },
        ],
      },
    }),
    [],
  );
});

test("checkpoint tier layouts preserve known order and append new choices to C", () => {
  const a = "cp1_" + "a".repeat(64), b = "cp1_" + "b".repeat(64);
  const selector = { choices: [
    { value: "alpha", checkpoint_id: a }, { value: "beta", checkpoint_id: b },
    { value: "new", checkpoint_id: "cp1_" + "c".repeat(64) },
  ] };
  assert.deepEqual(normalizeCheckpointTierLayout(selector, { A: [b, "removed"], B: [a,b] }),
    { A: ["beta"], B: ["alpha"], C: ["new"], D: [], F: [] });
});

test("voice transcripts insert at or replace the saved text selection", () => {
  assert.deepEqual(insertTranscription("hello world", "brave", 5, 5), {
    value: "hello brave world",
    cursor: 11,
  });
  assert.deepEqual(insertTranscription("paint the daytime sky", "nighttime", 10, 17), {
    value: "paint the nighttime sky",
    cursor: 19,
  });
  assert.deepEqual(insertTranscription("", "  a moonlit lake  ", 0, 0), {
    value: "a moonlit lake",
    cursor: 14,
  });
});

const publishedInterface = {
  inputs: [
    {
      id: "knpv4_1_strength",
      label: "LoRA strength",
      type: "number",
      default: 1,
      minimum: 0,
      maximum: 2,
      step: 0.05,
      group: "Finishing",
      order: 60,
      advanced: true,
    },
    {
      id: "height",
      label: "Height",
      type: "integer",
      default: 1920,
      semantic_role: "height",
      minimum: 16,
      maximum: 2048,
      step: 8,
      group: "Size",
      order: 30,
      advanced: false,
    },
    {
      id: "prompt",
      label: "Prompt",
      type: "string",
      default: "a tree with chickens",
      required: true,
      semantic_role: "positive_prompt",
      group: "Prompt",
      order: 10,
      advanced: false,
    },
    {
      id: "width",
      label: "Width",
      type: "integer",
      default: 1080,
      semantic_role: "width",
      minimum: 16,
      maximum: 2048,
      step: 8,
      group: "Size",
      order: 20,
      advanced: false,
    },
    {
      id: "seed",
      label: "Seed",
      type: "seed",
      default: null,
      default_mode: "random",
      semantic_role: "seed",
      minimum: "0",
      maximum: "9223372036854775807",
      group: "Sampling",
      order: 40,
      advanced: false,
    },
    {
      id: "enable_seedvr2_upscale",
      label: "Enable SeedVR2 upscale",
      type: "boolean",
      default: false,
      group: "Finishing",
      order: 50,
      advanced: false,
    },
  ],
};

test("image controls require an opaque asset and serialize no preview metadata", () => {
  const imageInterface = {
    inputs: [{ id: "reference_image", type: "image", required: true }],
  };
  assert.match(clientValidate(imageInterface, {}).reference_image, /Required/);
  assert.match(
    clientValidate(imageInterface, { reference_image: { preview_url: "/private" } })
      .reference_image,
    /valid image/,
  );
  assert.deepEqual(
    parametersForRequest(imageInterface, {
      reference_image: {
        asset_id: "opaque-asset",
        preview_url: "/api/uploads/opaque-asset/content",
        width: 384,
        height: 640,
        sha256: "diagnostic-only",
      },
    }),
    { reference_image: { asset_id: "opaque-asset" } },
  );
});

test("generations sort by request acceptance time newest first with the API tie-breaker", () => {
  const generations = [
    { id: "older", accepted_at: "2026-07-14T12:00:00.100000Z" },
    { id: "same-a", accepted_at: "2026-07-14T12:00:01.123456Z" },
    { id: "newest", accepted_at: "2026-07-14T12:00:02.000000Z" },
    { id: "same-z", accepted_at: "2026-07-14T12:00:01.123456Z" },
    { id: "microsecond-newer", accepted_at: "2026-07-14T12:00:01.123457Z" },
  ];

  assert.deepEqual(
    sortGenerationsNewestFirst(generations).map((generation) => generation.id),
    ["newest", "microsecond-newer", "same-z", "same-a", "older"],
  );
  assert.deepEqual(generations.map((generation) => generation.id), [
    "older",
    "same-a",
    "newest",
    "same-z",
    "microsecond-newer",
  ]);
});

for (const timezone of ["UTC", "America/Los_Angeles", "Asia/Tokyo"]) {
  test(`legacy and explicit UTC acceptance times sort identically in ${timezone}`, () => {
    const generations = [
      { id: "g1", accepted_at: "2026-09-25T07:11:40.123451" },
      { id: "g2", accepted_at: "2026-09-25T07:11:40.123452" },
      { id: "g3", accepted_at: "2026-09-25T07:11:40.123453" },
      { id: "g4", accepted_at: "2026-09-25T07:11:40.123454Z" },
      { id: "older", accepted_at: "2026-09-25T07:00:00" },
      { id: "same-a", accepted_at: "2026-09-25T07:11:40.123456" },
      { id: "same-m", accepted_at: "2026-09-25T16:11:40.123456+09:00" },
      { id: "same-z", accepted_at: "2026-09-25T00:11:40.123456-07:00" },
      { id: "micro-z-older", accepted_at: "2026-09-25T07:11:40.123458" },
      { id: "micro-a-newer", accepted_at: "2026-09-25T07:11:40.123459" },
      { id: "invalid-a", accepted_at: "invalid-a" },
      { id: "invalid-z", accepted_at: "invalid-z" },
      { id: "missing-a" },
      { id: "missing-z" },
    ];
    const script = `
      import { sortGenerationsNewestFirst } from ${JSON.stringify(new URL("../src/lib.mjs", import.meta.url).href)};
      process.stdout.write(JSON.stringify(sortGenerationsNewestFirst(${JSON.stringify(generations)}).map(item => item.id)));
    `;
    const sorted = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, TZ: timezone }, encoding: "utf8",
    }));
    assert.deepEqual(sorted, ["micro-a-newer", "micro-z-older", "same-z", "same-m", "same-a", "g4", "g3", "g2", "g1", "older", "invalid-z", "invalid-a", "missing-z", "missing-a"]);
  });
}

test("active generation detection covers every non-terminal generation phase", () => {
  for (const status of ["queued", "dispatching", "running", "cancel_requested"]) {
    assert.equal(hasActiveGeneration([{ id: status, status }]), true);
  }
  assert.equal(
    hasActiveGeneration([
      { id: "complete", status: "succeeded" },
      { id: "failed", status: "failed_without_artifacts" },
      { id: "cancelled", status: "cancelled_without_artifacts" },
    ]),
    false,
  );
  assert.equal(hasActiveGeneration([]), false);
});

test("auto-generation fingerprints non-empty Prompt Assistant input for one prepared cycle", () => {
  const refine = autoGenerationPromptAssistantFingerprint({
    sourceKey: "landscape",
    mode: "refine",
    creativeDirection: "cinematic light",
    prompt: "a lighthouse",
    think: true,
  });
  assert.ok(refine);
  assert.notEqual(refine, autoGenerationPromptAssistantFingerprint({
    sourceKey: "landscape", sourceRevision: { workflow_sha256: "republished" },
    mode: "refine", creativeDirection: "cinematic light", prompt: "a lighthouse", think: true,
  }));
  assert.notEqual(refine, autoGenerationPromptAssistantFingerprint({
    sourceKey: "landscape", mode: "refine", creativeDirection: "cinematic light",
    prompt: "a lighthouse", think: true, instructions: "Write in French.",
  }));
  assert.equal(
    autoGenerationPromptAssistantFingerprint({
      sourceKey: "landscape",
      mode: "refine",
      creativeDirection: "   ",
      prompt: "a lighthouse",
    }),
    null,
  );
  assert.notEqual(
    refine,
    autoGenerationPromptAssistantFingerprint({
      sourceKey: "landscape",
      mode: "create",
      creativeDirection: "cinematic light",
      prompt: "a lighthouse",
    }),
  );
  assert.notEqual(
    refine,
    autoGenerationPromptAssistantFingerprint({
      sourceKey: "landscape",
      mode: "refine",
      creativeDirection: "cinematic light",
      prompt: "a mountain",
    }),
  );
  assert.notEqual(
    refine,
    autoGenerationPromptAssistantFingerprint({
      sourceKey: "landscape",
      mode: "refine",
      creativeDirection: "cinematic light",
      prompt: "a lighthouse",
      think: false,
    }),
  );
});

test("the creative-direction border signal invalidates applied text but keeps in-flight composition", () => {
  assert.equal(
    directionSignalNextStatus({ status: "composing", appliedValue: null, currentValue: "a lighthouse" }),
    "composing",
  );
  assert.equal(
    directionSignalNextStatus({ status: "applied", appliedValue: "composed text", currentValue: "composed text" }),
    "applied",
  );
  assert.equal(
    directionSignalNextStatus({ status: "applied", appliedValue: "composed text", currentValue: "composed text, edited" }),
    "idle",
  );
  assert.equal(
    directionSignalNextStatus({ status: "applied", appliedValue: "composed text", currentValue: "recalled prompt" }),
    "idle",
  );
  assert.equal(directionSignalNextStatus({ status: "idle", appliedValue: null, currentValue: "" }), "idle");
  assert.equal(directionSignalNextStatus({ status: "unexpected", appliedValue: "x", currentValue: "x" }), "idle");
});

test("auto-generation retries only recoverable Prompt Assistant failures with bounded backoff", () => {
  for (const code of [
    "ollama_output_budget_exhausted",
    "ollama_generate_unavailable",
    "ollama_generate_transport_error",
    "ollama_generate_timeout",
    "ollama_generate_invalid_json",
    "ollama_unavailable",
  ]) {
    assert.equal(isRetryablePromptAssistantError({ code }), true);
  }
  for (const code of [
    "ollama_invalid_response",
    "ollama_generate_rejected",
    "prompt_refinement_unchanged",
  ]) {
    assert.equal(isRetryablePromptAssistantError({ code }), false);
  }
  assert.equal(AUTO_GENERATE_COMPOSITION_MAX_ATTEMPTS, 3);
  assert.deepEqual(
    [1, 2, 3, 20].map(autoGenerateCompositionRetryDelayMs),
    [1_000, 2_000, 4_000, AUTO_GENERATE_COMPOSITION_RETRY_MAX_MS],
  );
});

const choiceInterface = {
  inputs: [
    {
      id: "lora",
      label: "LoRA",
      type: "choice",
      default: "knp_v4_1",
      semantic_role: "lora",
      advanced: true,
      group: "Advanced",
      order: 55,
      choices: [
        { value: "knp_v4_1", label: "KNP v4.1", default_strength: 1 },
        { value: "knp_v3_1", label: "KNP v3.1", default_strength: 0.5 },
        { value: "knp_v2", label: "KNP v2", default_strength: 1 },
        { value: "mysticxxx_krea2_v1", label: "MysticXXX Krea2 v1", default_strength: 1 },
      ],
    },
    {
      id: "lora_strength",
      label: "LoRA Strength",
      type: "number",
      default: 1,
      semantic_role: "lora",
      minimum: 0,
      maximum: 2,
      step: 0.05,
      advanced: true,
      group: "Advanced",
      order: 60,
    },
  ],
};

test("gallery scale spans compact thumbnails through a full-width card", () => {
  assert.deepEqual(scaleToLayout(100), { full: true, cardWidth: 1200 });
  assert.equal(scaleToLayout(0).cardWidth, 170);
  assert.ok(scaleToLayout(75).cardWidth > scaleToLayout(25).cardWidth);
});

test("a browser's own gallery view round-trips and refuses anything else", () => {
  assert.equal(parseGalleryView(null), null);
  assert.equal(parseGalleryView(""), null);
  assert.equal(parseGalleryView("not json"), null);
  assert.equal(parseGalleryView("[]"), null);
  // Both choices are written together, so half a choice is no choice.
  assert.equal(parseGalleryView(JSON.stringify({ layout: "classic" })), null);
  assert.equal(parseGalleryView(JSON.stringify({ scale: 70 })), null);
  assert.equal(parseGalleryView(JSON.stringify({ layout: "sidebar", scale: 70 })), null);
  assert.equal(parseGalleryView(JSON.stringify({ layout: "classic", scale: "wide" })), null);
  assert.deepEqual(parseGalleryView(formatGalleryView({ layout: "classic", scale: 70 })), { layout: "classic", scale: 70 });
  // A value written by hand or by an older slider is clamped instead of obeyed.
  assert.deepEqual(parseGalleryView(JSON.stringify({ layout: "grouped", scale: "-12" })), { layout: "grouped", scale: 0 });
  assert.deepEqual(parseGalleryView(JSON.stringify({ layout: "grouped", scale: 4_000 })), { layout: "grouped", scale: 100 });
  assert.deepEqual(parseGalleryView(JSON.stringify({ layout: "anything", scale: 45 })), null);
  assert.equal(formatGalleryView({ layout: "classic", scale: 4_000 }), JSON.stringify({ layout: "classic", scale: 100 }));
  // By checkpoint is the third layout a browser may have chosen for itself, and it round-trips like
  // the other two. The name it carried while it grouped by published source names the same slot, so
  // it upgrades; anything else a later or edited storage write claims stays "never chosen".
  assert.deepEqual(parseGalleryView(formatGalleryView({ layout: "checkpoints", scale: 30 })), { layout: "checkpoints", scale: 30 });
  assert.deepEqual(parseGalleryView(JSON.stringify({ layout: "sources", scale: 30 })), { layout: "checkpoints", scale: 30 });
  assert.equal(formatGalleryView({ layout: "sources", scale: 30 }), JSON.stringify({ layout: "checkpoints", scale: 30 }));
  assert.equal(formatGalleryView({ layout: "by-checkpoint", scale: 30 }), JSON.stringify({ layout: "grouped", scale: 30 }));
  assert.equal(normalizeGalleryLayout("checkpoints"), "checkpoints");
  assert.equal(normalizeGalleryLayout("sources"), "checkpoints");
  assert.equal(normalizeGalleryLayout("classic"), "classic");
  assert.equal(normalizeGalleryLayout(undefined), "grouped");
  assert.equal(normalizeGalleryScale(undefined), DEFAULT_GALLERY_SCALE);
  assert.equal(normalizeGalleryScale("62.4"), 62);
});

test("every collection's gallery view is held apart in the browser that chose it", () => {
  // The route key names Home with the reserved root key; a collection id is a UUID, so it can
  // never collide with it.
  assert.equal(galleryViewRouteKey(null), GALLERY_VIEWS_ROOT_KEY);
  assert.equal(galleryViewRouteKey(""), GALLERY_VIEWS_ROOT_KEY);
  assert.equal(galleryViewRouteKey("folder-id"), "folder-id");

  // A payload that is not a JSON object counts as this browser never having chosen.
  assert.equal(parseGalleryViews(null), null);
  assert.equal(parseGalleryViews(""), null);
  assert.equal(parseGalleryViews("not json"), null);
  assert.equal(parseGalleryViews("[]"), null);
  assert.equal(parseGalleryViews('"root"'), null);

  // Each record follows the one-view rules, and an untrusted record drops its own route only:
  // one corrupt collection never discards the others.
  const map = formatGalleryViews({ root: { layout: "classic", scale: 70 }, "folder-a": { layout: "grouped", scale: 30 } });
  assert.deepEqual(parseGalleryViews(map), { root: { layout: "classic", scale: 70 }, "folder-a": { layout: "grouped", scale: 30 } });
  const withCorrupt = JSON.stringify({ root: { layout: "classic", scale: 70 }, "folder-a": { layout: "sidebar", scale: 30 }, "folder-b": { scale: 10 } });
  assert.deepEqual(parseGalleryViews(withCorrupt), { root: { layout: "classic", scale: 70 } });

  // The retired layout name in an entry names the same slot, and a hand-edited scale is clamped.
  assert.deepEqual(parseGalleryViews(JSON.stringify({ "folder-a": { layout: "sources", scale: "42.6" } })), { "folder-a": { layout: "checkpoints", scale: 43 } });
  assert.deepEqual(parseGalleryViews(JSON.stringify({ "folder-a": { layout: "classic", scale: 4_000 } })), { "folder-a": { layout: "classic", scale: 100 } });

  // Writes normalize every record, so a map an older or edited write left behind is rounded on
  // the next read like any other record.
  assert.equal(formatGalleryViews({ root: { layout: "by-checkpoint", scale: 4_000 } }), JSON.stringify({ root: { layout: "grouped", scale: 100 } }));
  assert.deepEqual(parseGalleryViews(formatGalleryViews({ root: { layout: "sources", scale: 55 } })), { root: { layout: "checkpoints", scale: 55 } });
});

test("a dialog's thumbnail size stays on the five percent ladder both dialogs share", () => {
  // The LoRA library and the Demo Reel clamp to the same helper, so a value a browser
  // was left with — an edited one, or one from a wider slider — lands on a step.
  assert.equal(normalizeThumbnailScale(null), 100);
  assert.equal(normalizeThumbnailScale(""), 100);
  assert.equal(normalizeThumbnailScale("anything"), 100);
  assert.equal(normalizeThumbnailScale("130"), 130);
  assert.equal(normalizeThumbnailScale(100), 100);
  assert.equal(normalizeThumbnailScale(132), 130);
  assert.equal(normalizeThumbnailScale(133), 135);
  assert.equal(normalizeThumbnailScale(12), 50);
  assert.equal(normalizeThumbnailScale(4000), 150);
});

test("slideshow selects only the newest fully completed image generation", () => {
  const completed = {
    id: "completed",
    accepted_at: "2026-07-15T12:00:00Z",
    status: "succeeded",
    display_artifact: { kind: "image", state: "final" },
  };
  assert.equal(
    latestCompletedImageGeneration([
      {
        id: "older-completed",
        accepted_at: "2026-07-15T11:00:00Z",
        status: "succeeded",
        display_artifact: { kind: "image", state: "final" },
      },
      completed,
      {
        id: "prototype",
        accepted_at: "2026-07-15T12:02:00Z",
        status: "running",
        display_artifact: { kind: "image", state: "provisional" },
      },
      {
        id: "failed",
        accepted_at: "2026-07-15T12:03:00Z",
        status: "failed_with_artifacts",
        display_artifact: { kind: "image", state: "best_available" },
      },
    ]),
    completed,
  );
  assert.equal(
    latestCompletedImageGeneration([
      {
        id: "no-image",
        accepted_at: "2026-07-15T12:04:00Z",
        status: "succeeded",
        display_artifact: null,
      },
    ]),
    null,
  );
});

test("photo viewer fill zoom anchors overflow at the top of the viewport", () => {
  assert.deepEqual(photoViewerImageLayout(1600, 900, 800, 800), {
    width: 800,
    height: 450,
    fillZoom: 800 / 450,
    fillPanY: 0,
    oneToOneZoom: 2,
  });
  assert.deepEqual(photoViewerImageLayout(900, 1600, 800, 800), {
    width: 450,
    height: 800,
    fillZoom: 800 / 450,
    fillPanY: (800 * (800 / 450) - 800) / 2,
    oneToOneZoom: 2,
  });
  assert.equal(photoViewerImageLayout(0, 1600, 800, 800), null);
});

test("recall immediately replaces source, controls, seed, and submitted prompt state", () => {
  const state = {
    activeProfileId: "newer",
    controls: { "prompt.text": "unsaved", "generation.seed": "random" },
    compositionId: "composition-old",
    promptAssistant: { available: true, message: null },
    fieldErrors: { "prompt.text": "Required" },
    formError: "Invalid",
  };
  const recalled = overwriteWithRecall(state, {
    profile_id: "historical",
    controls: { "prompt.text": "exact final prompt", "generation.seed": 424242 },
    identity: { workflow_version: "1.0.0" },
    prompt_assistant: { mode: "create", creative_direction: "historical direction", model: "m1" },
  });
  assert.equal(recalled.activeProfileId, "historical");
  assert.deepEqual(recalled.controls, {
    "prompt.text": "exact final prompt",
    "generation.seed": 424242,
  });
  assert.equal(recalled.compositionId, null);
  assert.deepEqual(recalled.fieldErrors, {});
  assert.equal(recalled.promptAssistant.available, true);
  assert.equal(recalled.promptAssistant.historicalModel, "m1");
});

test("recall restores creative direction, mode, instructions, and thinking mode", () => {
  const state = {
    activeProfileId: "current",
    controls: { "prompt.text": "draft", "generation.seed": "random" },
    promptAssistant: {
      available: true,
      mode: "create",
      creativeDirection: "current direction",
      think: true,
      instructionOverrides: { create: "current custom instructions" },
      defaultInstructions: { refine: "default refine", create: "default create" },
    },
  };
  const recalled = overwriteWithRecall(state, {
    source_key: "krea",
    parameters: { "prompt.text": "historical prompt" },
    revision: { publication_id: "p1" },
    prompt_assistant: {
      mode: "refine",
      creative_direction: "historical direction",
      instructions: "historical custom instructions",
      thinking_enabled: false,
      model: "ollama-model",
    },
  });
  assert.equal(recalled.promptAssistant.mode, "refine");
  assert.equal(recalled.promptAssistant.creativeDirection, "historical direction");
  assert.equal(recalled.promptAssistant.think, false);
  assert.equal(
    recalled.promptAssistant.instructionOverrides.refine,
    "historical custom instructions",
  );
  // The other mode's override is left untouched.
  assert.equal(
    recalled.promptAssistant.instructionOverrides.create,
    "current custom instructions",
  );
  assert.equal(recalled.promptAssistant.historicalModel, "ollama-model");
});

test("recall restores Creative Direction expectations when the generation recorded them", () => {
  const current = { enabled: false, text: "current line", threshold: 70, maxAttempts: 3 };
  const state = { activeProfileId: "current", controls: { "prompt.text": "draft" }, promptAssistant: { available: true }, expectations: current };
  const recalled = overwriteWithRecall(state, {
    source_key: "krea",
    parameters: { "prompt.text": "historical prompt" },
    prompt_assistant: {
      mode: "refine",
      creative_direction: "warm light",
      expectations: { enabled: true, items: ["Curly red hair", "Golden-hour light"], threshold: 90, max_attempts: 7 },
    },
  });
  assert.deepEqual(recalled.expectations, { enabled: true, text: "Curly red hair\nGolden-hour light", threshold: 90, maxAttempts: 7 });
  // Recalls without expectations leave the panel's expectations unchanged.
  const legacy = overwriteWithRecall(state, {
    source_key: "krea",
    parameters: { "prompt.text": "historical prompt" },
    prompt_assistant: { mode: "refine", creative_direction: "warm light" },
  });
  assert.equal(legacy.expectations, current);
});

test("expectation settings normalize saved, panel, and out-of-range values", () => {
  assert.deepEqual(normalizeExpectationSettings(null), { enabled: false, text: "", threshold: 80, maxAttempts: 5 });
  assert.deepEqual(
    normalizeExpectationSettings({ enabled: true, text: "a\nb", threshold: 150, max_attempts: 0 }),
    { enabled: true, text: "a\nb", threshold: 100, maxAttempts: 1 },
  );
  assert.deepEqual(
    normalizeExpectationSettings({ enabled: "yes", text: 5, threshold: "85", maxAttempts: 2.5 }),
    { enabled: false, text: "", threshold: 85, maxAttempts: 5 },
  );
  assert.equal(normalizeExpectationSettings({ text: "x".repeat(5000) }).text.length, 4000);
});

test("recall preserves the current thinking mode when the recall carries none", () => {
  const state = {
    activeProfileId: "current",
    controls: { "prompt.text": "draft" },
    promptAssistant: { available: true, think: true },
  };
  const recalled = overwriteWithRecall(state, {
    source_key: "krea",
    parameters: { "prompt.text": "historical prompt" },
    prompt_assistant: { mode: "create", creative_direction: "historical direction" },
  });
  assert.equal(recalled.promptAssistant.think, true);
  assert.equal(recalled.promptAssistant.creativeDirection, "historical direction");
});

test("recall leaves Creative Direction and Prompt Generation switched off", () => {
  const state = {
    activeProfileId: "current",
    controls: { "prompt.text": "draft" },
    autoGenerateCreativeDirection: true,
    promptGeneration: {
      enabled: true,
      active_source: "prompt-generator",
      sources: { "prompt-generator": { values: { "prompt.text": "seed" } } },
      previous_assistant_mode: "create",
    },
    promptAssistant: { available: true, mode: "refine" },
  };
  const recalled = overwriteWithRecall(state, {
    source_key: "krea",
    parameters: { "prompt.text": "historical prompt" },
    prompt_assistant: { mode: "create", creative_direction: "historical direction" },
  });
  // Either switch would rewrite the prompt on Generate, so both come back off
  // whatever the recalled generation ran with.
  assert.equal(recalled.autoGenerateCreativeDirection, false);
  assert.equal(recalled.promptGeneration.enabled, false);
  // The prompt generator keeps its configuration, so re-enabling resumes the setup.
  assert.equal(recalled.promptGeneration.active_source, "prompt-generator");
  assert.deepEqual(recalled.promptGeneration.sources, state.promptGeneration.sources);
  assert.equal(recalled.promptGeneration.previous_assistant_mode, "create");
  // With Prompt Generation off, the historical mode survives instead of being forced to refine.
  assert.equal(recalled.promptAssistant.mode, "create");
  assert.equal(recalled.promptAssistant.creativeDirection, "historical direction");
  // A panel state that never carried prompt generation still ends up disabled.
  const bare = overwriteWithRecall({ controls: {} }, { source_key: "krea", parameters: {} });
  assert.equal(bare.autoGenerateCreativeDirection, false);
  assert.deepEqual(bare.promptGeneration, { enabled: false });
});

test("recall never restores a historical runtime and only warns when no worker is free", () => {
  // A removed or offline historical worker is irrelevant: the pool binds a
  // worker to the next image at dispatch.
  for (const configured of [true, false]) {
    const current = { defaultComfyuiInstanceId: "primary" };
    const result = recalledComfyuiInstanceState(current, {
      comfyui_instance_id: "old-worker", comfyui_instance_configured: configured,
      comfyui_instance_available: false, comfyui_pool_available: true,
    });
    assert.deepEqual(result.state, {});
    assert.equal(result.notice, null);
  }
  const exhausted = recalledComfyuiInstanceState({ defaultComfyuiInstanceId: "primary" }, {
    comfyui_instance_id: "old-worker", comfyui_instance_configured: false,
    comfyui_pool_available: false,
    comfyui_instance_warning: "No image worker is currently available.",
  });
  assert.deepEqual(exhausted.state, {});
  assert.match(exhausted.notice, /No image worker/);
  assert.equal(recalledComfyuiInstanceState({ defaultComfyuiInstanceId: "primary" }, {
    comfyui_instance_id: "primary", comfyui_pool_available: true,
  }).notice, null);
});

test("recall preserves the current source and migrates compatible historical metadata when its source is gone", () => {
  const currentContract = {
    inputs: [
      { id: "current_prompt", type: "text", semantic_role: "positive_prompt", default: "" },
      { id: "current_width", type: "integer", semantic_role: "width", default: 512 },
      { id: "current_seed", type: "seed", semantic_role: "seed" },
      { id: "current_style", type: "text", default: "cinematic" },
    ],
  };
  const state = {
    activeSourceKey: "current-source",
    activeProfileId: "current-source",
    parameters: {
      current_prompt: "unsaved",
      current_width: 512,
      current_seed: { mode: "random", value: "" },
      current_style: "watercolor",
    },
    explicitParameterIds: new Set(["current_style"]),
    selectedRevision: { publication_id: "current-revision" },
    promptAssistant: { available: true, message: null },
  };
  const recalled = overwriteWithRecall(
    state,
    {
      source_available: false,
      source_key: "missing-source",
      revision: { publication_id: "historical-revision" },
      parameters: {
        old_prompt: "historical prompt",
        old_width: 1024,
        old_seed: "424242",
      },
      input_definitions: [
        { id: "old_prompt", type: "text", semantic_role: "positive_prompt" },
        { id: "old_width", type: "integer", semantic_role: "width" },
        { id: "old_seed", type: "seed", semantic_role: "seed" },
      ],
    },
    currentContract,
  );
  assert.equal(recalled.activeSourceKey, "current-source");
  assert.equal(recalled.activeProfileId, "current-source");
  assert.deepEqual(recalled.selectedRevision, { publication_id: "current-revision" });
  assert.deepEqual(recalled.parameters, {
    current_prompt: "historical prompt",
    current_width: 1024,
    current_seed: { mode: "fixed", value: "424242" },
    current_style: "watercolor",
  });
  assert.deepEqual(
    new Set(recalled.explicitParameterIds),
    new Set(["current_prompt", "current_width", "current_seed", "current_style"]),
  );
});

test("recall keeps the current seed mode without replacing the recalled value", () => {
  const contract = {
    inputs: [
      { id: "seed", type: "seed" },
      { id: "role_seed", type: "integer", semantic_role: "seed" },
      { id: "prompt", type: "text" },
    ],
  };
  const recalled = {
    seed: { mode: "fixed", value: "424242" },
    role_seed: { mode: "fixed", value: "777" },
    prompt: { mode: "fixed", value: "historical prompt" },
  };
  assert.equal(
    applyRecallSeedMode(
      {
        seed: { mode: "random", value: "old seed" },
        role_seed: { mode: "fixed", value: "old seed" },
        prompt: { mode: "random", value: "current prompt" },
      },
      contract,
      recalled,
    ),
    recalled,
  );
  assert.deepEqual(recalled, {
    seed: { mode: "random", value: "424242" },
    role_seed: { mode: "fixed", value: "777" },
    prompt: { mode: "fixed", value: "historical prompt" },
  });
  assert.deepEqual(parametersForRequest({ inputs: [contract.inputs[0]] }, { seed: recalled.seed }), {});

  const fixed = { seed: { mode: "random", value: "424242" } };
  applyRecallSeedMode({ seed: { mode: "fixed", value: "old seed" } }, contract, fixed);
  assert.deepEqual(fixed.seed, { mode: "fixed", value: "424242" });
  assert.deepEqual(parametersForRequest({ inputs: [contract.inputs[0]] }, fixed), { seed: "424242" });

  for (const current of [undefined, { seed: "random" }, { seed: { mode: "invalid" } }]) {
    const fallback = { seed: { mode: "fixed", value: "424242" } };
    applyRecallSeedMode(current, contract, fallback);
    assert.deepEqual(fallback.seed, { mode: "fixed", value: "424242" });
  }
});

test("contract defaults are cloned and capabilities disable rather than hide controls", () => {
  const contract = {
    controls: [{ id: "size", default: { width: 512, height: 512 } }],
  };
  const defaults = defaultsForContract(contract);
  defaults.size.width = 1024;
  assert.equal(contract.controls[0].default.width, 512);

  const presentation = controlPresentation(
    { capability: "upscale", conditions: [] },
    {},
    { upscale: { available: false, reason: "Model not installed." } },
  );
  assert.equal(presentation.visible, true);
  assert.equal(presentation.enabled, false);
  assert.equal(presentation.reason, "Model not installed.");
});

test("resolution constraints accept contract axis aliases and reject invalid requests", () => {
  const control = {
    id: "size.resolution",
    type: "resolution",
    required: true,
    constraints: {
      minimum_width: 64,
      maximum_width: 2048,
      minimum_height: 64,
      maximum_height: 2048,
      multiple: 8,
      maximum_pixels: 2_000_000,
    },
  };
  assert.deepEqual(resolutionConstraints(control), {
    minimumWidth: 64,
    maximumWidth: 2048,
    minimumHeight: 64,
    maximumHeight: 2048,
    widthStep: 8,
    heightStep: 8,
    multiple: 8,
    maximumPixels: 2_000_000,
  });
  assert.deepEqual(clientValidate({ controls: [control] }, { "size.resolution": { width: 512, height: 512 } }), {});
  assert.match(clientValidate({ controls: [control] }, { "size.resolution": { width: 510, height: 512 } })[control.id], /multiples of 8/);
  assert.match(clientValidate({ controls: [control] }, { "size.resolution": { width: 2048, height: 2048 } })[control.id], /exceeds/);
});

test("resolution presets cover symmetric landscape and portrait sets", () => {
  const presets = resolutionPresets();
  // Ultra-wide is intentionally landscape-only, so symmetry applies to the
  // other groups only.
  const symmetric = RESOLUTION_PRESET_GROUPS.filter((group) => group.label !== "Ultra-wide").flatMap((group) =>
    group.options,
  );
  const landscape = symmetric.filter((preset) => preset.width > preset.height);
  const portrait = symmetric.filter((preset) => preset.width < preset.height);
  assert.equal(landscape.length, portrait.length);
  const swapped = new Set(portrait.map((preset) => `${preset.height}x${preset.width}`));
  for (const preset of landscape) {
    assert.ok(
      swapped.has(`${preset.width}x${preset.height}`),
      `${preset.width} × ${preset.height} should have a portrait counterpart`,
    );
  }
  assert.ok(resolutionPresets().length >= 15);
  for (const preset of presets) {
    assert.ok(preset.width % 8 === 0 && preset.height % 8 === 0, `${preset.label} should be divisible by 8`);
    assert.ok(Math.max(preset.width, preset.height) <= 2048, `${preset.label} should stay within the 2048 long-edge limit`);
  }
  const ultraWideGroup = RESOLUTION_PRESET_GROUPS.find((group) => group.label === "Ultra-wide");
  assert.ok(ultraWideGroup, "an Ultra-wide group should exist");
  assert.deepEqual(
    ultraWideGroup.options.map((option) => `${option.width}x${option.height}`),
    ["1792x768", "1920x800", "2048x880"],
  );
  assert.match(resolutionPresetForValue({ width: 1920, height: 800 }).label, /12:5/);
  assert.deepEqual(resolutionPresetForValue({ width: 1024, height: 1536 }), presets.find((preset) => preset.width === 1024 && preset.height === 1536));
  assert.equal(resolutionPresetForValue({ width: 1025, height: 1536 }), null);
  assert.equal(resolutionPresetForValue({ width: 1024 }), null);
});

test("resolution grid mirrors Resolution Master snapping and live details", () => {
  const control = {
    constraints: {
      minimum_width: 64,
      maximum_width: 2048,
      minimum_height: 64,
      maximum_height: 2048,
      multiple: 8,
    },
  };
  assert.deepEqual(resolutionGridConstraints(control), {
    minimumWidth: 0,
    maximumWidth: 2048,
    minimumHeight: 0,
    maximumHeight: 2048,
    widthStep: 64,
    heightStep: 64,
  });
  const largeGrid = resolutionGridConstraints({ constraints: { maximum: 16384 } });
  assert.equal(largeGrid.maximumWidth, 2048);
  assert.equal(largeGrid.maximumHeight, 2048);
  assert.deepEqual(resolutionGridConstraints({}), largeGrid);
  const mixedGrid = resolutionGridConstraints({
    constraints: { maximum_width: 16384, maximum_height: 2048 },
  });
  assert.equal(mixedGrid.maximumWidth, 2048);
  assert.equal(mixedGrid.maximumHeight, 2048);
  assert.equal(snapResolutionValue(16384, 0, largeGrid.maximumWidth, largeGrid.widthStep), 2048);
  assert.equal(snapResolutionValue(1051, 0, 2048, 64), 1024);
  assert.equal(snapResolutionValue(2029, 0, 2048, 64), 2048);
  assert.deepEqual(resolutionSummary(1024, 1600), {
    width: 1024,
    height: 1600,
    megapixels: "1.64",
    aspectRatio: "16:25",
    text: "1024 × 1600 · 1.64 MP · 16:25",
  });
});

test("recent resolutions storage key is scoped per user and per source", () => {
  assert.equal(recentResolutionKey("u1", "wf_a"), "cif.recent-resolutions.u1.wf_a");
  assert.equal(recentResolutionKey("u1", "wf_b"), "cif.recent-resolutions.u1.wf_b");
  assert.equal(recentResolutionKey(null, "wf_a"), "cif.recent-resolutions.anonymous.wf_a");
  assert.equal(RECENT_RESOLUTIONS_LIMIT, 5);
});

test("loadRecentResolutions validates, dedupes, and caps stored entries", () => {
  assert.deepEqual(loadRecentResolutions(null), []);
  assert.deepEqual(loadRecentResolutions(""), []);
  assert.deepEqual(loadRecentResolutions("not json"), []);
  assert.deepEqual(loadRecentResolutions('{"width":1080,"height":1920}'), []);
  assert.deepEqual(
    loadRecentResolutions(
      JSON.stringify([
        { width: 1080, height: 1920 },
        { width: "1080", height: 1920 },
        { width: 0, height: 512 },
        { width: 1024, height: 1024 },
        { width: 1344, height: 768 },
        { width: 1920, height: 1080 },
        { width: 1536, height: 1024 },
        { width: 2048, height: 2048 },
      ]),
    ),
    [
      { width: 1080, height: 1920 },
      { width: 1024, height: 1024 },
      { width: 1344, height: 768 },
      { width: 1920, height: 1080 },
      { width: 1536, height: 1024 },
    ],
  );
});

test("recordRecentResolution moves the committed value to the front and dedupes by exact WxH", () => {
  let entries = [];
  entries = recordRecentResolution(entries, { width: 1024, height: 1024 });
  entries = recordRecentResolution(entries, { width: 1344, height: 768 });
  entries = recordRecentResolution(entries, { width: 1024, height: 1024 });
  assert.deepEqual(entries, [
    { width: 1024, height: 1024 },
    { width: 1344, height: 768 },
  ]);
  entries = recordRecentResolution(entries, { width: 1080, height: 1920 });
  entries = recordRecentResolution(entries, { width: 1920, height: 1080 });
  entries = recordRecentResolution(entries, { width: 1536, height: 1024 });
  entries = recordRecentResolution(entries, { width: 2048, height: 2048 });
  assert.equal(entries.length, RECENT_RESOLUTIONS_LIMIT);
  assert.deepEqual(entries, [
    { width: 2048, height: 2048 },
    { width: 1536, height: 1024 },
    { width: 1920, height: 1080 },
    { width: 1080, height: 1920 },
    { width: 1024, height: 1024 },
  ]);
  const unchanged = recordRecentResolution(entries, { width: null, height: 768 });
  assert.equal(unchanged, entries);
  const fromNumericStrings = recordRecentResolution(entries, { width: "1080", height: "1920" });
  assert.deepEqual(fromNumericStrings, [
    { width: 1080, height: 1920 },
    { width: 2048, height: 2048 },
    { width: 1536, height: 1024 },
    { width: 1920, height: 1080 },
    { width: 1024, height: 1024 },
  ]);
});

test("removeRecentResolution drops only the exact WxH pair", () => {
  const entries = [
    { width: 1080, height: 1920 },
    { width: 1920, height: 1080 },
    { width: 1024, height: 1024 },
  ];
  assert.deepEqual(removeRecentResolution(entries, 1920, 1080), [
    { width: 1080, height: 1920 },
    { width: 1024, height: 1024 },
  ]);
  assert.deepEqual(removeRecentResolution([], 1024, 1024), []);
  assert.deepEqual(removeRecentResolution(null, 1024, 1024), []);
});

test("session storage keys are scoped per user with an anonymous fallback", () => {
  assert.equal(parameterStateStorageKey("u1"), "cif.parameter-state.u1");
  assert.equal(activeSourceStorageKey("u2"), "cif.active-source.u2");
  assert.equal(controlSectionStorageKey("u3"), "cif.control-sections.u3");
  assert.equal(creativeDirectionStorageKey("u4"), "cif.creative-direction.u4");
  assert.equal(parameterStateStorageKey(null), "cif.parameter-state.anonymous");
  assert.equal(parameterStateStorageKey(undefined), "cif.parameter-state.anonymous");
  assert.equal(activeSourceStorageKey(""), "cif.active-source.anonymous");
});

test("normalizeStoredParameterState keeps well-formed per-source entries and drops the rest", () => {
  assert.deepEqual(normalizeStoredParameterState(null), {});
  assert.deepEqual(normalizeStoredParameterState("not json"), {});
  assert.deepEqual(normalizeStoredParameterState("[1, 2]"), {});
  assert.deepEqual(normalizeStoredParameterState('"wf_a"'), {});
  const stored = {
    wf_a: {
      interface: { inputs: [] },
      revision: { publication_id: "p1" },
      values: { prompt: "kept" },
      explicitInputIds: ["prompt", 7, "seed", ""],
      selectedPreset: "preset-1",
    },
    wf_b: { values: null },
    wf_c: { interface: null, revision: null, values: { seed: { mode: "fixed", value: "42" } } },
  };
  assert.deepEqual(normalizeStoredParameterState(JSON.stringify(stored)), {
    wf_a: {
      interface: { inputs: [] },
      revision: { publication_id: "p1" },
      values: { prompt: "kept" },
      explicitInputIds: ["prompt", "seed"],
      lora_strength_memory: {},
      selectedPreset: "preset-1",
    },
    wf_c: {
      interface: null,
      revision: null,
      values: { seed: { mode: "fixed", value: "42" } },
      explicitInputIds: [],
      lora_strength_memory: {},
      selectedPreset: null,
    },
  });
});

test("normalizeStoredActiveSource only accepts a JSON-encoded source key", () => {
  assert.equal(normalizeStoredActiveSource(null), null);
  assert.equal(normalizeStoredActiveSource(""), null);
  assert.equal(normalizeStoredActiveSource("not json"), null);
  assert.equal(normalizeStoredActiveSource('{"weird":true}'), null);
  assert.equal(normalizeStoredActiveSource('"   "'), null);
  assert.equal(normalizeStoredActiveSource('"wf_a"'), "wf_a");
  assert.equal(normalizeStoredActiveSource(JSON.stringify("local::workflows/x.json")), "local::workflows/x.json");
});

test("normalizeStoredControlSections keeps only boolean section entries", () => {
  assert.deepEqual(normalizeStoredControlSections(null), {});
  assert.deepEqual(normalizeStoredControlSections("nope"), {});
  assert.deepEqual(normalizeStoredControlSections('"wf"'), {});
  assert.deepEqual(
    normalizeStoredControlSections(
      JSON.stringify({ prompt: false, seed: true, "group-loras": "yes", advanced: 1 }),
    ),
    { prompt: false, seed: true },
  );
});

test("normalizeStoredCreativeDirectionDraft falls back to safe defaults", () => {
  assert.deepEqual(normalizeStoredCreativeDirectionDraft(null), {
    creativeDirection: "",
    mode: "refine",
    think: true,
    model: "",
  });
  assert.deepEqual(normalizeStoredCreativeDirectionDraft("corrupt"), {
    creativeDirection: "",
    mode: "refine",
    think: true,
    model: "",
  });
  assert.deepEqual(
    normalizeStoredCreativeDirectionDraft(
      JSON.stringify({ creativeDirection: "a portrait", mode: "create", think: false }),
    ),
    { creativeDirection: "a portrait", mode: "create", think: false, model: "" },
  );
  assert.deepEqual(
    normalizeStoredCreativeDirectionDraft(
      JSON.stringify({ creativeDirection: 9, mode: "weird", think: "yes", model: 4 }),
    ),
    { creativeDirection: "", mode: "refine", think: true, model: "" },
  );
  // A chosen model is part of the same draft, so a reload keeps it until the server answers.
  assert.deepEqual(
    normalizeStoredCreativeDirectionDraft(JSON.stringify({ model: "daisy" })),
    { creativeDirection: "", mode: "refine", think: true, model: "daisy" },
  );
});

test("default open control section kinds are the minimal generation set", () => {
  assert.deepEqual([...DEFAULT_OPEN_CONTROL_SECTION_KINDS].sort(), ["prompt", "resolution", "seed"]);
});

test("published inputs put seed first, then sort by tier, order, group, and id", () => {
  const sorted = sortInterfaceInputs([
    ...publishedInterface.inputs,
    { id: "zeta", type: "string", group: "B", advanced: false },
    { id: "alpha", type: "string", group: "A", advanced: false },
  ]);
  assert.deepEqual(sorted.map((input) => input.id), [
    "seed",
    "prompt",
    "width",
    "height",
    "enable_seedvr2_upscale",
    "alpha",
    "zeta",
    "knpv4_1_strength",
  ]);
});

test("random seeds are omitted and fixed decimal seeds round-trip without Number coercion", () => {
  const values = defaultsForInterface(publishedInterface);
  assert.deepEqual(values.seed, { mode: "random", value: "0" });
  assert.equal(Object.hasOwn(parametersForRequest(publishedInterface, values), "seed"), false);

  values.seed = { mode: "fixed", value: "9223372036854775807" };
  values.private_binding = "must not leave the browser";
  const parameters = parametersForRequest(publishedInterface, values);
  assert.equal(parameters.seed, "9223372036854775807");
  assert.equal(Object.hasOwn(parameters, "private_binding"), false);
  assert.deepEqual(clientValidate(publishedInterface, values), {});

  values.seed.value = "9223372036854775808";
  assert.match(clientValidate(publishedInterface, values).seed, /Maximum/);
});

test("required random seeds submit an explicit sentinel while fixed-mode seeds submit their default", () => {
  const requiredRandom = {
    inputs: [
      {
        id: "seed",
        type: "seed",
        required: true,
        default: null,
        default_mode: "random",
        minimum: "0",
        maximum: "1125899906842624",
      },
    ],
  };
  const randomValues = defaultsForInterface(requiredRandom);
  assert.equal(seedAllowsRandom(requiredRandom.inputs[0]), true);
  assert.deepEqual(parametersForRequest(requiredRandom, randomValues), { seed: "random" });

  const fixed = {
    inputs: [
      {
        id: "seed",
        type: "seed",
        required: true,
        default: "424242",
        default_mode: "fixed",
        minimum: "0",
        maximum: "1125899906842624",
      },
    ],
  };
  assert.equal(seedAllowsRandom(fixed.inputs[0]), false);
  assert.deepEqual(seedFormValue(fixed.inputs[0]), { mode: "fixed", value: "424242" });
  assert.deepEqual(seedFormValue(fixed.inputs[0], { mode: "random", value: "7" }), {
    mode: "fixed",
    value: "424242",
  });
  assert.deepEqual(parametersForRequest(fixed, defaultsForInterface(fixed)), { seed: "424242" });
});

test("latest request gate rejects stale completions and invalidated generations", () => {
  const gate = createLatestRequestGate();
  const first = gate.issue("generation-1");
  const second = gate.issue("generation-1");
  assert.equal(gate.isCurrent("generation-1", first), false);
  assert.equal(gate.isCurrent("generation-1", second), true);

  gate.invalidate("generation-1");
  assert.equal(gate.isCurrent("generation-1", second), false);
  const third = gate.issue("generation-1");
  gate.clear();
  assert.equal(gate.isCurrent("generation-1", third), false);
});

test("published numeric validation enforces integer and step contracts", () => {
  const values = defaultsForInterface(publishedInterface);
  values.width = 1080.5;
  assert.match(clientValidate(publishedInterface, values).width, /whole number/);
  values.width = 1080;
  values.knpv4_1_strength = 1.03;
  assert.match(clientValidate(publishedInterface, values).knpv4_1_strength, /increments of 0.05/);
});

test("integer controls reject values that cannot round-trip as safe JSON numbers", () => {
  const width = publishedInterface.inputs.find((input) => input.id === "width");
  const unsafe = normalizeInputValue(width, "9007199254740993");
  assert.equal(unsafe, "9007199254740993");
  assert.match(clientValidate({ inputs: [width] }, { width: unsafe }).width, /safe whole number/);

  const safe = normalizeInputValue(width, "2048");
  assert.equal(safe, 2048);
  assert.deepEqual(clientValidate({ inputs: [width] }, { width: safe }), {});
});

test("republished sources retain values only when public id and type still match", () => {
  const previous = { inputs: [{ id: "prompt", type: "string" }, { id: "seed", type: "string" }] };
  const values = { prompt: "retained", seed: "old string seed" };
  const reconciled = reconcileInterfaceValues(publishedInterface, values, previous);
  assert.equal(reconciled.prompt, "retained");
  assert.deepEqual(reconciled.seed, { mode: "random", value: "0" });
});

test("values of controls the active workflow does not declare survive being hidden", () => {
  const advanced = {
    inputs: [
      { id: "prompt", label: "Prompt", type: "string", default: "a tree", semantic_role: "positive_prompt" },
      { id: "enable_upscale", label: "Enable Upscale", type: "boolean", default: true, semantic_role: "upscale" },
      { id: "upscale_denoise", label: "Upscale denoise", type: "number", default: 0.18, minimum: 0, maximum: 0.5, step: 0.01, semantic_role: "denoise" },
    ],
  };
  const minimal = { inputs: [structuredClone(advanced.inputs[0])] };
  // Edited values for the two controls only the advanced workflow declares.
  const held = { ...defaultsForInterface(advanced), enable_upscale: false, upscale_denoise: 0.05 };

  // Switching to the workflow that declares neither: it takes what it understands
  // and nothing else, and it never sends the hidden values of its own accord.
  const switched = migrateInterfaceState(
    minimal,
    advanced,
    held,
    ["enable_upscale", "upscale_denoise"],
    defaultsForInterface(minimal),
    [],
    { rejectInvalid: true },
  );
  assert.deepEqual(switched.values, { prompt: "a tree" });
  assert.deepEqual(switched.explicitInputIds, []);
  assert.deepEqual(parametersForRequest(minimal, held), { prompt: "a tree" });

  // Switching back — and every reload of either workflow — restores the held
  // values rather than the published defaults.
  const restored = reconcileInterfaceValues(
    advanced,
    held,
    advanced,
    ["enable_upscale", "upscale_denoise"],
  );
  assert.equal(restored.enable_upscale, false);
  assert.equal(restored.upscale_denoise, 0.05);
});

test("source changes migrate compatible prompt, resolution, seed, and shared controls", () => {
  const source = structuredClone(publishedInterface);
  source.inputs = source.inputs
    .filter((input) => input.id !== "enable_seedvr2_upscale")
    .map((input) => {
      const renamed = {
        prompt: "recalled_prompt",
        width: "recalled_width",
        height: "recalled_height",
        seed: "recalled_seed",
      }[input.id];
      return renamed ? { ...input, id: renamed } : input;
    });
  const target = structuredClone(publishedInterface);
  target.inputs.push({
    id: "target_only",
    label: "Target only",
    type: "string",
    default: "target default",
  });
  const base = {
    ...defaultsForInterface(target),
    prompt: "stale target prompt",
    target_only: "remembered target value",
  };
  const migrated = migrateInterfaceState(
    target,
    source,
    {
      recalled_prompt: "recalled final prompt",
      recalled_width: 1024,
      recalled_height: 1600,
      recalled_seed: { mode: "fixed", value: "424242" },
    },
    ["recalled_prompt", "recalled_width", "recalled_height", "recalled_seed"],
    base,
    ["target_only"],
  );

  assert.equal(migrated.values.prompt, "recalled final prompt");
  assert.equal(migrated.values.width, 1024);
  assert.equal(migrated.values.height, 1600);
  assert.deepEqual(migrated.values.seed, { mode: "fixed", value: "424242" });
  assert.equal(migrated.values.target_only, "remembered target value");
  assert.deepEqual(new Set(migrated.explicitInputIds), new Set([
    "prompt",
    "width",
    "height",
    "seed",
    "target_only",
  ]));
});

test("source changes keep destination defaults for incompatible and ambiguous controls", () => {
  const source = {
    inputs: [
      { id: "old_choice", type: "choice", semantic_role: "style", choices: [{ value: "old" }] },
      { id: "first_toggle", type: "boolean", semantic_role: "feature_toggle" },
      { id: "second_toggle", type: "boolean", semantic_role: "feature_toggle" },
    ],
  };
  const target = {
    inputs: [
      {
        id: "new_choice",
        type: "choice",
        semantic_role: "style",
        default: "new",
        choices: [{ value: "new" }],
      },
      { id: "toggle", type: "boolean", semantic_role: "feature_toggle", default: false },
    ],
  };
  const migrated = migrateInterfaceState(
    target,
    source,
    { old_choice: "old", first_toggle: true, second_toggle: true },
    ["old_choice", "first_toggle", "second_toggle"],
  );
  assert.deepEqual(migrated, {
    values: { new_choice: "new", toggle: false },
    explicitInputIds: [],
  });
});

function twinWorkflowInterface() {
  return {
    inputs: [
      ...structuredClone(publishedInterface.inputs),
      {
        id: "checkpoint",
        label: "Checkpoint",
        type: "choice",
        semantic_role: "checkpoint",
        default: "v4_int8",
        choices: [
          { value: "v4_int8", label: "V4 INT8" },
          { value: "v5_bf16", label: "V5 BF16" },
        ],
      },
      {
        id: "style",
        label: "Style",
        type: "choice",
        semantic_role: "style",
        default: "soft",
        choices: [
          { value: "soft", label: "Soft", default_strength: 0.5 },
          { value: "hard", label: "Hard", default_strength: 1 },
        ],
      },
      { id: "style_strength", label: "Style strength", type: "number", semantic_role: "style", minimum: 0, maximum: 2, step: 0.05, default: 0.5 },
      { id: "guidance", label: "Guidance", type: "number", minimum: 1, maximum: 10, step: 0.5, default: 4 },
      { id: "reference_image", label: "Reference", type: "image" },
      {
        id: "loras",
        label: "LoRAs",
        type: "lora_stack",
        semantic_role: "lora",
        items: [
          { id: "a", label: "Alpha", lora_identity: `lr1_${"a".repeat(64)}` },
          { id: "b", label: "Beta", lora_identity: `lr1_${"b".repeat(64)}` },
        ],
        default: [{ id: "a", strength: 0 }, { id: "b", strength: 0 }],
        minimum: 0,
        maximum: 2,
        step: 0.05,
      },
    ],
  };
}

test("switching between twin workflows keeps every control-panel value", () => {
  const contract = twinWorkflowInterface();
  const previous = {
    ...defaultsForInterface(contract),
    prompt: "harbor at dusk",
    width: 1280,
    height: 960,
    seed: { mode: "fixed", value: "987654321" },
    enable_seedvr2_upscale: true,
    knpv4_1_strength: 1.35,
    checkpoint: "v5_bf16",
    style: "hard",
    style_strength: 1.4,
    guidance: 6.5,
    reference_image: { asset_id: "asset-1" },
    loras: [{ id: "b", strength: 1.25 }, { id: "a", strength: 0 }],
  };
  const previousExplicit = Object.keys(previous).filter((id) => id !== "enable_seedvr2_upscale");
  const own = {
    ...defaultsForInterface(contract),
    prompt: "last time in the other workflow",
    width: 512,
    checkpoint: "v4_int8",
    guidance: 2,
    loras: [{ id: "a", strength: 0.7 }, { id: "b", strength: 0 }],
  };
  const migrated = migrateInterfaceState(
    contract,
    structuredClone(contract),
    previous,
    previousExplicit,
    own,
    ["prompt", "width", "guidance", "enable_seedvr2_upscale"],
    { rejectInvalid: true },
  );
  assert.deepEqual(migrated.values, previous);
  assert.deepEqual(new Set(migrated.explicitInputIds), new Set(previousExplicit));
  assert.deepEqual(clientValidate(contract, migrated.values), {});
});

test("source changes fall back to the destination's own value where it rejects a carried one", () => {
  const source = twinWorkflowInterface();
  const target = twinWorkflowInterface();
  const guidance = target.inputs.find((input) => input.id === "guidance");
  guidance.maximum = 5;
  target.inputs.find((input) => input.id === "width").maximum = 1024;
  const seed = target.inputs.find((input) => input.id === "seed");
  seed.maximum = "1000";
  const previous = {
    ...defaultsForInterface(source),
    prompt: "carried prompt",
    width: 1280,
    seed: { mode: "fixed", value: "987654321" },
    guidance: 6.5,
    checkpoint: "v5_bf16",
  };
  const own = { ...defaultsForInterface(target), width: 768, guidance: 3, seed: { mode: "fixed", value: "42" } };
  const migrated = migrateInterfaceState(
    target,
    source,
    previous,
    ["prompt", "width", "seed", "guidance", "checkpoint"],
    own,
    ["seed"],
    { rejectInvalid: true },
  );
  assert.equal(migrated.values.prompt, "carried prompt");
  assert.equal(migrated.values.checkpoint, "v5_bf16");
  assert.equal(migrated.values.width, 768);
  assert.equal(migrated.values.guidance, 3);
  assert.deepEqual(migrated.values.seed, { mode: "fixed", value: "42" });
  assert.deepEqual(new Set(migrated.explicitInputIds), new Set(["prompt", "checkpoint", "seed"]));
  assert.deepEqual(clientValidate(target, migrated.values), {});
  // Without the option (recall of an unavailable source) values carry unchanged.
  const unchecked = migrateInterfaceState(target, source, previous, ["width"], own, []);
  assert.equal(unchecked.values.width, 1280);
  // A carried value is kept when the destination's own value is no better.
  const invalidOwn = migrateInterfaceState(target, source, previous, ["width"], { ...own, width: 4000 }, [], { rejectInvalid: true });
  assert.equal(invalidOwn.values.width, 1280);
});

function checkpointSource(choices, parameterId = "checkpoint") {
  return {
    model_selectors: [{ parameter_id: parameterId, choices: choices.map(([value, checkpoint_id]) => ({ value, label: value, checkpoint_id })) }],
    interface: {
      inputs: [{
        id: parameterId,
        type: "choice",
        semantic_role: "checkpoint",
        default: choices[0][0],
        choices: choices.map(([value]) => ({ value, label: value })),
      }],
    },
  };
}

test("checkpoint selections follow the shared checkpoint identity, then the public value", () => {
  const cp = (character) => `cp1_${character.repeat(64)}`;
  const from = checkpointSource([["v4", cp("1")], ["v5", cp("2")], ["only_here", cp("3")], ["tyjr", cp("4")]]);
  const to = checkpointSource([["v4_int8", cp("1")], ["tyjr", cp("9")], ["x", cp("5")]], "model");
  assert.deepEqual(
    mapModelSelections(from, { checkpoint: ["tyjr", "only_here", "v4", "v4"] }, to),
    { model: ["tyjr", "v4_int8"] },
  );
  assert.equal(mapModelChoiceValue(from, to, "v4"), "v4_int8");
  assert.equal(mapModelChoiceValue(from, to, "tyjr"), "tyjr");
  assert.equal(mapModelChoiceValue(from, to, "only_here"), null);
  assert.equal(mapModelSelections(from, { checkpoint: ["only_here"] }, to), null);
  assert.equal(mapModelSelections(from, { checkpoint: [] }, to), null);
  assert.equal(mapModelSelections(from, { checkpoint: ["v4"] }, { interface: { inputs: [] } }), null);
  assert.equal(mapModelSelections({ interface: { inputs: [] } }, {}, to), null);
  // Identical workflows map one-to-one in the selected order.
  assert.deepEqual(mapModelSelections(from, { checkpoint: ["v5", "v4"] }, structuredClone(from)), { checkpoint: ["v5", "v4"] });
});

test("recent resolutions carry only into a source with a resolution control that accepts them", () => {
  const recents = [{ width: 1280, height: 960 }, { width: 2048, height: 512 }, { width: 1001, height: 1000 }];
  const pair = twinWorkflowInterface();
  pair.inputs.find((input) => input.id === "width").maximum = 1536;
  assert.deepEqual(recentResolutionsForInterface(recents, pair), [{ width: 1280, height: 960 }]);
  assert.deepEqual(recentResolutionsForInterface([], pair), []);
  const hidden = twinWorkflowInterface();
  for (const input of hidden.inputs) if (["width", "height"].includes(input.id)) input.conditions = [{ when: { input: "prompt", equals: "never" }, effect: "hidden" }];
  assert.equal(recentResolutionsForInterface(recents, hidden).length, 2);
  const composite = {
    inputs: [{ id: "size", type: "resolution", constraints: { minimum: 64, maximum: 1600, multiple: 64 } }],
  };
  assert.deepEqual(recentResolutionsForInterface(recents, composite), [{ width: 1280, height: 960 }]);
  assert.equal(recentResolutionsForInterface(recents, { inputs: [{ id: "prompt", type: "string" }] }), null);
});

test("choice defaults and requests use stable public values", () => {
  const values = defaultsForInterface(choiceInterface);
  assert.deepEqual(values, { lora: "knp_v4_1", lora_strength: 1 });
  assert.deepEqual(clientValidate(choiceInterface, values), {});
  assert.deepEqual(parametersForRequest(choiceInterface, values), values);

  values.lora = "knp_v3_1";
  const initialized = applyChoiceStrengthDefaults(choiceInterface, values, ["lora"], "lora");
  assert.deepEqual(initialized, { lora: "knp_v3_1", lora_strength: 0.5 });
  assert.deepEqual(parametersForRequest(choiceInterface, initialized), initialized);
});

test("choice validation rejects empty, labeled, unknown, and private-looking values", () => {
  const required = {
    inputs: [{ ...choiceInterface.inputs[0], required: true }],
  };
  assert.match(clientValidate(required, { lora: null }).lora, /Required/);
  assert.match(clientValidate(required, { lora: "" }).lora, /knp_v4_1/);
  for (const value of ["", "KNP v3.1", "unknown", "Krea2/KNPV4.1_pre.safetensors"]) {
    const error = clientValidate(choiceInterface, { lora: value }).lora;
    assert.match(error, /knp_v4_1/);
    assert.doesNotMatch(error, /safetensors|Krea2\//);
  }
});

test("choice strength hints initialize companions without replacing explicit overrides", () => {
  assert.equal(choiceStrengthCompanion(choiceInterface, choiceInterface.inputs[0]).id, "lora_strength");
  const selected = { lora: "knp_v3_1", lora_strength: 1 };
  assert.equal(
    applyChoiceStrengthDefaults(choiceInterface, selected, ["lora"], "lora").lora_strength,
    0.5,
  );
  assert.equal(
    applyChoiceStrengthDefaults(
      choiceInterface,
      { ...selected, lora_strength: 0.7 },
      ["lora", "lora_strength"],
      "lora",
    ).lora_strength,
    0.7,
  );

  const withoutHint = structuredClone(choiceInterface);
  delete withoutHint.inputs[0].choices[1].default_strength;
  assert.equal(
    applyChoiceStrengthDefaults(withoutHint, selected, ["lora"], "lora").lora_strength,
    1,
  );

  const semanticFallback = structuredClone(choiceInterface);
  semanticFallback.inputs[1].id = "model_weight";
  assert.equal(
    choiceStrengthCompanion(semanticFallback, semanticFallback.inputs[0]).id,
    "model_weight",
  );
  const ambiguousChoices = structuredClone(semanticFallback);
  ambiguousChoices.inputs.push({
    ...structuredClone(ambiguousChoices.inputs[0]),
    id: "secondary_lora",
  });
  assert.equal(choiceStrengthCompanion(ambiguousChoices, ambiguousChoices.inputs[0]), null);
  assert.equal(choiceStrengthCompanion(ambiguousChoices, ambiguousChoices.inputs[2]), null);
  const mismatchedExact = structuredClone(choiceInterface);
  mismatchedExact.inputs[1].semantic_role = "unrelated_strength";
  assert.equal(choiceStrengthCompanion(mismatchedExact, mismatchedExact.inputs[0]), null);
  semanticFallback.inputs.push({ id: "clip_weight", type: "number", semantic_role: "lora" });
  assert.equal(choiceStrengthCompanion(semanticFallback, semanticFallback.inputs[0]), null);
});

test("choice reconciliation retains only values still declared by the current publication", () => {
  const previous = structuredClone(choiceInterface);
  const retained = reconcileInterfaceValues(
    choiceInterface,
    { lora: "knp_v3_1", lora_strength: 0.7 },
    previous,
    ["lora", "lora_strength"],
  );
  assert.deepEqual(retained, { lora: "knp_v3_1", lora_strength: 0.7 });

  const republished = structuredClone(choiceInterface);
  republished.inputs[0].default = "knp_v2";
  republished.inputs[0].choices = republished.inputs[0].choices.filter(
    (option) => option.value !== "knp_v3_1",
  );
  const reset = reconcileInterfaceValues(
    republished,
    { lora: "knp_v3_1", lora_strength: 1 },
    previous,
    ["lora"],
  );
  assert.deepEqual(reset, { lora: "knp_v2", lora_strength: 1 });
  assert.equal(
    reconcileInterfaceValues(choiceInterface, { lora: null }, null).lora,
    "knp_v4_1",
  );

  const changedType = structuredClone(previous);
  changedType.inputs[0].type = "string";
  assert.equal(
    reconcileInterfaceValues(choiceInterface, { lora: "knp_v2" }, changedType).lora,
    "knp_v4_1",
  );
});


test("event refresh queue bounds concurrency, coalesces running keys and clears pending work", async () => {
  const calls = [];
  const releases = new Map();
  const queue = createCoalescedTaskQueue((key, value) => {
    calls.push([key, value]);
    return new Promise((resolve) => releases.set(key, resolve));
  }, 2);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  queue.enqueue("a", 1);
  queue.enqueue("b", 1);
  queue.enqueue("c", 1);
  await settle();
  assert.deepEqual(calls, [["a", 1], ["b", 1]]);
  queue.enqueue("a", 2);
  queue.enqueue("a", 3);
  releases.get("a")();
  await settle();
  assert.deepEqual(calls, [["a", 1], ["b", 1], ["c", 1]]);
  releases.get("c")();
  await settle();
  assert.deepEqual(calls.at(-1), ["a", 3]);
  queue.enqueue("d", 1);
  queue.clear();
  releases.get("a")();
  releases.get("b")();
  await settle();
  assert.equal(calls.some(([key]) => key === "d"), false);
  queue.enqueue("e", 1);
  queue.clear();
  await settle();
  assert.equal(calls.some(([key]) => key === "e"), false);
});

test("generation quantity clamps into the supported range", () => {
  assert.equal(MIN_GENERATION_QUANTITY, 1);
  assert.equal(MAX_GENERATION_QUANTITY, 16);
  assert.equal(clampGenerationQuantity("3"), 3);
  assert.equal(clampGenerationQuantity(0), 1);
  assert.equal(clampGenerationQuantity(-4), 1);
  assert.equal(clampGenerationQuantity(17), 16);
  assert.equal(clampGenerationQuantity("999"), 16);
  assert.equal(clampGenerationQuantity(""), 1);
  assert.equal(clampGenerationQuantity(null), 1);
  assert.equal(clampGenerationQuantity(undefined), 1);
  assert.equal(clampGenerationQuantity("1abc"), 1);
  assert.equal(clampGenerationQuantity("007"), 7);
  assert.equal(clampGenerationQuantity("16"), 16);
});

test("Creative Direction placeholder detection finds template slots only", () => {
  const production = "Rules:\n3. New pose: [DESCRIBE THE NEW POSE HERE — stance, both hand positions, body angle, head and gaze direction]\n4. Preserve";
  assert.equal(creativeDirectionPlaceholder(production), "[DESCRIBE THE NEW POSE HERE — stance, both hand positions, body angle, head and gaze direction]");
  assert.equal(creativeDirectionPlaceholder("Lighting: [TODO]"), "[TODO]");
  assert.equal(creativeDirectionPlaceholder("Add [tbd later] detail"), "[tbd later]");
  for (const ordinary of ["", null, "Make it snow.", "Keep the [blue] scarf", "Where is she [there, by the door]", "[stance and gaze]"]) {
    assert.equal(creativeDirectionPlaceholder(ordinary), null, String(ordinary));
  }
  assert.equal(creativeDirectionWarningText("Make it snow."), "");
  assert.match(creativeDirectionWarningText(production), /^Creative Direction contains an unfilled placeholder: “\[DESCRIBE THE NEW POSE HERE — stance, both hand positions, body angle, head an…\]”\./);
});

const publishedMoodyCatalog = [
  "Moody Krea2 Advanced v1",
  "Moody Krea2 i2i 4KHD v1",
  "Moody Krea2 Minimal v1",
  "Moody Krea2 Primer v1",
  "Moody Krea2 Simple v2",
].map((display_name, index) => ({
  source_key: `moody-${index}`,
  display_name,
  available: true,
  generation_source: {
    generation_type: display_name.includes("4KHD") ? "image_to_image" : "text_to_image",
    dimension_policy: display_name.includes("4KHD") ? "source_image" : "explicit",
    tags: display_name === "Moody Krea2 Minimal v1"
      ? ["krea2", "prompt_guided", "text_to_image"]
      : ["krea2", "detailer", "ultimate_sd_upscale", ...(display_name.includes("4KHD") ? ["model_upscale", "seedvr2"] : [])],
  },
  technical_inventory: {
    node_counts: { compiled_api: { "Moody Krea2 Advanced v1": 77, "Moody Krea2 i2i 4KHD v1": 90, "Moody Krea2 Minimal v1": 19, "Moody Krea2 Primer v1": 72, "Moody Krea2 Simple v2": 67 }[display_name] },
    upscalers: display_name === "Moody Krea2 Minimal v1" ? [] : [{ artifact: "4x-UltraSharp" }, ...(display_name.includes("4KHD") ? [{ artifact: "SeedVR2" }] : [])],
    samplers: [{ class_type: "KSampler" }],
  },
}));

test("the workflow row runs from the most advanced pipeline to the simplest", () => {
  // The API hands over the catalog in display-name order; the row is a
  // capability ladder, so the published order must not leak through.
  assert.deepEqual(
    orderWorkflowsByCapability(publishedMoodyCatalog).map((source) => source.display_name),
    [
      "Moody Krea2 i2i 4KHD v1",
      "Moody Krea2 Advanced v1",
      "Moody Krea2 Primer v1",
      "Moody Krea2 Simple v2",
      "Moody Krea2 Minimal v1",
    ],
  );
  assert.deepEqual(
    orderWorkflowsByCapability(publishedMoodyCatalog).map((source) => workflowCapability(source).label),
    ["Highest quality", "Advanced", "Balanced", "Fast", "Simplest"],
  );
});

test("workflow ranking is stable for the order the catalog arrives in", () => {
  const forward = orderWorkflowsByCapability(publishedMoodyCatalog).map((source) => source.source_key);
  const reversed = orderWorkflowsByCapability([...publishedMoodyCatalog].reverse()).map((source) => source.source_key);
  assert.deepEqual(reversed, forward);
});

test("a workflow whose name claims no rung is placed by the pipeline it publishes", () => {
  const unranked = (display_name, compiled_api, upscalers) => ({
    display_name,
    technical_inventory: { node_counts: { compiled_api }, upscalers: Array.from({ length: upscalers }, () => ({})) },
  });
  const ordered = orderWorkflowsByCapability([
    unranked("Moody Krea2 Widget v1", 50, 0),
    unranked("Moody Krea2 Gadget v1", 60, 1),
    unranked("Moody Krea2 Minimal v1", 19, 0),
    unranked("Moody Krea2 i2i 4KHD v1", 90, 2),
  ]).map((source) => source.display_name);
  assert.deepEqual(ordered, [
    "Moody Krea2 i2i 4KHD v1",
    "Moody Krea2 Gadget v1",
    "Moody Krea2 Widget v1",
    "Moody Krea2 Minimal v1",
  ]);
});

test("published tags never out-rank a workflow name", () => {
  // Nearly every Moody publication ships ultimate_sd_upscale; reading tags
  // would lift the simplest workflows to the top of the row.
  assert.deepEqual(
    ["Moody Krea2 Minimal v1", "Moody Krea2 i2i 4KHD v1"]
      .map((name) => publishedMoodyCatalog.find((source) => source.display_name === name))
      .sort((a, b) => workflowCapability(b).rank - workflowCapability(a).rank)
      .map((source) => source.display_name),
    ["Moody Krea2 i2i 4KHD v1", "Moody Krea2 Minimal v1"],
  );
});

test("workflow buttons shorten only what the siblings share", () => {
  const names = orderWorkflowsByCapability(publishedMoodyCatalog);
  assert.deepEqual(
    names.map((source) => workflowShortName(source, names)),
    ["i2i 4KHD", "Advanced", "Primer", "Simple", "Minimal"],
  );
  // A foreign family shares no prefix, so its published name stays intact.
  const mixed = [...names, { source_key: "other", display_name: "Other Family Turbo v3" }];
  assert.equal(workflowShortName(mixed[mixed.length - 1], mixed), "Other Family Turbo v3");
  assert.equal(workflowShortName(publishedMoodyCatalog[0], publishedMoodyCatalog.slice(0, 1)), "Moody Krea2 Advanced v1");
  // Siblings that merely start with the same letter share no word, so nothing
  // is taken away from either name.
  const near = [
    { display_name: "Primary Workflow" },
    { display_name: "Prompt Lab" },
  ];
  assert.deepEqual(
    near.map((source) => workflowShortName(source, near)),
    ["Primary Workflow", "Prompt Lab"],
  );
});

test("the workflow caption states the pipeline facts behind its place in the row", () => {
  const [highest] = orderWorkflowsByCapability(publishedMoodyCatalog);
  const simplest = publishedMoodyCatalog.find((source) => source.display_name === "Moody Krea2 Minimal v1");
  // The 4K image-to-image pipeline publishes twice the upscaling stages and a
  // SeedVR2 stage, so it reads as an order of magnitude slower than Minimal.
  assert.equal(workflowPipelineSummary(highest), "~2m 28s · 90 nodes · 2 upscales");
  assert.equal(workflowPipelineSummary(simplest), "~17s · 19 nodes · 0 upscales");
  const seconds = (source) => {
    const [, minutes, rest] = workflowPipelineSummary(source).match(/^~(?:(\d+)m )?(\d+)s/);
    return Number(minutes || 0) * 60 + Number(rest);
  };
  // The caption's whole job is the comparison the row is asking you to make.
  assert.ok(seconds(highest) >= seconds(simplest) * 5, `${seconds(highest)}s vs ${seconds(simplest)}s`);
  assert.equal(workflowPipelineSummary({ display_name: "Legacy" }), "");
});
