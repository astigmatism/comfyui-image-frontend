import assert from "node:assert/strict";
import test from "node:test";

import {
  activeGenerationEta,
  assistantModelChoice,
  cardActionsMarkup,
  collectionDeleteDialogMarkup,
  controlSectionKeysWithErrors,
  collectionDialogMarkup,
  collectionTileMarkup,
  collectionThumbnailsHidden,
  controlMarkup,
  detailMarkup,
  formatGenerationDuration,
  formatGenerationEta,
  formatNextInCountdown,
  galleryCardMarkup,
  galleryMarkup,
  generationPanelMarkup,
  generationSubmissionDisabled,
  generationButtonPresentation,
  promptGenerationButtonPresentation,
  generationButtonContentMarkup,
  automationStatusMarkup,
  creativeDirectionWarningMarkup,
  serverControlsMarkup,
  generationProgressMarkup,
  generationActivityMarkup,
  generationActivityTitle,
  imagePoolWorkers,
  imageWorkerPoolLabel,
  imageWorkerPoolTooltip,
  collectionCountMarkup,
  shellMarkup,
  passwordChangeMarkup,
  photoViewerMarkup,
  promptAssistantModelNotice,
  promptAssistantModelNoticeMarkup,
  promptAssistantModelMarkup,
  promptAssistantModelOptionsMarkup,
  promptEditorMarkup,
  promptPipelineMarkup,
  moveDialogMarkup,
  renderCollectionBar,
  serviceBannerMarkup,
  sourcePickerDialogMarkup,
} from "../src/render.mjs";
import { collectionDepthMessage, MAX_COLLECTION_DEPTH } from "../src/lib.mjs";

const promptControl = {
  id: "prompt.text",
  label: "Positive prompt",
  type: "multiline_string",
  tier: "basic",
  required: true,
  default: "",
  bindings: [],
};

const contract = {
  controls: [
    promptControl,
    {
      id: "sampling.steps",
      label: "Steps",
      type: "integer",
      tier: "advanced",
      default: 8,
      constraints: { minimum: 1, maximum: 50 },
      bindings: [],
    },
  ],
  presets: [],
  capability_states: {},
};

const publishedInterface = {
  inputs: [
    {
      id: "knpv4_1_strength",
      label: "LoRA strength",
      description: "Core LoRA strength.",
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
      id: "seed",
      label: "Seed",
      description: "Use random or enter an exact seed.",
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
      id: "prompt",
      label: "Prompt",
      description: "Describe the image.",
      type: "string",
      default: "a tree with chickens",
      required: true,
      semantic_role: "positive_prompt",
      group: "Prompt",
      order: 10,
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
    {
      id: "height",
      label: "Height",
      type: "integer",
      semantic_role: "height",
      default: 1920,
      minimum: 16,
      maximum: 2048,
      step: 8,
      group: "Size",
      order: 30,
      advanced: false,
    },
    {
      id: "width",
      label: "Width",
      type: "integer",
      semantic_role: "width",
      default: 1080,
      minimum: 16,
      maximum: 2048,
      step: 8,
      group: "Size",
      order: 20,
      advanced: false,
    },
  ],
  outputs: [
    { id: "base", role: "preview", kind: "image", cardinality: "many" },
    { id: "second_pass", role: "comparison", kind: "image", cardinality: "many" },
    { id: "final", role: "final", kind: "image", cardinality: "many" },
  ],
  unmapped_outputs_policy: "collect",
};

const publishedSource = {
  source_key: "local::workflows/comfyui-image-frontend/Krea 2 NSFW V4.json",
  display_name: "Krea 2 NSFW V4",
  instance_id: "local",
  readiness: "ready",
  available: true,
  cached: false,
  warnings: [],
  revision: {
    publication_id: "publication-1",
    workflow_sha256: "workflow-hash",
    api_sha256: "api-hash",
    manifest_sha256: "manifest-hash",
  },
};

test("published image input renders a required computer-and-gallery drop target", () => {
  const image = {
    id: "reference_image",
    type: "image",
    label: "Reference Image",
    description: "Guides the edit.",
    required: true,
    media: {
      accepted_mime_types: ["image/png", "image/jpeg", "image/webp"],
      max_bytes: 20 * 1024 * 1024,
      max_width: 8192,
      max_height: 8192,
      animated: false,
    },
  };
  const empty = controlMarkup(image, {}, { inputs: [image] });
  assert.match(empty, /data-image-drop-control="reference_image"/);
  assert.match(empty, /Drop an image here/);
  assert.match(empty, /From your computer or the gallery/);
  assert.match(empty, />Browse<input/);
  assert.match(empty, /image-input-actions is-single/);
  assert.match(empty, /accept="image\/png,image\/jpeg,image\/webp"/);
  assert.doesNotMatch(empty, /Guides the edit\.|20 MB|8192 × 8192 px|help-text|role="tooltip"/);
  assert.doesNotMatch(empty, /fixture\.png/);

  const selected = controlMarkup(
    image,
    {
      reference_image: {
        asset_id: "owned-asset",
        preview_url: "/api/uploads/owned-asset/content",
        width: 384,
        height: 640,
        name: "portrait.png",
      },
    },
    { inputs: [image] },
  );
  assert.match(selected, /portrait\.png/);
  assert.match(selected, /384 × 640/);
  assert.match(selected, /data-clear-upload="reference_image"/);
  assert.match(
    selected,
    /image-input-details[\s\S]*?portrait\.png[\s\S]*?384 × 640[\s\S]*?image-input-actions[\s\S]*?Browse[\s\S]*?Remove/,
  );
  assert.doesNotMatch(
    selected.match(/<div class="image-input-selection">[\s\S]*?<\/div>\s*<\/div>/)?.[0] || "",
    /data-clear-upload/,
  );
});

test("published image input uses its section title as the only visible label", () => {
  const image = {
    id: "reference_image",
    type: "image",
    label: "Reference Image",
    required: true,
  };
  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    sources: [publishedSource],
    activeSourceKey: publishedSource.source_key,
    sourceCatalogStatus: "ready",
    sourceDetailLoading: false,
    parameters: {},
    fieldErrors: {},
    formError: null,
  };

  const html = generationPanelMarkup(state, publishedSource, { inputs: [image] });

  assert.match(html, /class="control-section-title">Reference Image/);
  assert.match(html, /<legend class="visually-hidden">Reference Image/);
  assert.doesNotMatch(html, /<legend>Reference Image/);
});

test("controlSectionKeysWithErrors maps errors to their collapsible section keys", () => {
  const image = { id: "reference_image", type: "image", label: "Reference Image", required: true };
  const iterations = { id: "iterations", type: "int", label: "Iterations", group: "Basic" };
  const prompt = { id: "prompt.text", type: "prompt", label: "Prompt", required: true };
  const lora = { id: "lora", type: "text", label: "LoRA", group: "LoRAs" };
  const contract = { inputs: [prompt, image, iterations, lora] };

  assert.deepEqual(controlSectionKeysWithErrors(contract, {}), []);
  assert.deepEqual(controlSectionKeysWithErrors(contract, { reference_image: "Required." }), [
    "group-reference-image",
  ]);
  assert.deepEqual(
    controlSectionKeysWithErrors(contract, {
      reference_image: "Required.",
      "prompt.text": "Required.",
      lora: "Required.",
    }),
    ["prompt", "group-reference-image", "group-loras"],
  );
  assert.deepEqual(controlSectionKeysWithErrors(null, { "prompt.text": "Required." }), []);
});

test("gallery cards expose only the opaque artifact id as drag data metadata", () => {
  const html = galleryCardMarkup({
    id: "generation-1",
    status: "succeeded",
    display_artifact: {
      id: "artifact-opaque-id",
      kind: "image",
      content_url: "/api/artifacts/artifact-opaque-id/content",
    },
  });
  assert.match(html, /draggable="true"/);
  assert.match(html, /data-gallery-artifact-id="artifact-opaque-id"/);
  assert.doesNotMatch(html, /data-gallery-artifact-url/);
});

test("running generation renders an accessible compact linear progress bar", () => {
  const generation = {
    id: "generation-progress",
    status: "running",
    workflow_display_name: "Portrait",
    comfyui_instance_id: "primary",
    comfyui_instance_label: "Primary",
    progress: {
      kind: "node",
      label: "Main sampling",
      value: 12,
      maximum: 24,
      fraction: 0.5,
      updated_at: "2026-07-17T12:00:00Z",
    },
  };
  const html = galleryCardMarkup(generation);
  assert.match(html, /class="progress-bar progress-bar-determinate"/);
  assert.match(html, /class="generation-progress-label">Main sampling/);
  assert.match(html, /class="generation-progress-runtime">Primary/);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuemin="0"/);
  assert.match(html, /aria-valuemax="24"/);
  assert.match(html, /aria-valuenow="12"/);
  assert.match(html, /aria-valuetext="12 of 24 for Main sampling on Primary, estimating remaining time"/);
  assert.match(html, /style="--progress-value: 50\.00%"/);
  assert.match(html, /class="progress-bar-fill"/);
  assert.doesNotMatch(html, /Current operation/);
  assert.doesNotMatch(html, /media-status/);
});

test("running progress presents a compact ETA and includes it in determinate accessibility text", () => {
  const now = Date.parse("2026-07-17T12:00:00Z");
  const completion = "2026-07-17T12:01:30Z";
  const html = generationProgressMarkup(
    {
      id: "generation-eta",
      status: "running",
      progress: {
        kind: "node",
        label: "Main sampling",
        value: 12,
        maximum: 24,
        fraction: 0.5,
        updated_at: "2026-07-17T12:00:00Z",
        eta: {
          remaining_seconds: 90,
          completion_at: completion,
          lower_seconds: 75,
          upper_seconds: 110,
          confidence: "high",
          basis: "source_resolution_history",
          updated_at: "2026-07-17T12:00:00Z",
        },
      },
    },
    { now },
  );

  assert.match(html, /class="generation-progress-copy"/);
  assert.match(html, /class="generation-progress-eta"[^>]*>About 1m 30s left<\/span>/);
  assert.match(html, new RegExp(`data-generation-eta-completion="${Date.parse(completion)}"`));
  assert.match(
    html,
    /aria-valuetext="12 of 24 for Main sampling, about 1m 30s left"/,
  );
  assert.match(html, /data-progress-valuetext-base="12 of 24 for Main sampling"/);

  const skewedClientNow = now + 60 * 60 * 1_000;
  const skewed = generationProgressMarkup(
    {
      status: "running",
      progress: {
        kind: "indeterminate",
        label: "Main sampling",
        eta: { remaining_seconds: 90, completion_at: completion },
      },
    },
    { now: skewedClientNow },
  );
  assert.match(skewed, /About 1m 30s left/);
  assert.match(
    skewed,
    new RegExp(`data-generation-eta-completion="${skewedClientNow + 90_000}"`),
  );
});

test("rerendered ETA snapshots keep aging until a genuinely newer estimate arrives", () => {
  const initialNow = Date.parse("2026-07-17T14:00:00Z");
  const initialEta = {
    remaining_seconds: 90,
    completion_at: "2026-07-17T14:01:30Z",
    updated_at: "2026-07-17T14:00:00Z",
  };
  const generation = {
    id: "generation-eta-rerender-aging",
    status: "running",
    progress: {
      kind: "indeterminate",
      label: "Main sampling",
      updated_at: initialEta.updated_at,
      eta: initialEta,
    },
  };

  const initial = generationProgressMarkup(generation, { now: initialNow });
  assert.match(initial, /About 1m 30s left/);
  assert.match(initial, new RegExp(`data-generation-eta-completion="${initialNow + 90_000}"`));

  const agedNow = initialNow + 30_000;
  const aged = generationProgressMarkup(generation, { now: agedNow });
  assert.match(aged, /About 1m 0s left/);
  assert.match(aged, new RegExp(`data-generation-eta-completion="${initialNow + 90_000}"`));

  const refreshedNow = initialNow + 40_000;
  const refreshed = generationProgressMarkup(
    {
      ...generation,
      progress: {
        ...generation.progress,
        updated_at: "2026-07-17T14:00:35Z",
        eta: {
          remaining_seconds: 80,
          completion_at: "2026-07-17T14:01:55Z",
          updated_at: "2026-07-17T14:00:35Z",
        },
      },
    },
    { now: refreshedNow },
  );
  assert.match(refreshed, /About 1m 15s left/);
  assert.match(
    refreshed,
    new RegExp(`data-generation-eta-completion="${initialNow + 115_000}"`),
  );

  const staleRerender = generationProgressMarkup(generation, { now: initialNow + 50_000 });
  assert.match(staleRerender, /About 1m 5s left/);
  assert.match(
    staleRerender,
    new RegExp(`data-generation-eta-completion="${initialNow + 115_000}"`),
  );
});

test("ETA presentation supports dispatching and hides cancelled, terminal, and invalid estimates", () => {
  const now = Date.parse("2026-07-17T12:00:00Z");
  const progress = {
    kind: "indeterminate",
    label: "Loading model",
    updated_at: "2026-07-17T12:00:00Z",
    eta: { remaining_seconds: 12 },
  };
  const dispatching = generationProgressMarkup(
    { id: "generation-dispatching", status: "dispatching", progress },
    { now },
  );
  assert.match(dispatching, /progress-bar-indeterminate/);
  assert.match(dispatching, /About 12s left/);
  assert.doesNotMatch(dispatching, /data-generation-eta-completion=/);

  const cancelled = generationProgressMarkup(
    { id: "generation-cancelled", status: "cancel_requested", progress },
    { now },
  );
  assert.match(cancelled, /Stopping generation/);
  assert.doesNotMatch(cancelled, /generation-progress-eta|About 12s left/);

  const terminal = generationProgressMarkup(
    { id: "generation-complete", status: "succeeded", progress },
    { now },
  );
  assert.equal(terminal, "");

  const invalid = generationProgressMarkup(
    {
      id: "generation-invalid-eta",
      status: "running",
      progress: {
        ...progress,
        eta: { remaining_seconds: -1, completion_at: "not-a-timestamp" },
      },
    },
    { now },
  );
  assert.match(invalid, /Estimating…/);
  assert.doesNotMatch(invalid, /About|Finishing/);
});

test("indeterminate linear progress omits aria-valuenow and queued cards keep queue copy", () => {
  const indeterminate = generationProgressMarkup({
    id: "generation-loading",
    status: "running",
    progress: {
      kind: "indeterminate",
      label: "Loading model",
      updated_at: "2026-07-17T12:00:00Z",
    },
  });
  assert.match(indeterminate, /progress-bar-indeterminate/);
  assert.match(indeterminate, /role="progressbar"/);
  assert.match(indeterminate, /Loading model/);
  assert.doesNotMatch(indeterminate, /aria-valuenow|aria-valuemax/);

  const queued = galleryCardMarkup({
    id: "generation-queued",
    status: "queued",
    workflow_display_name: "Portrait",
    comfyui_instance_id: "worker-2",
    comfyui_instance_label: "Secondary",
  });
  assert.match(queued, /Waiting for a fair queue slot/);
  assert.match(queued, /class="status-runtime">Secondary/);
  assert.doesNotMatch(queued, /progress-bar-indeterminate/);
});

const loraChoice = {
  id: "lora",
  label: "LoRA",
  description: "Selects the LoRA applied by the primary loader.",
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
};

test("gallery defaults to newest request first regardless of input order", () => {
  const markup = galleryMarkup([
    {
      id: "oldest",
      accepted_at: "2026-07-14T12:00:00Z",
      status: "succeeded",
      workflow_display_name: "Oldest",
    },
    {
      id: "newest",
      accepted_at: "2026-07-14T12:02:00Z",
      status: "running",
      workflow_display_name: "Newest",
    },
    {
      id: "previous",
      accepted_at: "2026-07-14T12:01:00Z",
      status: "succeeded",
      workflow_display_name: "Previous",
    },
  ]);
  const cardIds = Array.from(
    markup.matchAll(/<article class="gallery-card[^"]*"[^>]* data-generation-id="([^"]+)"/g),
    (match) => match[1],
  );

  assert.deepEqual(cardIds, ["newest", "previous", "oldest"]);
});

test("an ordered wall keeps the order it is given, whatever the acceptance times say", () => {
  // A Demo Reel's wall arrives in the reel's own fixed order - prompt slot first, then the reel's
  // checkpoint order - and the gallery must not re-sort it newest-first behind the reel's back.
  const generation = (id, acceptedAt) => ({
    id,
    accepted_at: acceptedAt,
    status: "succeeded",
    workflow_display_name: "Moody",
  });
  const markup = galleryMarkup(
    [
      generation("slot1-checkpoint-a", "2026-07-14T12:00:00Z"),
      generation("slot1-checkpoint-b", "2026-07-14T12:02:00Z"),
      generation("slot2-checkpoint-a", "2026-07-14T12:01:00Z"),
    ],
    { galleryLayout: "classic", ordered: true },
  );
  const cardIds = Array.from(
    markup.matchAll(/<article class="gallery-card[^"]*"[^>]* data-generation-id="([^"]+)"/g),
    (match) => match[1],
  );
  assert.deepEqual(cardIds, ["slot1-checkpoint-a", "slot1-checkpoint-b", "slot2-checkpoint-a"]);
});

test("gallery and service regions render independent progressive startup states", () => {
  assert.match(galleryMarkup([], { status: "loading" }), /Loading gallery/);
  const failedGallery = galleryMarkup([], {
    status: "error",
    message: "Gallery history timed out after 15 seconds. <private>",
  });
  assert.match(failedGallery, /Gallery temporarily unavailable/);
  assert.match(failedGallery, /Gallery history timed out after 15 seconds/);
  assert.match(failedGallery, /&lt;private&gt;/);
  assert.match(failedGallery, /data-action="retry-gallery"/);
  const failedGalleryWithLiveCard = galleryMarkup(
    [
      {
        id: "live-generation",
        accepted_at: "2026-07-14T12:02:00Z",
        status: "running",
        workflow_display_name: "Live generation",
      },
    ],
    { status: "error", message: "Snapshot failed." },
  );
  assert.match(failedGalleryWithLiveCard, /data-action="retry-gallery"/);
  assert.match(failedGalleryWithLiveCard, /data-generation-id="live-generation"/);

  assert.match(serviceBannerMarkup([], "loading"), /Checking generation service/);
  assert.match(
    serviceBannerMarkup([], "error", "Service status timed out after 8 seconds."),
    /Service status timed out after 8 seconds/,
  );
  const secondaryRuntimeBanner = serviceBannerMarkup([], "ready", null, {
    status: "ready",
    selectedInstanceId: "primary",
    instances: [
      { id: "primary", label: "Primary ComfyUI", available: true },
      {
        id: "worker-2",
        label: "Worker 2",
        available: false,
        message: "Worker health check failed.",
      },
    ],
  });
  assert.equal(secondaryRuntimeBanner, "");

  const selectedRuntimeBanner = serviceBannerMarkup([], "ready", null, {
    status: "ready",
    selectedInstanceId: "worker-2",
    instances: [
      { id: "primary", label: "Primary ComfyUI", available: true },
      {
        id: "worker-2",
        label: "Worker 2",
        available: false,
        message: "Worker health check failed.",
      },
    ],
  });
  assert.match(selectedRuntimeBanner, /Worker 2 unavailable/);
  assert.match(selectedRuntimeBanner, /Worker health check failed/);

  const removedSelectionBanner = serviceBannerMarkup([], "ready", null, {
    status: "ready",
    selectedInstanceId: "removed-runtime",
    instances: [{ id: "primary", label: "Primary ComfyUI", available: true }],
  });
  assert.match(removedSelectionBanner, /Image service is not configured/);
  assert.doesNotMatch(removedSelectionBanner, /selected runtime remains available/);
});

test("password change fields allow eight-character passwords", () => {
  const html = passwordChangeMarkup("ImageGen V2", true);
  assert.match(html, /name="new_password"[^>]*minlength="8"/);
  assert.match(html, /name="confirm_password"[^>]*minlength="8"/);
});

test("prompt is contract-rendered with helper text removed and Creative Direction moved out", () => {
  const describedPrompt = { ...promptControl, description: "Describe the image." };
  const html = controlMarkup(describedPrompt, { "prompt.text": "hello" }, contract);
  assert.match(html, />Prompt</);
  assert.doesNotMatch(html, /Positive prompt/);
  assert.match(html, /data-action="open-prompt-editor"/);
  assert.match(html, /aria-label="Open focused prompt editor"/);
  assert.match(html, /data-speech-target="control-prompt-text"/);
  assert.match(html, /aria-label="Start voice input for Prompt"/);
  assert.ok(html.indexOf('data-action="open-prompt-editor"') < html.indexOf('data-control-id="prompt.text"'));
  assert.match(html, /data-control-id="prompt.text"[^>]*rows="10"/);
  assert.doesNotMatch(html, /Describe the image\.|help-text|role="tooltip"|has-contextual-help/);
  assert.doesNotMatch(html, /<section class="prompt-assistant" id="prompt-assistant"/);
  assert.doesNotMatch(html, /data-speech-target="creative-direction"/);
  assert.doesNotMatch(html, /Refine Current Prompt|New Prompt from Creative Direction|Apply Creative Direction/);
  assert.doesNotMatch(html, /<details|<summary|>Mode</);
});

test("clipboard paste button renders above the prompt input in both prompt locations", () => {
  const html = controlMarkup(promptControl, { "prompt.text": "hello" }, contract);
  assert.match(html, /data-action="paste-prompt-text"/);
  assert.match(html, /data-prompt-control-id="prompt.text"/);
  assert.match(html, /aria-label="Replace prompt with clipboard contents"/);
  assert.ok(
    html.indexOf('data-action="paste-prompt-text"') <
      html.indexOf('data-control-id="prompt.text"'),
  );
  const editorHtml = promptEditorMarkup("prompt.text", "Prompt", "hello", {});
  assert.match(editorHtml, /data-action="paste-prompt-editor-text"/);
  assert.match(editorHtml, /title="Replace with clipboard contents">Paste<\/button>/);
  assert.ok(
    editorHtml.indexOf('data-action="paste-prompt-editor-text"') <
      editorHtml.indexOf('id="prompt-editor-textarea"'),
  );
});

test("clipboard paste button is disabled when the prompt control is unavailable", () => {
  const unavailableControl = { ...promptControl, available: false, unavailable_reason: "No runtime." };
  const html = controlMarkup(unavailableControl, { "prompt.text": "hello" }, contract);
  assert.match(
    html,
    /data-action="paste-prompt-text"[^>]*data-prompt-control-id="prompt.text"[^>]*disabled/,
  );
});

test("creative direction renders as its own collapsible section beneath the prompt", () => {
  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    workflows: [{ profile_id: "p1", display_name: "Portrait" }],
    activeProfileId: "p1",
    controls: { "prompt.text": "hello", "sampling.steps": 8 },
    fieldErrors: {},
    formError: null,
    selectedPreset: null,
  };
  const html = generationPanelMarkup(state, state.workflows[0], contract);
  const promptSectionIndex = html.indexOf('data-control-section="prompt"');
  const assistantSectionIndex = html.indexOf('data-control-section="creative-direction"');
  const advancedSectionIndex = html.indexOf('data-control-section="advanced"');
  assert.ok(promptSectionIndex >= 0);
  assert.ok(
    advancedSectionIndex < promptSectionIndex &&
      promptSectionIndex < assistantSectionIndex,
  );
  assert.doesNotMatch(html, /control-section-creative-direction is-expanded/);
  assert.match(
    html,
    /data-control-section="creative-direction"[\s\S]*?data-action="toggle-control-section"[^>]*aria-expanded="false"/,
  );
  assert.match(html, /<span class="control-section-title">Creative Direction<\/span>/);
  const section = html.slice(assistantSectionIndex, html.indexOf('id="shared-settings-status-host"'));
  assert.match(section, /<section class="prompt-assistant" id="prompt-assistant"/);
  assert.match(section, /data-speech-target="creative-direction"/);
  assert.doesNotMatch(section, />Mode</);
  assert.match(section, /<details class="prompt-preprocessor">/);
  const preprocessorIndex = section.indexOf('class="prompt-preprocessor"');
  const directionIndex = section.indexOf('id="creative-direction"');
  assert.ok(preprocessorIndex >= 0 && preprocessorIndex < directionIndex);
  assert.match(
    section,
    /data-instructions-mode-hint title="Your prompt is added after these instructions, then the Creative Direction\./,
  );
  assert.match(section, /<\/details>[\s\S]*data-action="compose-prompt"/);
  assert.match(section, /Refine Current Prompt/);
  assert.match(section, /New Prompt from Creative Direction/);
  assert.match(section, /Apply Creative Direction/);
  assert.match(section, /id="prompt-assistant-thinking-mode" type="checkbox" checked/);
  assert.match(section, /Thinking mode/);
  assert.match(
    section,
    /id="prompt-assistant-thinking-mode"[\s\S]*id="prompt-assistant-error" class="prompt-assistant-error" role="alert" hidden/,
  );
  assert.doesNotMatch(section, /<details class="prompt-preprocessor">(?:(?!<\/details>)[^])*id="prompt-assistant-thinking-mode"/);
  assert.ok(section.indexOf('name="assistant-mode" value="create"') < section.indexOf('id="prompt-assistant-thinking-mode"'));
});

test("Creative Direction says when the LLM Router serves it from a non-NSFW fallback", () => {
  const fallback = {
    available: true,
    router: {
      state: "ready",
      service: "daytime",
      nsfw: false,
      fallback: true,
      configuration_id: "flash-next-solo-128k",
      notice: "No published model is attested for NSFW, so Prompt Assistant is using Daytime.",
    },
  };
  assert.equal(promptAssistantModelNotice(fallback), fallback.router.notice);
  assert.match(
    promptAssistantModelNoticeMarkup(fallback),
    /<p class="prompt-assistant-model-notice" data-prompt-assistant-model role="status" >No published model is attested for NSFW, so Prompt Assistant is using Daytime/,
  );
  const preferred = { available: true, router: { ...fallback.router, service: "nighttime", nsfw: true, fallback: false, notice: null } };
  assert.equal(promptAssistantModelNotice(preferred), "");
  assert.match(promptAssistantModelNoticeMarkup(preferred), /role="status" hidden><\/p>/);
  const waiting = { available: false, router: { state: "waiting", fallback: false, notice: "The LLM Router is switching configuration; Prompt Assistant resumes when it finishes." } };
  assert.match(promptAssistantModelNotice(waiting), /switching configuration/);
  assert.equal(promptAssistantModelNotice({}), "");
  assert.equal(promptAssistantModelNotice({ router: { fallback: true, notice: "<b>x</b>" } }), "<b>x</b>");
  assert.doesNotMatch(promptAssistantModelNoticeMarkup({ router: { fallback: true, notice: "<b>x</b>" } }), /<b>/);

  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    workflows: [{ profile_id: "p1", display_name: "Portrait" }],
    activeProfileId: "p1",
    controls: { "prompt.text": "hello", "sampling.steps": 8 },
    fieldErrors: {},
    formError: null,
    selectedPreset: null,
    promptAssistant: fallback,
  };
  const html = generationPanelMarkup(state, state.workflows[0], contract);
  const section = html.slice(html.indexOf('id="prompt-assistant"'));
  assert.ok(section.indexOf("data-prompt-assistant-model") < section.indexOf('data-action="compose-prompt"'));
  assert.match(promptEditorMarkup("prompt.text", "Prompt", "", fallback), /data-prompt-assistant-model role="status" >No published model/);
});

test("Creative Direction offers the LLM Router's current catalog as the model to choose", () => {
  const assistant = {
    available: true,
    router: { state: "ready", service: "daytime", automatic_service: "daytime", fallback: false, notice: null },
    models: [
      {
        service: "daytime",
        label: "Rosalina: Qwen3.8 Flash-Next UD-IQ4 (256K)",
        available: true,
        aliases: ["local-active"],
        nsfw: false,
        vision: true,
        context_window: 262_144,
      },
      { service: "daisy", label: "Daisy: Qwen3.8 Flash-Next IQ3_XXS", available: true, nsfw: false, vision: false, context_window: 131_072 },
      { service: "retired", label: "Retired: Old Model", available: false, offline_reason: "unavailable" },
    ],
    pinnedModel: "",
  };
  const options = promptAssistantModelOptionsMarkup(assistant);
  // Automatic first — naming the model it would choose, in the router's own words — then the
  // catalog in the router's own order, including a service it is not taking requests for.
  assert.deepEqual(
    [...options.matchAll(/<option value="([^"]*)"/g)].map((match) => match[1]),
    ["", "daytime", "daisy", "retired"],
  );
  assert.match(
    options,
    /<option value="" selected title="The model this application chooses for each request">Automatic — Rosalina: Qwen3\.8 Flash-Next UD-IQ4 \(256K\) \(recommended\)<\/option>/,
  );
  assert.match(
    options,
    /<option value="retired" disabled title="Not available on the LLM Router right now">Retired: Old Model \(unavailable\)<\/option>/,
  );
  assert.match(options, /<option value="daisy" title="Text only · Not attested for NSFW · 128K context">/);

  // Choosing one marks it, and only it, selected.
  const chosen = promptAssistantModelOptionsMarkup({ ...assistant, pinnedModel: "daisy" });
  assert.deepEqual(
    [...chosen.matchAll(/<option value="([^"]*)"[^>]*selected[^>]*>/g)].map((match) => match[1]),
    ["daisy"],
  );

  // "Automatic" goes on naming the model this application would choose by itself, not the one being
  // served because the account asked for it.
  const pinnedElsewhere = promptAssistantModelOptionsMarkup({
    ...assistant,
    router: { state: "ready", service: "daisy", automatic_service: "daytime" },
    pinnedModel: "daisy",
  });
  assert.match(
    pinnedElsewhere,
    /^<option value="" title="The model this application chooses for each request">Automatic — Rosalina: Qwen3\.8 Flash-Next UD-IQ4 \(256K\) \(recommended\)<\/option>/,
  );

  // A model the router stopped publishing while the account had chosen it stays listed and says
  // why, instead of the list pretending Automatic had been the choice all along.
  const vanished = promptAssistantModelOptionsMarkup({
    ...assistant,
    models: assistant.models.slice(0, 2),
    pinnedModel: "retired",
  });
  assert.deepEqual(
    [...vanished.matchAll(/<option value="([^"]*)"/g)].map((match) => match[1]),
    ["", "daytime", "daisy", "retired"],
  );
  assert.match(vanished, /<option value="retired" disabled selected[^>]*>Retired \(not in the current catalog\)<\/option>/);

  // A choice the router answers under an alias it still publishes is that model, and is shown as
  // chosen: the router carries service IDs across configuration changes, so an account that named
  // one of those names is being served by that entry, not by a model that went away.
  const aliased = promptAssistantModelOptionsMarkup({ ...assistant, pinnedModel: "local-active" });
  assert.deepEqual(
    [...aliased.matchAll(/<option value="([^"]*)"[^>]*selected[^>]*>/g)].map((match) => match[1]),
    ["daytime"],
  );
  assert.doesNotMatch(aliased, /not in the current catalog/);
  assert.equal(assistantModelChoice({ ...assistant, pinnedModel: "local-active" }), "daytime");
  assert.equal(assistantModelChoice({ ...assistant, pinnedModel: "gone" }), "gone");
  assert.equal(assistantModelChoice({ ...assistant, pinnedModel: "auto" }), "");

  // With no catalog published yet there is nothing to offer but Automatic, so the list is shut.
  assert.match(
    promptAssistantModelMarkup("prompt-assistant-model", { ...assistant, models: [] }),
    /id="prompt-assistant-model"[^>]* disabled>/,
  );
  // It is an ordinary control-panel field: the label above the control, `.field` holding the
  // select to the width of the column whatever the option text it carries.
  assert.match(
    promptAssistantModelMarkup("prompt-assistant-model", assistant),
    /^<label class="field"><span>Model<\/span><select id="prompt-assistant-model" data-prompt-assistant-model-select>/,
  );

  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    workflows: [{ profile_id: "p1", display_name: "Portrait" }],
    activeProfileId: "p1",
    controls: { "prompt.text": "hello", "sampling.steps": 8 },
    fieldErrors: {},
    formError: null,
    selectedPreset: null,
    promptAssistant: assistant,
  };
  const html = generationPanelMarkup(state, state.workflows[0], contract);
  const section = html.slice(html.indexOf('id="prompt-assistant"'));
  // It sits directly above the Creative Direction input it shapes, before a word of the direction
  // is written — in the control panel and in the focused editor alike.
  assert.ok(section.indexOf('id="prompt-assistant-model"') < section.indexOf('id="creative-direction"'));
  assert.ok(section.indexOf('id="prompt-assistant-model"') < section.indexOf('data-action="compose-prompt"'));
  const editor = promptEditorMarkup("prompt.text", "Prompt", "", assistant);
  assert.ok(editor.indexOf('id="prompt-editor-model"') < editor.indexOf('id="prompt-editor-creative-direction"'));
  assert.match(editor, /id="prompt-editor-model"/);
});

test("focused prompt editor renders the prompt and mirrored Prompt Assistant draft", () => {
  const html = promptEditorMarkup("prompt.text", "Prompt", "One <two>\nthree", {
    available: true,
    mode: "create",
    creativeDirection: "Moody <light>",
    think: false,
    historicalModel: "model-one",
    defaultInstructions: { create: "Default instructions", refine: "Refine instructions" },
    instructionOverrides: { create: "Write <one> concise scene." },
  });
  assert.match(html, /<h2 id="prompt-editor-title">Focused prompt editor<\/h2>/);
  assert.match(html, /aria-label="Prompt editor"/);
  assert.match(html, /data-speech-target="prompt-editor-textarea"/);
  assert.match(html, />One &lt;two&gt;\nthree<\/textarea>/);
  assert.match(html, />3 words<\/span>/);
  assert.match(html, />15 characters<\/span>/);
  assert.match(html, /data-action="select-prompt-editor-text"/);
  assert.match(html, /data-action="clear-prompt-editor-text"/);
  assert.doesNotMatch(html, /Prompt Assistant|>Mode</);
  assert.match(html, /id="prompt-editor-creative-direction"[^>]*>Moody &lt;light&gt;<\/textarea>/);
  assert.match(html, /data-speech-target="prompt-editor-creative-direction"/);
  assert.match(html, /name="prompt-editor-assistant-mode" value="create" checked/);
  assert.match(html, /class="prompt-editor-assistant-action-row"/);
  assert.match(html, /Refine Current Prompt/);
  assert.match(html, /New Prompt from Creative Direction/);
  assert.match(html, /id="prompt-editor-thinking-mode" type="checkbox"/);
  assert.doesNotMatch(html, /id="prompt-editor-thinking-mode" type="checkbox" checked/);
  assert.ok(
    html.indexOf('id="prompt-editor-thinking-mode"') >
      html.indexOf('name="prompt-editor-assistant-mode" value="create"'),
  );
  assert.match(html, /Thinking mode/);
  assert.match(
    html,
    /id="prompt-editor-thinking-mode"[\s\S]*id="prompt-editor-assistant-error" class="prompt-assistant-error" role="alert" hidden/,
  );
  assert.doesNotMatch(html, /Historical composition used model-one|prompt-editor-assistant-message/);
  assert.match(html, /data-action="compose-prompt-editor"/);
  assert.match(html, /Apply Creative Direction/);
  assert.match(html, /Prompt pre-processor/);
  assert.match(html, /<details class="prompt-preprocessor">/);
  const editorPreprocessorIndex = html.indexOf('class="prompt-preprocessor"');
  const editorDirectionIndex = html.indexOf('id="prompt-editor-creative-direction"');
  assert.ok(editorPreprocessorIndex >= 0 && editorPreprocessorIndex < editorDirectionIndex);
  assert.match(html, /data-instructions-mode-hint title="Your Creative Direction is added after these instructions\./);
  assert.doesNotMatch(html, /<details class="prompt-preprocessor">(?:(?!<\/details>)[^])*id="prompt-editor-thinking-mode"/);
  assert.match(html, /<\/details>[\s\S]*data-action="compose-prompt-editor"/);
  assert.match(html, /id="prompt-editor-instructions"[^>]*>Write &lt;one&gt; concise scene\.<\/textarea>/);
  assert.match(html, /Reset to default/);
  assert.ok(
    html.indexOf('id="prompt-editor-creative-direction"') <
      html.indexOf('class="prompt-editor-assistant-action-row"'),
  );
  assert.match(html, /data-action="cancel-prompt-editor">Cancel<\/button>/);
  assert.match(html, /data-action="apply-prompt-editor">Apply<\/button>/);
});

test("focused prompt editor enables thinking by default", () => {
  const html = promptEditorMarkup("prompt.text", "Prompt", "", {});

  assert.match(html, /id="prompt-editor-thinking-mode" type="checkbox" checked/);
});

test("generation panel retains workflow controls without runtime selectors", () => {
  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    comfyuiInstancesStatus: "ready",
    comfyuiInstanceConfigurationMode: "explicit",
    comfyuiInstances: [
      {
        id: "primary",
        label: "Primary",
        description: "24 GB VRAM",
        is_default: true,
        available: true,
        base_url: "http://private-primary:8188",
      },
      {
        id: "worker-2",
        label: "Secondary",
        description: "10 GB VRAM",
        is_default: false,
        available: true,
        base_url: "http://private-worker:8188",
      },
    ],
    defaultComfyuiInstanceId: "primary",
    workflows: [{ profile_id: "p1", display_name: "Portrait" }],
    activeProfileId: "p1",
    controls: { "prompt.text": "hello", "sampling.steps": 8 },
    fieldErrors: {},
    formError: null,
    selectedPreset: null,
  };
  const html = generationPanelMarkup(state, state.workflows[0], contract);
  assert.doesNotMatch(html, /id="comfyui-instance"|id="prompt-generation-runtime"/);
  assert.doesNotMatch(html, /24 GB VRAM|10 GB VRAM/);
  assert.doesNotMatch(html, /private-primary|private-worker|base_url|8188/);
  assert.match(html, /id="auto-generate"[^>]*role="switch"/);
  const creativeDirectionControl =
    html.match(/<input id="auto-generate-creative-direction"[^>]*>/)?.[0] || "";
  assert.match(creativeDirectionControl, /type="checkbox"/);
  assert.match(creativeDirectionControl, /aria-label="Use Creative Direction"/);
  assert.match(creativeDirectionControl, /role="switch"/);
  assert.match(html, /control-section-title">Auto-generation<\/span>/);
  assert.match(html, /control-section-title">Creative Direction<\/span>/);
  assert.match(html.match(/<button id="workflow-source"[^>]*>/)?.[0] || "", /aria-haspopup="dialog"/);
  assert.match(html, /data-action="open-generation-source-dialog"/);
  assert.doesNotMatch(html, /<select id="workflow-source"/);
  assert.doesNotMatch(html, /generation-source-menu|data-primary-source-key|data-shared-source-key/);
  assert.match(
    html,
    /data-control-section="advanced"[\s\S]*?data-action="toggle-control-section"[^>]*aria-expanded="false"/,
  );
  assert.doesNotMatch(html, /<details class="advanced-group"/);
});

test("cached authoritative image sources can queue while the assigned service is offline", () => {
  const base = {
    comfyuiInstancesStatus: "ready", defaultComfyuiInstanceId: "primary",
    comfyuiInstances: [{ id: "primary", available: false }, { id: "promptgen", available: true }],
    workflows: [{ profile_id: "p1", display_name: "Portrait", available: true, cached: true }],
    activeProfileId: "p1", controls: { "prompt.text": "hello", "sampling.steps": 8 },
  };
  const html = generationPanelMarkup(base, base.workflows[0], contract);
  assert.doesNotMatch(html.match(/<button id="generate-button"[^>]*>/)?.[0] || "", /disabled/);
  const missing = generationPanelMarkup({ ...base, defaultComfyuiInstanceId: null }, base.workflows[0], contract);
  assert.match(missing.match(/<button id="generate-button"[^>]*>/)?.[0] || "", /disabled/);
});

test("no runtime control appears while configuration loads or for image-only installations", () => {
  const baseState = {
    submitting: false,
    workflows: [{ profile_id: "p1", display_name: "Portrait", available: true }],
    activeProfileId: "p1",
    controls: { "prompt.text": "hello", "sampling.steps": 8 },
    fieldErrors: {},
    formError: null,
  };
  const loading = generationPanelMarkup(
    {
      ...baseState,
      comfyuiInstancesStatus: "loading",
      comfyuiInstances: [],
      defaultComfyuiInstanceId: null,
    },
    baseState.workflows[0],
    contract,
  );
  assert.doesNotMatch(loading, /id="comfyui-instance"/);
  assert.doesNotMatch(loading, /class="comfyui-instance-field"/);

  const legacy = generationPanelMarkup(
    {
      ...baseState,
      comfyuiInstancesStatus: "ready",
      comfyuiInstanceConfigurationMode: "legacy",
      comfyuiInstances: [
        {
          id: "default",
          label: "Primary",
          description: "",
          is_default: true,
          available: true,
        },
      ],
      defaultComfyuiInstanceId: "default",
    },
    baseState.workflows[0],
    contract,
  );
  assert.doesNotMatch(legacy, /id="comfyui-instance"/);
  assert.doesNotMatch(legacy, /class="comfyui-instance-field"/);
  assert.doesNotMatch(legacy, /Add CIF_COMFYUI_INSTANCES/);
  assert.doesNotMatch(
    legacy.match(/<button id="generate-button"[^>]*>/)?.[0] || "",
    /disabled/,
  );
});

test("generation panel leaves checkpoint selection to the source picker dialog", () => {
  const moodyInterface = {
    inputs: [
      {
        id: "prompt",
        type: "string",
        label: "Prompt",
        semantic_role: "positive_prompt",
        default: "",
        advanced: false,
        group: "Basic",
        order: 10,
      },
      {
        id: "checkpoint",
        type: "choice",
        label: "Checkpoint",
        description: "Selects the Moody Krea 2 diffusion checkpoint.",
        semantic_role: "model",
        default: "v4_int8",
        advanced: true,
        group: "Advanced",
        order: 60,
        choices: [
          { value: "v4_int8", label: "Moody Krea 2 V4 INT8 ConvRot" },
          { value: "v5_bf16", label: "Moody Krea 2 V5 BF16" },
        ],
      },
      {
        id: "cfg",
        type: "number",
        label: "CFG",
        default: 4,
        minimum: 1,
        maximum: 10,
        step: 0.5,
        advanced: true,
        group: "Advanced",
        order: 70,
      },
    ],
  };
  const moody = {
    source_key: "moody",
    display_name: "Moody Krea 2 Mix V4",
    available: true,
    model_selectors: [
      {
        parameter_id: "stale_model",
        label: "Stale model selector",
        default: "stale",
        choices: [{ value: "stale", label: "Stale" }],
      },
    ],
  };
  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    sources: [moody],
    sourceCatalogStatus: "ready",
    sourceDetailLoading: false,
    activeSourceKey: "moody",
    parameters: { prompt: "portrait", checkpoint: "v4_int8", cfg: 4 },
    fieldErrors: {},
    formError: null,
  };

  const html = generationPanelMarkup(state, moody, moodyInterface);
  const sourceIndex = html.indexOf('id="workflow-source"');
  const scrollIndex = html.indexOf('id="panel-scroll"');

  assert.ok(sourceIndex >= 0 && sourceIndex < scrollIndex);
  assert.doesNotMatch(html, /data-control-block="checkpoint"/);
  assert.doesNotMatch(html, /data-active-source-model-choice/);
  assert.doesNotMatch(html, /class="source-model-choice/);
  assert.doesNotMatch(html, /data-control-id="checkpoint"/);
  assert.match(html, /data-control-section="advanced"[\s\S]*data-control-id="cfg"/);

  const invalidHtml = generationPanelMarkup(
    { ...state, fieldErrors: { checkpoint: "Choose at least one checkpoint." } },
    moody,
    moodyInterface,
  );
  assert.doesNotMatch(invalidHtml, /id="control-checkpoint-error"/);
  assert.doesNotMatch(invalidHtml, /data-active-source-model-choice/);
});

test("auto-generate disables manual generation even between batches", () => {
  const state = {
    submitting: false,
    autoGenerate: true,
    autoGenerateCreativeDirection: true,
    services: [{ service: "comfyui", available: true }],
    workflows: [{ profile_id: "p1", display_name: "Portrait" }],
    activeProfileId: "p1",
    controls: { "prompt.text": "hello", "sampling.steps": 8 },
    fieldErrors: {},
  };
  const html = generationPanelMarkup(state, state.workflows[0], contract);
  const generate = html.match(/<button id="generate-button"[^>]*>/)?.[0] || "";
  const autoGenerate = html.match(/<input id="auto-generate"[^>]*>/)?.[0] || "";
  const creativeDirection =
    html.match(/<input id="auto-generate-creative-direction"[^>]*>/)?.[0] || "";
  const source = html.match(/<button id="workflow-source"[^>]*>/)?.[0] || "";
  const prompt = html.match(/<textarea[^>]*data-control-id="prompt.text"[^>]*>/)?.[0] || "";

  assert.match(generate, /disabled/);
  assert.match(autoGenerate, /checked/);
  assert.match(creativeDirection, /checked/);
  assert.doesNotMatch(source, /disabled/);
  assert.doesNotMatch(prompt, /disabled/);
});

test("manual generation stays blocked during unknown state and toggle requests", () => {
  for (const state of [{ automationLoaded: false }, { pendingAutoEnabled: true }, { pendingAutoEnabled: false }, { automationBusy: true }, { automation: { enabled: true } }]) {
    assert.equal(generationSubmissionDisabled(state, publishedSource, contract), true);
  }
});

test("auto-generation dropdown contains only the labeled queue limit", () => {
  const html = serverControlsMarkup({ maxAutoGenerations: 200, automation: { enabled: true, latest_prompt: "private latest prompt", snapshot: { generation: { collection_id: "folder" }, quantity: 2 } } });
  assert.match(html, /Stop after/);
  assert.match(html, /images queued/);
  assert.match(html, /<label[^>]*title="Blank for unlimited\.">Stop after<\/label>/);
  assert.doesNotMatch(html, /<small/);
  assert.equal((html.match(/<input/g) || []).length, 1);
  assert.doesNotMatch(html, /<select|<details|latest.prompt|Active auto|Apply to auto|shared-settings-status/i);
});

test("auto-generate omits status text while retaining the blocked retry action", () => {
  const state = {
    submitting: false,
    autoGenerate: true,
    autoGenerateCreativeDirection: true,
    automation: { enabled: true, status: "blocked" },
    autoGenerateStatus: "blocked",
    autoGenerateStatusMessage: "Auto-generate blocked: output budget exhausted.",
    services: [{ service: "comfyui", available: true }],
    workflows: [{ profile_id: "p1", display_name: "Portrait" }],
    activeProfileId: "p1",
    controls: { "prompt.text": "hello", "sampling.steps": 8 },
    fieldErrors: {},
  };

  const html = generationPanelMarkup(state, state.workflows[0], contract);
  const autoGenerate = html.match(/<input id="auto-generate"[^>]*>/)?.[0] || "";

  assert.match(autoGenerate, /checked/);
  assert.doesNotMatch(html, /id="auto-generate-status"|Auto-generate blocked: output budget exhausted/);
  assert.match(html, /data-action="retry-auto-generate">Retry Auto-generate<\/button>/);
});

test("generation panel turns a Basic group into a divider section while preserving control metadata", () => {
  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    sources: [publishedSource],
    activeSourceKey: publishedSource.source_key,
    sourceCatalogStatus: "ready",
    sourceDetailLoading: false,
    parameters: { prompt: "hello" },
    fieldErrors: {},
    formError: null,
  };
  const basicInterface = {
    inputs: [
      {
        id: "prompt",
        label: "Prompt",
        type: "string",
        default: "",
        group: "Basic",
        advanced: false,
      },
    ],
  };

  const html = generationPanelMarkup(state, publishedSource, basicInterface);

  assert.match(html, /data-control-section="group-prompt"/);
  assert.match(html, /class="control-section-title">Prompt/);
  assert.match(html, /data-control-group="Basic"/);
  assert.doesNotMatch(html, /<h3 class="control-group-heading">Basic<\/h3>/);
});

test("source picker launcher shows the selected queue count while submitting", () => {
  const state = {
    submitting: true,
    services: [{ service: "comfyui", available: true }],
    sources: [
      { source_key: "one", display_name: "One", available: true },
      { source_key: "two", display_name: "Two", available: true },
      { source_key: "offline", display_name: "Offline", available: false },
    ],
    activeSourceKey: "one",
    selectedGenerationTargetCount: 4,
    parameters: { "prompt.text": "hello" },
    fieldErrors: {},
  };
  const html = generationPanelMarkup(state, state.sources[0], publishedInterface);
  assert.match(html.match(/<button id="workflow-source"[^>]*>/)?.[0] || "", /disabled/);
  assert.match(html, /Queueing 4…/);
  assert.match(html, /4 checkpoints selected/);
  assert.doesNotMatch(html, /sources selected|generations planned/);
  assert.doesNotMatch(html, /data-source-draft-key|data-source-primary-key/);
});

test("source picker leaves ordinary sources as one planned generation without model controls", () => {
  const html = sourcePickerDialogMarkup(
    [{ source_key: "plain", display_name: "Plain", available: true }],
    { sourceKey: "plain" },
  );

  assert.match(html, /Generation source/);
  assert.match(html, /This workflow will queue one generation/);
  assert.match(html, /This workflow has no checkpoint choices/);
  assert.doesNotMatch(html, /data-source-model-choice/);
  assert.doesNotMatch(html, /Primary|Include|Rating|Color|Generation type|Technologies/);
});

test("source picker presents every checkpoint as a draggable selectable card", () => {
  const html = sourcePickerDialogMarkup(
    [
      {
        source_key: "workflow",
        display_name: "Portrait Workflow",
        available: true,
        model_selectors: [
          {
            parameter_id: "checkpoint",
            label: "Checkpoint",
            default: "v1",
            choices: [
              { value: "v1", label: "Version 1 (FP8)" },
              { value: "v2", label: "Version 2 (INT8 ConvRot)" },
            ],
          },
        ],
      },
    ],
    { sourceKey: "workflow", modelSelectionsBySource: { workflow: { checkpoint: ["v1"] } } },
  );

  assert.match(html, /data-source-workflow-choice/);
  assert.equal((html.match(/data-checkpoint-card/g) || []).length, 2);
  assert.equal((html.match(/data-checkpoint-drag-handle/g) || []).length, 2);
  assert.match(html, /data-source-model-value="v1"[^>]*checked/);
  assert.doesNotMatch(
    html.match(/data-source-model-value="v2"[^>]*>/)?.[0] || "",
    /checked/,
  );
  assert.match(html, />FP8<\/small>/);
  assert.match(html, />INT8<\/small>/);
  assert.match(html, /1 of 2 selected/);
  assert.match(html, /1 checkpoint selected · 1 generation will be queued/);
});

test("the tag sidebar appears only with a vocabulary and narrows the tier board", () => {
  const sources = [
    {
      source_key: "workflow",
      display_name: "Portrait Workflow",
      available: true,
      model_selectors: [
        {
          parameter_id: "checkpoint",
          label: "Checkpoint",
          default: "v1",
          choices: [
            { value: "v1", label: "Version 1", checkpoint_id: "cp1_" + "1".repeat(64) },
            { value: "v2", label: "Version 2", checkpoint_id: "cp1_" + "2".repeat(64) },
            { value: "v3", label: "Version 3" },
          ],
        },
      ],
    },
  ];
  const checkpointTags = {
    revision: 0,
    tags: [{ id: "tag-1", name: "anime", identities: ["cp1_" + "1".repeat(64)] }],
  };

  // An empty vocabulary leaves the board and the sidebar exactly as shipped;
  // the only new affordance is the + button that composes the first tag.
  const quiet = sourcePickerDialogMarkup(sources, { sourceKey: "workflow" });
  assert.doesNotMatch(quiet, /checkpoint-tag-sidebar/);
  assert.doesNotMatch(quiet, /checkpoint-tag-chip/);
  assert.doesNotMatch(quiet, /checkpoint-tag-popover/);
  assert.match(quiet, /data-action="edit-tags"/);

  const tagged = sourcePickerDialogMarkup(sources, {
    sourceKey: "workflow",
    checkpointTags,
    modelSelectionsBySource: { workflow: { checkpoint: ["v1"] } },
  });
  assert.match(tagged, /checkpoint-tag-sidebar/);
  assert.match(tagged, /data-action="sidebar-tag" data-tag="all"/);
  assert.match(tagged, /data-action="sidebar-tag" data-tag="anime"/);
  assert.match(tagged, /data-action="sidebar-tag" data-tag="untagged"/);
  assert.match(tagged, /data-action="edit-tags" data-checkpoint-value="v1"/);
  // An identity-less choice stays exactly as shipped: no tag affordance.
  const untaggable = tagged.match(/<article[^>]*data-checkpoint-value="v3"[\s\S]*?<\/article>/)?.[0] || "";
  assert.doesNotMatch(untaggable, /checkpoint-card-tags/);

  // The sidebar selection narrows the board; a tag nothing carries empties the
  // tiers that did have choices and says so.
  const narrowed = sourcePickerDialogMarkup(sources, {
    sourceKey: "workflow",
    checkpointTags,
    sidebarTag: "Portraits",
  });
  const visible = [...narrowed.matchAll(/<article[^>]*data-checkpoint-value="(v\d)"/g)].map((match) => match[1]);
  assert.deepEqual(visible, []);
  assert.equal((narrowed.match(/No matching checkpoints/g) || []).length, 1);

  const popover = sourcePickerDialogMarkup(sources, {
    sourceKey: "workflow",
    checkpointTags,
    tagPopoverValue: "v1",
  });
  assert.match(popover, /checkpoint-tag-popover/);
  assert.match(popover, /data-action="toggle-tag" data-checkpoint-value="v1" data-tag="anime" checked/);
  assert.match(popover, /data-action="create-tag"/);
  assert.match(popover, /placeholder="New tag…"/);
});

test("a selection handed to the picker is reported as a status, escaped, and optional", () => {
  const sources = [
    {
      source_key: "workflow",
      display_name: "Portrait Workflow",
      available: true,
      model_selectors: [
        {
          parameter_id: "checkpoint",
          label: "Checkpoint",
          default: "v1",
          choices: [{ value: "v1", label: "Version 1", checkpoint_id: "cp1_" + "1".repeat(64) }],
        },
      ],
    },
  ];
  const notice = 'Pre-checked the 1 checkpoint that made 2 of your 3 selected images, replacing the 0 checkpoints this workflow was set to run. Portrait Workflow does not offer 1 of them: “<Utopic> & Co.”.';
  const html = sourcePickerDialogMarkup(sources, {
    sourceKey: "workflow",
    modelSelectionsBySource: { workflow: { checkpoint: ["v1"] } },
    notice,
  });
  assert.match(html, /<p class="source-picker-notice" role="status">Pre-checked the 1 checkpoint that made 2 of your 3 selected images/);
  // A model name is text the workflow published, never markup this dialog draws.
  assert.ok(html.includes("&lt;Utopic&gt; &amp; Co."), html);
  // The notice sits with the checkpoints it describes, above the tier board.
  assert.ok(html.indexOf("source-picker-notice") < html.indexOf("data-checkpoint-tier-board"));
  const quiet = sourcePickerDialogMarkup(sources, { sourceKey: "workflow", modelSelectionsBySource: { workflow: { checkpoint: ["v1"] } } });
  assert.doesNotMatch(quiet, /source-picker-notice/);
});

test("source picker renders persisted preference tiers without legacy metadata", () => {
  const sources = [
    {
      source_key: "one",
      display_name: "One",
      instance_id: "default",
      available: true,
      generation_source: {
        generation_type: "text_to_image",
        base_model: {
          architecture: "flux_dev",
          architecture_label: "FLUX Dev",
          family: "flux",
          family_label: "FLUX",
          introduced_at: "2023-08-01",
        },
        technologies: [{ id: "controlnet", label: "ControlNet" }],
      },
      model_selectors: [
        {
          parameter_id: "checkpoint",
          label: "Checkpoint",
          description: "Choose one or more model releases.",
          default: "v1",
          choices: [
            { value: "v1", label: "Version 1", released_month: "2026-01", checkpoint_id: "cp1_" + "1".repeat(64) },
            { value: "v2", label: "Version 2", checkpoint_id: "cp1_" + "2".repeat(64) },
          ],
        },
      ],
    },
    { source_key: "offline", display_name: "Offline", available: false },
  ];
  const html = sourcePickerDialogMarkup(sources, {
    sourceKey: "one",
    modelSelectionsBySource: {
      one: { checkpoint: ["v1", "v2"] },
    },
    checkpointTiers: { A: ["cp1_" + "2".repeat(64)], B: ["cp1_" + "1".repeat(64)] },
  });

  const top = html.match(/data-checkpoint-tier="A"[\s\S]*?<\/section>/)?.[0] || "";
  const preferred = html.match(/data-checkpoint-tier="B"[\s\S]*?<\/section>/)?.[0] || "";
  const occasional = html.match(/data-checkpoint-tier="D"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(top, /Version 2/);
  assert.doesNotMatch(top, /Version 1/);
  assert.match(preferred, /Version 1/);
  assert.match(occasional, /Drop checkpoints here/);
  assert.match(occasional, /data-checkpoint-tier-toggle[^>]*disabled/);
  assert.doesNotMatch(html, /FLUX Dev architecture|<select data-source-workflow-choice/);
  assert.match(html, /class="source-workflow-option-name">One<\/strong>/);
  assert.match(html, /data-action="select-all-checkpoints"/);
  assert.match(html, /data-action="clear-all-checkpoints"/);
  assert.match(html, /data-action="cancel-generation-source-dialog">Cancel/);
  assert.match(html, /data-action="apply-generation-source-dialog"[^>]*>Apply/);
  assert.doesNotMatch(
    html,
    /Primary|Include|Rating|Color|Available|Introduced|Generation type|Technologies|ControlNet|2023/,
  );
});

test("source picker orders the workflow row from most advanced to simplest", () => {
  // The catalog the appliance publishes today, in the display-name order the
  // API returns it.
  const nodes = { 4: 90, 3: 77, 2: 72, 1: 67, 0: 19 };
  const upscalers = { 4: 2, 3: 1, 2: 1, 1: 1, 0: 0 };
  const sources = [0, 1, 2, 3, 4].map((index) => ({
    source_key: `moody-${index}`,
    display_name: [
      "Moody Krea2 Minimal v1",
      "Moody Krea2 Simple v2",
      "Moody Krea2 Primer v1",
      "Moody Krea2 Advanced v1",
      "Moody Krea2 i2i 4KHD v1",
    ][index],
    available: true,
    generation_source: {
      generation_type: index === 4 ? "image_to_image" : "text_to_image",
      dimension_policy: index === 4 ? "source_image" : "explicit",
      tags: index === 4 ? ["krea2", "seedvr2", "ultimate_sd_upscale"] : ["krea2", "ultimate_sd_upscale"],
      base_model: { architecture: "krea2", architecture_label: "Krea 2" },
    },
    technical_inventory: {
      node_counts: { compiled_api: nodes[index] },
      upscalers: Array.from({ length: upscalers[index] }, () => ({ artifact: "4x-UltraSharp" })),
      samplers: [{ class_type: "KSampler" }],
    },
  }));

  const html = sourcePickerDialogMarkup(sources, { sourceKey: "moody-2" });
  const row = html.match(/<div class="source-workflow-row"[\s\S]*?<\/div>/)?.[0] || "";
  assert.match(row, /role="radiogroup"/);
  assert.deepEqual(
    [...row.matchAll(/data-source-workflow-key="([^"]+)"/g)].map(([, key]) => key),
    ["moody-4", "moody-3", "moody-2", "moody-1", "moody-0"],
  );
  assert.deepEqual(
    [...row.matchAll(/class="source-workflow-option-tier">([^<]+)<\/span>/g)].map(([, tier]) => tier),
    ["Highest quality", "Advanced", "Balanced", "Fast", "Simplest"],
  );
  assert.deepEqual(
    [...row.matchAll(/class="source-workflow-option-name">([^<]+)<\/strong>/g)].map(([, name]) => name),
    ["i2i 4KHD", "Advanced", "Primer", "Simple", "Minimal"],
  );
  assert.match(row, /class="source-workflow-option-meta">~2m 28s · 90 nodes · 2 upscales<\/small>/);
  assert.match(row, /class="source-workflow-option-meta">~17s · 19 nodes · 0 upscales<\/small>/);
  // The published full name survives as the tooltip, and exactly one button
  // is in the tab order: the selected one.
  assert.match(row, /title="Moody Krea2 i2i 4KHD v1"/);
  assert.equal((row.match(/aria-checked="true" tabindex="0"/g) || []).length, 1);
  assert.match(row, /data-source-workflow-key="moody-2"[^>]*aria-checked="true" tabindex="0"/);
});

test("source picker offers one available workflow at a time", () => {
  const sources = [
    { source_key: "one", display_name: "One", available: true },
    { source_key: "two", display_name: "Two", available: true },
    { source_key: "offline", display_name: "Offline", available: false },
  ];
  const html = sourcePickerDialogMarkup(sources, { sourceKey: "two" });
  const row = html.match(/<div class="source-workflow-row"[\s\S]*?<\/div>/)?.[0] || "";

  assert.deepEqual(
    [...row.matchAll(/data-source-workflow-key="([^"]+)"/g)].map(([, key]) => key),
    ["one", "two"],
  );
  assert.match(row, /data-source-workflow-key="two"[^>]*aria-checked="true" tabindex="0"/);
  assert.match(row, /data-source-workflow-key="one"[^>]*aria-checked="false" tabindex="-1"/);
  assert.doesNotMatch(html, /offline|Offline/);
  assert.doesNotMatch(html, /data-source-draft-key|data-source-primary-key/);
});

test("source picker search filters cards and temporarily disables reordering", () => {
  const html = sourcePickerDialogMarkup(
    [
      {
        source_key: "models",
        display_name: "Models",
        available: true,
        model_selectors: [
          {
            parameter_id: "checkpoint",
            default: "alpha",
            choices: [
              { value: "alpha", label: "Alpha portrait" },
              { value: "beta", label: "Beta landscape" },
            ],
          },
        ],
      },
    ],
    {
      sourceKey: "models",
      searchQuery: "portrait",
      modelSelectionsBySource: { models: { checkpoint: ["alpha", "beta"] } },
    },
  );

  assert.match(html, /value="portrait"/);
  assert.match(html, /Alpha portrait/);
  assert.doesNotMatch(html, /Beta landscape/);
  assert.match(html, /data-checkpoint-drag-handle[^>]*draggable="false"[^>]*disabled/);
  assert.match(html, /Clear search to reorder checkpoints/);
});

test("source picker exposes tri-state tier controls and disables Apply at zero selections", () => {
  const html = sourcePickerDialogMarkup(
    [
      {
        source_key: "tiered",
        display_name: "Tiered",
        available: true,
        model_selectors: [
          {
            parameter_id: "checkpoint",
            default: "one",
            choices: [
              { value: "one", label: "One", checkpoint_id: "cp1_" + "1".repeat(64) },
              { value: "two", label: "Two", checkpoint_id: "cp1_" + "2".repeat(64) },
            ],
          },
        ],
      },
    ],
    {
      sourceKey: "tiered",
      modelSelectionsBySource: { tiered: { checkpoint: [] } },
      checkpointTiers: { A: ["cp1_" + "1".repeat(64), "cp1_" + "2".repeat(64)] },
    },
  );

  const top = html.match(/data-checkpoint-tier="A"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(top, />0\/2<\/small>/);
  assert.doesNotMatch(top, /data-indeterminate|checked/);
  assert.match(html, /data-action="apply-generation-source-dialog" disabled/);
  assert.match(html, /0 checkpoints selected · 0 generations will be queued/);
});

test("source picker leaves architecture out of the workflow row", () => {
  const html = sourcePickerDialogMarkup(
    [
      {
        source_key: "krea",
        display_name: "Krea Workflow",
        available: true,
        generation_source: {
          base_model: {
            architecture: "krea_2",
            architecture_label: "Krea 2",
            timeline: { architecture: { introduced_month: "2026-06" } },
          },
        },
      },
    ],
    { sourceKey: "krea" },
  );

  assert.match(html, /class="source-workflow-option-name">Krea Workflow<\/strong>/);
  assert.doesNotMatch(html, /Krea 2 architecture|0 checkpoints/);
  assert.doesNotMatch(html, /June 2026|Introduced|Generation type|Technologies/);
});

test("card overlay keeps viewing actions, selection, and individual delete", () => {
  const generation = {
    id: "g1",
    workflow_display_name: "Portrait Workflow",
    checkpoint_label: "Moody Krea 2 V5 BF16",
    comfyui_instance_id: "worker-2",
    comfyui_instance_label: "Secondary",
    accepted_at: "2026-07-12T12:00:00Z",
    generation_duration_seconds: 90,
    status: "failed_with_artifacts",
    recall_available: true,
    is_favorite: false,
    final_prompt: "private prompt",
    resolved_seeds: { seed: 99 },
    display_artifact: {
      kind: "image",
      content_url: "/api/artifacts/current/content",
    },
  };
  const html = cardActionsMarkup(generation);
  assert.doesNotMatch(html, /Moody Krea 2 V5 BF16|1m 30s|card-footer/);
  assert.doesNotMatch(html, /Portrait Workflow|Secondary/);
  assert.match(html, /aria-label="Generation details" title="Open generation details"/);
  assert.doesNotMatch(html, /Jul 12|2026/);
  assert.match(html, /data-action="open-detail"/);
  assert.match(html, /href="\/api\/artifacts\/current\/content" download aria-label="Download current image"/);
  assert.equal((html.match(/<button/g) || []).length, 5);
  assert.match(html, /aria-label="Add to Favorites" aria-pressed="false"/);
  // Nothing sends a copy to ComfyUI from the card itself: that belongs with the
  // selection tools, and the full-screen viewer carries it for one image.
  assert.doesNotMatch(html, /push-comfyui/);
  assert.ok(html.indexOf('data-action="toggle-favorite"') < html.indexOf('data-action="recall"'));
  assert.match(html, /data-action="recall"[^>]+aria-label="Recall settings"/);
  assert.doesNotMatch(html, /data-action="move-generation"/);
  assert.match(html, /aria-label="Recall settings"[^>]*>[\s\S]*?<svg[^>]+viewBox="0 0 24 24"/);
  assert.doesNotMatch(html, />Recall settings<\/button>/);
  assert.match(html, /class="delete-generation-button" data-action="delete-generation" data-generation-id="g1" aria-label="Delete generation" title="Permanently delete this generation"/);
  assert.ok(html.indexOf('data-action="select-gallery-card"') < html.indexOf('data-action="delete-generation"'));
  assert.doesNotMatch(html, /Failed|private prompt|99|Cancel/);

  const historical = cardActionsMarkup({
    ...generation,
    recall_source_available: false,
    recall_warning: "The original generation source is unavailable; the current source will stay selected.",
  });
  assert.match(historical, /data-action="recall"[^>]+aria-label="Recall settings"/);
  assert.doesNotMatch(historical, /data-action="recall"[^>]+disabled/);
  assert.match(historical, /title="The original generation source is unavailable; the current source will stay selected\."/);

  const active = cardActionsMarkup({ ...generation, is_favorite: true });
  assert.match(active, /aria-label="Remove from Favorites" aria-pressed="true"/);
  assert.match(active, /<svg[^>]+viewBox="0 0 24 24"/);

});

test("generation source controls omit legacy color and comparison presentation", () => {
  const baseState = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    sources: [publishedSource],
    activeSourceKey: publishedSource.source_key,
    sourceCatalogStatus: "ready",
    sourceDetailLoading: false,
    parameters: { prompt: "a tree with chickens" },
    fieldErrors: {},
    formError: null,
    selectedGenerationTargetCount: 3,
    sourceColors: { [publishedSource.source_key]: "#2E86C1" },
  };
  const panel = generationPanelMarkup(baseState, publishedSource, publishedInterface);
  const dialog = sourcePickerDialogMarkup([publishedSource], {
    sourceKey: publishedSource.source_key,
    sourceColors: baseState.sourceColors,
    sourceColorEditorKey: publishedSource.source_key,
  });

  assert.match(panel, /Krea 2 NSFW V4/);
  assert.match(panel, /3 checkpoints selected/);
  assert.match(panel, /aria-labelledby="generation-source-label generation-source-value"/);
  assert.doesNotMatch(panel, /source-color-dot|sources selected|generations planned/);
  assert.doesNotMatch(
    dialog,
    /source-color|type="color"|data-source-rating|data-source-primary|data-source-draft/,
  );
});

test("generation quantity stepper renders beside the generate button and tracks the value", () => {
  const baseState = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    sources: [publishedSource],
    activeSourceKey: publishedSource.source_key,
    sourceCatalogStatus: "ready",
    sourceDetailLoading: false,
    parameters: { prompt: "a tree with chickens" },
    fieldErrors: {},
    formError: null,
    selectedGenerationTargetCount: 1,
  };
  const render = (quantity) =>
    generationPanelMarkup(
      quantity === undefined ? baseState : { ...baseState, generationQuantity: quantity },
      publishedSource,
      publishedInterface,
    );
  const arrow = (html, action) =>
    html.match(new RegExp(`<button type="button" class="quantity-arrow" data-action="${action}"[^>]*>[^<]*</button>`))?.[0] || "";

  const atOne = render(1);
  assert.match(atOne, /class="generate-row"/);
  assert.match(
    atOne,
    /<button id="generate-button" class="button primary" data-action="generate"[^>]*aria-busy="false"\s*>Generate<\/button>/,
  );
  assert.ok(atOne.indexOf('id="generate-button"') < atOne.indexOf('id="generation-quantity"'));
  assert.match(
    atOne,
    /id="generation-quantity" class="quantity-value" type="text" inputmode="numeric" autocomplete="off" value="1" aria-label="Generation quantity"/,
  );
  assert.doesNotMatch(arrow(atOne, "increment-generation-quantity"), /disabled/);
  assert.match(arrow(atOne, "decrement-generation-quantity"), /disabled/);

  const atFive = render(5);
  assert.match(atFive, /value="5"/);
  assert.doesNotMatch(arrow(atFive, "increment-generation-quantity"), /disabled/);
  assert.doesNotMatch(arrow(atFive, "decrement-generation-quantity"), /disabled/);

  const atMax = render(16);
  assert.match(atMax, /value="16"/);
  assert.match(arrow(atMax, "increment-generation-quantity"), /disabled/);
  assert.doesNotMatch(arrow(atMax, "decrement-generation-quantity"), /disabled/);

  // Fixture states without the field fall back to the minimum.
  const missing = render(undefined);
  assert.match(missing, /value="1"/);
  assert.match(arrow(missing, "decrement-generation-quantity"), /disabled/);

  const submitting = generationPanelMarkup(
    { ...baseState, generationQuantity: 3, submitting: true, selectedGenerationTargetCount: 3 },
    publishedSource,
    publishedInterface,
  );
  assert.match(submitting, /id="generation-quantity"[^>]*disabled/);
  assert.match(arrow(submitting, "increment-generation-quantity"), /disabled/);
  assert.match(arrow(submitting, "decrement-generation-quantity"), /disabled/);
});

test("gallery overlays show only checkpoint metadata and keep details accessible without a checkpoint", () => {
  const base = {
    id: "g1",
    status: "succeeded",
    generation_duration_seconds: 90,
    checkpoint_label: 'Moody <Krea> & "V5"',
    display_artifact: { kind: "image", content_url: "/api/artifacts/current/content" },
  };
  const html = galleryCardMarkup(base);
  assert.match(html, /data-gallery-card="generation"/);
  assert.match(html, /class="card-checkpoint card-hover-reveal" title="Moody &lt;Krea&gt; &amp; &quot;V5&quot;"><span class="checkpoint-name">Moody &lt;Krea&gt; &amp; &quot;V5&quot;<\/span>/);
  assert.match(html, /class="card-hover-scrim" aria-hidden="true"/);
  assert.doesNotMatch(html, /card-footer|card-metadata|1m 30s|<footer/);
  const noCheckpoint = galleryCardMarkup({ ...base, checkpoint_label: "" });
  assert.doesNotMatch(noCheckpoint, /card-checkpoint/);
  assert.match(noCheckpoint, /data-action="open-detail"[^>]+aria-label="Generation details"/);
  assert.match(detailMarkup(base), /Generation time: 1m 30s/);
});

test("a reel card captions its checkpoint in a strip under the picture, never behind a hover", () => {
  const identity = `cp1_${"a".repeat(64)}`;
  const base = {
    id: "reel-1",
    status: "succeeded",
    checkpoint_label: "Moody Krea 2 V5 BF16",
    checkpoint_id: identity,
    display_artifact: { kind: "image", content_url: "/api/artifacts/current/content" },
  };
  const tiers = { A: [identity] };
  const strip = galleryCardMarkup(base, { checkpointCaption: "strip", checkpointTiers: tiers });
  assert.match(strip, /class="card-caption-strip"><span class="checkpoint-rank checkpoint-tier-A"[^>]*><span>A<\/span><\/span><span class="checkpoint-name">Moody Krea 2 V5 BF16<\/span><\/div>/);
  assert.doesNotMatch(strip, /card-checkpoint/);
  // The strip sits outside the media frame, so the hover scrim and action row never cover it.
  assert.match(strip, /<\/div>\s*<div class="card-caption-strip">/);
  // A card with no checkpoint label draws neither the strip nor the hover overlay.
  const unlabeled = galleryCardMarkup({ ...base, checkpoint_label: "" }, { checkpointCaption: "strip", checkpointTiers: tiers });
  assert.doesNotMatch(unlabeled, /card-caption-strip/);
  assert.doesNotMatch(unlabeled, /card-checkpoint/);
  // A label without a checkpoint identity names the checkpoint without a rank chip.
  const unkeyed = galleryCardMarkup({ ...base, checkpoint_id: null }, { checkpointCaption: "strip", checkpointTiers: tiers });
  assert.match(unkeyed, /class="card-caption-strip"><span class="checkpoint-name">Moody Krea 2 V5 BF16<\/span>/);
  assert.doesNotMatch(unkeyed, /checkpoint-rank/);
  // The reveal default a personal folder wears is untouched by the strip option.
  const reveal = galleryCardMarkup(base, { checkpointTiers: tiers });
  assert.match(reveal, /class="card-checkpoint card-hover-reveal"/);
  assert.doesNotMatch(reveal, /card-caption-strip/);
});

test("generation duration uses only whole minutes and seconds", () => {
  assert.equal(formatGenerationDuration(0), "0s");
  assert.equal(formatGenerationDuration(29.6), "30s");
  assert.equal(formatGenerationDuration(60), "1m 0s");
  assert.equal(formatGenerationDuration(3661), "61m 1s");
  assert.equal(formatGenerationDuration(null), null);
  assert.equal(formatGenerationDuration(-1), null);
});

test("generation ETA rounds up while active and becomes overdue at zero", () => {
  assert.equal(formatGenerationEta(29.1), "About 30s left");
  assert.equal(formatGenerationEta(90), "About 1m 30s left");
  assert.equal(formatGenerationEta(0), "Taking longer than expected");
  assert.equal(formatGenerationEta(-0.1), "Taking longer than expected");
  assert.equal(formatGenerationEta(null), null);
  assert.equal(formatGenerationEta(Number.NaN), null);
});

test("next-in countdown rounds up, becomes overdue at zero, and waits without an estimate", () => {
  assert.equal(formatNextInCountdown(90), "Next in 1m 30s");
  assert.equal(formatNextInCountdown(29.1), "Next in 30s");
  assert.equal(formatNextInCountdown(0.4), "Next in 1s");
  assert.equal(formatNextInCountdown(0), "Taking longer than expected");
  assert.equal(formatNextInCountdown(-5), "Taking longer than expected");
  assert.equal(formatNextInCountdown(null), "Next in…");
  assert.equal(formatNextInCountdown(Number.NaN), "Next in…");
});

test("active generation ETA anchors the server estimate to the client clock", () => {
  const now = Date.parse("2026-07-17T12:00:00Z");
  const generation = {
    id: "generation-eta-direct",
    status: "running",
    progress: {
      kind: "indeterminate",
      label: "Main sampling",
      updated_at: "2026-07-17T12:00:00Z",
      eta: {
        remaining_seconds: 90,
        completion_at: "2026-07-17T12:01:30Z",
        updated_at: "2026-07-17T12:00:00Z",
      },
    },
  };
  const eta = activeGenerationEta(generation, now);
  assert.ok(eta);
  assert.equal(eta.completionTimestamp, now + 90_000);

  assert.equal(
    activeGenerationEta({ id: "generation-eta-queued", status: "queued", progress: generation.progress }, now),
    null,
  );
  assert.equal(
    activeGenerationEta(
      {
        id: "generation-eta-missing",
        status: "running",
        progress: { kind: "indeterminate", label: "Loading model", updated_at: "2026-07-17T12:00:00Z" },
      },
      now,
    ),
    null,
  );
});

test("galleryMarkup shows a filter-specific empty state and folder tiles only unfiltered", () => {
  const empty = galleryMarkup([], { favoritesMode: "favorites" });
  assert.match(empty, /No images match these filters/);
  assert.match(empty, /change the Favorites filter/);
  assert.doesNotMatch(empty, /No generations yet|This collection is empty/);
  assert.doesNotMatch(galleryMarkup([]), /No images match these filters/);
  assert.doesNotMatch(galleryMarkup([], { currentCollectionId: "c1" }), /No images match these filters/);
  const unfavoritedEmpty = galleryMarkup([], { favoritesMode: "unfavorited" });
  assert.match(unfavoritedEmpty, /No images match these filters/);
  assert.match(unfavoritedEmpty, /change the Favorites filter/);
  assert.doesNotMatch(unfavoritedEmpty, /No generations yet/);
  const collection = { id: "c1", name: "Saved <folder>", is_favorite: true, generation_count: 2 };
  const generation = {
    id: "g1", workflow_display_name: "Portrait Workflow", status: "succeeded",
    accepted_at: "2026-07-12T12:00:00Z", is_favorite: true,
    display_artifact: { kind: "image", thumbnail_url: "/api/artifacts/a1/thumbnail", content_url: "/api/artifacts/a1/content" },
  };
  const filtered = galleryMarkup([generation], {
    currentCollectionId: null,
    favoritesMode: "favorites",
    collections: [collection],
  });
  assert.match(filtered, /class="gallery-card is-favorited status-succeeded"/);
  assert.doesNotMatch(filtered, /No images match these filters/);
  // Folder tiles belong to the unfiltered view only; both filtered states show
  // generation cards, because a folder subtree ignores the filter.
  const unfiltered = galleryMarkup([generation], { currentCollectionId: null, collections: [collection] });
  assert.match(unfiltered, /class="collection-tile is-favorited"/);
  assert.match(unfiltered, /Saved &lt;folder&gt;/);
});

test("topbar favorites button cycles three states under one accessible name", () => {
  const shellFor = (favoritesMode) => shellMarkup({
    session: { user: { role: "user", username: "artist" } },
    collections: [],
    favoritesMode,
  });
  const buttonOf = (shell) => shell.match(/<button[^>]*data-action="toggle-favorites-filter"[^>]*>/)?.[0] ?? "";
  const shell = shellFor("all");
  const button = buttonOf(shell);
  assert.match(button, /aria-label="Favorites"/);
  assert.match(button, /aria-pressed="false"/);
  assert.match(button, /title="Show only favorites"/);
  assert.match(button, /data-favorites-mode="all"/);
  assert.match(
    shell,
    /<button[^>]*data-action="toggle-favorites-filter"[^>]*><svg viewBox="0 0 24 24"[^>]*><path d="M12 21s-7\.2-4\.4-9\.5-8\.7/
  );
  // The slash ships with every copy of the icon and is revealed by CSS, so cycling
  // states only rewrites attributes and the label.
  assert.match(shell, /class="favorites-slash-backing"/);
  assert.match(shell, /class="favorites-slash"/);
  assert.doesNotMatch(shell, /♡/);
  assert.match(shell, /class="favorites-launch-label">Favorites/);

  const favorites = shellFor("favorites");
  assert.match(buttonOf(favorites), /aria-pressed="true"/);
  assert.match(buttonOf(favorites), /title="Showing only favorites"/);
  assert.match(buttonOf(favorites), /aria-label="Favorites"/);
  assert.match(favorites, /class="favorites-launch-label">Favorites/);

  const unfavorited = shellFor("unfavorited");
  assert.match(buttonOf(unfavorited), /aria-pressed="mixed"/);
  assert.match(buttonOf(unfavorited), /title="Showing only unfavorited items"/);
  assert.match(buttonOf(unfavorited), /aria-label="Favorites"/);
  assert.match(buttonOf(unfavorited), /data-favorites-mode="unfavorited"/);
  assert.match(unfavorited, /class="favorites-launch-label">Unfavorited/);
});

test("the withdrawn rank filter leaves the toolbar holding only Favorites", () => {
  const shell = shellMarkup({
    session: { user: { role: "user", username: "artist" } },
    collections: [],
    excludedCheckpointRanks: ["C"],
  });
  // The control is withdrawn rather than hidden, so nothing of it reaches the page: no buttons,
  // no group, and no divider between Favorites and the layout control.
  assert.doesNotMatch(shell, /toggle-checkpoint-rank-filter/);
  assert.doesNotMatch(shell, /checkpoint-rank-filter/);
  assert.doesNotMatch(shell, /Visible model ranks/);
  // Everything else in that corner of the toolbar is untouched.
  assert.match(shell, /data-action="toggle-favorites-filter"/);
  assert.match(shell, /data-gallery-layout="classic"/);
  assert.match(shell, /id="gallery-scale"/);
});

test("one generation renders one card while progressive media changes in place", () => {
  const generation = {
    id: "g1",
    workflow_display_name: "Progressive",
    accepted_at: "2026-07-12T12:00:00Z",
    status: "running",
    recall_available: true,
    cancel_allowed: true,
    expected_width: 384,
    expected_height: 512,
    display_artifact: {
      kind: "image",
      role: "image.base",
      thumbnail_url: "/api/artifacts/a1/thumbnail",
      content_url: "/api/artifacts/a1/content",
    },
    final_artifact_count: 0,
  };
  const first = galleryCardMarkup(generation);
  const next = galleryCardMarkup({
    ...generation,
    display_artifact: { ...generation.display_artifact, role: "image.refined", thumbnail_url: "/api/artifacts/a2/thumbnail" },
  });
  assert.equal((first.match(/<article class="gallery-card/g) || []).length, 1);
  assert.equal((next.match(/<article class="gallery-card/g) || []).length, 1);
  assert.match(first, /a1\/thumbnail/);
  assert.match(next, /a2\/thumbnail/);
  assert.match(first, /--gallery-media-aspect: 384 \/ 512/);
  assert.match(first, /data-action="cancel-generation"/);
  assert.match(first, /data-action="open-photo"/);
  assert.match(first, /data-action="open-detail"/);
});

test("photo viewer exposes explicit sizing and playback state, omits unavailable navigation controls, and shows active status", () => {
  const html = photoViewerMarkup(
    {
      id: "g-live",
      workflow_display_name: "Progressive source",
      status: "running",
      current_stage_label: "Refining details",
      display_artifact: {
        kind: "image",
        content_url: "/api/artifacts/latest/content",
      },
    },
    { hasOlder: true, hasNewer: false },
  );
  assert.match(html, /src="\/api\/artifacts\/latest\/content"/);
  assert.match(html, /data-photo-view-mode="fill"/);
  assert.match(
    html,
    /class="favorite-button photo-viewer-favorite photo-viewer-control" data-action="toggle-favorite" data-generation-id="g-live" aria-label="Add to Favorites" aria-pressed="false" title="Add to Favorites"/,
  );
  assert.match(
    html,
    /class="delete-generation-button photo-viewer-delete photo-viewer-control" data-action="delete-generation" data-generation-id="g-live" aria-label="Delete generation" title="Permanently delete this generation"/,
  );
  assert.match(
    html,
    /class="download-button photo-viewer-download photo-viewer-control" href="\/api\/artifacts\/latest\/content" download aria-label="Download current image" title="Download current image"/,
  );
  assert.ok(
    html.indexOf('photo-viewer-download') <
      html.indexOf('photo-viewer-favorite') &&
      html.indexOf('photo-viewer-favorite') <
      html.indexOf('photo-viewer-delete') &&
      html.indexOf('photo-viewer-delete') <
      html.indexOf('photo-viewer-toggle photo-viewer-slideshow'),
  );
  assert.match(html, /data-photo-toggle-state="hold" role="group" aria-label="Playback mode"/);
  assert.match(html, /data-photo-playback-mode="hold" aria-pressed="true">Hold<\/button>/);
  assert.match(html, /aria-label="Slideshow mode" aria-checked="false"/);
  assert.match(html, /data-photo-playback-mode="slideshow" aria-pressed="false">Slideshow<\/button>/);
  assert.match(html, /photo-viewer-view-controls" role="group" aria-label="Image sizing"/);
  assert.match(html, /data-photo-view-mode="actual" aria-pressed="false"[^>]*>1:1<\/button>/);
  assert.match(html, /data-photo-view-mode="fit" aria-pressed="false">Fit<\/button>/);
  assert.match(html, /aria-label="Fill image" aria-checked="true"/);
  assert.match(html, /data-photo-view-mode="fill" aria-pressed="true">Fill<\/button>/);
  assert.match(html, /draggable="false"/);
  assert.match(html, /data-action="toggle-photo-fullscreen" aria-pressed="false">Full screen/);
  assert.match(html, /aria-label="Close image viewer"/);
  assert.doesNotMatch(html, /data-direction="newer"/);
  assert.match(html, /photo-viewer-older[^>]*data-direction="older"[^>]*>›<\/button>/);
  assert.match(html, /<div class="photo-viewer-status" role="status">Refining details<\/div>/);
  assert.match(html, /<div class="photo-viewer-next-in" role="timer" hidden><\/div>/);

  const middle = photoViewerMarkup(
    {
      id: "g-middle",
      workflow_display_name: "Progressive source",
      status: "succeeded",
      display_artifact: { kind: "image", content_url: "/middle.png" },
    },
    { hasOlder: true, hasNewer: true },
  );
  assert.match(middle, /data-direction="newer"/);
  assert.match(middle, /data-direction="older"/);

  const fit = photoViewerMarkup(
    {
      id: "g-fit",
      workflow_display_name: "Published source",
      status: "succeeded",
      display_artifact: { kind: "image", content_url: "/fit.png" },
    },
    {},
    "fit",
    "slideshow",
  );
  assert.match(fit, /data-photo-view-mode="fit"/);
  assert.match(fit, /data-photo-toggle-state="slideshow" role="group" aria-label="Playback mode"/);
  assert.match(fit, /data-photo-playback-mode="hold" aria-pressed="false">Hold<\/button>/);
  assert.match(fit, /aria-label="Slideshow mode" aria-checked="true"/);
  assert.match(fit, /data-photo-playback-mode="slideshow" aria-pressed="true">Slideshow<\/button>/);
  assert.match(fit, /photo-viewer-view-controls" role="group" aria-label="Image sizing"/);
  assert.match(fit, /data-photo-view-mode="actual" aria-pressed="false"[^>]*>1:1<\/button>/);
  assert.match(fit, /data-photo-view-mode="fit" aria-pressed="true">Fit<\/button>/);
  assert.match(fit, /aria-label="Fill image" aria-checked="false"/);
  assert.match(fit, /data-photo-view-mode="fill" aria-pressed="false">Fill<\/button>/);
  assert.doesNotMatch(fit, /disabled/);

  const actual = photoViewerMarkup(
    {
      id: "g-actual",
      workflow_display_name: "Published source",
      status: "succeeded",
      display_artifact: { kind: "image", content_url: "/actual.png" },
    },
    {},
    "actual",
  );
  assert.match(actual, /data-photo-view-mode="actual"/);
  assert.match(actual, /data-photo-view-mode="actual" aria-pressed="true"[^>]*>1:1<\/button>/);
  assert.match(actual, /data-photo-view-mode="fit" aria-pressed="false">Fit<\/button>/);
  assert.match(actual, /data-photo-view-mode="fill" aria-pressed="false">Fill<\/button>/);
  assert.ok(
    actual.indexOf('data-photo-view-mode="actual"') <
      actual.indexOf('class="photo-viewer-toggle photo-viewer-mode'),
  );

  const favorited = photoViewerMarkup(
    {
      id: "g-fav",
      workflow_display_name: "Favorited source",
      status: "succeeded",
      is_favorite: true,
      display_artifact: { kind: "image", content_url: "/fav.png" },
    },
    {},
  );
  assert.match(
    favorited,
    /class="favorite-button photo-viewer-favorite photo-viewer-control" data-action="toggle-favorite" data-generation-id="g-fav" aria-label="Remove from Favorites" aria-pressed="true" title="Remove from Favorites"/,
  );
  assert.ok(
    favorited.indexOf('photo-viewer-favorite') <
      favorited.indexOf('photo-viewer-toggle photo-viewer-slideshow'),
  );

  const pendingDeletion = photoViewerMarkup(
    {
      id: "g-pending",
      workflow_display_name: "Pending source",
      status: "cancel_requested",
      delete_pending: true,
      display_artifact: { kind: "image", content_url: "/pending.png" },
    },
    {},
  );
  assert.match(
    pendingDeletion,
    /class="delete-generation-button photo-viewer-delete photo-viewer-control" data-action="delete-generation" data-generation-id="g-pending" disabled aria-label="Deletion pending" title="Cancellation and deletion are being reconciled"/,
  );
});

test("photo viewer generation dock shows activity without a generate control", () => {
  const generation = {
    id: "g-dock",
    workflow_display_name: "Dock source",
    status: "succeeded",
    display_artifact: { kind: "image", content_url: "/dock.png" },
  };
  const activity =
    '<div class="generation-activity activity-progress" role="progressbar" aria-valuenow="42" aria-valuemin="0" aria-valuemax="100"><span class="activity-label">42%</span></div>';
  const html = photoViewerMarkup(generation, {}, "fill", "hold", {
    activity,
  });
  assert.match(html, /<div class="photo-viewer-generation-dock">/);
  assert.doesNotMatch(html, /data-action="generate"/);
  assert.match(
    html,
    /<div class="photo-viewer-activity-host" aria-live="off" aria-atomic="true"><div class="generation-activity activity-progress" role="progressbar" aria-valuenow="42"/,
  );
  assert.ok(html.indexOf("photo-viewer-generation-dock") < html.indexOf("photo-viewer-toolbar"));

  const defaulted = photoViewerMarkup(generation, {});
  assert.doesNotMatch(defaulted, /data-action="generate"/);
  assert.match(defaulted, /<div class="photo-viewer-activity-host" aria-live="off" aria-atomic="true"><\/div>/);
});

test("historical native-only image batches use complete artifact count on the gallery card", () => {
  const html = galleryCardMarkup({
    id: "g-unmapped-batch",
    workflow_display_name: "Published native output",
    accepted_at: "2026-07-12T12:00:00Z",
    status: "succeeded",
    recall_available: true,
    cancel_allowed: false,
    artifact_count: 3,
    final_artifact_count: 0,
    display_artifact: {
      kind: "image",
      thumbnail_url: "/api/artifacts/a1/thumbnail",
      content_url: "/api/artifacts/a1/content",
    },
  });
  assert.match(html, /aria-label="3 images">3<\/div>/);
});

test("cancelled image-less generation keeps its reserved card and a clear terminal message", () => {
  const html = galleryCardMarkup({
    id: "g-cancelled",
    workflow_display_name: "Portrait",
    accepted_at: "2026-07-12T12:00:00Z",
    status: "cancelled_without_artifacts",
    current_stage_label: "Finishing image",
    recall_available: true,
    cancel_allowed: false,
    expected_width: 640,
    expected_height: 960,
    display_artifact: null,
    final_artifact_count: 0,
  });
  assert.match(html, /--gallery-media-aspect: 640 \/ 960/);
  assert.match(html, /<strong>Cancelled generation<\/strong>/);
  assert.doesNotMatch(html, /Finishing image/);
  assert.doesNotMatch(html, /data-action="cancel-generation"/);
});

test("resolution markup exposes strict contract limits to native controls", () => {
  const control = {
    id: "size.resolution",
    label: "Resolution",
    type: "resolution",
    tier: "basic",
    constraints: {
      minimum_width: 64,
      maximum_width: 2048,
      minimum_height: 128,
      maximum_height: 1536,
      multiple: 8,
    },
  };
  const html = controlMarkup(control, { "size.resolution": { width: 512, height: 768 } }, { capability_states: {} });
  assert.match(html, /data-resolution-part="width"[^>]*min="64"[^>]*max="2048"[^>]*step="8"/);
  assert.match(html, /data-resolution-part="height"[^>]*min="128"[^>]*max="1536"[^>]*step="8"/);
});

test("resolution markup includes a preset dropdown above the summary", () => {
  const control = {
    id: "size.resolution",
    label: "Resolution",
    type: "resolution",
    semantic_role: "resolution",
    group: "Parameters",
  };
  const html = controlMarkup(control, { "size.resolution": { width: 1024, height: 1536 } }, { capability_states: {} });
  assert.match(html, /data-resolution-preset/);
  assert.match(html, /<optgroup label="Landscape">/);
  assert.match(html, /<optgroup label="Portrait">/);
  assert.match(html, /<optgroup label="Ultra-wide">/);
  assert.match(html, /<option value="1920x800">1920 × 800 · 12:5 · 32:9<\/option>/);
  assert.match(html, /<option value="1024x1536" selected>1024 × 1536 · 2:3<\/option>/);
  assert.ok(html.indexOf('data-resolution-preset') < html.indexOf("resolution-summary"), "preset dropdown should render before the summary");
  const customHtml = controlMarkup(control, { "size.resolution": { width: 1000, height: 900 } }, { capability_states: {} });
  assert.match(customHtml, /<option value="custom" selected>Custom \(1000 × 900\)<\/option>/);
});

test("resolution markup includes the responsive three-handle grid and live caption", () => {
  const control = {
    id: "size.resolution",
    label: "Resolution",
    type: "resolution",
    tier: "basic",
    constraints: { minimum: 64, maximum: 16384, multiple: 8 },
  };
  const html = controlMarkup(
    control,
    { "size.resolution": { width: 1024, height: 1600 } },
    { capability_states: {} },
  );
  assert.match(html, /data-resolution-grid/);
  assert.match(html, /data-resolution-min-width="0" data-resolution-max-width="2048"/);
  assert.match(html, /data-resolution-min-height="0" data-resolution-max-height="2048"/);
  assert.match(html, /data-resolution-width-step="64" data-resolution-height-step="64"/);
  assert.match(html, /data-resolution-handle="both"/);
  assert.match(html, /data-resolution-handle="width"/);
  assert.match(html, /data-resolution-handle="height"/);
  assert.match(html, /data-resolution-summary[^>]*aria-live="polite">1024 × 1600 · 1.64 MP · 16:25/);
  assert.match(
    html,
    /<div class="resolution-preview">[\s\S]*?<\/div>\s*<div class="resolution-control">[\s\S]*?<\/div>\s*<p class="resolution-summary"/,
  );
});

test("unavailable and invalid semantic controls retain validation without helper explanations", () => {
  const control = {
    id: "post.seedvr2.enabled",
    label: "SeedVR2",
    type: "boolean",
    tier: "advanced",
    default: false,
    available: false,
    unavailable_reason: "Required model is not installed.",
    bindings: [],
  };
  const html = controlMarkup(
    control,
    { "post.seedvr2.enabled": false },
    { capability_states: {} },
    { "post.seedvr2.enabled": "This option cannot be selected." },
  );
  assert.match(html, /<input[^>]*disabled/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /aria-describedby="control-post-seedvr2-enabled-error"/);
  assert.doesNotMatch(html, /Required model is not installed\.|role="tooltip"|help-text/);
  assert.match(html, /role="alert">This option cannot be selected\./);
});

test("composite resolution controls have distinct programmatic width and height labels", () => {
  const control = {
    id: "size.resolution",
    label: "Resolution",
    type: "resolution",
    tier: "basic",
    required: true,
    description: "Final image size.",
    constraints: { minimum: 64, maximum: 2048, multiple: 8 },
  };
  const html = controlMarkup(
    control,
    { "size.resolution": { width: 512, height: 768 } },
    { capability_states: {} },
  );
  assert.doesNotMatch(html, /aria-describedby|Final image size\.|role="tooltip"|help-text/);
  assert.match(html, /<legend>Resolution/);
  assert.match(html, /<label for="control-size-resolution-width"><span>Width<\/span>/);
  assert.match(html, /id="control-size-resolution-width"/);
  assert.match(html, /<label for="control-size-resolution-height"><span>Height<\/span>/);
  assert.match(html, /id="control-size-resolution-height"/);
});

test("published source pairs scalar dimensions in the resolution picker and renders remaining input types", () => {
  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    sources: [publishedSource],
    activeSourceKey: publishedSource.source_key,
    sourceCatalogStatus: "ready",
    sourceDetailLoading: false,
    parameters: {
      prompt: "a tree with chickens",
      width: 1080,
      height: 1920,
      seed: { mode: "random", value: "0" },
      enable_seedvr2_upscale: false,
      knpv4_1_strength: 1,
    },
    fieldErrors: {},
    formError: null,
  };
  const html = generationPanelMarkup(state, publishedSource, publishedInterface);
  const ids = ["prompt", "width", "height", "seed", "enable_seedvr2_upscale", "knpv4_1_strength"];
  ids.forEach((id) => assert.match(html, new RegExp(`data-control-block="${id}"`)));
  assert.match(html, /data-control-id="prompt"[^>]*rows="10"/);
  assert.match(html, /data-resolution-width-id="width" data-resolution-height-id="height"/);
  assert.match(html, /data-control-id="width"[^>]*data-resolution-axis="width"[^>]*type="number"[^>]*step="8"/);
  assert.match(html, /data-control-id="height"[^>]*data-resolution-axis="height"[^>]*type="number"[^>]*step="8"/);
  assert.match(html, /data-resolution-summary[^>]*>1080 × 1920 · 2.07 MP · 9:16/);
  assert.match(html, /data-control-section-status="resolution">1080 × 1920<\/span>/);
  assert.doesNotMatch(html, /data-control-section-status="seed"/);
  assert.match(html, /Seed Randomizer/);
  assert.match(html, /<div class="resolution-preview">/);
  assert.doesNotMatch(html, /<span aria-hidden="true">×<\/span>/);
  assert.ok(html.indexOf('data-control-block="seed"') < html.indexOf('data-control-block="prompt"'));
  assert.ok(html.indexOf("data-resolution-pair-block") < html.indexOf('data-control-section="prompt-generation"'));
  assert.ok(html.indexOf('data-control-section="prompt-generation"') < html.indexOf('data-control-block="prompt"'));
  assert.ok(html.indexOf('data-control-block="prompt"') < html.indexOf('data-control-section="creative-direction"'));
  assert.ok(html.indexOf('data-control-block="width"') < html.indexOf('data-control-block="height"'));
  assert.match(html, /data-control-id="seed"[^>]*type="text"[^>]*inputmode="numeric"/);
  assert.match(html, /<input type="checkbox"[^>]*data-seed-mode="seed"[^>]*checked/);
  assert.match(html, /data-control-id="seed"[^>]*disabled/);
  assert.doesNotMatch(html, /Use random or enter an exact seed\.|role="tooltip"|help-text/);
  assert.match(html, /data-control-id="enable_seedvr2_upscale"[^>]*type="checkbox"/);
  assert.match(
    html,
    /data-control-id="knpv4_1_strength"[^>]*data-number-slider[^>]*type="range"[^>]*min="0"[^>]*max="2"[^>]*step="0.05"/,
  );
  assert.match(
    html,
    /data-control-id="knpv4_1_strength"[^>]*data-number-entry[^>]*type="number"[^>]*step="0.05"/,
  );
  for (const section of ["prompt", "resolution"]) {
    assert.match(
      html,
      new RegExp(
        `data-control-section="${section}"[\\s\\S]*?data-action="toggle-control-section"[^>]*aria-expanded="true"`,
      ),
    );
  }
  for (const section of ["creative-direction", "optional", "seed"]) {
    assert.match(
      html,
      new RegExp(
        `data-control-section="${section}"[\\s\\S]*?data-action="toggle-control-section"[^>]*aria-expanded="false"`,
      ),
    );
  }
  assert.match(
    html,
    /data-control-section="advanced"[\s\S]*?data-action="toggle-control-section"[^>]*aria-expanded="false"/,
  );
  assert.doesNotMatch(html, /<details class="advanced-group"/);
  assert.doesNotMatch(html, /Source warning/);
  assert.doesNotMatch(html, /negative.prompt|Negative prompt/i);
  const button = html.match(/<button id="generate-button"[^>]*>/)?.[0] || "";
  assert.doesNotMatch(button, /disabled/);
});

test("control panel puts LoRAs, seed, and resolution before the prompt sections", () => {
  const inputs = [
    { id: "prompt", label: "Prompt", type: "string", semantic_role: "positive_prompt", order: 10 },
    { id: "seed", label: "Seed", type: "seed", order: 20 },
    { id: "width", label: "Width", type: "integer", semantic_role: "width", order: 30 },
    { id: "height", label: "Height", type: "integer", semantic_role: "height", order: 40 },
    { id: "loras", label: "LoRAs", type: "lora_stack", items: [{ id: "model", label: "Model" }], default: [{ id: "model", strength: 0 }], minimum: 0, maximum: 2, step: 0.05, order: 60 },
  ];
  const state = {
    sources: [publishedSource],
    activeSourceKey: publishedSource.source_key,
    parameters: { prompt: "portrait", seed: { mode: "random", value: "0" }, width: 1024, height: 1024, loras: [{ id: "model", strength: 0 }] },
    fieldErrors: {},
  };
  const html = generationPanelMarkup(state, publishedSource, { inputs });
  const sections = [...html.slice(html.indexOf('id="panel-scroll"')).matchAll(/data-control-section="([^"]+)"/g)]
    .map((match) => match[1]);
  assert.deepEqual(sections, [
    "lora-loras", "seed", "resolution", "prompt-generation", "prompt", "creative-direction",
  ]);
});

test("minimal sections open by default; stored open state and validation errors override", () => {
  const base = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    sources: [publishedSource],
    activeSourceKey: publishedSource.source_key,
    sourceCatalogStatus: "ready",
    sourceDetailLoading: false,
    parameters: {
      prompt: "a tree with chickens",
      width: 1080,
      height: 1920,
      seed: { mode: "random", value: "0" },
      enable_seedvr2_upscale: false,
      knpv4_1_strength: 1,
    },
    fieldErrors: {},
    formError: null,
  };
  const sectionState = (html, section) =>
    html.match(
      new RegExp(
        `data-control-section="${section}"[\\s\\S]*?data-action="toggle-control-section"[^>]*aria-expanded="(true|false)"`,
      ),
    )?.[1];

  const defaults = generationPanelMarkup(base, publishedSource, publishedInterface);
  assert.equal(sectionState(defaults, "prompt"), "true");
  assert.equal(sectionState(defaults, "seed"), "false");
  assert.equal(sectionState(defaults, "resolution"), "true");
  assert.equal(sectionState(defaults, "creative-direction"), "false");
  assert.equal(sectionState(defaults, "optional"), "false");
  assert.equal(sectionState(defaults, "advanced"), "false");

  const stored = generationPanelMarkup(
    {
      ...base,
      controlSectionOpen: { prompt: false, "creative-direction": true, optional: true },
    },
    publishedSource,
    publishedInterface,
  );
  assert.equal(sectionState(stored, "prompt"), "false");
  assert.equal(sectionState(stored, "seed"), "false");
  assert.equal(sectionState(stored, "creative-direction"), "true");
  assert.equal(sectionState(stored, "optional"), "true");
  assert.equal(sectionState(stored, "advanced"), "false");

  const errored = generationPanelMarkup(
    { ...base, fieldErrors: { enable_seedvr2_upscale: "Enable the upscale step." } },
    publishedSource,
    publishedInterface,
  );
  assert.equal(sectionState(errored, "optional"), "true");
  assert.equal(sectionState(errored, "advanced"), "false");
});

// A workflow's own extras: the switch and the refinement that belongs to it. The
// section is derived from what the active workflow declares, so a workflow that
// declares neither renders no section in that slot at all.
const optionalExtrasContract = {
  inputs: [
    { id: "prompt", label: "Prompt", type: "string", default: "a tree", semantic_role: "positive_prompt", group: "Prompt", order: 10 },
    { id: "seed", label: "Seed", type: "seed", default: null, default_mode: "random", semantic_role: "seed", group: "Sampling", order: 40 },
    { id: "enable_upscale", label: "Enable Upscale", type: "boolean", default: true, semantic_role: "upscale", group: "Basic", order: 50, required: false, advanced: false },
    {
      id: "upscale_denoise",
      label: "Upscale denoise",
      description: "Denoise strength used by the upscale stage.",
      type: "number",
      default: 0.18,
      minimum: 0,
      maximum: 0.5,
      step: 0.01,
      semantic_role: "denoise",
      group: "Advanced",
      order: 55,
      required: false,
      advanced: false,
    },
  ],
};

const panelState = (parameters) => ({
  submitting: false,
  services: [{ service: "comfyui", available: true }],
  sources: [publishedSource],
  activeSourceKey: publishedSource.source_key,
  sourceCatalogStatus: "ready",
  sourceDetailLoading: false,
  fieldErrors: {},
  formError: null,
  parameters,
});

const sectionMarkup = (html, key) => {
  const start = html.indexOf(`data-control-section="${key}"`);
  if (start === -1) return "";
  const next = html.indexOf('data-control-section="', start + 1);
  return html.slice(start, next === -1 ? html.length : next);
};

test("Optional section carries the extras the active workflow declares, in declared order", () => {
  const html = generationPanelMarkup(
    panelState({
      prompt: "a tree",
      seed: { mode: "random", value: "0" },
      enable_upscale: false,
      upscale_denoise: 0.05,
    }),
    publishedSource,
    optionalExtrasContract,
  );
  assert.equal((html.match(/data-control-section="optional"/g) || []).length, 1);
  assert.doesNotMatch(html, /Upscaling/);

  const section = sectionMarkup(html, "optional");
  assert.match(section, />Optional</);
  // The stylesheet clears the inherited control-row hairline through this class, so a
  // rename must not leave Optional with a divider its sibling sections never show.
  assert.match(html, /class="control-section control-section-optional[^"]*" data-control-section="optional"/);
  for (const id of ["enable_upscale", "upscale_denoise"]) {
    assert.match(section, new RegExp(`data-control-block="${id}"`));
  }
  // The refinement sits directly under the switch it refines.
  assert.ok(section.indexOf('data-control-block="enable_upscale"') < section.indexOf('data-control-block="upscale_denoise"'));
  // Same slot the section has always held: after the seed, before the prompt.
  assert.ok(html.indexOf('data-control-section="seed"') < html.indexOf('data-control-section="optional"'));
  assert.ok(html.indexOf('data-control-section="optional"') < html.indexOf('data-control-section="prompt"'));
});

test("workflow that declares no extras renders no Optional section in that slot", () => {
  const minimal = { inputs: [structuredClone(optionalExtrasContract.inputs[0])] };
  const html = generationPanelMarkup(panelState({ prompt: "a tree" }), publishedSource, minimal);
  assert.doesNotMatch(html, /data-control-section="optional"/);
  assert.doesNotMatch(html, />Optional</);
  assert.doesNotMatch(html, /Upscaling/);
});

test("one Optional section collects extras separated by other groups, keeping their order", () => {
  const inputs = structuredClone(optionalExtrasContract.inputs);
  inputs.splice(3, 0, {
    id: "face_strength",
    label: "Face strength",
    type: "number",
    default: 1,
    minimum: 0,
    maximum: 2,
    step: 0.05,
    group: "Face",
    order: 52,
  });
  const html = generationPanelMarkup(
    panelState({ prompt: "a tree", seed: { mode: "random", value: "0" } }),
    publishedSource,
    { inputs },
  );
  assert.equal((html.match(/data-control-section="optional"/g) || []).length, 1);
  const section = sectionMarkup(html, "optional");
  assert.match(section, /data-control-block="enable_upscale"/);
  assert.match(section, /data-control-block="upscale_denoise"/);
  assert.doesNotMatch(section, /data-control-block="face_strength"/);
  assert.match(html, /data-control-section="group-face"/);
});

test("choice inputs render one finite single-select with public values and labels", () => {
  const html = controlMarkup(loraChoice, { lora: "knp_v3_1" }, { inputs: [loraChoice] });
  assert.equal((html.match(/<select\b/g) || []).length, 1);
  assert.equal((html.match(/<option\b/g) || []).length, 4);
  assert.match(html, /<select[^>]*data-control-id="lora"[^>]*>/);
  assert.match(html, /<option value="knp_v3_1" selected>KNP v3\.1<\/option>/);
  assert.match(html, /<option value="mysticxxx_krea2_v1" >MysticXXX Krea2 v1<\/option>/);
  assert.doesNotMatch(html, /Selects the LoRA applied by the primary loader\.|help-text|role="tooltip"/);
  assert.doesNotMatch(html, /\bmultiple\b|type="text"|<textarea|safetensors|options_json/);

  const defaults = controlMarkup(loraChoice, {}, { inputs: [loraChoice] });
  assert.match(defaults, /<option value="knp_v4_1" selected>KNP v4\.1<\/option>/);
});

test("choice controls honor advanced grouping and order before their strength companion", () => {
  const strength = {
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
  };
  const choiceContract = { inputs: [strength, loraChoice] };
  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    sources: [publishedSource],
    activeSourceKey: publishedSource.source_key,
    sourceCatalogStatus: "ready",
    sourceDetailLoading: false,
    parameters: { lora: "knp_v4_1", lora_strength: 1 },
    fieldErrors: {},
    formError: null,
  };
  const html = generationPanelMarkup(state, publishedSource, choiceContract);
  assert.match(
    html,
    /data-control-section="advanced"[\s\S]*?data-action="toggle-control-section"[^>]*aria-expanded="false"/,
  );
  assert.match(html, /<section class="control-group" data-interface-group="Advanced">/);
  assert.ok(html.indexOf('data-control-block="lora"') < html.indexOf('data-control-block="lora_strength"'));
  assert.doesNotMatch(html, /Krea2\/KNPV4\.1_pre\.safetensors/);
});

test("LoRA manager launcher sits in the control section header beside the active summary", () => {
  const stack = {
    id: "loras",
    type: "lora_stack",
    label: "LoRAs",
    group: "LoRAs",
    minimum: 0,
    maximum: 2,
    step: 0.05,
    items: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }],
    default: [{ id: "a", strength: 0 }, { id: "b", strength: 0 }],
  };
  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    sources: [publishedSource],
    activeSourceKey: publishedSource.source_key,
    sourceCatalogStatus: "ready",
    sourceDetailLoading: false,
    parameters: { loras: [{ id: "a", strength: 0.75 }, { id: "b", strength: 0 }] },
    fieldErrors: {},
    formError: null,
  };
  const html = generationPanelMarkup(state, publishedSource, { inputs: [stack] });
  const sectionStart = html.indexOf('data-control-section="lora-loras"');
  assert.ok(sectionStart >= 0);
  const loraSection = html.slice(sectionStart, html.indexOf("</section>", sectionStart));
  const bodyStart = loraSection.indexOf('class="control-section-body"');
  assert.ok(bodyStart >= 0);
  const header = loraSection.slice(0, bodyStart);
  const body = loraSection.slice(bodyStart);
  assert.match(header, /class="[^"]*prompt-editor-launch[^"]*"[^>]*data-lora-open[^>]*data-lora-control-id="loras"/);
  assert.match(header, /1 active/);
  assert.doesNotMatch(body, /data-lora-open/);
  assert.match(body, /Alpha/);
  assert.doesNotMatch(body, /Beta/);
});

test("fixed-mode seed renders no random choice and exposes its exact default", () => {
  const control = {
    id: "seed",
    label: "Seed",
    type: "seed",
    required: true,
    default: "1125899906842624",
    default_mode: "fixed",
    minimum: "0",
    maximum: "1125899906842624",
  };
  const html = controlMarkup(
    control,
    { seed: { mode: "fixed", value: "1125899906842624" } },
    { inputs: [control] },
  );
  const modeSwitch = html.match(/<input type="checkbox"[^>]*data-seed-mode="seed"[^>]*\/>/)?.[0] || "";
  assert.match(modeSwitch, /\sdisabled(?:\s|\/>)/);
  assert.doesNotMatch(modeSwitch, /checked/);
  assert.doesNotMatch(html, /<em>Random<\/em>/);
  assert.match(html, /<em>Fixed<\/em>/);
  assert.match(html, /<input[^>]*value="1125899906842624"[^>]*aria-label="Seed value"/);
});

test("seed input shows its stored value in both modes and stays disabled only in Random", () => {
  const control = { id: "seed", label: "Seed", type: "seed", default_mode: "random" };
  const contract = { inputs: [control] };
  const random = controlMarkup(control, { seed: { mode: "random", value: "424242" } }, contract);
  assert.match(random, /data-seed-mode="seed"[^>]*checked/);
  assert.match(random, /value="424242"[^>]*disabled[^>]*aria-label="Seed value"/);

  const fixed = controlMarkup(control, { seed: { mode: "fixed", value: "424242" } }, contract);
  assert.doesNotMatch(fixed, /data-seed-mode="seed"[^>]*checked/);
  assert.match(fixed, /value="424242"[^>]*aria-label="Seed value"/);
  assert.doesNotMatch(fixed, /value="424242"[^>]*disabled/);
});

test("paired width and height omit source descriptions and tooltips", () => {
  const describedInterface = {
    ...publishedInterface,
    inputs: publishedInterface.inputs.map((input) => {
      if (input.id === "width") return { ...input, description: "Image width in pixels." };
      if (input.id === "height") return { ...input, description: "Image height in pixels." };
      return input;
    }),
  };
  const html = generationPanelMarkup(
    {
      submitting: false,
      services: [{ service: "comfyui", available: true }],
      sources: [publishedSource],
      activeSourceKey: publishedSource.source_key,
      sourceCatalogStatus: "ready",
      parameters: { width: 1080, height: 1920 },
      fieldErrors: {},
    },
    publishedSource,
    describedInterface,
  );
  assert.match(html, /class="resolution-axis-field" data-control-block="width"/);
  assert.match(html, /class="resolution-axis-field" data-control-block="height"/);
  assert.doesNotMatch(html, /Image (?:width|height) in pixels\.|role="tooltip"|help-text/);
});

test("seed mode availability is independent of public input id text", () => {
  const control = {
    id: "disabled_seed",
    label: "Seed",
    type: "seed",
    default: null,
    default_mode: "random",
  };
  const html = controlMarkup(
    control,
    { disabled_seed: { mode: "random", value: "0" } },
    { inputs: [control] },
  );
  const mode = html.match(/<input type="checkbox"[^>]*data-seed-mode="disabled_seed"[^>]*\/>/)?.[0] || "";
  assert.doesNotMatch(mode, /\sdisabled(?:\s|\/>)/);
  assert.match(mode, /checked/);
});

test("advanced controls open when they contain a field error", () => {
  const state = {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    workflows: [{ profile_id: "p1", display_name: "Portrait" }],
    activeProfileId: "p1",
    controls: { "prompt.text": "hello", "sampling.steps": 100 },
    fieldErrors: { "sampling.steps": "Maximum 50." },
    formError: "Review the highlighted controls.",
  };
  const html = generationPanelMarkup(state, state.workflows[0], contract);
  assert.match(
    html,
    /data-control-section="advanced"[\s\S]*?data-action="toggle-control-section"[^>]*aria-expanded="true"/,
  );
  assert.match(html, /aria-invalid="true"/);
});

test("source loading, empty catalog, and unavailable source states disable submission clearly", () => {
  const loading = generationPanelMarkup(
    {
      submitting: false,
      services: [],
      sources: [],
      sourceCatalogStatus: "loading",
      parameters: {},
      fieldErrors: {},
    },
    null,
    null,
  );
  assert.match(loading, /Discovering published generation sources/);
  assert.match(loading.match(/<button id="generate-button"[^>]*>/)?.[0] || "", /disabled/);

  const servicePending = generationPanelMarkup(
    {
      submitting: false,
      services: [],
      servicesStatus: "loading",
      sources: [publishedSource],
      activeSourceKey: publishedSource.source_key,
      sourceCatalogStatus: "ready",
      parameters: {},
      fieldErrors: {},
    },
    publishedSource,
    publishedInterface,
  );
  assert.match(servicePending, /Checking generation service availability/);
  assert.match(
    servicePending.match(/<button id="generate-button"[^>]*>/)?.[0] || "",
    /disabled/,
  );

  const serviceFailed = generationPanelMarkup(
    {
      submitting: false,
      services: [],
      servicesStatus: "error",
      servicesMessage: "Service status timed out after 8 seconds.",
      sources: [publishedSource],
      activeSourceKey: publishedSource.source_key,
      sourceCatalogStatus: "ready",
      parameters: {},
      fieldErrors: {},
    },
    publishedSource,
    publishedInterface,
  );
  assert.match(serviceFailed, /Service status timed out after 8 seconds/);
  assert.match(
    serviceFailed.match(/<button id="generate-button"[^>]*>/)?.[0] || "",
    /disabled/,
  );

  const sourceFailed = generationPanelMarkup(
    {
      submitting: false,
      services: [{ service: "comfyui", available: true }],
      servicesStatus: "ready",
      sources: [publishedSource],
      activeSourceKey: publishedSource.source_key,
      sourceCatalogStatus: "error",
      sourceCatalogMessage: "Source catalog timed out after 15 seconds.",
      parameters: {},
      fieldErrors: {},
    },
    publishedSource,
    publishedInterface,
  );
  assert.match(sourceFailed, /Source catalog timed out after 15 seconds/);
  assert.match(sourceFailed, /data-action="retry-generation-sources"/);
  assert.match(
    sourceFailed.match(/<button id="generate-button"[^>]*>/)?.[0] || "",
    /disabled/,
  );

  const empty = generationPanelMarkup(
    {
      submitting: false,
      services: [],
      sources: [],
      sourceCatalogStatus: "ready",
      parameters: {},
      fieldErrors: {},
    },
    null,
    null,
  );
  assert.match(empty, /No published generation sources are available/);

  const unavailable = generationPanelMarkup(
    {
      submitting: false,
      services: [{ service: "comfyui", available: true }],
      sources: [{ ...publishedSource, available: false }],
      activeSourceKey: publishedSource.source_key,
      sourceCatalogStatus: "ready",
      parameters: {},
      fieldErrors: {},
    },
    { ...publishedSource, available: false },
    publishedInterface,
  );
  assert.match(unavailable, /unavailable and cannot generate images/i);
  assert.match(unavailable.match(/<button id="generate-button"[^>]*>/)?.[0] || "", /disabled/);

  const cachedOffline = generationPanelMarkup(
    {
      submitting: false,
      services: [{ service: "comfyui", available: false }],
      sources: [{ ...publishedSource, cached: true }],
      activeSourceKey: publishedSource.source_key,
      sourceCatalogStatus: "ready",
      parameters: {},
      fieldErrors: {},
    },
    { ...publishedSource, cached: true },
    publishedInterface,
  );
  assert.match(cachedOffline, /Krea 2 NSFW V4 — Cached/);
  assert.match(cachedOffline.match(/<button id="generate-button"[^>]*>/)?.[0] || "", /disabled/);
});

test("generation detail retains metadata and presents authored roles with every image batch", () => {
  const html = detailMarkup({
    id: "g-rich",
    status: "succeeded",
    comfyui_instance_id: "worker-2",
    comfyui_instance_label: "Secondary",
    accepted_at: "2026-07-13T12:00:00Z",
    generation_source: { ...publishedSource, revision: publishedSource.revision },
    prompt_id: "native-prompt-123",
    effective_parameters: {
      prompt: "a tree with chickens",
      width: 1024,
      height: 1600,
      seed: "9223372036854775807",
    },
    input_definitions: [
      { id: "prompt", label: "Prompt", type: "string", semantic_role: "positive_prompt" },
      { id: "width", label: "Width", type: "integer", semantic_role: "width" },
      { id: "height", label: "Height", type: "integer", semantic_role: "height" },
      { id: "seed", label: "Seed", type: "seed" },
    ],
    final_prompt: "a tree with chickens",
    declared_outputs: [
      {
        id: "first_pass",
        role: "preview",
        description: "Early prototype",
        artifacts: [{ id: "a-preview", kind: "image", output_id: "first_pass", content_url: "/api/artifacts/preview/content", batch_index: 0 }],
      },
      {
        id: "alternate",
        role: "comparison",
        description: "Comparison pass",
        artifacts: [{ id: "a-comparison", kind: "image", output_id: "alternate", content_url: "/api/artifacts/comparison/content", batch_index: 0 }],
      },
      {
        id: "final",
        role: "final",
        cardinality: "many",
        description: "Authoritative result",
        artifacts: [
          { id: "a-final-0", kind: "image", output_id: "final", content_url: "/api/artifacts/one/content", batch_index: 0 },
          { id: "a-final-1", kind: "image", output_id: "final", content_url: "/api/artifacts/two/content", batch_index: 1 },
        ],
      },
    ],
    unmapped_outputs: {
      "156:155": {
        images: [{ content_url: "/api/artifacts/three/content", batch_index: 0 }],
        text: ["native UI text"],
      },
    },
    raw_history: { outputs: { "156:155": { cached: true } } },
    comfyui_status: { status_str: "success" },
    warnings: [{ code: "optional_artifact_unavailable", message: "One optional native image was unavailable." }],
    errors: [],
    artifacts: [],
    recall_available: true,
    cancel_allowed: false,
    delete_pending: false,
  });
  assert.match(html, /native-prompt-123/);
  assert.match(html, /Complete · Secondary/);
  assert.match(html, /<dt>Execution runtime<\/dt><dd>Secondary<\/dd>/);
  assert.match(html, /<dt>Publication instance<\/dt><dd>local<\/dd>/);
  assert.match(html, /publication-1/);
  assert.match(html, /9223372036854775807/);
  assert.match(html, /Generation inputs/);
  assert.match(html, /a tree with chickens/);
  assert.match(html, /1024 × 1600/);
  assert.match(html, /One optional native image was unavailable/);
  assert.match(html, /Primary result/);
  assert.match(html, /Prototypes and earlier passes/);
  assert.match(html, /Comparisons and alternates/);
  assert.match(html, /Declared output metadata/);
  assert.match(html, /Additional outputs/);
  assert.match(html, /156:155/);
  assert.match(html, /native UI text/);
  assert.match(html, /Raw ComfyUI history/);
  assert.match(html, /ComfyUI status/);
  assert.equal((html.match(/<img /g) || []).length, 5);
  assert.equal((html.match(/Download image/g) || []).length, 5);
  assert.ok(html.indexOf("Generation inputs") < html.indexOf("Primary result"));
  assert.ok(html.indexOf("Primary result") < html.indexOf("Prototypes and earlier passes"));
  assert.ok(html.indexOf("Prototypes and earlier passes") < html.indexOf("Comparisons and alternates"));
  assert.match(html, /batch 1/);
  assert.match(html, /batch 2/);
});

test("collection tiles escape names, cap previews at four, and collapse previews", () => {
  const collection = {
    id: "collection-1",
    name: '<Alpine & "Friends">',
    generation_count: 7,
    previews_enabled: true,
    previews: Array.from({ length: 5 }, (_, index) => ({
      generation_id: `generation-${index}`,
      artifact_id: `artifact-${index}`,
      thumbnail_url: `/api/artifacts/artifact-${index}/thumbnail?x=<unsafe>`,
    })),
  };
  const html = collectionTileMarkup(collection);
  assert.match(html, /data-action="open-collection"/);
  assert.match(
    html,
    /Open collection &lt;Alpine &amp; &quot;Friends&quot;&gt;, 7 generations/,
  );
  assert.equal((html.match(/<img /g) || []).length, 4);
  assert.doesNotMatch(html, /artifact-4/);
  assert.match(html, /&lt;Alpine &amp; &quot;Friends&quot;&gt;/);
  assert.match(html, /aria-label="7 generations"/);

  const partial = collectionTileMarkup({
    ...collection,
    previews: collection.previews.slice(0, 2),
  });
  assert.equal((partial.match(/collection-preview-empty/g) || []).length, 2);
  const collapsed = collectionTileMarkup({ ...collection, previews_enabled: false });
  assert.doesNotMatch(collapsed, /<img /);
  assert.match(collapsed, /collection-folder-glyph/);
  assert.match(collapsed, /aria-checked="false"/);

  const overlay = html.slice(html.indexOf('<div class="collection-tile-overlay">'));
  assert.match(overlay, /class="card-hover-scrim" aria-hidden="true"/);
  assert.match(overlay, /class="collection-tile-actions card-hover-reveal"/);
  assert.doesNotMatch(html, /<footer|collection-tile-footer/);
  const caption = html.match(/<span class="collection-caption"[\s\S]*?<\/button>/)[0];
  assert.doesNotMatch(caption, /data-action|card-hover-reveal/);
  assert.match(
    overlay,
    /class="collection-previews-button" data-action="toggle-collection-previews" data-collection-id="collection-1" role="switch" aria-label="Previews for &lt;Alpine &amp; &quot;Friends&quot;&gt;" title="Toggle previews" aria-checked="true"/,
  );
  assert.match(
    overlay,
    /class="rename-collection-button" data-action="rename-collection" data-collection-id="collection-1" aria-label="Rename collection &lt;Alpine &amp; &quot;Friends&quot;&gt;/,
  );
  assert.match(
    overlay,
    /class="card-select-button" data-action="select-gallery-card" data-collection-id="collection-1" role="checkbox" aria-checked="false" aria-label="Select collection &lt;Alpine &amp; &quot;Friends&quot;&gt;/,
  );
  assert.match(
    overlay,
    /class="delete-collection-button" data-action="delete-collection" data-collection-id="collection-1" aria-label="Delete collection &lt;Alpine &amp; &quot;Friends&quot;&gt;" title="Delete collection"/,
  );
  assert.ok(overlay.indexOf('data-action="select-gallery-card"') < overlay.indexOf('data-action="delete-collection"'));

  const gallery = galleryMarkup([], { collections: [collection] });
  assert.match(gallery, /<div class="collection-grid"><div[^>]+collection-tile/);
});

test("the review mark badges a folder tile and carries its toggle in the action row", () => {
  const collection = {
    id: "collection-1",
    name: "Review target",
    generation_count: 3,
    previews_enabled: false,
    previews: [],
  };
  const unmarked = collectionTileMarkup(collection);
  assert.doesNotMatch(unmarked, /is-for-review/);
  assert.doesNotMatch(unmarked, /collection-review-badge/);
  assert.match(
    unmarked,
    /class="collection-review-button" data-action="toggle-collection-review" data-collection-id="collection-1" aria-label="Mark collection Review target for review" aria-pressed="false" title="Mark collection Review target for review"/,
  );

  const marked = collectionTileMarkup({ ...collection, for_review: true });
  assert.match(marked, /class="collection-tile is-for-review"/);
  assert.match(marked, /class="collection-review-badge" title="Marked for review"/);
  assert.match(
    marked,
    /class="collection-review-button" data-action="toggle-collection-review" data-collection-id="collection-1" aria-label="Unmark collection Review target for review" aria-pressed="true" title="Unmark collection Review target for review"/,
  );
  // The review toggle sits with the other bookmark actions, between the favorite and the rename.
  const overlay = marked.slice(marked.indexOf('<div class="collection-tile-overlay">'));
  assert.ok(
    overlay.indexOf('data-action="toggle-collection-favorite"')
      < overlay.indexOf('data-action="toggle-collection-review"')
      && overlay.indexOf('data-action="toggle-collection-review"') < overlay.indexOf('data-action="rename-collection"'),
  );

  // The review list skips the parent match: the app hands it the marked folders from
  // anywhere in the tree, and a folder two levels deep still renders beside its root.
  const tree = [
    { ...collection, id: "root-1", parent_id: null, for_review: true },
    { ...collection, id: "child-1", parent_id: "root-1", for_review: false },
    { ...collection, id: "nested-1", parent_id: "child-1", for_review: true },
  ];
  const markedFolders = tree.filter((item) => item.for_review);
  const list = galleryMarkup([], { collections: markedFolders, flatCollections: true, reviewMode: true });
  assert.match(list, /data-collection-id="root-1"/);
  assert.match(list, /data-collection-id="nested-1"/);
  assert.doesNotMatch(list, /data-collection-id="child-1"/);
  const ordinary = galleryMarkup([], { collections: tree, currentCollectionId: "root-1" });
  assert.match(ordinary, /data-collection-id="child-1"/);
  assert.doesNotMatch(ordinary, /data-collection-id="nested-1"/);
  const empty = galleryMarkup([], { collections: [], flatCollections: true, reviewMode: true });
  assert.match(empty, /<h2>No collections marked for review<\/h2>/);
});

test("the folder caption is the reorder handle and tiles render in the order given", () => {
  const collection = {
    id: "collection-1",
    name: "Alpine",
    generation_count: 2,
    previews_enabled: false,
    previews: [],
  };
  const html = collectionTileMarkup(collection);
  const caption = html.match(/<span class="collection-caption"[^>]*>/)[0];
  assert.match(caption, /data-collection-drag-handle/);
  assert.match(caption, /data-collection-id="collection-1"/);
  assert.match(caption, /draggable="true"/);
  assert.match(
    caption,
    /title="Drag to reorder this folder, or hold Alt with the Left and Right arrow keys\."/,
  );
  // The handle stays a plain span inside the open button: the click still opens the
  // folder, and the caption never becomes a second action or a nested control.
  assert.doesNotMatch(caption, /data-action|<button/);
  assert.match(html, /aria-keyshortcuts="Alt\+ArrowLeft Alt\+ArrowRight"/);
  // The big preview keeps its clean hover: only the handle explains the gesture.
  assert.doesNotMatch(html.slice(0, html.indexOf("collection-caption")), /title=/);

  // The flat list arrives in the owner's chosen order, so the grid must not re-sort it.
  const order = ["gamma", "alpha", "beta"];
  const gallery = galleryMarkup([], {
    collections: order.map((id) => ({ ...collection, id, name: id })),
  });
  assert.deepEqual(
    [...gallery.matchAll(/data-gallery-card="collection" data-collection-id="([^"]+)"/g)].map(
      (match) => match[1],
    ),
    order,
  );
});

test("collection bar renders escaped crumbs, current location, and no global preview switch", () => {
  const collections = [
    { id: "alpha", parent_id: null, name: "Alpha" },
    { id: "beta", parent_id: "alpha", name: "Beta <private>" },
  ];
  const html = renderCollectionBar(collections, "beta", {
    collectionsStatus: "ready",
  });
  assert.match(html, /aria-label="Collections"/);
  assert.match(html, /data-collection-id="alpha">Alpha<\/a>/);
  assert.match(
    html,
    /aria-current="location">Beta &lt;private&gt;<\/span>/,
  );
  assert.doesNotMatch(html, /role="switch"/);
  assert.doesNotMatch(html, /data-action="toggle-collection-previews"/);
  assert.match(html, /data-action="new-collection"/);
  assert.doesNotMatch(html, /data-action="rename-collection"/);
  assert.doesNotMatch(html, /data-action="delete-collection"/);

  // The review list is a view of its own: the trail ends at it rather than naming the
  // folder the viewer was in when they turned it on.
  const review = renderCollectionBar(collections, "beta", {
    collectionsStatus: "ready",
    reviewFilter: true,
  });
  assert.match(review, /data-action="open-collection" data-collection-id="">Home<\/a>/);
  assert.match(review, /aria-current="location">For review<\/span>/);
  assert.doesNotMatch(review, /Beta &lt;private&gt;/);
});

// "Home" is the literal root wherever the viewer is, including inside a Demo Reel: a reel's
// collection belongs to the appliance, so the breadcrumb must not present it as somewhere the
// viewer had been. It used to remember the last personal route and offer that as "Home", which
// could lead back into the reel the viewer was already looking at.
test("Home means the root in a reel and on the reel index, and is current only at Home", () => {
  const collections = [{ id: "alpha", parent_id: null, name: "Alpha" }];
  const reel = { collection_id: "reel-1", label: "Alpha" };
  const homeLink = '<a href="#/" data-action="open-collection" data-collection-id="">Home</a>';

  // Inside a reel, and on the reel index, Home is a link to the root - and the reel's own
  // collection never appears in the trail as a place the viewer was.
  const inReel = renderCollectionBar(collections, "reel-1", { collectionsStatus: "ready", reel });
  assert.ok(inReel.includes(homeLink), "Home must link to the root inside a reel");
  assert.match(inReel, /data-action="open-reels">Demo Reels<\/a>/);
  assert.match(inReel, /aria-current="location">Alpha<\/span>/);
  assert.doesNotMatch(inReel, /Beta|Folder/);

  const onIndex = renderCollectionBar(collections, null, { collectionsStatus: "ready", reelsIndex: true });
  assert.ok(onIndex.includes(homeLink), "Home must link to the root on the reel index");
  assert.match(onIndex, /aria-current="location">Demo Reels<\/span>/);

  // A folder behaves the same way it always did.
  const inFolder = renderCollectionBar(collections, "alpha", { collectionsStatus: "ready" });
  assert.ok(inFolder.includes(homeLink), "Home must link to the root inside a folder");

  // Only at Home itself is Home the current location rather than a link.
  const atHome = renderCollectionBar(collections, null, { collectionsStatus: "ready" });
  assert.match(atHome, /<span aria-current="location">Home<\/span>/);
  assert.doesNotMatch(atHome, /data-collection-id="">Home<\/a>/);
});

function nestedCollectionChain(levels) {
  return Array.from({ length: levels }, (_, index) => {
    const level = index + 1;
    return {
      id: `folder-${level}`,
      parent_id: level === 1 ? null : `folder-${level - 1}`,
      name: `Folder ${level}`,
    };
  });
}

test("collection bar offers a new folder at every depth the server accepts", () => {
  const collections = nestedCollectionChain(MAX_COLLECTION_DEPTH);
  const launchButton = (collectionId) =>
    renderCollectionBar(collections, collectionId, { collectionsStatus: "ready" })
      .match(/<button[^>]*data-action="new-collection"[^>]*>/)[0];

  // Five levels used to be the wall, so the folders past it must still offer a child.
  for (const collectionId of ["folder-5", "folder-6", "folder-7"]) {
    const button = launchButton(collectionId);
    assert.doesNotMatch(button, /disabled/);
    assert.match(button, /title="Create a collection here"/);
  }

  const atCap = launchButton(`folder-${MAX_COLLECTION_DEPTH}`);
  assert.match(atCap, /disabled/);
  assert.ok(atCap.includes(`title="${collectionDepthMessage()}"`));
});

test("move destinations list a tree deeper than the old limit at its true depth", () => {
  const collections = nestedCollectionChain(8);
  const move = moveDialogMarkup({ id: "generation-1", collection_id: null }, collections);

  assert.match(move, /style="--collection-depth: 8"/);
  assert.match(move, /value="folder-8"/);
});

test("collection dialogs require a name and move destinations render as an indented tree", () => {
  const create = collectionDialogMarkup({ mode: "create" });
  assert.match(create, /id="collection-form"/);
  assert.match(create, /name="name"[^>]+required/);
  assert.match(create, /type="submit"[^>]+disabled/);
  assert.doesNotMatch(create, /Untitled|New folder/);

  const collections = [
    { id: "alpha", parent_id: null, name: "Alpha" },
    { id: "beta", parent_id: "alpha", name: "Beta & Co" },
  ];
  const move = moveDialogMarkup(
    { id: "generation-1", collection_id: "beta" },
    collections,
  );
  assert.match(move, /Home <small>Unfiled<\/small>/);
  assert.match(move, /style="--collection-depth: 2"/);
  assert.match(move, /Beta &amp; Co/);
  assert.match(move, /value="beta" checked/);

  const removal = collectionDeleteDialogMarkup(
    { id: "alpha", name: "Alpha" },
    [
      { id: "alpha", generation_count: 2 },
      { id: "beta", generation_count: 3 },
    ],
  );
  assert.match(removal, /permanently deletes <strong>5<\/strong> generations/);
  assert.match(removal, /<strong>1<\/strong> descendant collection/);
});

test("an empty collection gets collection-specific empty copy", () => {
  const html = galleryMarkup([], {
    status: "ready",
    collections: [],
    currentCollectionId: "collection-1",
  });
  assert.match(html, /This collection is empty/);
  assert.match(html, /Generate images here, or move cards in/);
  assert.doesNotMatch(html, /No generations yet/);
});


const countdownNow = Date.parse("2026-09-25T12:00:00Z");
function countdownState(current = 84, all = 492) {
  const eta = (seconds) => ({ completion_at: new Date(countdownNow + seconds * 1000).toISOString(), remaining_seconds: seconds, basis: "batch", sample_count: 3, confidence: "medium" });
  return { generationActivity: { remaining_count: 4, running_count: 1, snapshot_at: new Date(countdownNow).toISOString(), current_eta: eta(current), queue_eta: eta(all) } };
}

test("compact pair and title share colon countdowns without percentages or dots", () => {
  const state = countdownState();
  const markup = generationActivityMarkup(state, countdownNow);
  assert.match(markup, /Current/);
  assert.match(markup, /~1:24/);
  assert.match(markup, /~8:12/);
  assert.match(markup, /3 samples; medium confidence/);
  assert.doesNotMatch(markup, /role="progressbar"|aria-valuenow|%/);
  assert.equal(generationActivityTitle(state, countdownNow), "1:24 now · 8:12 all · ImageGen");
  assert.equal(generationActivityTitle(state, countdownNow + 1000), "1:23 now · 8:11 all · ImageGen");
});

test("countdowns format hours, short durations, and rounded seconds", () => {
  assert.equal(generationActivityTitle(countdownState(42, 3661), countdownNow), "0:42 now · 1:01:01 all · ImageGen");
  assert.equal(generationActivityTitle(countdownState(.1, 60.1), countdownNow), "0:01 now · 1:01 all · ImageGen");
});

test("idle hides immediately even when automation is enabled or recently completed", () => {
  for (const state of [{}, { autoGenerate: true }, { autoGenerateStatus: "paused" }, { generationActivity: { remaining_count: 0, run: { completed_fraction: 1, completed_at: new Date().toISOString() } } }]) {
    assert.equal(generationActivityMarkup(state), "");
    assert.equal(generationActivityTitle(state), "ImageGen");
  }
  assert.equal(generationActivityTitle({}, countdownNow, "Custom title"), "Custom title");
});

test("unknown, waiting, stale, parallel and overdue states do not invent a total", () => {
  const state = countdownState();
  state.generationActivity.current_eta = null;
  state.generationActivity.queue_eta = null;
  assert.equal(generationActivityTitle(state, countdownNow), "Estimating… now · Estimating… all · ImageGen");
  state.generationActivity.running_count = 0;
  assert.equal(generationActivityTitle(state, countdownNow), "Waiting now · Estimating… all · ImageGen");
  const parallel = countdownState();
  parallel.generationActivity.running_count = 2;
  assert.equal(generationActivityTitle(parallel, countdownNow), "1:24 next · 8:12 all · ImageGen");
  assert.match(generationActivityTitle(countdownState(), countdownNow + 85_000), /Overdue now · Estimating… all/);
  assert.match(generationActivityMarkup(countdownState(), countdownNow + 85_000), /Taking longer than expected/);
  assert.match(generationActivityTitle({ ...countdownState(), generationActivityUnavailable: true }, countdownNow), /Estimating… now · Estimating… all/);
});

test("client clock offset is anchored once and unchanged snapshots keep aging", () => {
  const state = { ...countdownState(), generationActivityReceivedAt: countdownNow + 500_000 };
  assert.equal(generationActivityTitle(state, countdownNow + 500_000), "1:24 now · 8:12 all · ImageGen");
  assert.equal(generationActivityTitle(state, countdownNow + 502_000), "1:22 now · 8:10 all · ImageGen");
});

test("folder activity extends the direct count and labels descendant work explicitly", () => {
  const markup = collectionCountMarkup({ generation_count: 2, remaining_count: 5 });
  assert.match(markup, /2 generations; 5 remaining including nested folders/);
  assert.match(markup, /activity-spinner/);
  assert.doesNotMatch(collectionCountMarkup({ generation_count: 2 }), /activity-spinner/);
  const shell = shellMarkup({ session: { user: { role: "user", username: "artist" } }, collections: [] });
  assert.ok(shell.indexOf('id="gallery-scale"') < shell.indexOf('id="generation-activity-host"'));
  assert.ok(shell.indexOf('id="generation-activity-host"') < shell.indexOf('class="account-menu"'));
});

test("normal automatic settings saves render no status host content", () => {
  for (const autoSettingsStatus of ["pending", "saving", "saved"]) {
    assert.equal(automationStatusMarkup({ autoSettingsStatus, autoSettingsMessage: "Updating the next automatic batch…" }), "");
  }
  for (const autoSettingsStatus of ["error", "conflict"]) {
    assert.match(automationStatusMarkup({ autoSettingsStatus, autoSettingsMessage: "Edits need attention" }), /role="alert".*Edits need attention.*retry-auto-settings/);
  }
});

test("a blocked or retrying automation explains why nothing is running", () => {
  const message = "Prompt Assistant repeated the current prompt instead of applying the Creative Direction <after retrying>.";
  const blocked = automationStatusMarkup({ automation: { enabled: true, status: "blocked", error_code: "prompt_refinement_unchanged", message } });
  assert.match(blocked, /<p class="automation-status-message is-blocked" role="alert">Prompt Assistant repeated/);
  assert.match(blocked, /&lt;after retrying&gt;/);
  assert.ok(blocked.indexOf("automation-status-message") < blocked.indexOf("retry-auto-generate"));
  const retrying = automationStatusMarkup({ automation: { enabled: true, status: "retrying", message: "Restarting from your starting prompt." } });
  assert.match(retrying, /<p class="automation-status-message" role="status">Restarting from your starting prompt\.<\/p>/);
  assert.doesNotMatch(retrying, /retry-auto-generate/);
  for (const status of ["waiting", "preparing", "generating"]) {
    assert.equal(automationStatusMarkup({ automation: { enabled: true, status, message: "ignored" } }), "");
  }
  assert.equal(automationStatusMarkup({ automation: { enabled: false, status: "blocked", message: "stale" } }).includes("stale"), false);
});

test("an enabled automation that is waiting says what it is waiting on", () => {
  const waiting = (waiting_reason, waiting_age_seconds, status = "waiting") => automationStatusMarkup({
    automation: { enabled: true, status, waiting_reason, waiting_age_seconds },
  });
  assert.match(waiting("generation_active", 28_800), /<p class="automation-status-message" role="status">Waiting on an image that started 8 h ago\.<\/p>/);
  assert.match(waiting("generation_active", 45), /Waiting on an image that started 45 s ago\./);
  assert.match(waiting("preparation_active", 600), /Waiting on a prompt that started 10 min ago\./);
  assert.match(waiting("generation_active", undefined), /Waiting on an image that started a moment ago\./);
  assert.match(waiting("generation_active", 45, "generating"), /role="status"/);
  // Nothing is claimed when the server found nothing to wait on, and a switched-off loop says nothing at all.
  assert.equal(automationStatusMarkup({ automation: { enabled: true, status: "waiting" } }), "");
  assert.equal(automationStatusMarkup({ automation: { enabled: false, status: "waiting", waiting_reason: "generation_active", waiting_age_seconds: 28_800 } }), "");
});

test("Creative Direction warns about an unfilled template placeholder", () => {
  const direction = "3. New pose: [DESCRIBE THE NEW POSE HERE — stance, both hand positions, body angle, head and gaze direction]";
  const warned = creativeDirectionWarningMarkup("creative-direction", direction);
  assert.match(warned, /data-creative-direction-warning="creative-direction" role="status" >Creative Direction contains an unfilled placeholder: “\[DESCRIBE THE NEW POSE HERE/);
  assert.match(warned, /…\]”\. Replace it with the intended change\./);
  assert.match(creativeDirectionWarningMarkup("creative-direction", "Make it snow."), /data-creative-direction-warning="creative-direction" role="status" hidden><\/p>/);
});

test("automatic Generate presentation survives concurrent prompt submission and recovery", () => {
  for (const busyState of [{}, { submitting: true }, { autoSettingsSaving: true }, {
    promptGenerationRequest: "prompt", promptGenerationBusy: true, submitting: true,
  }, { submissionRecoveryPending: true, pendingSubmission: { path: "/api/generations" } }]) {
    const automatic = generationButtonPresentation({ ...busyState, automation: { enabled: true } });
    assert.deepEqual(automatic, { label: "Auto Generating", busy: true });
    assert.match(generationButtonContentMarkup(automatic), /activity-spinner button-spinner.*Auto Generating/);
  }
  assert.deepEqual(generationButtonPresentation({ automation: { enabled: false } }), { label: "Generate", busy: false });
  assert.deepEqual(promptGenerationButtonPresentation({ autoGenerate: true }), { label: "Generate prompt", busy: false });
});

test("prompt button distinguishes submission, queueing, execution, and recovery", () => {
  const states = [
    [{ promptGenerationRequest: "prompt" }, "Submitting…"],
    [{ promptGenerationPhase: "queued" }, "Waiting for ComfyUI…"],
    [{ promptGenerationPhase: "generating" }, "Generating prompt…"],
    [{ promptJobsUnavailable: true }, "Reconnecting…"],
    [{ submissionRecoveryPending: true, pendingSubmission: { path: "/api/prompt-generations" } }, "Reconnecting…"],
  ];
  for (const [state, label] of states) {
    assert.deepEqual(promptGenerationButtonPresentation({ ...state, promptGenerationBusy: true }), { label, busy: true });
  }
  assert.deepEqual(promptGenerationButtonPresentation({}), { label: "Generate prompt", busy: false });
});

const poolContract = {
  inputs: [
    { id: "prompt.text", type: "multiline_string", label: "Prompt", semantic_role: "positive_prompt", required: true },
  ],
};

function poolPanelState(overrides = {}) {
  return {
    submitting: false,
    comfyuiInstancesStatus: "ready",
    defaultComfyuiInstanceId: "primary",
    comfyuiInstances: [],
    workflows: [{ profile_id: "p1", display_name: "Portrait", available: true }],
    activeProfileId: "p1",
    controls: { "prompt.text": "hello" },
    fieldErrors: {},
    formError: null,
    ...overrides,
  };
}

function worker(id, { available = true, busy = false, pool = true, role = "image" } = {}) {
  return { id, label: id === "primary" ? "Primary" : `Worker ${id}`, available, busy, in_image_pool: pool, role };
}

function pool(counts) {
  return { generationActivity: { worker_pool: { unassigned_queued_count: 0, ...counts } } };
}

test("the worker indicator stays hidden on a one-worker deployment", () => {
  const state = poolPanelState({
    comfyuiInstances: [worker("primary")],
    ...pool({ worker_count: 1, available_count: 1, idle_count: 1, busy_count: 0, free_slot_count: 1 }),
  });
  assert.equal(imageWorkerPoolLabel(state), "");
  assert.equal(imageWorkerPoolTooltip(state), "");
  const html = generationPanelMarkup(state, state.workflows[0], poolContract);
  // The element exists for in-place patching but renders no text or box.
  assert.match(html, /<p id="worker-pool-status"[^>]*><\/p>/);
});

test("the worker indicator reports idle, partial, busy and offline pools", () => {
  const instances = [worker("primary"), worker("w2"), worker("w3")];
  const allIdle = poolPanelState({
    comfyuiInstances: instances,
    ...pool({ worker_count: 3, available_count: 3, idle_count: 3, busy_count: 0, free_slot_count: 3 }),
  });
  assert.equal(imageWorkerPoolLabel(allIdle), "3 workers idle");
  const partial = poolPanelState({
    comfyuiInstances: instances,
    ...pool({ worker_count: 3, available_count: 3, idle_count: 2, busy_count: 1, free_slot_count: 2 }),
  });
  assert.equal(imageWorkerPoolLabel(partial), "2 of 3 workers idle");
  const busy = poolPanelState({
    comfyuiInstances: instances,
    ...pool({ worker_count: 3, available_count: 3, idle_count: 0, busy_count: 3, free_slot_count: 0, unassigned_queued_count: 4 }),
  });
  assert.equal(imageWorkerPoolLabel(busy), "All 3 workers busy — new images queue");
  const degraded = poolPanelState({
    comfyuiInstances: instances,
    ...pool({ worker_count: 3, available_count: 2, idle_count: 1, busy_count: 1, free_slot_count: 1 }),
  });
  assert.equal(imageWorkerPoolLabel(degraded), "1 of 3 workers idle · 1 offline");
  const exhausted = poolPanelState({
    comfyuiInstances: instances,
    ...pool({ worker_count: 3, available_count: 0, idle_count: 0, busy_count: 0, free_slot_count: 0, unassigned_queued_count: 2 }),
  });
  assert.equal(imageWorkerPoolLabel(exhausted), "No image worker available — 2 waiting · 3 offline");
  const html = generationPanelMarkup(partial, partial.workflows[0], poolContract);
  assert.match(html, /id="worker-pool-status"[^>]*>2 of 3 workers idle</);
  assert.match(html, /aria-live="polite"/);
});

test("the worker tooltip names each pool member and its state without private details", () => {
  const state = poolPanelState({
    comfyuiInstances: [
      worker("primary", { busy: true }),
      worker("w2", { available: false }),
      { id: "promptgen", label: "CPU", available: true, in_image_pool: false, role: "text" },
    ],
    ...pool({ worker_count: 2, available_count: 1, idle_count: 0, busy_count: 1, free_slot_count: 0 }),
  });
  const tooltip = imageWorkerPoolTooltip(state);
  assert.match(tooltip, /0 of 2 image workers are free/);
  assert.match(tooltip, /Primary: busy/);
  assert.match(tooltip, /Worker w2: offline/);
  assert.doesNotMatch(tooltip, /CPU/);
});

test("generation follows the configured pool, not one specific worker", () => {
  const degraded = poolPanelState({
    comfyuiInstances: [worker("primary", { available: false }), worker("w2")],
  });
  assert.equal(generationSubmissionDisabled(degraded, degraded.workflows[0], poolContract), false);
  // An entirely offline pool still queues cached publications, as one offline
  // instance did before pooled execution.
  const exhausted = poolPanelState({
    comfyuiInstances: [worker("primary", { available: false }), worker("w2", { available: false })],
  });
  assert.equal(generationSubmissionDisabled(exhausted, exhausted.workflows[0], poolContract), false);
  // No configured image worker at all remains a blocking misconfiguration.
  const unconfigured = poolPanelState({ comfyuiInstances: [], defaultComfyuiInstanceId: null });
  assert.equal(
    generationSubmissionDisabled(unconfigured, unconfigured.workflows[0], poolContract),
    true,
  );
  // A server that predates pooled execution reports no membership at all.
  const legacy = poolPanelState({
    comfyuiInstances: [{ id: "primary", label: "Primary", available: true }],
  });
  assert.deepEqual(imagePoolWorkers(legacy).map((item) => item.id), ["primary"]);
  assert.equal(generationSubmissionDisabled(legacy, legacy.workflows[0], poolContract), false);
});

test("the service banner appears only when every image worker is unavailable", () => {
  const instances = { status: "ready", selectedInstanceId: "primary" };
  const degraded = serviceBannerMarkup([], "ready", null, {
    ...instances,
    instances: [worker("primary", { available: false }), worker("w2")],
  });
  assert.equal(degraded, "");
  const exhausted = serviceBannerMarkup([], "ready", null, {
    ...instances,
    instances: [
      { ...worker("primary", { available: false }), message: "ComfyUI is unreachable." },
      worker("w2", { available: false }),
    ],
  });
  assert.match(exhausted, /Image workers unavailable/);
  assert.match(exhausted, /ComfyUI is unreachable/);
  const single = serviceBannerMarkup([], "ready", null, {
    ...instances,
    instances: [{ ...worker("primary", { available: false }), message: "ComfyUI is unreachable." }],
  });
  assert.match(single, /Primary unavailable/);
  const unconfigured = serviceBannerMarkup([], "ready", null, { ...instances, instances: [] });
  assert.match(unconfigured, /Image service is not configured/);
});

test("folders with previews off hide the thumbnails of their image cards but keep the photo viewer", () => {
  const generation = {
    id: "g1", workflow_display_name: "Portrait", status: "succeeded", accepted_at: "2026-07-12T12:00:00Z",
    prompt_fingerprint: "p", expected_width: 512, expected_height: 768,
    display_artifact: { id: "a1", kind: "image", thumbnail_url: "/api/artifacts/a1/thumbnail", content_url: "/api/artifacts/a1/content" },
  };
  const shown = galleryCardMarkup(generation);
  assert.match(shown, /data-thumbnail-src="\/api\/artifacts\/a1\/thumbnail"/);
  assert.doesNotMatch(shown, /card-thumbnail-hidden|thumbnail-hidden/);
  const hidden = galleryCardMarkup(generation, { hideThumbnail: true });
  assert.doesNotMatch(hidden, /data-thumbnail-src|<img/);
  assert.match(hidden, /class="card-thumbnail-hidden"/);
  assert.match(hidden, /class="gallery-card thumbnail-hidden status-succeeded"/);
  assert.match(hidden, /data-action="open-photo" data-generation-id="g1"/);
  assert.match(hidden, /--gallery-media-aspect: 512 \/ 768/);
  // Cards without an image keep their status placeholder.
  const queued = galleryCardMarkup({ id: "q", status: "queued" }, { hideThumbnail: true });
  assert.doesNotMatch(queued, /card-thumbnail-hidden/);
  const promptGroups = { metadata: new Map(), collapsed: new Set(), changes: new Map() };
  for (const options of [{ promptGroups }, { galleryLayout: "classic" }, {}]) {
    const markup = galleryMarkup([generation], { ...options, currentCollectionId: "c1", hideThumbnails: true });
    assert.doesNotMatch(markup, /data-thumbnail-src/);
    assert.match(markup, /card-thumbnail-hidden/);
    assert.match(galleryMarkup([generation], options), /data-thumbnail-src/);
  }
  const collections = [{ id: "on", previews_enabled: true }, { id: "off", previews_enabled: false }, { id: "legacy" }];
  assert.equal(collectionThumbnailsHidden(collections, "off"), true);
  assert.equal(collectionThumbnailsHidden(collections, "on"), false);
  assert.equal(collectionThumbnailsHidden(collections, "legacy"), false);
  assert.equal(collectionThumbnailsHidden(collections, "missing"), false);
  assert.equal(collectionThumbnailsHidden(collections, null), false);
  assert.equal(collectionThumbnailsHidden(undefined, "off"), false);
});

function expectationPanelState(overrides = {}) {
  return {
    submitting: false,
    services: [{ service: "comfyui", available: true }],
    workflows: [{ profile_id: "p1", display_name: "Portrait" }],
    activeProfileId: "p1",
    controls: { "prompt.text": "a lighthouse keeper", "sampling.steps": 8 },
    fieldErrors: {},
    formError: null,
    selectedPreset: null,
    controlSectionOpen: { "creative-direction": true },
    autoGenerateCreativeDirection: true,
    promptAssistant: { available: true, mode: "refine", think: true, visionAvailable: true },
    expectations: { enabled: true, text: "red raincoat\nlit beam", threshold: 80, maxAttempts: 4 },
    ...overrides,
  };
}

const runningExpectationCheck = {
  id: "check-1",
  status: "generating",
  purpose: "apply",
  mode: "refine",
  expectations: ["red raincoat", "lit beam"],
  threshold: 80,
  max_attempts: 4,
  planned_count: 1,
  attempts: [{ number: 1, status: "generating", prompt: "p", generation: { id: "g1", status: "running", thumbnail_url: null, content_url: null }, score: null, passed: null, results: [], summary: null, error: null }],
  queued: { generation_ids: [], errors: [] },
  error: null,
};

test("Creative Direction places Expectations between thinking mode and Apply & verify", () => {
  const html = generationPanelMarkup(expectationPanelState(), { profile_id: "p1", display_name: "Portrait" }, contract);
  const section = html.slice(html.indexOf('data-control-section="creative-direction"'));
  const thinking = section.indexOf('id="prompt-assistant-thinking-mode"');
  const block = section.indexOf('<details class="prompt-expectations"');
  const button = section.indexOf('data-action="compose-prompt"');
  assert.ok(thinking >= 0 && thinking < block && block < button);
  assert.match(section, /data-action="compose-prompt" >Apply &amp; verify<\/button>/);
  assert.match(section, /id="expectations-enabled" type="checkbox" checked/);
  assert.match(section, /data-expectations-badge>On · 2</);
  assert.match(section, /id="expectations-attempts"[^>]*value="4"/);
  assert.match(section, /<div id="expectation-status" class="expectation-status" role="status" aria-live="polite" hidden>/);
  assert.match(promptPipelineMarkup(expectationPanelState()), /Refine<\/span> → <span data-pipeline-stage="vision" class="pipeline-stage is-vision-stage"[^>]*>Vision check \(≤4\)<\/span> → <span data-pipeline-stage="image"/);
});

test("Expectations explain why they are unavailable or not applied", () => {
  const unavailable = generationPanelMarkup(
    expectationPanelState({ promptAssistant: { available: true, mode: "refine", visionAvailable: false } }),
    { profile_id: "p1", display_name: "Portrait" },
    contract,
  );
  assert.match(unavailable, /id="expectations-enabled" type="checkbox" {2}disabled/);
  assert.match(unavailable, /data-expectations-note="vision" >The Creative Direction model can&#039;t inspect images/);
  assert.match(unavailable, /data-action="compose-prompt" >Apply Creative Direction<\/button>/);
  const prompts = generationPanelMarkup(expectationPanelState({ promptGeneration: { enabled: true } }), { profile_id: "p1", display_name: "Portrait" }, contract);
  assert.match(prompts, /data-expectations-note="prompt-generation" >Not applied to Generate while Prompt Generation is on/);
  const auto = generationPanelMarkup(expectationPanelState({ autoGenerate: true }), { profile_id: "p1", display_name: "Portrait" }, contract);
  assert.match(auto, /data-expectations-note="auto" >Not applied during Auto-generate/);
  assert.doesNotMatch(promptPipelineMarkup(expectationPanelState({ autoGenerate: true })), /Vision check/);
});

test("a running expectation check holds Generate and Apply and shows its status line", () => {
  const state = expectationPanelState({ expectationCheck: runningExpectationCheck });
  const html = generationPanelMarkup(state, { profile_id: "p1", display_name: "Portrait" }, contract);
  assert.match(html.match(/<button id="generate-button"[^>]*>[\s\S]*?<\/button>/)[0], /disabled>[\s\S]*Verifying…/);
  assert.match(html, /data-action="compose-prompt" disabled>Apply &amp; verify<\/button>/);
  assert.match(html, /<div id="expectation-status" class="expectation-status" role="status" aria-live="polite" >[\s\S]*Verifying expectations[\s\S]*Attempt 1 of 4 · Generating image/);
  assert.match(html, /id="expectations-enabled" type="checkbox" checked disabled/);
  assert.match(promptPipelineMarkup(state), /data-pipeline-stage="image" class="pipeline-stage is-active"/);
  assert.match(shellMarkup({ session: { app_title: "Test", user: { username: "u", role: "user" } }, collections: [] }), /<dialog id="expectation-check-dialog" class="expectation-check-dialog" aria-labelledby="expectation-check-title"><\/dialog>/);
});
