import { expect, test } from "@playwright/test";

// What this browser remembers of the gallery: a view for every route — Home under "root" and a
// view for each collection it has chosen — kept apart from the account.
const storedViews = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("cif.gallery-view.v2") || "null"));

async function fixture(page, { count = 525, activity = false, folderPreviews = true, layout = "By Prompt", folders: folderList = null } = {}) {
  const data = { arrivals: [], requests: [], operations: [], failInventory: false };
  const settings = { gallery_layout: "grouped", prompt_generation: { enabled: false, active_source: null, sources: {} }, active_source: null, runtime_id: null, sources: {}, model_selections: {}, quantity: 1, control_sections: {}, recent_resolutions: {}, creative_direction: "", assistant_mode: "refine", assistant_think: true, assistant_instructions: {}, use_creative_direction: false, max_generations: 200 };
  let preferences = { settings_initialized: true, settings, revision: 1, gallery_scale: 20, checkpoint_tiers: {} };
  const folders = folderList || [{ id: "folder", parent_id: null, name: "Landscapes", generation_count: 3, previews: [], is_favorite: true, previews_enabled: folderPreviews }];
  // Three checkpoints, one of them with no recorded identity — the shape a real history has after
  // the checkpoint-identity migration left its oldest rows alone. They all ran on one published
  // workflow, because it is the model that splits this view, not the workflow.
  const checkpoints = [
    { checkpoint_id: `cp1_${"a".repeat(64)}`, checkpoint_label: "Realism by Stable Yogi V2.5" },
    { checkpoint_id: `cp1_${"b".repeat(64)}`, checkpoint_label: "Lox Utopic World V4.0" },
    { checkpoint_id: null, checkpoint_label: "Gonzalomo Krea 2 v40" },
  ];
  const groupKey = (item) => item.checkpoint_id || "unkeyed";
  const generation = (index) => ({
    id: `g${index}`, collection_id: null, status: "succeeded", is_favorite: index % 3 === 0,
    image_count: 1, accepted_at: new Date(Date.UTC(2026, 8, 24, 0, 0, -index)).toISOString(),
    prompt_fingerprint: index < 100 ? "A" : "B", expected_width: index % 2 ? 512 : 1024, expected_height: index % 2 ? 1024 : 512,
    workflow_display_name: "Moody Krea2 Advanced v1",
    ...checkpoints[Math.abs(index) % checkpoints.length],
    display_artifact: { id: `a${index}`, kind: "image", thumbnail_url: `/api/artifacts/a${index}/thumbnail`, content_url: `/api/artifacts/a${index}/content` },
  });
  data.items = Array.from({ length: count }, (_, index) => generation(index));
  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource {
      constructor(...args) { super(...args); window.galleryEvents = this; }
    };
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    let result = {};
    if (path.startsWith("/api/artifacts/")) return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#25384d"/><path d="M0 400L180 100L360 400Z" fill="#66818f"/></svg>' });
    if (path === "/api/auth/session") result = { authenticated: true, app_title: "ImageGen V2", csrf_token: "fixture", user: { id: "gallery-view", username: "gallery", role: "user", must_change_password: false } };
    else if (path === "/api/collections") result = folders;
    else if (/^\/api\/collections\/[^/]+$/.test(path) && request.method() === "PATCH") {
      const body = request.postDataJSON();
      const folder = folders.find((item) => item.id === path.split("/").at(-1));
      if (folder && typeof body.for_review === "boolean") folder.for_review = body.for_review;
      result = folder || {};
    }
    else if (path === "/api/generations") {
      const offset = Number(url.searchParams.get("cursor") || 0);
      data.requests.push(offset);
      result = { items: [...(!offset ? data.arrivals : []), ...data.items.slice(offset, offset + 24)], next_cursor: offset + 24 < count ? String(offset + 24) : null };
    } else if (path === "/api/gallery/items") {
      if (data.failInventory) return route.fulfill({ status: 503, json: { error: { message: "Unavailable" } } });
      const favorites = url.searchParams.get("favorites_only") === "true";
      const unfavorited = url.searchParams.get("unfavorited_only") === "true";
      const checkpoint = url.searchParams.get("checkpoint_key");
      // A checkpoint-keyed request is one section's whole membership, loaded or not.
      const matches = (item) => (favorites ? item.is_favorite : unfavorited ? !item.is_favorite : true) && (!checkpoint || groupKey(item) === checkpoint);
      // A filtered view lists generation cards only, so it carries no folders.
      result = {
        generations: [...data.arrivals, ...data.items].filter(matches),
        collection_ids: favorites || unfavorited ? [] : folders.map((item) => item.id),
      };
    } else if (path === "/api/gallery/checkpoints") {
      const favorites = url.searchParams.get("favorites_only") === "true";
      const unfavorited = url.searchParams.get("unfavorited_only") === "true";
      const counts = new Map();
      for (const item of data.items) {
        if (!(favorites ? item.is_favorite : unfavorited ? !item.is_favorite : true)) continue;
        counts.set(groupKey(item), (counts.get(groupKey(item)) || 0) + 1);
      }
      result = [...counts].map(([checkpoint_key, generation_count]) => ({ checkpoint_key, generation_count }));
    } else if (path.endsWith("/lookup")) {
      result = request.postDataJSON().generation_ids.map((id) => ({ generation_id: id, group: { id: Number(id.slice(1)) < 100 ? "g0" : "g100", generation_count: Number(id.slice(1)) < 100 ? Math.min(count, 100) : count - 100, previous_generation_id: null, after_cursor: Number(id.slice(1)) < 100 ? "100" : String(count) } }));
    } else if (/^\/api\/generations\/[^/]+$/.test(path)) result = [...data.arrivals, ...data.items].find((item) => item.id === path.split("/").at(-1));
    else if (path === "/api/gallery/favorite") {
      const body = request.postDataJSON(); data.operations.push(body);
      for (const item of data.items) if (body.generation_ids.includes(item.id)) item.is_favorite = true;
      result = body;
    } else if (path === "/api/preferences") {
      if (request.method() === "PUT") preferences = { ...preferences, ...request.postDataJSON(), revision: preferences.revision + 1 };
      result = preferences;
    } else if (path === "/api/events") return route.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" });
    else if (path === "/api/auto-generation") result = { enabled: false, status: "disabled", revision: 1 };
    else if (path === "/api/generation-activity") result = { remaining_count: activity ? 2 : 0, collections: [], run: null };
    else if (["/api/services", "/api/workflows", "/api/prompt-generations", "/api/generation-preparations"].includes(path)) result = [];
    else if (path === "/api/comfyui-instances") result = { instances: [], default_instance_id: null };
    return route.fulfill({ json: result });
  });
  await page.goto("/");
  await expect(page.locator('[data-generation-id="g0"] img')).toHaveAttribute("data-thumbnail-state", "ready");
  await expect(page.getByRole("button", { name: layout, exact: true })).toHaveAttribute("aria-pressed", "true");
  data.saved = () => preferences;
  data.arrive = async () => {
    const item = { ...generation(-1), id: "arrival" };
    data.arrivals.push(item);
    await page.evaluate((generation_id) => window.galleryEvents.dispatchEvent(new MessageEvent("generation.queued", { data: JSON.stringify({ generation_id, status: "succeeded" }) })), item.id);
  };
  return data;
}

const all = (page) => page.getByRole("checkbox", { name: "Select all items in this view" });
const selectedCount = (page) => page.locator("#gallery-selection-toolbar .selection-count");

test("By Checkpoint gathers one model's generations, loaded or not, and selects them whole", async ({ page }) => {
  const data = await fixture(page, { count: 60 });
  await page.evaluate(() => { window.originalCard = document.querySelector('[data-gallery-card="generation"]'); });
  await page.getByRole("button", { name: "By Checkpoint", exact: true }).click();
  // Three sections in newest-activity order, named by the model that made them, although every one
  // of them ran on the same published workflow. The oldest generations recorded no checkpoint, and
  // their section admits that instead of naming a model it cannot know.
  const sections = page.locator(".checkpoint-group");
  await expect(sections).toHaveCount(3);
  await expect(sections.locator(".checkpoint-group-name")).toHaveText(["Realism by Stable Yogi V2.5", "Lox Utopic World V4.0", "No checkpoint recorded"]);
  await expect(sections.first().locator(".prompt-group-count")).toContainText("20 generations");
  await expect(sections.first().locator(".checkpoint-group-loaded")).toHaveText("8 of 20 loaded · keep scrolling for more");
  // A layout switch re-reads the same cards; it does not rebuild the gallery.
  expect(await page.evaluate(() => window.originalCard.isConnected)).toBe(true);
  // Collapse closes the thumbnails and keeps the header, including its selection control.
  const grid = sections.first().locator(".prompt-group-grid");
  await expect(grid).toBeVisible();
  await sections.first().getByRole("button", { name: "Collapse Realism by Stable Yogi V2.5" }).click();
  await expect(grid).toBeHidden();
  await expect(sections.first().getByRole("checkbox", { name: "Select all 20 generations on Realism by Stable Yogi V2.5" })).toBeVisible();
  await sections.first().getByRole("button", { name: "Expand Realism by Stable Yogi V2.5" }).click();
  await expect(grid).toBeVisible();
  // One click takes the whole checkpoint, including the twelve generations no page has loaded yet.
  const firstSelect = sections.first().getByRole("checkbox", { name: "Select all 20 generations on Realism by Stable Yogi V2.5" });
  await firstSelect.click();
  await expect(selectedCount(page)).toHaveText("20 selected");
  await expect(firstSelect).toHaveAttribute("aria-checked", "true");
  // A second checkpoint joins it instead of replacing it, and taking the first one out again leaves
  // exactly the second checkpoint's twenty.
  const secondSelect = sections.nth(1).getByRole("checkbox", { name: "Select all 20 generations on Lox Utopic World V4.0" });
  await secondSelect.click();
  await expect(selectedCount(page)).toHaveText("40 selected");
  await firstSelect.click();
  await expect(firstSelect).toHaveAttribute("aria-checked", "false");
  await expect(selectedCount(page)).toHaveText("20 selected");
  await firstSelect.click();
  await expect(selectedCount(page)).toHaveText("40 selected");
  await page.locator('#gallery-selection-toolbar [data-bulk-action="favorite"]').click();
  await expect.poll(() => data.operations.length).toBe(1);
  // Both checkpoints went, every generation they hold — the two pages that never loaded included —
  // and nothing of the third. The IDs fit the explicit cap, so no scope snapshot carries them.
  const portraitAndLandscape = new Set([...Array(60).keys()].filter((index) => index % 3 !== 2).map((index) => `g${index}`));
  expect(new Set(data.operations[0].generation_ids)).toEqual(portraitAndLandscape);
  expect(data.operations[0].scope).toBeUndefined();
  // The view is this browser's own choice, held under Home's key for this route.
  await expect.poll(() => storedViews(page)).toEqual({ root: { layout: "checkpoints", scale: 20 } });
  await page.reload();
  await expect(page.getByRole("button", { name: "By Checkpoint", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".checkpoint-group")).toHaveCount(3);
});

test("a checkpoint section header stays usable at narrow widths, where its name truncates", async ({ page }) => {
  // A checkpoint is named after a model file, so the name is the longest text any gallery header
  // holds. It truncates rather than pushing the count, the collapse control, or the selection
  // checkbox out of the header or off the screen.
  await fixture(page, { count: 12 });
  await page.getByRole("button", { name: "By Checkpoint", exact: true }).click();
  for (const width of [1280, 800, 480, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const header = page.locator(".checkpoint-group .prompt-group-header").first();
    const boxes = await header.locator("button, span").evaluateAll((nodes) => nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { label: node.getAttribute("aria-label") || node.className || node.textContent, left: rect.left, right: rect.right };
    }));
    expect(boxes.length).toBeGreaterThan(3);
    for (const box of boxes) {
      expect(box.left, `${width}: ${box.label}`).toBeGreaterThanOrEqual(0);
      expect(box.right, `${width}: ${box.label}`).toBeLessThanOrEqual(width);
    }
    await expect(header.locator('[data-checkpoint-select]')).toBeVisible();
    expect(await page.locator("#gallery").evaluate((node) => node.scrollWidth - node.clientWidth), `${width}: horizontal overflow`).toBe(0);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
});

test("a browser that chose the checkpoint layout by its retired name keeps that choice", async ({ page }) => {
  // The layout grouped by published source first, and a browser that chose it holds that name in
  // its own storage. It means the same slot, so it names the checkpoint layout on arrival instead
  // of falling back to the account default and showing the user a layout they never asked for.
  // The pre-per-collection record migrates into the v2 map as the Home view exactly once.
  await page.addInitScript(() => localStorage.setItem("cif.gallery-view.v1", JSON.stringify({ layout: "sources", scale: 20 })));
  await fixture(page, { count: 30, layout: "By Checkpoint" });
  await expect(page.getByRole("button", { name: "By Checkpoint", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".checkpoint-group")).toHaveCount(3);
  await expect.poll(() => storedViews(page)).toEqual({ root: { layout: "checkpoints", scale: 20 } });
  expect(await page.evaluate(() => localStorage.getItem("cif.gallery-view.v1"))).toBe(null);
});

test("full-screen browsing walks the order the chosen layout paints, with the arrows and the keys", async ({ page }) => {
  // Twelve cards on one page and three checkpoints, so the whole walk is loaded and nothing is
  // paged in behind it. The gallery draws By Checkpoint as three sections; the viewer has to step
  // through them the way they are drawn rather than falling back to the acceptance order under them.
  await fixture(page, { count: 12 });
  const painted = () => page.locator('#gallery [data-gallery-card="generation"]').evaluateAll((nodes) => nodes.map((node) => node.dataset.generationId));
  expect(await painted()).toEqual(["g0", "g1", "g2", "g3", "g4", "g5", "g6", "g7", "g8", "g9", "g10", "g11"]);

  await page.getByRole("button", { name: "By Checkpoint", exact: true }).click();
  // Three sections, newest model first, and the cards inside each of them newest first.
  await expect(page.locator(".checkpoint-group")).toHaveCount(3);
  const sectionOrder = await painted();
  expect(sectionOrder).toEqual(["g0", "g3", "g6", "g9", "g1", "g4", "g7", "g10", "g2", "g5", "g8", "g11"]);

  const viewer = page.locator("#photo-viewer");
  const frame = () => viewer.locator(".photo-viewer-frame");
  await page.locator('[data-action="open-photo"][data-generation-id="g0"]').evaluate((button) => button.click());
  await expect(viewer).toBeVisible();
  await expect(frame()).toHaveAttribute("data-photo-generation-id", "g0");
  // The on-screen arrow first: › is "older", and it has to land on the next card the gallery shows.
  const visited = [];
  for (const id of sectionOrder.slice(1)) {
    await viewer.locator('[data-action="navigate-photo"][data-direction="older"]').click();
    await expect(frame()).toHaveAttribute("data-photo-generation-id", id);
    visited.push(id);
  }
  expect(visited).toEqual(sectionOrder.slice(1));
  await viewer.locator('[data-action="close-photo"]').click();
  await expect(viewer).toBeHidden();

  // The keyboard walks the same sequence, and ‹ walks it back. A collapsed section does not step
  // out of the way: folding one must not leave the arrows nowhere to go.
  await page.locator("[data-checkpoint-toggle]").first().click();
  await page.locator('[data-action="open-photo"][data-generation-id="g0"]').evaluate((button) => button.click());
  await expect(frame()).toHaveAttribute("data-photo-generation-id", "g0");
  for (const id of sectionOrder.slice(1)) {
    await page.keyboard.press("ArrowRight");
    await expect(frame()).toHaveAttribute("data-photo-generation-id", id);
  }
  for (const id of [...sectionOrder].reverse().slice(1)) {
    await page.keyboard.press("ArrowLeft");
    await expect(frame()).toHaveAttribute("data-photo-generation-id", id);
  }
  await expect(frame()).toHaveAttribute("data-photo-generation-id", "g0");
});

test("By Sequence selection spans unloaded cards, supports exclusions, and persists layout and scale", async ({ page }) => {
  const data = await fixture(page);
  await page.evaluate(() => { window.originalCard = document.querySelector('[data-gallery-card="generation"]'); window.originalImage = window.originalCard.querySelector("img"); });
  await page.getByRole("button", { name: "By Sequence", exact: true }).click();
  await expect(page.locator(".prompt-group")).toHaveCount(0);
  await expect(page.locator(".classic-gallery-count")).toHaveText("525 generations · 1 folder");
  expect(await page.evaluate(() => window.originalCard.isConnected && window.originalImage.isConnected)).toBe(true);
  await all(page).focus(); await page.keyboard.press("Space");
  await expect(selectedCount(page)).toHaveText("526 selected");
  await page.locator('[data-generation-id="g0"] .card-select-button').click();
  await expect(all(page)).toHaveAttribute("aria-checked", "mixed");
  await page.getByRole("button", { name: "Add to Favorites", exact: true }).click();
  await expect.poll(() => data.operations.length).toBe(1);
  expect(data.operations[0].generation_ids).toHaveLength(524);
  expect(data.operations[0].generation_ids).not.toContain("g0");
  expect(data.operations[0].collection_ids).toEqual(["folder"]);
  expect(data.operations[0].scope).toEqual({ collection_id: null, favorites_only: false, unfavorited_only: false });
  await page.getByRole("button", { name: "By Prompt", exact: true }).click();
  await expect(selectedCount(page)).toHaveText("525 selected");
  await page.getByRole("button", { name: "By Sequence", exact: true }).click();
  await expect(selectedCount(page)).toHaveText("525 selected");
  await page.getByRole("slider", { name: "Gallery scale" }).fill("35");
  // The view belongs to this browser, held under Home's key: the choice lands in browser storage,
  // and the account keeps the copy it already held rather than being restyled by one browser.
  await expect.poll(() => storedViews(page)).toEqual({ root: { layout: "classic", scale: 35 } });
  await expect(data.saved()).toMatchObject({ settings: { gallery_layout: "grouped" }, gallery_scale: 20 });
  await page.reload();
  await expect(page.getByRole("button", { name: "By Sequence", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("slider", { name: "Gallery scale" })).toHaveValue("35");
  await expect(page.locator(".classic-gallery-header")).toBeVisible();
});

test("every route keeps the view this browser chose for it, and no view travels", async ({ page, browser }) => {
  const data = await fixture(page);
  // This browser has never chosen: Home opens on the account's copy (scale 20, By Prompt), and
  // that seed is stored at once as Home's own view, so the account can never restyle it later.
  await expect(page.getByRole("button", { name: "By Prompt", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("slider", { name: "Gallery scale" })).toHaveValue("20");
  await page.getByRole("button", { name: "By Sequence", exact: true }).click();
  await page.getByRole("slider", { name: "Gallery scale" }).fill("68");
  // Walking into a collection opens the view this browser holds for that collection. It has
  // never chosen one, so the collection opens on the default view — not on Home's.
  await page.evaluate(() => { window.location.hash = "#/c/folder"; });
  await expect(page.locator("#collection-bar")).toContainText("Landscapes");
  await expect(page.getByRole("button", { name: "By Prompt", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("slider", { name: "Gallery scale" })).toHaveValue("45");
  // A choice made inside the collection belongs to that collection alone, and survives a reload.
  await page.getByRole("slider", { name: "Gallery scale" }).fill("90");
  await page.reload();
  await expect(page.getByRole("slider", { name: "Gallery scale" })).toHaveValue("90");
  // Walking back out restores the view Home holds: its own choice, untouched.
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("button", { name: "By Sequence", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("slider", { name: "Gallery scale" })).toHaveValue("68");
  // The account keeps the copy it already held: neither choice traveled to it.
  await expect.poll(() => data.saved()).toMatchObject({ settings: { gallery_layout: "grouped" }, gallery_scale: 20 });
  await expect.poll(() => storedViews(page)).toEqual({
    root: { layout: "classic", scale: 68 },
    folder: { layout: "grouped", scale: 90 },
  });

  // A second browser on the same account has chosen nothing: Home opens on the account's copy,
  // and the collection opens on the default — the account seeds Home only, never a collection.
  const second = await (await browser.newContext()).newPage();
  await fixture(second);
  await expect(second.getByRole("button", { name: "By Prompt", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(second.getByRole("slider", { name: "Gallery scale" })).toHaveValue("20");
  await second.evaluate(() => { window.location.hash = "#/c/folder"; });
  await expect(second.locator("#collection-bar")).toContainText("Landscapes");
  await expect(second.getByRole("slider", { name: "Gallery scale" })).toHaveValue("45");
  await second.close();
});

test("new arrivals remain unselected; each filter selects only its matching unloaded items", async ({ page }) => {
  const data = await fixture(page);
  const filter = page.getByRole("button", { name: "Favorites", exact: true });
  await page.getByRole("button", { name: "By Sequence", exact: true }).click();
  await all(page).click();
  await expect(selectedCount(page)).toHaveText("526 selected");
  await data.arrive();
  await expect(page.locator('[data-gallery-card="generation"][data-generation-id="arrival"]')).toBeVisible();
  await expect(all(page)).toHaveAttribute("aria-checked", "mixed");
  await expect(selectedCount(page)).toHaveText("526 selected");
  await expect(page.locator('[data-generation-id="arrival"] .card-select-button')).toHaveAttribute("aria-checked", "false");
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#gallery-selection-toolbar")).toBeHidden();
  // Folder tiles belong to the unfiltered view only, so the count and the whole-view
  // selection are generations alone.
  await expect(page.locator('[data-gallery-card="collection"]')).toHaveCount(0);
  await expect(page.locator(".classic-gallery-count")).toHaveText("175 generations");
  await all(page).click();
  await expect(selectedCount(page)).toHaveText("175 selected");
  await page.keyboard.press("Escape");
  await expect(all(page)).toHaveAttribute("aria-checked", "false");
  await all(page).focus();
  await page.keyboard.press("Control+a");
  await expect(selectedCount(page)).toHaveText("175 selected");
  await page.keyboard.press("Escape");

  // The third state is the mirror image: every non-favorite, including the arrival,
  // and still no folders — so selecting all of it can never reach a favorite.
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "mixed");
  await expect(filter).toHaveAttribute("title", "Showing only unfavorited items");
  await expect(page.locator('[data-gallery-card="collection"]')).toHaveCount(0);
  await expect(page.locator(".classic-gallery-count")).toHaveText("351 generations");
  await expect(page.locator('[data-gallery-card="generation"].is-favorited')).toHaveCount(0);
  await all(page).click();
  await expect(selectedCount(page)).toHaveText("351 selected");
  await page.getByRole("button", { name: "Delete…", exact: true }).click();
  await expect(page.locator("#gallery-delete-dialog")).toBeVisible();
  await expect(page.locator("#gallery-delete-dialog")).toContainText("Delete 351 items?");
  await page.locator('#gallery-delete-dialog [data-bulk-action="close"]').first().click();
  await page.keyboard.press("Escape");

  // A fourth click returns to the unfiltered view, folder tile included.
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator('[data-gallery-card="collection"]')).toHaveCount(1);
  await expect(page.locator(".classic-gallery-count")).toHaveText("526 generations · 1 folder");
});

test("By Sequence resumes pagination through a previously skipped collapsed group", async ({ page }) => {
  const data = await fixture(page);
  await page.locator('[data-group-toggle="g0"]').click();
  await expect.poll(() => data.requests.includes(100)).toBe(true);
  await page.getByRole("button", { name: "By Sequence", exact: true }).click();
  await page.locator("#gallery-sentinel").scrollIntoViewIfNeeded();
  await expect.poll(() => data.requests.includes(24)).toBe(true);
  await expect(page.locator('[data-gallery-card="generation"][data-generation-id="g24"]')).toHaveCount(1);
  await all(page).click();
  await expect(selectedCount(page)).toHaveText("526 selected");
});

test("failed inventory preserves selection and can be retried", async ({ page }) => {
  const data = await fixture(page, { count: 12 });
  await page.getByRole("button", { name: "By Sequence", exact: true }).click();
  await all(page).click();
  await page.locator('[data-generation-id="g0"] .card-select-button').click();
  await expect(selectedCount(page)).toHaveText("12 selected");
  data.failInventory = true;
  await all(page).click();
  await expect(page.locator(".classic-gallery-count")).toHaveText("Count unavailable");
  await expect(selectedCount(page)).toHaveText("12 selected");
  data.failInventory = false;
  await all(page).click();
  await expect(selectedCount(page)).toHaveText("13 selected");
});

test("toolbar and selection actions fit desktop and narrow screens", async ({ page }, testInfo) => {
  await fixture(page, { count: 12, activity: true });
  await page.getByRole("button", { name: "By Sequence", exact: true }).click();
  for (const width of [1440, 1280, 1024, 900, 800, 600, 480, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const selecting of [false, true]) {
      if (selecting) await all(page).click();
      const bounds = await page.locator('.topbar button:visible, .topbar input:visible, .topbar summary:visible, .classic-gallery-header button').evaluateAll((nodes) => nodes.map((node) => {
        const rect = node.getBoundingClientRect(); return { label: node.getAttribute("aria-label") || node.textContent, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      }));
      const galleryTop = (await page.locator("#gallery-viewport").boundingBox()).y;
      for (const rect of bounds) {
        expect(rect.left, `${width}: ${rect.label}`).toBeGreaterThanOrEqual(0);
        expect(rect.right, `${width}: ${rect.label}`).toBeLessThanOrEqual(width);
        if (rect.label !== "Select all items in this view" || rect.top < galleryTop) expect(rect.bottom, `${width}: ${rect.label}`).toBeLessThanOrEqual(galleryTop);
      }
      for (let i = 0; i < bounds.length; i++) for (let j = i + 1; j < bounds.length; j++) {
        const a = bounds[i], b = bounds[j];
        const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        expect(overlap, `${width}: ${a.label} overlaps ${b.label}`).toBe(false);
      }
      if (width === 390 && selecting) await page.screenshot({ path: testInfo.outputPath("classic-gallery-mobile.png") });
      if (selecting) await page.getByRole("button", { name: "Clear selection", exact: true }).click();
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: testInfo.outputPath("classic-gallery-desktop.png") });
});

test("a folder with previews off shows image cards without thumbnails, viewable only full screen", async ({ page }) => {
  await fixture(page, { count: 6, folderPreviews: false });
  await page.getByRole("button", { name: /Open collection Landscapes/ }).click();
  await expect(page).toHaveURL(/#\/c\/folder$/);
  const card = page.locator('#gallery [data-gallery-card="generation"][data-generation-id="g0"]');
  await expect(card.locator(".card-thumbnail-hidden")).toBeVisible();
  await expect(page.locator("#gallery .gallery-card img[data-thumbnail-src]")).toHaveCount(0);
  await expect(page.locator("#gallery .gallery-card.thumbnail-hidden")).toHaveCount(6);
  await card.getByRole("button", { name: /View .* image/ }).click();
  const viewer = page.locator("#photo-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('img[src*="/api/artifacts/a0/"]').first()).toBeVisible();
  await page.keyboard.press("Escape");
  // Home has no folder preference, so its cards keep their thumbnails.
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.locator('#gallery [data-generation-id="g0"] img')).toHaveAttribute("data-thumbnail-state", "ready");
});

test("the review mark bookmarks a folder and the review filter gathers every marked folder", async ({ page }) => {
  await fixture(page, {
    count: 12,
    folderPreviews: false,
    folders: [
      { id: "folder-a", parent_id: null, name: "Landscapes", generation_count: 3, previews: [], is_favorite: false, previews_enabled: false },
      { id: "folder-b", parent_id: null, name: "Portraits", generation_count: 5, previews: [], is_favorite: false, previews_enabled: false },
    ],
  });
  // The gallery reveals a card's controls only under a pointer that has been still for a
  // moment, so arriving at a folder tile's actions means settling the pointer and waiting
  // for the row to really appear.
  const revealTile = async (tile) => {
    await tile.scrollIntoViewIfNeeded();
    await tile.hover();
    const box = await tile.boundingBox();
    await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2);
    await expect(tile).toHaveClass(/card-controls-visible/);
  };
  const filter = page.getByRole("button", { name: "For review", exact: true });
  await expect(filter).toHaveAttribute("aria-pressed", "false");
  await expect(filter).toHaveAttribute("title", "Show only collections marked for review");

  // Mark one folder from its tile's action row: the tile wears the badge, and the filter
  // button starts reporting the pending count.
  const tileA = page.locator('.collection-tile[data-collection-id="folder-a"]');
  await revealTile(tileA);
  await tileA.locator('[data-action="toggle-collection-review"]').click();
  await expect(tileA).toHaveClass(/is-for-review/);
  await expect(tileA.locator(".collection-review-badge")).toBeVisible();
  await expect(tileA.locator('[data-action="toggle-collection-review"]')).toHaveAttribute("aria-pressed", "true");
  await expect(filter).toHaveAttribute("title", "Show only collections marked for review (1 folder waiting)");
  await expect(filter.locator(".review-filter-label")).toHaveText("For review");

  // The review list is the marked folders only: image cards step aside, and the trail
  // says where the viewer is rather than naming the folder they were in.
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-gallery-card="collection"]')).toHaveCount(1);
  await expect(page.locator('.collection-tile[data-collection-id="folder-b"]')).toHaveCount(0);
  await expect(page.locator('[data-gallery-card="generation"]')).toHaveCount(0);
  await expect(page.locator(".collection-crumbs")).toContainText("For review");

  // Opening the marked folder is arriving at the review: the list steps aside and the
  // folder's own view takes over.
  await tileA.locator('[data-action="open-collection"]').click();
  await expect(page).toHaveURL(/#\/c\/folder-a$/);
  await expect(filter).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".collection-crumbs")).toContainText("Landscapes");

  // Back home, the remaining folder joins the list in bulk: select its card and use the
  // toolbar's review tool.
  await page.getByRole("link", { name: "Home" }).click();
  const tileB = page.locator('.collection-tile[data-collection-id="folder-b"]');
  await revealTile(tileB);
  await tileB.locator(".card-select-button").click();
  await expect(selectedCount(page)).toHaveText("1 selected");
  await page.locator('#gallery-selection-toolbar [data-bulk-action="review"]').click();
  await expect(tileB).toHaveClass(/is-for-review/);
  await expect(filter).toHaveAttribute("title", "Show only collections marked for review (2 folders waiting)");

  // Selecting both folders and using the same tool walks back off the list, and the empty
  // review list explains itself rather than offering the folder's "move cards in".
  await revealTile(tileA);
  await tileA.locator(".card-select-button").click();
  await expect(selectedCount(page)).toHaveText("2 selected");
  await expect(page.locator('#gallery-selection-toolbar [data-bulk-action="review"]')).toHaveAttribute("title", "Unmark 2 selected folders from review");
  await page.locator('#gallery-selection-toolbar [data-bulk-action="review"]').click();
  await expect(tileA).not.toHaveClass(/is-for-review/);
  await expect(tileB).not.toHaveClass(/is-for-review/);
  await filter.click();
  await expect(page.locator(".empty-gallery")).toContainText("No collections marked for review");
  await expect(filter.locator(".review-filter-label")).toHaveText("For review");
});
