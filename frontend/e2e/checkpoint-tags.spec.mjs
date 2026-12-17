import { expect, test } from "@playwright/test";

// Household-shared checkpoint tags in the generation source picker. These journeys run the whole
// application against fixed routes: the tag editor composes and removes tags on a checkpoint card,
// the tag sidebar separates the board by tag, the sidebar falls back when its tag is pruned, and
// the vocabulary survives a reload because the server — not the browser — owns it.

const identity = (index) => "cp1_" + index.toString(16).padStart(64, "0");
const SHARED = identity(1);
const OWN = identity(3);
const image = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#21435b"/></svg>';
const revision = { publication_id: "fixture", workflow_sha256: "a".repeat(64), api_sha256: "b".repeat(64), manifest_sha256: "c".repeat(64) };

const sources = () => [
  {
    source_key: "first", id: "first", display_name: "Portrait Workflow", available: true, readiness: "ready", revision,
    interface: { inputs: [
      { id: "prompt", type: "string", label: "Prompt", semantic_role: "positive_prompt", default: "A quiet landscape" },
      { id: "checkpoint", type: "choice", label: "Checkpoint", semantic_role: "model", default: "first-only",
        choices: [
          { value: "first-shared", label: "Shared Model", checkpoint_id: SHARED },
          { value: "first-only", label: "Portrait Only", checkpoint_id: OWN },
        ] },
    ], outputs: [] },
    model_selectors: [{ parameter_id: "checkpoint", label: "Checkpoint", default: "first-only",
      choices: [
        { value: "first-shared", label: "Shared Model", checkpoint_id: SHARED },
        { value: "first-only", label: "Portrait Only", checkpoint_id: OWN },
      ] }],
  },
];

// The server-side vocabulary: revisions guard writes and a tag that loses its last
// member stops existing, exactly as the real service does.
function tagStore() {
  return { revision: 0, tags: [], nextId: 1 };
}

function handleTags(request, path, store) {
  const method = request.method();
  const body = method === "GET" ? {} : request.postDataJSON() || {};
  const error = (code, status) => ({ status, body: { error: { code, message: code, fields: {}, details: {} } } });
  if (method !== "GET" && body.revision !== store.revision) {
    return error("checkpoint_tag_conflict", 409);
  }
  if (method === "GET") return { status: 200, body: { revision: store.revision, tags: store.tags } };
  if (path === "/api/checkpoint-tags" && method === "POST") {
    const name = String(body.name || "").trim();
    const normalized = name.toLocaleLowerCase();
    if (!name || name.length > 24) return error("checkpoint_tag_name_invalid", 422);
    if (store.tags.some((tag) => tag.name.toLocaleLowerCase() === normalized)) return error("checkpoint_tag_name_taken", 409);
    store.tags.push({ id: `tag-${store.nextId++}`, name, identities: [] });
    store.revision += 1;
    return { status: 201, body: { revision: store.revision, tags: store.tags } };
  }
  if (path.startsWith("/api/checkpoint-tags/memberships/")) {
    const identityKey = decodeURIComponent(path.split("/").at(-1));
    const wanted = new Set(Array.isArray(body.tag_ids) ? body.tag_ids : []);
    const kept = [];
    for (const tag of store.tags) {
      const carried = tag.identities.includes(identityKey);
      const identities = tag.identities.filter((entry) => entry !== identityKey);
      if (wanted.has(tag.id)) identities.push(identityKey);
      if (carried && identities.length === 0) continue;
      tag.identities = identities;
      kept.push(tag);
    }
    store.tags = kept;
    store.revision += 1;
    return { status: 200, body: { revision: store.revision, tags: store.tags } };
  }
  const tagId = decodeURIComponent(path.split("/").at(-1));
  if (method === "DELETE") {
    store.tags = store.tags.filter((tag) => tag.id !== tagId);
    store.revision += 1;
    return { status: 200, body: { revision: store.revision, tags: store.tags } };
  }
  if (method === "PATCH") {
    const tag = store.tags.find((entry) => entry.id === tagId);
    if (!tag) return error("checkpoint_tag_not_found", 404);
    tag.name = String(body.name || "").trim() || tag.name;
    store.revision += 1;
    return { status: 200, body: { revision: store.revision, tags: store.tags } };
  }
  return error("not_found", 404);
}

async function fixture(page) {
  const control = { writes: [], tags: tagStore() };
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget { constructor() { super(); window.fixtureEvents = this; } close() {} };
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith("/content") || path.endsWith("/thumbnail")) return route.fulfill({ contentType: "image/svg+xml", body: image });
    let response = { status: 200, body: {} };
    if (path.startsWith("/api/checkpoint-tags")) response = handleTags(request, path, control.tags);
    else if (path === "/api/auth/session") response = { body: { authenticated: true, csrf_token: "fixture", user: { id: "tags-fixture", username: "fixture", role: "user", must_change_password: false } } };
    else if (path === "/api/preferences") {
      if (request.method() === "PUT") {
        const body = request.postDataJSON();
        control.writes.push(body);
        control.preferences = { ...(control.preferences || {}), ...body, revision: (control.preferences?.revision ?? 0) + 1 };
      }
      response = { body: control.preferences || { settings_initialized: true, revision: 0, gallery_scale: 45, checkpoint_tiers: {}, settings: { active_source: "first" } } };
    }
    else if (path === "/api/workflows") response = { body: sources() };
    else if (path.startsWith("/api/workflows/")) response = { body: sources().find((source) => source.source_key === path.split("/").at(-1)) || {} };
    else if (path === "/api/collections") response = { body: [] };
    else if (path === "/api/generations") response = { body: { items: [], next_cursor: null } };
    else if (path === "/api/auto-generation") response = { body: { enabled: false, status: "disabled", revision: 1 } };
    else if (path === "/api/generation-activity") response = { body: { remaining_count: 0, collections: [], run: null } };
    else if (path === "/api/comfyui-instances") response = { body: { instances: [], default_instance_id: null } };
    else if (["/api/services", "/api/prompt-generations", "/api/generation-preparations"].includes(path) || path.endsWith("/lookup")) response = { body: [] };
    return route.fulfill({ json: response.body, status: response.status });
  });
  await page.goto("/");
  await expect(page.locator("#workflow-source")).toBeEnabled();
  await expect.poll(() => control.writes.length).toBeGreaterThan(0);
  return control;
}

const dialog = (page) => page.locator("#source-picker-dialog");
const card = (page, value) => dialog(page).locator(`[data-checkpoint-card][data-checkpoint-value="${value}"]`);
const chip = (page, value, name) => card(page, value).locator(".checkpoint-tag-chip", { hasText: name });
const sidebarEntry = (page, tag) => dialog(page).locator(`[data-action="sidebar-tag"][data-tag="${tag}"]`);

async function openEditor(page, value) {
  await card(page, value).locator(".checkpoint-tag-add").click();
  const popover = dialog(page).locator(".checkpoint-tag-popover");
  await expect(popover).toBeVisible();
  return popover;
}

async function createTag(page, value, name) {
  const popover = await openEditor(page, value);
  await popover.locator('input[name="tag"]').fill(name);
  await popover.locator('.checkpoint-tag-new button').click();
  await expect(chip(page, value, name)).toBeVisible();
}

test("tags compose on cards, the sidebar separates the board, and the vocabulary survives a reload", async ({ page }) => {
  const control = await fixture(page);
  await page.locator("#workflow-source").click();
  await expect(dialog(page)).toBeVisible();

  // An empty vocabulary leaves the shipped board: no sidebar, no chips, and the
  // + button on each card is the only new affordance.
  await expect(dialog(page).locator(".checkpoint-tag-sidebar")).toHaveCount(0);
  await expect(dialog(page).locator(".checkpoint-tag-chip")).toHaveCount(0);

  await createTag(page, "first-shared", "photoreal");
  const sidebar = dialog(page).locator(".checkpoint-tag-sidebar");
  await expect(sidebar).toBeVisible();
  await expect(sidebarEntry(page, "photoreal")).toContainText("1");

  // A second tag on the other card, then the board narrows to the first tag's carrier.
  await createTag(page, "first-only", "portraits");
  await expect(sidebarEntry(page, "portraits")).toContainText("1");
  await sidebarEntry(page, "portraits").click();
  await expect(card(page, "first-only")).toBeVisible();
  await expect(card(page, "first-shared")).toHaveCount(0);
  await expect(dialog(page).locator("[data-checkpoint-card]")).toHaveCount(1);

  // A selection survives the sidebar switch and its way back.
  await sidebarEntry(page, "all").click();
  await card(page, "first-shared").locator("input[data-source-model-choice]").check();
  await sidebarEntry(page, "portraits").click();
  await expect(card(page, "first-only")).toBeVisible();
  await sidebarEntry(page, "all").click();
  await expect(card(page, "first-shared").locator("input[data-source-model-choice]")).toBeChecked();

  // Untagging the last carrier prunes the tag and its sidebar entry, and the
  // selection that pointed at the pruned tag falls back to All checkpoints.
  const popover = await openEditor(page, "first-only");
  await popover.locator(".checkpoint-tag-option", { hasText: "portraits" }).click();
  await expect(chip(page, "first-only", "portraits")).toHaveCount(0);
  await expect(sidebarEntry(page, "portraits")).toHaveCount(0);
  await expect(card(page, "first-shared")).toBeVisible();
  await dialog(page).locator('[data-action="close-tag-popover"]').click();

  // An existing tag returns straight from the checklist, on either card.
  const again = await openEditor(page, "first-only");
  await again.locator(".checkpoint-tag-option", { hasText: "photoreal" }).click();
  await expect(chip(page, "first-only", "photoreal")).toBeVisible();
  await dialog(page).locator('[data-action="close-tag-popover"]').click();

  // The server owns the vocabulary: a reload shows the same tags and chips.
  await page.reload();
  await expect(page.locator("#workflow-source")).toBeEnabled();
  await page.locator("#workflow-source").click();
  await expect(dialog(page).locator(".checkpoint-tag-sidebar")).toBeVisible();
  await expect(sidebarEntry(page, "photoreal")).toContainText("2");
  await expect(chip(page, "first-shared", "photoreal")).toBeVisible();
  await expect(chip(page, "first-only", "photoreal")).toBeVisible();
  // The selection is a draft: it does not survive the reload, and applying is
  // where it becomes the panel's stored choice.
  await card(page, "first-shared").locator("input[data-source-model-choice]").check();

  // Applying hands the selection over; the tags themselves are not part of it.
  const writtenBefore = control.writes.length;
  await dialog(page).locator('[data-action="apply-generation-source-dialog"]').click();
  await expect(dialog(page)).toBeHidden();
  const saved = control.writes.at(-1);
  expect(saved).toBeTruthy();
  expect(control.writes.length).toBeGreaterThan(writtenBefore);
  const stored = Object.fromEntries(
    Object.entries(saved.settings.model_selections).map(([key, value]) => [JSON.parse(key)[0], value]),
  );
  expect([...stored.first.checkpoint].sort()).toEqual(["first-only", "first-shared"]);
});

test("the tag editor removes a tag without touching the generation selection", async ({ page }) => {
  const control = await fixture(page);
  await page.locator("#workflow-source").click();
  await createTag(page, "first-shared", "photoreal");
  await card(page, "first-shared").locator("input[data-source-model-choice]").check();
  const popover = await openEditor(page, "first-shared");
  await popover.locator(".checkpoint-tag-option", { hasText: "photoreal" }).click();
  await expect(chip(page, "first-shared", "photoreal")).toHaveCount(0);
  await expect(card(page, "first-shared").locator("input[data-source-model-choice]")).toBeChecked();
  // With the vocabulary empty again the sidebar folds away and the picker is as shipped.
  await expect(dialog(page).locator(".checkpoint-tag-sidebar")).toHaveCount(0);
  await dialog(page).locator('[data-action="cancel-generation-source-dialog"]').last().click();
  await expect(dialog(page)).toBeHidden();
  expect(control.tags.tags).toEqual([]);
});
