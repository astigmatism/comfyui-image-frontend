import { expect, test } from "@playwright/test";

let originalSettings = null;

test.afterEach(async ({ page }) => {
  const session = await (await page.request.get("/api/auth/session")).json();
  const headers = { "X-CSRF-Token": session.csrf_token };
  if (originalSettings) {
    const current = await (await page.request.get("/api/admin/demo-reels")).json();
    const data = Object.fromEntries(["paused", "rating_user_id", "thumbnail_checkpoint_id", "qualifying_checkpoint_ids", "slots", "recipes", "strengths"].map((key) => [key, originalSettings[key]]));
    await page.request.put("/api/admin/demo-reels", { headers, data: { ...data, revision: current.revision } });
  }
  originalSettings = null;
});

async function signIn(page) {
  const anonymous = await (await page.request.get("/api/auth/session")).json();
  for (const password of ["E2EAdminPermanent123!", "E2EAdminTemporary123!"]) {
    const response = await page.request.post("/api/auth/login", { headers: { "X-CSRF-Token": anonymous.csrf_token }, data: { username: "admin", password } });
    if (!response.ok()) continue;
    const session = await response.json();
    if (session.user.must_change_password) await page.request.post("/api/auth/password", { headers: { "X-CSRF-Token": session.csrf_token }, data: { new_password: "E2EAdminPermanent123!" } });
    await page.goto("/");
    await expect(page.locator("#workflow-source")).toBeEnabled();
    return (await page.request.get("/api/auth/session")).json();
  }
  throw new Error("Could not sign in to the local fake application");
}

// A LoRA whose Demo Reel has produced a picture opens that reel from the caption
// icon; a LoRA without a picture yet has no caption, so the same action is its
// menu's Demo Reel entry.
async function openDemoReel(picker, card) {
  const caption = card.getByRole("button", { name: /^Open Demo Reel/ });
  if (await caption.count()) return caption.click();
  const menu = card.getByRole("button", { name: /^Actions for / });
  if (await menu.getAttribute("aria-expanded") !== "true") await menu.click();
  await picker.getByRole("button", { name: "Demo Reel", exact: true }).click();
}


// A reel is switched on for one LoRA at a time, and the collection it owns is its only address;
// the index is the one place a browser learns both, so the tests read their target from there.
async function enableFirstReel(page) {
  const session = await (await page.request.get("/api/auth/session")).json();
  let item = null;
  for (const source of await (await page.request.get("/api/workflows")).json()) {
    const detail = await (await page.request.get(`/api/workflows/${source.source_key}`)).json();
    const control = detail.interface.inputs.find((entry) => entry.type === "lora_stack");
    if (control?.items?.length) { item = control.items[0]; break; }
  }
  expect(item).toBeTruthy();
  const identity = item.lora_identity;
  const response = await page.request.put(`/api/admin/lora-library/krea2/demo-reel/${identity}`, {
    headers: { "X-CSRF-Token": session.csrf_token },
    data: { enabled: true },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const reel = (await (await page.request.get("/api/demo-reels")).json()).find((entry) => entry.lora_identity === identity);
  expect(reel).toBeTruthy();
  // The idle worker makes a reel of every LoRA in a family whose recipe is on, so a test that
  // switches one off names the one it switched on rather than assuming it is the only reel.
  return { ...reel, loraItemId: item.id, loraLabel: item.label };
}

// The LoRA manager only exists for a workflow that carries a LoRA stack, and which one that is is
// the fake application's business rather than the test's.
async function pickLoraWorkflow(page) {
  let key = null;
  for (const source of await (await page.request.get("/api/workflows")).json()) {
    const detail = await (await page.request.get(`/api/workflows/${source.source_key}`)).json();
    if (detail.interface.inputs.some((control) => control.type === "lora_stack")) { key = source.source_key; break; }
  }
  expect(key).toBeTruthy();
  await page.locator("#workflow-source").click();
  const sources = page.locator("#source-picker-dialog");
  await sources.locator(`[data-source-workflow-choice][data-source-workflow-key="${key}"]`).click();
  await sources.getByRole("button", { name: "Apply", exact: true }).click();
  return key;
}

test("Demo Reel slots save independently, and caption browsing preserves the LoRA selection draft", async ({ page }, testInfo) => {
  // This journey configures the reel, supplies images, browses it, sizes it, and reloads to
  // prove the size is this browser's own.
  test.setTimeout(90_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signIn(page);
  originalSettings = await (await page.request.get("/api/admin/demo-reels")).json();
  const sources = await (await page.request.get("/api/workflows")).json();
  let detail;
  for (const source of sources) {
    const candidate = await (await page.request.get(`/api/workflows/${source.source_key}`)).json();
    if (candidate.interface.inputs.some((control) => control.type === "lora_stack")) { detail = candidate; break; }
  }
  expect(detail).toBeTruthy();
  await page.locator("#workflow-source").click();
  const sourcePicker = page.locator("#source-picker-dialog");
  await sourcePicker.locator(`[data-source-workflow-choice][data-source-workflow-key="${detail.source_key}"]`).click();
  await sourcePicker.getByRole("button", { name: "Apply", exact: true }).click();
  await page.locator('[data-lora-open][data-lora-control-id="loras"]').click();
  const picker = page.locator("#lora-manager-dialog");
  await expect(picker.getByRole("button", { name: "Toggle Alpha", exact: true })).toBeVisible();
  await picker.getByRole("button", { name: "Toggle Alpha", exact: true }).click();
  await picker.getByRole("button", { name: "Demo Reel settings" }).click();
  const editor = page.locator("#demo-reel-settings-dialog");
  await expect(editor).toBeVisible();
  // Model families is collapsed by default, so open it before touching a family.
  await editor.getByText("Model families", { exact: false }).click();
  await expect(editor.locator(".demo-reel-family").first()).toBeVisible();
  await editor.locator('[data-demo-recipe-enabled="krea2"]').check();
  await expect(editor.locator('[data-demo-source="krea2"]')).toBeVisible();
  await editor.locator('[data-demo-source="krea2"]').selectOption(detail.source_key);
  await editor.locator("[data-demo-paused]").check();
  await editor.getByRole("button", { name: "Add prompt slot" }).click();
  // Slot headers are the LoRA dialog's group headers, by class and by metrics.
  const slotActions = editor.locator(".demo-reel-slot-actions").first();
  await expect(slotActions).toHaveClass(/lm-group-actions/);
  expect(await slotActions.locator(".icon-button").first().evaluate((node) => [getComputedStyle(node).width, getComputedStyle(node).height])).toEqual(["30px", "30px"]);
  let last = editor.locator("[data-demo-slot]").last();
  await last.locator('[data-demo-slot-field="title"]').fill("Portrait study");
  await last.locator('[data-demo-slot-field="prompt"]').fill("a studio portrait of {subject}");
  await editor.getByRole("button", { name: "Add prompt slot" }).click();
  last = editor.locator("[data-demo-slot]").last();
  await last.locator('[data-demo-slot-field="title"]').fill("Outdoor study");
  await last.locator('[data-demo-slot-field="prompt"]').fill("{subject} beside a lake");
  const secondId = await last.getAttribute("data-demo-slot");
  await last.locator("[data-demo-slot-handle]").focus();
  await page.keyboard.press("ArrowUp");
  await expect(editor.locator("[data-demo-slot]").first()).toHaveAttribute("data-demo-slot", secondId);
  await expect(editor.locator("[data-demo-slot]").first().locator('[data-demo-slot-field="prompt"]')).toHaveValue("{subject} beside a lake");
  await expect(editor.locator("[data-demo-slot]").first().locator(".demo-reel-slot-hint")).toContainText("trigger phrase");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(editor.getByRole("button", { name: "Save", exact: true })).toBeInViewport();
  await editor.screenshot({ path: testInfo.outputPath("demo-reel-settings-mobile.png"), animations: "disabled" });
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/admin/demo-reels") && response.request().method() === "PUT");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(editor).not.toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
    const card = picker.locator('[data-lora-id="a"]');
  // Browsing a reel, sizing a LoRA card and closing a dialog are all meant to leave the shared
  // settings alone, so they are compared with what was saved a moment ago.
  const savedSlots = (await (await page.request.get("/api/admin/demo-reels")).json()).slots;
  // A Demo Reel is switched on for one LoRA at a time, and the collection it owns is its only
  // address; the index is where a browser learns both.
  const reel = await enableFirstReel(page);
  // A reel is a page rather than a dialog, so opening one closes the LoRA manager - and the LoRA
  // the viewer had just ticked without applying has to survive the trip and come back.
  await openDemoReel(picker, card);
  await expect(picker).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`#/c/${reel.collection_id}$`));
  // The reel is the main gallery with the appliance's narration above it: a breadcrumb that says
  // whose images these are, the status the idle worker reports, and the gallery's own empty state.
  const bar = page.locator("#collection-bar");
  await expect(bar.getByRole("link", { name: "Demo Reels" })).toHaveAttribute("href", "#/reels");
  await expect(bar.locator('[aria-current="location"]')).toHaveText("Alpha");
  // Nobody can put a card into someone else's collection, so the bar offers no way to try.
  await expect(bar.getByRole("button", { name: "New collection" })).toHaveCount(0);
  const controls = page.locator("#demo-reel-status");
  const position = controls.locator('.demo-reel-segmented button[aria-checked="true"]');
  // The settings dialog above left the appliance paused, and that is one position for every reel -
  // which is what the bar says, and what its other positions offer to put right.
  await expect(position).toHaveText("Off");
  await expect(page.getByRole("heading", { name: "No Demo Reel images yet." })).toBeVisible();
  // The account that owns the appliance gets its control and the way to its settings; the revision
  // the click quotes is the one this view read a moment ago.
  await expect(controls.getByRole("button", { name: "Demo Reel settings" })).toBeVisible();
  await controls.locator('.demo-reel-segmented button[data-reel-position="automatic"]').click();
  await expect(position).toHaveText("Automatic");
  await controls.locator('.demo-reel-segmented button[data-reel-position="off"]').click();
  await expect(position).toHaveText("Off");
  await controls.locator('.demo-reel-segmented button[data-reel-position="automatic"]').click();
  await expect(position).toHaveText("Automatic");
  // Home is the personal view the viewer walked in from, which for a reel is not a folder of the
  // appliance's, and looking at a reel never makes it one of the viewer's own.
  await bar.getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator(`#gallery [data-collection-id="${reel.collection_id}"]`)).toHaveCount(0);
  // Walking back into the LoRA manager finds the selection exactly as it was left: unsaved.
  await page.locator('[data-lora-open][data-lora-control-id="loras"]').click();
  await expect(picker.getByRole("button", { name: "Toggle Alpha", exact: true })).toHaveAttribute("aria-pressed", "true");
  // The dialog is a browsing surface: it fills the screen it was given, and its own size control
  // still multiplies the cards from there - the reel's separate slider went with the reel dialog.
  const box = await page.locator("#lora-manager-dialog").boundingBox();
  const viewport = page.viewportSize();
  expect(box.width / viewport.width).toBeCloseTo(0.9, 2);
  expect(box.height / viewport.height).toBeCloseTo(0.9, 2);
  // and its own size control still multiplies the cards from there, the one dial every LoRA card
  // in the appliance shares.
  const scale = picker.getByRole("slider", { name: "LoRA thumbnail size" });
  const cardSize = () => picker.locator(".lm-dialog-frame").evaluate((node) => node.style.getPropertyValue("--lm-card-size"));
  await expect(scale).toHaveValue("100");
  expect(await cardSize()).toBe("260px");
  await scale.fill("150");
  await expect(picker.locator("[data-lora-thumbnail-scale-value]")).toHaveText("150%");
  expect(await cardSize()).toBe("390px");
  await scale.fill("100");
  await page.screenshot({ path: testInfo.outputPath("demo-reel-lora-manager-desktop.png"), animations: "disabled" });
  await picker.getByRole("button", { name: "Cancel", exact: true }).click();
  expect((await (await page.request.get("/api/admin/demo-reels")).json()).slots).toEqual(savedSlots);
  expect(errors).toEqual([]);
});

// The reel views answer two questions - which collections are reels, and what the appliance is
// making in one of them - and serve its images through the gallery's own paged read. Faking the
// appliance here is what makes a reel that has produced a blocked, an overdue and a finished
// image at once a page load rather than an idle period of five minutes per image.
const svgImage = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><path fill="#225674" d="M0 0h512v512H0z"/><circle cx="256" cy="256" r="120" fill="#4a95a0"/></svg>';
const reelIdentity = "lr1_reel";
const reelCollection = "reel-collection";

async function reelApi(page, options = {}) {
  const generation = (id, checkpoint, extra = {}) => ({
    id,
    collection_id: reelCollection,
    status: "succeeded",
    is_favorite: false,
    recall_available: true,
    workflow_display_name: "Moody",
    checkpoint_label: checkpoint,
    checkpoint_id: checkpoint.toLowerCase(),
    prompt: "a studio portrait of Alpha",
    prompt_fingerprint: `slot-${id}`,
    accepted_at: new Date(Date.UTC(2026, 8, 24, 12, 0, id.endsWith("1") ? 1 : 0)).toISOString(),
    expected_width: 1024,
    expected_height: 768,
    image_count: 1,
    artifact_count: 1,
    final_artifact_count: 1,
    display_artifact: { id: `${id}-artifact`, kind: "image", thumbnail_url: `/api/artifacts/${id}-artifact/thumbnail`, content_url: `/api/artifacts/${id}-artifact/content` },
    ...extra,
  });
  const fixture = {
    role: "admin",
    reels: [{
      library_key: "krea2", library_label: "Krea 2", lora_identity: reelIdentity, label: "Alpha", subject: "alpha",
      collection_id: reelCollection, image_count: 2, image_url: null, can_manage: true,
    }],
    status: {
      slots: [{ id: "s1", title: "Portrait", prompt: "{subject} portrait", resolutions: [] }, { id: "s2", title: "", prompt: "{subject} beside a lake", resolutions: [] }],
      // Both pictures the fixture serves are finished entries, and the blocked one is a second
      // checkpoint of the second slot: an entry that stopped carries no image of its own, which
      // is what keeps the narration consistent with the images the fixture serves.
      entries: [
        { slot_id: "s1", checkpoint_id: "flux", checkpoint_label: "Flux Dev", state: "ready", error: null, generation_id: "reel-0" },
        { slot_id: "s2", checkpoint_id: "realvis", checkpoint_label: "Realvis", state: "ready", error: null, generation_id: "reel-1" },
        { slot_id: "s2", checkpoint_id: "flux", checkpoint_label: "Flux Dev", state: "blocked", error: "The workflow has no checkpoint input", generation_id: null },
      ],
      library_key: "krea2", lora_identity: reelIdentity, label: "Alpha", subject: "alpha",
      collection_id: reelCollection,
      status: "generating", completed: 2, expected: 3, paused: false, on_demand: false, revision: 3, demo_reel_enabled: true,
      can_manage: true, rating_username: "admin", message: null,
    },
    images: [generation("reel-0", "Flux Dev"), generation("reel-1", "Realvis")],
    personal: [generation("own-0", "Flux Dev", { collection_id: null })],
    hits: { status: 0, actions: [], previews: [], transfers: [], favorites: [] },
    ...options,
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const query = new URL(request.url()).searchParams;
    if (path.endsWith("/thumbnail") || path.endsWith("/content")) return route.fulfill({ contentType: "image/svg+xml", body: svgImage });
    const statusPath = `/api/demo-reels/krea2/${reelIdentity}`;
    let result = {};
    if (path === "/api/auth/session") result = { authenticated: true, csrf_token: "fixture", user: { id: "viewer", username: "viewer", role: fixture.role, must_change_password: false } };
    else if (path === "/api/demo-reels") result = fixture.reels;
    else if (path === `${statusPath}/status`) { fixture.hits.status += 1; result = fixture.status; }
    else if (path === `${statusPath}/actions`) { fixture.hits.actions.push(request.postDataJSON()); result = { generation_ids: [] }; }
    else if (path === `${statusPath}/prompt-rerun/preview`) { fixture.hits.previews.push(request.postDataJSON()); result = { generation_count: 1, prompt_count: 1, unique_prompt_count: 1, duplicate_count: 0, skipped_count: 0 }; }
    else if (path === "/api/gallery/prompt-rerun/preview") { fixture.hits.previews.push(request.postDataJSON()); result = { generation_count: 1, prompt_count: 1, unique_prompt_count: 1, duplicate_count: 0, skipped_count: 0 }; }
    else if (path === "/api/gallery/favorite") { fixture.hits.favorites.push(request.postDataJSON()); result = {}; }
    else if (path === "/api/gallery/transfer") { fixture.hits.transfers.push(request.postDataJSON()); result = { operation: "copy", generation_ids: ["reel-0"], collection_ids: ["own"] }; }
    else if (path === "/api/collections") result = [{ id: "own", name: "My folder", parent_id: null, generation_count: 1, previews: [] }];
    else if (path === "/api/generations") {
      const collection = query.get("collection_id");
      result = { items: collection === reelCollection ? fixture.images : fixture.personal, next_cursor: null };
    } else if (path === `${statusPath}/recall` || /^\/api\/generations\/[^/]+\/recall$/.test(path)) result = { parameters: {}, source_key: "moody", revision: {} };
    else if (/^\/api\/generations\/[^/]+$/.test(path)) {
      const id = path.split("/").at(-1);
      result = [...fixture.images, ...fixture.personal].find((item) => item.id === id) || fixture.images[0];
    } else if (path === "/api/preferences") result = { settings_initialized: true, settings: {}, revision: 1, gallery_scale: 40, checkpoint_tiers: {} };
    else if (path === "/api/auto-generation") result = { enabled: false, status: "disabled", revision: 1 };
    else if (path === "/api/generation-activity") result = { remaining_count: 0, collections: [], run: null };
    else if (path === "/api/gallery/prompt-rerun") result = [];
    // Browsing a reel is browsing the gallery, and the gallery asks the appliance two more
    // questions of its own: which prompt run each image belongs to, and how many images each
    // checkpoint has. A fake that leaves those unanswered still draws a wall of cards, which is
    // precisely why they are answered here — an anonymous section and a missing count are the
    // difference between the reel reading slot by slot and merely looking like it does.
    else if (path === "/api/gallery/prompt-groups/lookup") {
      const wanted = new Set(request.postDataJSON()?.generation_ids || []);
      // A reel's prompt runs are its slots, so its gallery's sections are headed by the slot's
      // own title; the finished entries say which slot each served picture belongs to. Personal
      // generations are in no slot, so they answer with no title at all.
      const titles = new Map(fixture.status.slots.map((slot, index) => [slot.id, String(slot.title || "").trim() || `Prompt ${index + 1}`]));
      const slotTitles = new Map();
      for (const entry of fixture.status.entries) if (entry.generation_id) slotTitles.set(entry.generation_id, titles.get(entry.slot_id) || "Prompt");
      result = [...fixture.images, ...fixture.personal]
        .filter((item) => wanted.has(item.id))
        .map((item) => ({
          generation_id: item.id,
          group: {
            id: `group-${item.prompt_fingerprint}`,
            generation_count: 1,
            previous_generation_id: null,
            after_cursor: "",
            slot_title: slotTitles.get(item.id) ?? null,
          },
        }));
    } else if (path === "/api/gallery/checkpoints" || path === "/api/gallery/items") {
      // Both reads take the collection being viewed, so the reel answers for the reel and Home
      // keeps answering for Home.
      const scoped = query.get("collection_id") === reelCollection ? fixture.images : fixture.personal;
      if (path === "/api/gallery/checkpoints") {
        const counts = new Map();
        for (const item of scoped) counts.set(item.checkpoint_id, (counts.get(item.checkpoint_id) || 0) + 1);
        result = [...counts].map(([checkpoint_key, generation_count]) => ({ checkpoint_key, generation_count }));
      } else {
        const key = query.get("checkpoint_key");
        result = {
          generations: key ? scoped.filter((item) => item.checkpoint_id === key) : scoped,
          collection_ids: [],
        };
      }
    }
    else if (["/api/services", "/api/runs", "/api/prompt-generations", "/api/generation-preparations", "/api/comfyui-instances/defaults"].includes(path)) result = [];
    // Prompt Re-run asks whether a source could take the prompts at all, so the reel needs one.
    else if (path === "/api/workflows" || path.startsWith("/api/workflows/")) result = [{
      source_key: "moody", display_name: "Moody", output_kind: "image", available: true,
      revision: { publication_id: "p", workflow_sha256: "w", api_sha256: "a", manifest_sha256: "m" },
      interface: { inputs: [] },
    }];
    else if (path === "/api/comfyui-instances") result = { instances: [], default_instance_id: null };
    else if (path === "/api/workflow") result = { source_key: null, revision: {}, interface: { inputs: [] } };
    else if (path === "/api/events") return route.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" });
    return route.fulfill({ json: result });
  });
  return fixture;
}

const cardOf = (page, id) => page.locator(`#gallery [data-gallery-card="generation"][data-generation-id="${id}"]`);

// The gallery reveals a card's controls only under a pointer that has been still for a moment,
// and scrolling throws that intent away - so arriving at a control means scrolling there,
// settling, nudging the pointer to re-arm the dwell, and waiting for the row to really appear.
async function revealCard(page, card) {
  await card.scrollIntoViewIfNeeded();
  await card.hover();
  const box = await card.boundingBox();
  await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2);
  await expect(card.locator(".card-actions")).toHaveCSS("opacity", "1");
}

test("a Demo Reel is browsed in the main gallery, and a shared image offers only what a viewer may do with it", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const fixture = await reelApi(page);
  // A toast disappears on its own, so anything that failed while nobody was looking would be gone
  // before an assertion could read the screen. This keeps whatever appears, across the reloads the
  // journey performs, and the test says so at the end.
  await page.addInitScript(() => {
    const key = "cif-e2e-error-toasts";
    const seen = JSON.parse(sessionStorage.getItem(key) || "[]");
    const start = () => new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of addedNodes) {
          if (node.nodeType === 1 && node.classList?.contains("toast") && node.classList.contains("error")) {
            seen.push(node.textContent);
            sessionStorage.setItem(key, JSON.stringify(seen));
          }
        }
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
    if (document.documentElement) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
  });
  await page.goto("/");
  await expect(page.locator("#gallery")).toBeVisible();
  // The way in sits beside the account menu, and only exists once there is a reel to open.
  const entry = page.getByRole("button", { name: "Demo Reels", exact: true });
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(page).toHaveURL(/#\/reels$/);
  const bar = page.locator("#collection-bar");
  await expect(bar.locator('[aria-current="location"]')).toHaveText("Demo Reels");
  const tile = page.locator(`.demo-reel-tile-open[data-collection-id="${reelCollection}"]`);
  await expect(tile).toBeVisible();
  await expect(tile.locator(".demo-reel-tile-name")).toHaveText("Alpha");
  await expect(tile.locator(".demo-reel-tile-subject")).toHaveText("alpha");
  await expect(tile.locator(".demo-reel-tile-count")).toHaveText("2 images");
  // A LoRA whose reel has no picture yet keeps a letter rather than a broken thumbnail.
  await expect(tile.locator(".demo-reel-tile-letter")).toHaveText("A");
  // The index is a wall of tiles rather than a paged feed, so the feed's own sentinel is out of it.
  await expect(page.locator("#gallery-sentinel")).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("demo-reel-index-desktop.png"), animations: "disabled" });
  await tile.click();
  await expect(page).toHaveURL(new RegExp(`#/c/${reelCollection}$`));
  // The images are the gallery's own cards, read through the gallery's own paged endpoint.
  const first = cardOf(page, "reel-0");
  await expect(first.locator(".card-media img")).toHaveAttribute("data-thumbnail-state", "ready");
  // A reel's card captions itself: the checkpoint name and its rank sit in a strip under the
  // picture, readable without a hover, and the hover reveal is gone so the name is never shown
  // twice on one card.
  await expect(first.locator(".card-caption-strip")).toBeVisible();
  await expect(first.locator(".card-caption-strip .checkpoint-name")).toHaveText("Flux Dev");
  await expect(first.locator(".card-caption-strip .checkpoint-rank")).toHaveClass(/checkpoint-tier-/);
  await expect(first.locator(".card-checkpoint")).toHaveCount(0);
  // The reel's wall is read in the reel's own fixed order - prompt slot first, then the reel's
  // checkpoint order - and headed by the slots it is made of: one section per prompt slot, titled
  // the way the settings title the slot (and "Prompt 2" for the one they left unnamed), with the
  // slot's checkpoints in the reel's checkpoint order beneath it. The appliance pages the images
  // in that order and the gallery keeps it.
  const sections = page.locator("#gallery .prompt-group");
  await expect(sections).toHaveCount(2);
  await expect(sections.locator(".demo-reel-index-group-name")).toHaveText(["Portrait", "Prompt 2"]);
  // A reel holds images, not generations: the word is the one a person would use for what the
  // section is counting. The second slot's count includes the picture it still owes, because the
  // slot is two images and one of them is standing there empty — the count says what the slot is,
  // and the empty frame says which one has not arrived.
  await expect(sections.locator(".prompt-group-count")).toHaveText(["1 image", "2 images"]);
  const cardOrder = await page
    .locator('#gallery [data-gallery-card="generation"]')
    .evaluateAll((nodes) => nodes.map((node) => node.dataset.generationId));
  expect(cardOrder).toEqual(["reel-0", "reel-1"]);
  // The reel decides the order, not the browser, so the layout control steps aside while the
  // reel is on screen - and the classic header still counts and selects the whole view.
  await expect(page.locator("#gallery-layout-control")).toBeHidden();
  await expect(page.locator(".classic-gallery-header")).toBeVisible();
  await expect(page.locator(".classic-gallery-count")).toHaveText("2 generations");
  // ...with the reel's action row, and the administrator's two extra buttons on it.
  await revealCard(page, first);
  await expect(first.locator(".card-actions.demo-reel-card-actions > *")).toHaveCount(8);
  await expect(first.getByRole("button", { name: "Regenerate this image" })).toBeVisible();
  // Above them, the collection's name and a bare count. What it still owes is not narrated here:
  // the wall below draws the gap itself, in the position the image will take.
  const strip = page.locator("#demo-reel-status");
  await expect(strip.locator(".demo-reel-bar-name")).toHaveText("Alpha");
  await expect(strip.locator(".demo-reel-bar-count")).toHaveText("2 of 3");
  await expect(strip.locator(".demo-reel-status-entries")).toHaveCount(0);
  // A slot with no title of its own is still the second prompt, and the checkpoint that stopped
  // carries the reason on the frame standing in its place.
  const gap = page.locator('#gallery [data-gallery-card="reel-placeholder"]');
  await expect(gap).toHaveCount(1);
  await expect(gap).toHaveAttribute("aria-label", "Flux Dev: The appliance could not make this image yet.");
  await expect(gap.locator(".checkpoint-name")).toHaveText("Flux Dev");
  // The picture of the whole view, taken from the top of it: the narration above the grid and the
  // runs it is narrating about, the way they meet the account that opens the reel.
  await page.locator("#gallery-viewport").evaluate((node) => { node.scrollTop = 0; });
  await page.screenshot({ path: testInfo.outputPath("demo-reel-gallery-desktop.png"), animations: "disabled" });
  // Nothing pushes into ComfyUI or moves what every account is reading; favouriting,
  // downloading and copying into one's own folders stay. Deleting stays the appliance owner's
  // act, and this view is the owner's: the tool is offered, and it acts on the reel itself.
  await revealCard(page, first);
  await first.locator(".card-select-button").click();
  const toolbar = page.locator("#gallery-selection-toolbar");
  await expect(toolbar).toBeVisible();
  await expect(toolbar.locator('[data-bulk-action="push-comfyui"]')).toBeHidden();
  await expect(toolbar.locator('[data-bulk-action="delete"]')).toBeVisible();
  await expect(toolbar.locator('[data-bulk-action="favorite"]')).toBeVisible();
  await expect(toolbar.locator('[data-bulk-action="download"]')).toBeVisible();
  await expect(toolbar.locator('[data-bulk-action="transfer"]')).toHaveAttribute("aria-label", "Copy…");
  await toolbar.locator('[data-bulk-action="transfer"]').click();
  const transfer = page.locator("#gallery-transfer-dialog");
  await expect(transfer.getByRole("button", { name: "Copy here" })).toBeVisible();
  await expect(transfer.getByRole("button", { name: "Move here" })).toHaveCount(0);
  await transfer.getByRole("button", { name: "Cancel", exact: true }).click();
  // Reading a reel's prompts goes through the reel; queueing the new images is the viewer's own.
  await toolbar.locator('[data-bulk-action="rerun"]').click();
  await expect(page.locator("#gallery-rerun-dialog")).toContainText("1 prompt from 1 generation");
  expect(fixture.hits.previews.at(-1)).toEqual({ generation_ids: ["reel-0"], collection_ids: [] });
  await page.locator("#gallery-rerun-dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await toolbar.locator('[data-bulk-action="clear"]').click();
  // Clearing a reel out is one selection and one act. The dialog says what the personal
  // delete's "permanently deletes" cannot: these images leave the reel for every account,
  // and the idle worker is asked for replacements in their place. The act is the reel's own
  // actions route with the whole selection's ids — never the personal gallery delete, which
  // could not find a shared image at all.
  await revealCard(page, first);
  await first.locator(".card-select-button").click();
  const second = cardOf(page, "reel-1");
  await revealCard(page, second);
  await second.locator(".card-select-button").click();
  await expect(toolbar.locator(".selection-count")).toHaveText("2 selected");
  await toolbar.locator('[data-bulk-action="delete"]').click();
  const deleteDialog = page.locator("#gallery-delete-dialog");
  await expect(deleteDialog).toContainText("belong to the Demo Reel, and every account reads them");
  await expect(deleteDialog).toContainText("asks the idle worker for a fresh random replacement");
  await expect(deleteDialog).toContainText("Delete 2 images");
  await deleteDialog.getByRole("button", { name: "Delete 2 images" }).click();
  await expect.poll(() => fixture.hits.actions.at(-1)).toEqual({
    action: "delete",
    generation_ids: ["reel-0", "reel-1"],
    revision: 3,
  });
  await expect(toolbar).toBeHidden();
  await expect(cardOf(page, "reel-0")).toBeVisible();
  // The strip is a poll, not a subscription: it runs for exactly as long as the reel is the view
  // on screen, and stops when another view replaces it.
  const polls = fixture.hits.status;
  expect(polls).toBeGreaterThanOrEqual(1);
  await page.evaluate(() => { window.location.hash = "#/"; });
  await expect(strip).toBeHidden();
  // Walking back to a folder returns the layout control with the browser's stored choice: the
  // reel took it away, and the personal gallery is exactly where the viewer left it.
  await expect(page.locator("#gallery-layout-control")).toBeVisible();
  const pollsAfter = fixture.hits.status;
  await page.waitForTimeout(6_000);
  expect(fixture.hits.status).toBe(pollsAfter);
  // The personal gallery is exactly where it was, and the reel never joined it.
  await expect(page.locator("#gallery")).toContainText("My folder");
  await expect(page.locator(`#gallery [data-collection-id="${reelCollection}"]`)).toHaveCount(0);
  // A personal folder keeps the hover reveal: no caption strip at rest, and the checkpoint waits
  // for a pointer rather than sitting on the card's surface.
  const own = cardOf(page, "own-0");
  await expect(own).toBeVisible();
  await expect(own.locator(".card-caption-strip")).toHaveCount(0);
  await expect(own.locator(".card-checkpoint")).toHaveCSS("opacity", "0");
  // On a phone the strip is one band above the grid rather than a panel that eats the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate((id) => { window.location.hash = `#/c/${id}`; }, reelCollection);
  await expect(cardOf(page, "reel-0")).toBeVisible();
  const viewport = await page.locator("#gallery-viewport").boundingBox();
  const stripBox = await strip.boundingBox();
  expect(stripBox.width).toBeLessThanOrEqual(viewport.width + 1);
  await page.screenshot({ path: testInfo.outputPath("demo-reel-gallery-mobile.png"), animations: "disabled" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  // The appliance owner gets its control, quoted by the revision this view read.
  const off = strip.locator('.demo-reel-segmented button[data-reel-position="off"]');
  await expect(off).toBeVisible();
  // Everything the bar carries sits in one row, and the whole bar stays a caption rather than a
  // panel - it is a line about the images, and the images are the reason the page is open.
  const offBox = await off.boundingBox();
  const settingsBox = await strip.getByRole("button", { name: "Demo Reel settings", exact: true }).boundingBox();
  // The same row, not the same pixel: the generation control is a segmented control with its own
  // padding, so its buttons sit a pixel or two off a plain button's baseline. What matters is that
  // nothing wrapped onto a second line.
  expect(Math.abs(settingsBox.y - offBox.y)).toBeLessThanOrEqual(3);
  expect(settingsBox.x).toBeGreaterThan(offBox.x);
  const adminStripBox = await strip.boundingBox();
  const screenHeight = page.viewportSize().height;
  expect(adminStripBox.height).toBeLessThan(screenHeight * 0.25);
  await off.click();
  expect(fixture.hits.actions.at(-1)).toEqual({ action: "pause", generation_ids: [], revision: 3 });
  // The LoRA's own acts are on the bar, worded without an ellipsis: these buttons fit their text,
  // and two of the three open an in-panel confirmation rather than another window.
  await expect(strip.getByRole("button", { name: "Edit details", exact: true })).toBeVisible();
  await expect(strip.getByRole("button", { name: "Move to group", exact: true })).toBeVisible();
  await expect(strip.getByRole("button", { name: "Delete LoRA", exact: true })).toBeVisible();
  // Retiring an image every account is looking at is asked for twice, because it takes the
  // picture away from everyone rather than from this viewer's history.
  await revealCard(page, cardOf(page, "reel-0"));
  page.once("dialog", (dialog) => dialog.accept());
  await cardOf(page, "reel-0").getByRole("button", { name: "Delete generation" }).click();
  await expect.poll(() => fixture.hits.actions.at(-1)?.action).toBe("delete");
  // Everyone else reads the reel: no switch above the images but one sentence saying where they
  // come from, and none of the administrator's buttons on the cards themselves.
  fixture.role = "user";
  fixture.reels = [{ ...fixture.reels[0], can_manage: false }];
  fixture.status = { ...fixture.status, status: "waiting", can_manage: false };
  await page.reload();
  await expect(cardOf(page, "reel-0")).toBeVisible();
  await expect(strip.locator(".demo-reel-segmented")).toHaveCount(0);
  await expect(strip.getByRole("button", { name: /Edit details|Move to group|Delete LoRA/ })).toHaveCount(0);
  await expect(strip.locator(".demo-reel-bar-note")).toHaveText("These images are made by the appliance while the machine is idle.");
  await revealCard(page, cardOf(page, "reel-0"));
  await expect(cardOf(page, "reel-0").locator(".demo-reel-card-actions > *")).toHaveCount(6);
  await expect(cardOf(page, "reel-0").getByRole("button", { name: "Delete generation" })).toHaveCount(0);
  // The selection keeps the same shape for everybody else: the appliance's tools stay out of
  // reach, and the transfer stays a copy. Deleting what every account is reading is not on the
  // menu of an account that does not own the machine.
  await cardOf(page, "reel-0").locator(".card-select-button").click();
  const viewerToolbar = page.locator("#gallery-selection-toolbar");
  await expect(viewerToolbar).toBeVisible();
  await expect(viewerToolbar.locator('[data-bulk-action="delete"]')).toBeHidden();
  await expect(viewerToolbar.locator('[data-bulk-action="push-comfyui"]')).toBeHidden();
  await expect(viewerToolbar.locator('[data-bulk-action="transfer"]')).toHaveAttribute("aria-label", "Copy…");
  await viewerToolbar.locator('[data-bulk-action="clear"]').click();
  // What everybody else gets: the same images and the same progress, and one sentence saying where
  // they came from instead of a control panel for a machine that is not theirs.
  await page.locator("#gallery-viewport").evaluate((node) => { node.scrollTop = 0; });
  await page.screenshot({ path: testInfo.outputPath("demo-reel-gallery-viewer.png"), animations: "disabled" });
  // A LoRA that has left the Demo Reel says it is off above an empty grid rather than waiting for
  // images that are never going to be made.
  fixture.images = [];
  fixture.status = { ...fixture.status, status: "off", demo_reel_enabled: false, completed: 0, expected: 0, entries: [] };
  await page.evaluate((id) => { window.location.hash = `#/c/${id}`; }, "own");
  await page.evaluate((id) => { window.location.hash = `#/c/${id}`; }, reelCollection);
  await expect(page.getByRole("heading", { name: "Demo Reel is off for this LoRA." })).toBeVisible();
  // And the breadcrumb leads back out the way it came.
  await page.getByRole("link", { name: "Demo Reels" }).click();
  await expect(page).toHaveURL(/#\/reels$/);
  // With nothing left to open, the top bar stops offering it and the route says what is missing.
  fixture.reels = [];
  await page.reload();
  await expect(page.getByRole("button", { name: "Demo Reels", exact: true })).toBeHidden();
  await page.evaluate(() => { window.location.hash = "#/reels"; });
  await expect(page.getByRole("heading", { name: "No Demo Reels yet" })).toBeVisible();
  // Nothing along the way had to complain. The appliance this view talks to answers every question
  // the gallery asks it, so no read fell back to a placeholder and no failure surfaced over the
  // images - which is the difference between a fake that proves the view works and one that merely
  // lets it draw.
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("cif-e2e-error-toasts") || "[]"))).toEqual([]);
  expect(errors).toEqual([]);
});

// The bar does not answer "why am I waiting" out loud any more: the wall below draws the gaps, and
// the count says how far the collection got. What it offers instead is one control with three
// positions, and the quiet period is a number in the count's own tooltip rather than a sentence.
test("the bar counts the collection and offers the three generation positions", async ({ page }) => {
  test.setTimeout(90_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const fixture = await reelApi(page);
  fixture.status = {
    ...fixture.status,
    status: "waiting",
    completed: 0,
    expected: 3,
    entries: [
      { slot_id: "s1", checkpoint_id: "flux", checkpoint_label: "Flux Dev", state: "missing", error: null, generation_id: null },
      { slot_id: "s1", checkpoint_id: "realvis", checkpoint_label: "Realvis", state: "missing", error: null, generation_id: null },
      { slot_id: "s2", checkpoint_id: "flux", checkpoint_label: "Flux Dev", state: "blocked", error: "The workflow has no checkpoint input", generation_id: null },
    ],
    on_demand: false,
    idle_seconds: 300,
    idle_remaining_seconds: 272,
  };
  await page.goto("/");
  await expect(page.locator("#gallery")).toBeVisible();
  await page.evaluate((id) => { window.location.hash = `#/c/${id}`; }, reelCollection);
  const bar = page.locator("#demo-reel-status");
  // The count is the whole of the statistic: how far the collection got, and nothing else.
  await expect(bar.locator(".demo-reel-bar-count")).toHaveText("0 of 3");
  // The wall says what is missing, in the positions the missing pictures will take.
  await expect(page.locator('#gallery [data-gallery-card="reel-placeholder"]')).toHaveCount(3);
  // While the automatic wait runs the countdown is in the count's tooltip, and it ticks between
  // polls rather than sitting still.
  const countdown = bar.locator("[data-reel-countdown]");
  await expect(countdown).toHaveAttribute("title", /the appliance starts in 4:3\d/, { timeout: 15_000 });
  const before = await countdown.getAttribute("title");
  await page.waitForTimeout(2_200);
  expect(await countdown.getAttribute("title")).not.toEqual(before);
  // "Now" is the position that starts the worker without the wait, for this collection.
  const now = bar.locator('.demo-reel-segmented button[data-reel-position="now"]');
  await expect(now).toBeVisible();
  await now.click();
  await expect.poll(() => fixture.hits.actions.at(-1)).toEqual({
    action: "generate_now",
    generation_ids: [],
    revision: 3,
  });
  fixture.status = { ...fixture.status, on_demand: true };
  await page.reload();
  await page.evaluate((id) => { window.location.hash = `#/c/${id}`; }, reelCollection);
  const position = bar.locator('.demo-reel-segmented button[aria-checked="true"]');
  await expect(position).toHaveText("Now", { timeout: 15_000 });
  // While the request stands there is nothing to count down - the wait was skipped.
  await expect(bar.locator("[data-reel-countdown]")).toHaveCount(0);
  await bar.locator('.demo-reel-segmented button[data-reel-position="automatic"]').click();
  await expect.poll(() => fixture.hits.actions.at(-1)).toEqual({
    action: "back_to_auto",
    generation_ids: [],
    revision: 3,
  });
  expect(errors).toEqual([]);
});


// The LoRA's details are asked for in one dialog. Two browser prompts in a row asked for the
// display title and then the trigger word, and the first of them said only "Display title" — so a
// person who came to change the trigger word was asked about the title first, and the field that
// actually changes what the images are never appeared beside the one it belongs with.
test("the reel's bar asks for the LoRA's title and trigger word in one dialog", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signIn(page);
  const reel = await enableFirstReel(page);
  try {
    await page.goto("/");
    await expect(page.locator("#gallery")).toBeVisible();
    await page.evaluate((id) => { window.location.hash = `#/c/${id}`; }, reel.collection_id);
    const bar = page.locator("#demo-reel-status");
    await expect(bar.locator(".demo-reel-bar-name")).toHaveText(reel.loraLabel);

    await bar.getByRole("button", { name: "Edit details", exact: true }).click();
    const dialog = page.locator(".demo-reel-lora-dialog");
    await expect(dialog).toBeVisible();
    // Both fields are on screen at once, each holding the value it would save, and the heading says
    // what the dialog is for rather than naming one field.
    await expect(dialog.locator("h2")).toHaveText("Edit LoRA details");
    const title = dialog.locator('[name="display_name"]');
    const trigger = dialog.locator('[name="trigger_word"]');
    await expect(title).toHaveValue(reel.loraLabel);
    // The consequence of changing the trigger word is readable before anything is saved.
    await expect(dialog).toContainText("{subject}");
    await expect(dialog).toContainText("remake this collection's pictures");
    await page.screenshot({ path: testInfo.outputPath("reel-lora-details-dialog.png"), animations: "disabled" });

    // What this test is about is the dialog: that both fields arrive together, and that saving
    // them posts the library's own edit operation with both values. Whether ComfyUI can apply it in
    // this environment is the library's business, not the bar's, so the request is read rather than
    // waited on.
    const posted = [];
    await page.route("**/api/admin/lora-operations", async (route) => {
      posted.push(route.request().postDataJSON());
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ id: "00000000-0000-4000-8000-000000000001", status: "succeeded", result: {} }),
      });
    });
    const before = await (await page.request.get("/api/admin/lora-library")).json();
    const item = before.libraries.find((entry) => entry.key === "krea2").items
      .find((entry) => entry.id === reel.loraItemId);
    expect(item).toBeTruthy();
    await title.fill(`${reel.loraLabel} II`);
    await trigger.fill(`${item.trigger_word || reel.loraLabel} revised`);
    await dialog.getByRole("button", { name: "Save details", exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]).toMatchObject({
      kind: "edit",
      library: "krea2",
      lora_id: reel.loraItemId,
      display_name: `${reel.loraLabel} II`,
      trigger_word: `${item.trigger_word || reel.loraLabel} revised`,
    });
    // The operation carries the library revision it was planned against, so a concurrent change
    // cannot be silently overwritten.
    expect(posted[0].expected_library.length).toBeGreaterThan(0);
  } finally {
    await page.request.put(`/api/admin/lora-library/krea2/demo-reel/${reel.lora_identity}`, {
      headers: { "X-CSRF-Token": (await (await page.request.get("/api/auth/session")).json()).csrf_token },
      data: { enabled: false },
    });
  }
  expect(errors).toEqual([]);
});

// Moving a LoRA offers the groups as a choice. Asking for a group's name to be typed made the
// dialog a spelling test: a name that did not match exactly was refused with no list to check.
test("the reel's bar offers the LoRA's groups as a choice", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const reel = await enableFirstReel(page);
  try {
    const session = await (await page.request.get("/api/auth/session")).json();
    const before = await (await page.request.get("/api/lora-library/krea2/groups")).json();
    const created = await page.request.post("/api/admin/lora-library/krea2/groups", {
      headers: { "X-CSRF-Token": session.csrf_token },
      data: { revision: before.revision, name: "Dialog probe group" },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const group = (await created.json()).groups.find((entry) => entry.name === "Dialog probe group");

    await page.goto("/");
    await expect(page.locator("#gallery")).toBeVisible();
    await page.evaluate((id) => { window.location.hash = `#/c/${id}`; }, reel.collection_id);
    const bar = page.locator("#demo-reel-status");
    await bar.getByRole("button", { name: "Move to group", exact: true }).click();
    const dialog = page.locator(".demo-reel-lora-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("h2")).toHaveText("Move to group");
    // The groups are a choice, not a name to be typed, and the new one is among them.
    const select = dialog.locator('[name="group_id"]');
    await expect(select).toBeVisible();
    await expect(select.locator("option")).toHaveCount(
      (await (await page.request.get("/api/lora-library/krea2/groups")).json()).groups.length,
    );
    await expect(select.locator('option:text("Dialog probe group")')).toHaveCount(1);
    await select.selectOption(group.id);
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    const after = await (await page.request.get("/api/lora-library/krea2/groups")).json();
    expect(after.assignments[reel.lora_identity]).toBe(group.id);
  } finally {
    const current = await (await page.request.get("/api/lora-library/krea2/groups")).json();
    const probe = current.groups.find((entry) => entry.name === "Dialog probe group");
    if (probe) {
      await page.request.delete(`/api/admin/lora-library/krea2/groups/${probe.id}`, {
        headers: { "X-CSRF-Token": (await (await page.request.get("/api/auth/session")).json()).csrf_token },
        data: { revision: current.revision },
      });
    }
    await page.request.put(`/api/admin/lora-library/krea2/demo-reel/${reel.lora_identity}`, {
      headers: { "X-CSRF-Token": (await (await page.request.get("/api/auth/session")).json()).csrf_token },
      data: { enabled: false },
    });
  }
});

// A reel is the appliance's collection, and it is a browseable one only while its LoRA is on the
// reel: switching it off retires the images for everyone, and the views that named it go too.
test("a LoRA that leaves the Demo Reel takes its tile and its narration with it", async ({ page }) => {
  const session = await signIn(page);
  const reel = await enableFirstReel(page);
  const tile = page.locator(`.demo-reel-tile-open[data-collection-id="${reel.collection_id}"]`);
  try {
    await page.goto("/");
    const entry = page.getByRole("button", { name: "Demo Reels", exact: true });
    await expect(entry).toBeVisible();
    await entry.click();
    await expect(tile).toBeVisible();
    // Switching a LoRA off is an action on the LoRA, taken where the LoRAs are.
    await pickLoraWorkflow(page);
    await page.locator('[data-lora-open][data-lora-control-id="loras"]').click();
    const picker = page.locator("#lora-manager-dialog");
    const card = picker.locator(`[data-lora-id="${reel.loraItemId}"]`);
    page.once("dialog", (dialog) => dialog.accept());
    await card.getByRole("button", { name: /^Actions for / }).click();
    await picker.getByRole("button", { name: "Disable Demo Reel", exact: true }).click();
    await card.getByRole("button", { name: /^Actions for / }).click();
    await expect(picker.getByRole("button", { name: "Enable Demo Reel", exact: true })).toBeVisible();
    await picker.getByRole("button", { name: "Cancel", exact: true }).click();
    // The index is read again with the next page load, and this LoRA is not in it: its images
    // went with the reel, and so did the tile that invited everyone to look at them.
    await page.goto("about:blank");
    await page.goto("/");
    await expect(tile).toHaveCount(0);
    await page.evaluate(() => { window.location.hash = "#/reels"; });
    await expect(page.locator(".demo-reel-index-heading")).toBeVisible();
    await expect(tile).toHaveCount(0);
    // Its collection is an ordinary, empty one now: the reel's narration went with the reel.
    await page.evaluate((id) => { window.location.hash = `#/c/${id}`; }, reel.collection_id);
    await expect(page.locator("#demo-reel-status")).toBeHidden();
    await expect(page.getByRole("heading", { name: "No Demo Reel images yet." })).toHaveCount(0);
    await expect(page.locator("#collection-bar").getByRole("link", { name: "Demo Reels" })).toHaveCount(0);
    await expect(page.locator("#collection-bar").getByRole("button", { name: "New collection" })).toBeVisible();
  } finally {
    await page.request.put(`/api/admin/lora-library/krea2/demo-reel/${reel.lora_identity}`, {
      headers: { "X-CSRF-Token": session.csrf_token }, data: { enabled: true }, timeout: 8000, failOnStatusCode: false,
    }).catch(() => {});
  }
});

test("one checkpoint choice decides every LoRA picture, and the settings keep it", async ({ page }) => {
  const session = await signIn(page);
  originalSettings = await (await page.request.get("/api/admin/demo-reels")).json();
  // The picture can only be a checkpoint the grading account ranks, so grade two of the
  // workflow's own checkpoints for the length of this test and put the account back afterwards.
  const preferences = await (await page.request.get("/api/preferences")).json();
  const savedTiers = preferences.checkpoint_tiers;
  let detail;
  for (const source of await (await page.request.get("/api/workflows")).json()) {
    const candidate = await (await page.request.get(`/api/workflows/${source.source_key}`)).json();
    if (candidate.interface.inputs.some((control) => control.type === "lora_stack")) { detail = candidate; break; }
  }
  expect(detail).toBeTruthy();
  const graded = detail.model_selectors[0].choices.slice(0, 2).map((choice) => choice.checkpoint_id);
  await page.request.put("/api/preferences", {
    headers: { "X-CSRF-Token": session.csrf_token },
    data: { expected_revision: preferences.revision, checkpoint_tiers: { A: [graded[0]], B: [graded[1]] } },
  });
  try {
    await page.locator("#workflow-source").click();
    const sources = page.locator("#source-picker-dialog");
    await sources.locator(`[data-source-workflow-choice][data-source-workflow-key="${detail.source_key}"]`).click();
    await sources.getByRole("button", { name: "Apply", exact: true }).click();
    await page.locator('[data-lora-open][data-lora-control-id="loras"]').click();
    const picker = page.locator("#lora-manager-dialog");
    await picker.getByRole("button", { name: "Demo Reel settings" }).click();
    const editor = page.locator("#demo-reel-settings-dialog");
    await expect(editor).toBeVisible();
    await editor.getByText("Model families", { exact: false }).click();

    const choice = editor.locator("[data-demo-thumbnail-checkpoint]");
    await expect(choice).toBeVisible();
    // Automatic plus exactly the two graded checkpoints, in the grading account's order.
    await expect(choice.locator("option")).toHaveCount(3);
    await expect(choice.locator("option").nth(1)).toHaveAttribute("value", graded[0]);
    await expect(choice.locator("option").nth(2)).toHaveAttribute("value", graded[1]);
    await expect(choice).toHaveValue("");

    await choice.selectOption(graded[1]);
    const saved = page.waitForResponse((response) => response.url().endsWith("/api/admin/demo-reels") && response.request().method() === "PUT");
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    expect((await saved).ok()).toBe(true);
    expect((await (await page.request.get("/api/admin/demo-reels")).json()).thumbnail_checkpoint_id).toBe(graded[1]);

    await picker.getByRole("button", { name: "Demo Reel settings" }).click();
    await editor.getByText("Model families", { exact: false }).click();
    await expect(editor.locator("[data-demo-thumbnail-checkpoint]")).toHaveValue(graded[1]);
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await picker.getByRole("button", { name: "Cancel", exact: true }).click();
  } finally {
    await page.request.put("/api/preferences", {
      headers: { "X-CSRF-Token": session.csrf_token },
      data: { expected_revision: (await (await page.request.get("/api/preferences")).json()).revision, checkpoint_tiers: savedTiers },
    }).catch(() => {});
  }
});

// Which checkpoints the reel develops is stored as a list, so the tick that is on the screen is
// the tick that is saved, and a checkpoint that is not developed has no image for a LoRA picture
// to be drawn from either.
test("the settings choose which graded checkpoints are developed, and the list survives a save", async ({ page }) => {
  test.setTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const session = await signIn(page);
  originalSettings = await (await page.request.get("/api/admin/demo-reels")).json();
  const preferences = await (await page.request.get("/api/preferences")).json();
  const savedTiers = preferences.checkpoint_tiers;
  let detail;
  for (const source of await (await page.request.get("/api/workflows")).json()) {
    const candidate = await (await page.request.get(`/api/workflows/${source.source_key}`)).json();
    if (candidate.interface.inputs.some((control) => control.type === "lora_stack")) { detail = candidate; break; }
  }
  expect(detail).toBeTruthy();
  const graded = detail.model_selectors[0].choices.slice(0, 2).map((choice) => choice.checkpoint_id);
  expect((await page.request.put("/api/preferences", {
    headers: { "X-CSRF-Token": session.csrf_token },
    data: { expected_revision: preferences.revision, checkpoint_tiers: { A: [graded[0]], B: [graded[1]] } },
  })).ok()).toBe(true);
  const send = async (changes) => {
    const current = await (await page.request.get("/api/admin/demo-reels")).json();
    const data = Object.fromEntries(["paused", "rating_user_id", "thumbnail_checkpoint_id", "qualifying_checkpoint_ids", "slots", "recipes", "strengths"].map((key) => [key, current[key]]));
    const answer = await page.request.put("/api/admin/demo-reels", {
      headers: { "X-CSRF-Token": session.csrf_token },
      data: { ...data, revision: current.revision, ...changes },
    });
    expect(answer.ok(), await answer.text()).toBe(true);
    return await answer.json();
  };
  // Grade, point the reel at this account, and name no picture checkpoint, so the card below has
  // exactly these two checkpoints to offer however a previous test left the appliance.
  await send({ rating_user_id: session.user.id, thumbnail_checkpoint_id: null });
  try {
    await page.locator("#workflow-source").click();
    const sources = page.locator("#source-picker-dialog");
    await sources.locator(`[data-source-workflow-choice][data-source-workflow-key="${detail.source_key}"]`).click();
    await sources.getByRole("button", { name: "Apply", exact: true }).click();
    await page.locator('[data-lora-open][data-lora-control-id="loras"]').click();
    const picker = page.locator("#lora-manager-dialog");
    await picker.getByRole("button", { name: "Demo Reel settings" }).click();
    const editor = page.locator("#demo-reel-settings-dialog");
    // The settings dialog remembers which sections were open, so the section is opened rather than
    // toggled: a click on a section that is already open closes the card this test is about to read.
    const expand = () => editor.locator("[data-demo-details=\"generation\"]").evaluate((node) => { node.open = true; });
    await expand();

    const card = editor.locator("[data-demo-checkpoints]");
    const boxes = card.locator("[data-demo-checkpoint]");
    // Nothing has been chosen on this installation, so it is automatic: both graded checkpoints
    // are developed, in the grading account's order, and there is no automatic state to return to.
    await expect(boxes).toHaveCount(2);
    await expect(boxes.nth(0)).toBeChecked();
    await expect(boxes.nth(1)).toBeChecked();
    await expect(card).toContainText("Automatic · every checkpoint");
    await expect(card.getByRole("button", { name: /Restore automatic/ })).toBeHidden();

    // One tick off and the card counts what the reel will be asked for, and says who still decides
    // the order of what is left.
    await boxes.nth(1).uncheck();
    await expect(card).toContainText("1 of 2 selected");
    await expect(card).toContainText("Your choice");
    await expect(card.getByRole("button", { name: /Restore automatic/ })).toBeVisible();
    // And a checkpoint that is not developed has no image for a LoRA picture, so the picker below
    // stops offering it rather than saving a choice that could never be drawn.
    await expect(editor.locator("[data-demo-thumbnail-checkpoint] option")).toHaveCount(2);

    const saved = page.waitForResponse((response) => response.url().endsWith("/api/admin/demo-reels") && response.request().method() === "PUT");
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    expect((await saved).ok()).toBe(true);
    expect((await (await page.request.get("/api/admin/demo-reels")).json()).qualifying_checkpoint_ids).toEqual([graded[0]]);

    // Reopening reads the saved list back rather than showing automatic again, and one press of
    // Restore automatic gives the automatic state - not a list of everything graded - back.
    await picker.getByRole("button", { name: "Demo Reel settings" }).click();
    await expand();
    await expect(editor.locator(`[data-demo-checkpoint="${graded[0]}"]`)).toBeChecked();
    await expect(editor.locator(`[data-demo-checkpoint="${graded[1]}"]`)).not.toBeChecked();
    await editor.getByRole("button", { name: /Restore automatic/ }).click();
    await expect(editor.locator(`[data-demo-checkpoint="${graded[1]}"]`)).toBeChecked();
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await picker.getByRole("button", { name: "Cancel", exact: true }).click();

    // An empty list is kept as an empty list rather than folded back into automatic, because it
    // means the opposite of it.
    const cleared = await send({ qualifying_checkpoint_ids: [] });
    expect(cleared.qualifying_checkpoint_ids).toEqual([]);
    expect(cleared.thumbnail_checkpoint_choices.map((choice) => choice.developing)).toEqual([false, false]);
    expect(errors).toEqual([]);
  } finally {
    await page.request.put("/api/preferences", {
      headers: { "X-CSRF-Token": session.csrf_token },
      data: { expected_revision: (await (await page.request.get("/api/preferences")).json()).revision, checkpoint_tiers: savedTiers },
    }).catch(() => {});
  }
});

// Each prompt slot's header carries reorder and delete icon buttons. They are drawn from the
// editor's own dispatch names, so a header emitting a name the click handler does not know
// renders a button that does nothing when clicked and says nothing about it.
test("a prompt slot's own buttons reorder it and delete it after asking", async ({ page }) => {
  await signIn(page);
  let detail;
  for (const source of await (await page.request.get("/api/workflows")).json()) {
    const candidate = await (await page.request.get(`/api/workflows/${source.source_key}`)).json();
    if (candidate.interface.inputs.some((control) => control.type === "lora_stack")) { detail = candidate; break; }
  }
  expect(detail).toBeTruthy();
  await page.locator("#workflow-source").click();
  const sources = page.locator("#source-picker-dialog");
  await sources.locator(`[data-source-workflow-choice][data-source-workflow-key="${detail.source_key}"]`).click();
  await sources.getByRole("button", { name: "Apply", exact: true }).click();
  await page.locator('[data-lora-open][data-lora-control-id="loras"]').click();
  const picker = page.locator("#lora-manager-dialog");
  await picker.getByRole("button", { name: "Demo Reel settings" }).click();
  const editor = page.locator("#demo-reel-settings-dialog");
  await expect(editor).toBeVisible();
  const savedSlots = (await (await page.request.get("/api/admin/demo-reels")).json()).slots;

  const addSlot = async (title) => {
    await editor.getByRole("button", { name: "Add prompt slot" }).click();
    const row = editor.locator("[data-demo-slot]").last();
    await row.locator('[data-demo-slot-field="title"]').fill(title);
    await row.locator('[data-demo-slot-field="prompt"]').fill(`a portrait of {subject} for ${title}`);
    return row.getAttribute("data-demo-slot");
  };
  const rowOrder = () => editor.locator("[data-demo-slot]").evaluateAll((rows) => rows.map((row) => row.dataset.demoSlot));

  const first = await addSlot("Button probe one");
  const second = await addSlot("Button probe two");
  const order = await rowOrder();
  expect(order.indexOf(second) - order.indexOf(first)).toBe(1);
  // Duplicating a slot was an option nobody used, so it is gone rather than merely unused.
  await expect(editor.getByRole("button", { name: /Duplicate slot/ })).toHaveCount(0);

  const secondRow = () => editor.locator(`[data-demo-slot="${second}"]`);
  await secondRow().getByRole("button", { name: /Move slot \d+ up/ }).click();
  const moved = await rowOrder();
  expect(moved.indexOf(second)).toBe(moved.indexOf(first) - 1);

  // A confirm blocks the page's own script, so the dialog is answered as it opens
  // rather than awaited after the click.
  page.once("dialog", (dialog) => {
    expect(dialog.message()).toContain("Button probe two");
    expect(dialog.message()).toContain("removed for everyone");
    return dialog.dismiss();
  });
  await secondRow().getByRole("button", { name: /Delete slot \d+/ }).click();
  expect(await rowOrder()).toEqual(moved);

  page.once("dialog", (dialog) => dialog.accept());
  await secondRow().getByRole("button", { name: /Delete slot \d+/ }).click();
  await expect(editor.locator(`[data-demo-slot="${second}"]`)).toHaveCount(0);
  expect(await rowOrder()).toEqual(moved.filter((id) => id !== second));
  await expect(editor.locator(`[data-demo-slot="${first}"] [data-demo-slot-field="title"]`)).toHaveValue("Button probe one");
  await expect(editor.locator(".demo-reel-section-count")).toHaveText(new RegExp(`^${moved.length - 1} slots?$`));

  // Deleting is a draft until Save, and Cancel leaves the shared settings exactly as they were.
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).not.toBeVisible();
  expect((await (await page.request.get("/api/admin/demo-reels")).json()).slots).toEqual(savedSlots);
  await picker.getByRole("button", { name: "Cancel", exact: true }).click();
});

// The index is where the dialog's groups become visible to everyone: the reels open under their
// group headings, in the order the dialog holds them, and the alphabetical wall stays one click
// away for the browser that prefers it.
test("the index opens in the LoRA dialog's group order, and the alphabetical wall stays for the browser that asks", async ({ page }) => {
  const session = await signIn(page);
  const headers = { "X-CSRF-Token": session.csrf_token };
  // Every LoRA in the family gets a reel, so the index has more than one to group.
  let detail;
  for (const source of await (await page.request.get("/api/workflows")).json()) {
    const candidate = await (await page.request.get(`/api/workflows/${source.source_key}`)).json();
    if (candidate.interface.inputs.some((control) => control.type === "lora_stack")) { detail = candidate; break; }
  }
  expect(detail).toBeTruthy();
  const control = detail.interface.inputs.find((entry) => entry.type === "lora_stack");
  expect(control.items.length).toBeGreaterThanOrEqual(2);
  for (const item of control.items) {
    const response = await page.request.put(`/api/admin/lora-library/krea2/demo-reel/${item.lora_identity}`, { headers, data: { enabled: true } });
    expect(response.ok(), await response.text()).toBe(true);
  }
  // The LoRAs are placed under groups whose names sort against the order they were created in,
  // so the index cannot look like it follows the dialog without actually carrying the order.
  const before = await (await page.request.get("/api/lora-library/krea2/groups")).json();
  const first = await (await page.request.post("/api/admin/lora-library/krea2/groups", { headers, data: { revision: before.revision, name: "Portraits" } })).json();
  const portraits = first.groups[0].id;
  const second = await (await page.request.post("/api/admin/lora-library/krea2/groups", { headers, data: { revision: first.revision, name: "Characters" } })).json();
  const characters = second.groups[0].id;
  let revision = second.revision;
  const identities = Object.fromEntries(
    (await (await page.request.get("/api/demo-reels")).json()).map((entry) => [entry.label, entry.lora_identity]),
  );
  expect(Object.keys(identities).sort()).toEqual(["Alpha", "Beta"]);
  for (const [label, group] of [["Alpha", characters], ["Beta", portraits]]) {
    const assigned = await page.request.put(`/api/admin/lora-library/krea2/group-memberships/${identities[label]}`, { headers, data: { revision, group_id: group } });
    expect(assigned.ok(), await assigned.text()).toBe(true);
    revision = (await assigned.json()).revision;
  }
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Demo Reels", exact: true }).click();
    await expect(page).toHaveURL(/#\/reels$/);
    // The dialog's order: Characters holds Alpha and comes first, Portraits holds Beta. The
    // alphabet would have said otherwise, which is the point.
    const sections = page.locator("#gallery .demo-reel-index-group");
    await expect(sections).toHaveCount(2);
    await expect(sections.locator(".demo-reel-index-group-name")).toHaveText(["Characters", "Portraits"]);
    await expect(sections.first().locator(".demo-reel-tile-name")).toHaveText(["Alpha"]);
    await expect(sections.nth(1).locator(".demo-reel-tile-name")).toHaveText(["Beta"]);
    await expect(sections.first().locator(".prompt-group-count")).toHaveText("1 image");
    // The heading spans the viewport the way every other gallery section's does: its rule runs
    // to the far side rather than stopping beside the group's name.
    const headingBox = await sections.first().locator(".prompt-group-header").boundingBox();
    const galleryBox = await page.locator("#gallery").boundingBox();
    expect(headingBox.width).toBeGreaterThan(galleryBox.width - 2);
    await expect(page.locator('[data-reel-sort="group"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-reel-sort="alpha"]')).toHaveAttribute("aria-pressed", "false");
    // The alphabetical wall is one click away, and keeps every tile.
    await page.locator('[data-reel-sort="alpha"]').click();
    await expect(sections).toHaveCount(0);
    await expect(page.locator("#gallery .demo-reel-tile-open")).toHaveCount(2);
    await expect(page.locator('[data-reel-sort="alpha"]')).toHaveAttribute("aria-pressed", "true");
    // The choice belongs to the browser: a reload comes back to the wall it asked for.
    await page.reload();
    await expect(page.locator("#gallery .demo-reel-tile-open")).toHaveCount(2);
    await expect(page.locator("#gallery .demo-reel-index-group")).toHaveCount(0);
    await expect(page.locator('[data-reel-sort="alpha"]')).toHaveAttribute("aria-pressed", "true");
    // An explicit order placed in the dialog decides the index: Portraits to the front. The
    // index is read once per visit, so the visit ends and a new one begins to see it.
    const reordered = await page.request.put("/api/admin/lora-library/krea2/group-order", { headers, data: { revision, group_ids: [portraits, characters, "uncategorized"] } });
    expect(reordered.ok(), await reordered.text()).toBe(true);
    revision = (await reordered.json()).revision;
    await page.reload();
    await expect(page.locator("#gallery .demo-reel-tile-open")).toHaveCount(2);
    await page.locator('[data-reel-sort="group"]').click();
    await expect(sections.locator(".demo-reel-index-group-name")).toHaveText(["Portraits", "Characters"]);
    await expect(sections.first().locator(".demo-reel-tile-name")).toHaveText(["Beta"]);
  } finally {
    // The library is left as the suite found it: the groups gone and Beta out of the reel.
    let grouping = await (await page.request.get("/api/lora-library/krea2/groups")).json();
    for (const group of [...grouping.groups].reverse()) {
      if (group.id === "uncategorized") continue;
      const removed = await page.request.delete(`/api/admin/lora-library/krea2/groups/${group.id}`, { headers, data: { revision: grouping.revision } });
      if (removed.ok()) grouping = await removed.json();
    }
    await page.request.put(`/api/admin/lora-library/krea2/demo-reel/${identities.Beta}`, { headers, data: { enabled: false } }).catch(() => {});
  }
});

// "Home" is the literal root wherever the viewer is. Inside a Demo Reel it must never mean the reel
// the viewer is already looking at: a reel's collection belongs to the appliance, so it is not
// somewhere the viewer was. This used to remember the last personal route and offer that as "Home",
// which led back into the same reel after a reload on a reel's route.
test("Home means the root inside a reel, including after a reload on the reel's own route", async ({ page }) => {
  test.setTimeout(60_000);
  await reelApi(page);
  const bar = page.locator("#collection-bar");
  const home = bar.locator('.collection-crumbs a[data-action="open-collection"]');
  // A fresh load directly on the reel's own route.
  await page.goto(`/#/c/${reelCollection}`);
  await expect(bar.locator('[aria-current="location"]')).toHaveText("Alpha");
  await expect(home).toHaveAttribute("href", "#/");
  await expect(home).toHaveAttribute("data-collection-id", "");
  await page.reload();
  await expect(bar.locator('[aria-current="location"]')).toHaveText("Alpha");
  await expect(home).toHaveAttribute("href", "#/");
  await expect(home).toHaveAttribute("data-collection-id", "");
  await home.click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(bar.locator('[aria-current="location"]')).toHaveText("Home");
});

// The root is where "Home" leads from a reel even when the viewer walked in from one of their own
// folders: the breadcrumb names the root, not the folder that happens to predate the reel.
test("Home leads to the root from a reel opened after walking into a folder", async ({ page }) => {
  test.setTimeout(60_000);
  await reelApi(page);
  const bar = page.locator("#collection-bar");
  const home = bar.locator('.collection-crumbs a[data-action="open-collection"]');
  await page.goto("/#/c/own");
  await expect(bar.locator('[aria-current="location"]')).toHaveText("My folder");
  await page.getByRole("button", { name: "Demo Reels", exact: true }).click();
  await expect(page).toHaveURL(/#\/reels$/);
  // On the reel index Home is the root too.
  await expect(home).toHaveAttribute("href", "#/");
  await expect(home).toHaveAttribute("data-collection-id", "");
  await page.locator(`.demo-reel-tile-open[data-collection-id="${reelCollection}"]`).click();
  await expect(page).toHaveURL(new RegExp(`#/c/${reelCollection}$`));
  // Inside the reel it is still the root, not the folder and not the reel.
  await expect(home).toHaveAttribute("href", "#/");
  await expect(home).toHaveAttribute("data-collection-id", "");
  await home.click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(bar.locator('[aria-current="location"]')).toHaveText("Home");
});
