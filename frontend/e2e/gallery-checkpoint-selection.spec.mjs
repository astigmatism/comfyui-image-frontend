import { expect, test } from "@playwright/test";

// The selection toolbar's checkpoint tool hands the checkpoints a selection was made with to the
// generation panel. These journeys run the whole application against fixed routes, because the
// point is the hand-over: an image made by one workflow checks a choice of another when they share
// a checkpoint identity, and a model the panel's workflow does not offer is named, not substituted.

const identity = (index) => "cp1_" + index.toString(16).padStart(64, "0");
const SHARED = identity(1);
const ELSEWHERE = identity(2);
const image = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#21435b"/></svg>';
const revision = { publication_id: "fixture", workflow_sha256: "a".repeat(64), api_sha256: "b".repeat(64), manifest_sha256: "c".repeat(64) };

// "first" is the panel's workflow. It offers the shared model and a third of its own; the model
// "elsewhere" made its picture with is not among them, so the report has something to name.
const sources = () => [
  {
    source_key: "first", id: "first", display_name: "Portrait Workflow", available: true, readiness: "ready", revision,
    interface: { inputs: [
      { id: "prompt", type: "string", label: "Prompt", semantic_role: "positive_prompt", default: "A quiet landscape" },
      { id: "checkpoint", type: "choice", label: "Checkpoint", semantic_role: "model", default: "first-only",
        choices: [
          { value: "first-shared", label: "Shared Model", checkpoint_id: SHARED },
          { value: "first-only", label: "Portrait Only", checkpoint_id: identity(3) },
        ] },
    ], outputs: [] },
    model_selectors: [{ parameter_id: "checkpoint", label: "Checkpoint", default: "first-only",
      choices: [
        { value: "first-shared", label: "Shared Model", checkpoint_id: SHARED },
        { value: "first-only", label: "Portrait Only", checkpoint_id: identity(3) },
      ] }],
  },
  {
    source_key: "second", id: "second", display_name: "Landscape Workflow", available: true, readiness: "ready", revision,
    interface: { inputs: [
      { id: "prompt", type: "string", label: "Prompt", semantic_role: "positive_prompt", default: "A quiet landscape" },
      { id: "checkpoint", type: "choice", label: "Checkpoint", semantic_role: "model", default: "second-shared",
        choices: [
          { value: "second-shared", label: "Shared Model", checkpoint_id: SHARED },
          { value: "second-elsewhere", label: "Elsewhere Model", checkpoint_id: ELSEWHERE },
        ] },
    ], outputs: [] },
    model_selectors: [{ parameter_id: "checkpoint", label: "Checkpoint", default: "second-shared",
      choices: [
        { value: "second-shared", label: "Shared Model", checkpoint_id: SHARED },
        { value: "second-elsewhere", label: "Elsewhere Model", checkpoint_id: ELSEWHERE },
      ] }],
  },
];

const generation = (id, { checkpointId, label, workflow, accepted, folder = null }) => ({
  id, collection_id: folder, status: "succeeded", prompt_fingerprint: `prompt-${id}`,
  accepted_at: new Date(accepted).toISOString(),
  workflow_display_name: workflow, checkpoint_label: label, ...(checkpointId ? { checkpoint_id: checkpointId } : {}),
  expected_width: 512, expected_height: 512, image_count: 1,
  display_artifact: { id: `${id}-image`, kind: "image", width: 512, height: 512,
    content_url: `/api/artifacts/${id}/content`, thumbnail_url: `/api/artifacts/${id}/thumbnail` },
});

// Four pictures: two made with the shared model — one of them by the other workflow, under an older
// label — one made with a model the panel's workflow does not offer, and one accepted before the
// application recorded a checkpoint at all.
const generations = () => [
  generation("pick-newest", { checkpointId: SHARED, label: "Shared Model", workflow: "Portrait Workflow", accepted: Date.UTC(2026, 8, 12) }),
  generation("pick-older-label", { checkpointId: SHARED, label: "Shared Model (NVFP4)", workflow: "Landscape Workflow", accepted: Date.UTC(2026, 8, 11) }),
  generation("pick-elsewhere", { checkpointId: ELSEWHERE, label: "Elsewhere Model", workflow: "Landscape Workflow", accepted: Date.UTC(2026, 8, 10) }),
  generation("pick-unkeyed", { checkpointId: "", label: "", workflow: "Portrait Workflow", accepted: Date.UTC(2026, 8, 9) }),
];

async function fixture(page) {
  const control = {
    writes: [],
    preferences: { settings_initialized: true, revision: 1, gallery_scale: 45, checkpoint_tiers: {}, settings: { active_source: "first" } },
  };
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget { constructor() { super(); window.fixtureEvents = this; } close() {} };
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith("/content") || path.endsWith("/thumbnail")) return route.fulfill({ contentType: "image/svg+xml", body: image });
    let result = {};
    if (path === "/api/auth/session") result = { authenticated: true, csrf_token: "fixture", user: { id: "checkpoint-fixture", username: "fixture", role: "user", must_change_password: false } };
    else if (path === "/api/preferences") {
      if (request.method() === "PUT") {
        const body = request.postDataJSON();
        control.writes.push(body);
        control.preferences = { ...control.preferences, ...body, revision: control.preferences.revision + 1 };
      }
      result = control.preferences;
    }
    else if (path === "/api/workflows") result = sources();
    else if (path.startsWith("/api/workflows/")) result = sources().find((source) => source.source_key === path.split("/").at(-1)) || {};
    else if (path === "/api/collections") result = [{ id: "studies", name: "Studies", parent_id: null, generation_count: 3, previews: [{ thumbnail_url: "/api/artifacts/pick-newest/thumbnail" }] }];
    else if (path === "/api/generations") result = { items: generations(), next_cursor: null };
    else if (path.startsWith("/api/generations/")) result = generations().find((item) => item.id === path.split("/").at(-1)) || {};
    else if (path === "/api/auto-generation") result = { enabled: false, status: "disabled", revision: 1 };
    else if (path === "/api/generation-activity") result = { remaining_count: 0, collections: [], run: null };
    else if (path === "/api/comfyui-instances") result = { instances: [], default_instance_id: null };
    else if (["/api/services", "/api/prompt-generations", "/api/generation-preparations"].includes(path) || path.endsWith("/lookup")) result = [];
    return route.fulfill({ json: result });
  });
  await page.goto("/");
  await expect(page.locator("#workflow-source")).toBeEnabled();
  await expect(page.locator('[data-generation-id="pick-newest"] .card-select-button')).toBeVisible();
  // The application normalizes and saves its settings once at startup. Waiting for that write keeps
  // every later write attributable to the journey under test.
  await expect.poll(() => control.writes.length).toBeGreaterThan(0);
  return control;
}

const card = (page, id) => page.locator(`[data-gallery-card="generation"][data-generation-id="${id}"]`);
const toolbar = (page) => page.locator("#gallery-selection-toolbar");
const tool = (page) => toolbar(page).locator('[data-bulk-action="checkpoints"]');
const dialog = (page) => page.locator("#source-picker-dialog");
const checkedCards = (page) => dialog(page).locator(".checkpoint-card.is-selected");

async function select(page, ids) {
  for (const id of ids) {
    const control = card(page, id).locator(".card-select-button");
    await control.focus();
    await control.click();
  }
}

test("a selection hands its checkpoints to the generation panel, and names what the workflow does not offer", async ({ page }) => {
  const control = await fixture(page);
  await select(page, ["pick-newest", "pick-older-label", "pick-elsewhere", "pick-unkeyed"]);
  // The application saves its normalized settings once at startup; from here on every write is
  // this journey's.
  const writtenBeforeOpening = control.writes.length;
  await expect(toolbar(page).getByRole("status")).toHaveText("4 selected");
  await expect(tool(page)).toBeEnabled();
  await expect(tool(page)).toHaveAttribute("title", "Check the checkpoints that made the 4 selected images");

  await tool(page).click();
  await expect(dialog(page)).toBeVisible();
  // The two pictures the other workflow made with the shared model check the panel's workflow's own
  // choice of it: the identity survives the workflow, the label does not.
  await expect(checkedCards(page)).toHaveCount(1);
  await expect(checkedCards(page)).toHaveAttribute("data-checkpoint-value", "first-shared");
  await expect(checkedCards(page).locator("strong").first()).toContainText("Shared Model");
  // The checkpoint the panel was set to run is unchecked: the selection replaced it, it did not add to it.
  await expect(dialog(page).locator('[data-checkpoint-card][data-checkpoint-value="first-only"]')).not.toHaveClass(/is-selected/);
  const notice = dialog(page).locator(".source-picker-notice");
  await expect(notice).toHaveAttribute("role", "status");
  await expect(notice).toContainText("Pre-checked the 1 checkpoint that made 2 of your 4 selected images, replacing the 1 checkpoint this workflow was set to run.");
  await expect(notice).toContainText("Portrait Workflow does not offer 1 of them: “Elsewhere Model”.");
  await expect(notice).toContainText("1 selected image recorded no checkpoint.");
  await expect(dialog(page).locator("[data-source-selection-count]")).toHaveText("1 of 2 selected");

  // Cancel is one keystroke away and leaves the panel exactly as it was.
  await dialog(page).locator('[data-action="cancel-generation-source-dialog"]').last().click();
  await expect(dialog(page)).toBeHidden();
  await expect(toolbar(page).getByRole("status")).toHaveText("4 selected");
  expect(control.writes).toHaveLength(writtenBeforeOpening);

  await tool(page).click();
  await expect(dialog(page)).toBeVisible();
  await expect(checkedCards(page)).toHaveAttribute("data-checkpoint-value", "first-shared");
  await dialog(page).locator('[data-action="apply-generation-source-dialog"]').click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator("#toast-region .toast").last()).toHaveText("The panel will now generate with the checkpoint your selection made.");

  // Applying writes this workflow's stored selection and nothing else.
  const saved = control.writes.at(-1);
  expect(saved.gallery_scale).toBe(45);
  // Handing a selection over never ranks a checkpoint: the tiers stay exactly as empty as they were.
  expect(Object.values(saved.checkpoint_tiers).every((tier) => tier.length === 0)).toBe(true);
  const stored = Object.fromEntries(Object.entries(saved.settings.model_selections).map(([key, value]) => [JSON.parse(key)[0], value]));
  // The panel's workflow now runs exactly the checkpoint the selection made, its own current value
  // moved off the checkpoint it was set to, and the other workflow keeps the selection it had.
  expect(stored.first).toEqual({ checkpoint: ["first-shared"] });
  expect(stored.second).toEqual({ checkpoint: ["second-shared"] });
  expect(saved.settings.sources.first.values.checkpoint).toBe("first-shared");
  expect(saved.settings.active_source).toBe("first");
  // The panel now reports the checkpoint the selection made.
  await expect(page.locator("#workflow-source")).toContainText("Portrait Workflow");
});

test("a selection the panel's workflow cannot answer is reported, and opens nothing", async ({ page }) => {
  const control = await fixture(page);
  await select(page, ["pick-elsewhere"]);
  const written = control.writes.length;
  await expect(tool(page)).toBeEnabled();
  await tool(page).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator("#toast-region .toast").last()).toHaveText("Portrait Workflow does not offer the 1 checkpoint your 1 selected image used: “Elsewhere Model”. Its checkpoint choice is unchanged.");
  expect(control.writes).toHaveLength(written);
  await expect(toolbar(page).getByRole("status")).toHaveText("1 selected");
});

test("the checkpoint tool waits for image cards, and stays reachable at narrow widths", async ({ page }) => {
  await fixture(page);
  // A folder tile carries a count and previews, not the model that made its images.
  const folder = page.locator('[data-gallery-card="collection"][data-collection-id="studies"] .card-select-button');
  await folder.focus();
  await folder.click();
  await expect(toolbar(page).getByRole("status")).toHaveText("1 selected");
  await expect(tool(page)).toBeDisabled();
  await expect(tool(page)).toHaveAttribute("title", "Select image cards to check the checkpoints that made them");

  for (const size of [{ width: 1280, height: 800 }, { width: 800, height: 900 }]) {
    await page.setViewportSize(size);
    await expect(tool(page)).toBeVisible();
    const box = await tool(page).boundingBox();
    expect(box.width).toBeGreaterThan(20);
    const overflow = await toolbar(page).evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});
