import assert from "node:assert/strict";
import test from "node:test";
import {
  demoReelCardActionsMarkup,
  demoReelDraftRestore,
  demoReelDraftStash,
  demoReelEmptyMarkup,
  demoReelIdleCountdown,
  demoReelIndexMarkup,
  demoReelPath,
  demoReelRerunApi,
  demoReelRerunScope,
  demoReelSettingsMarkup,
  demoReelControlBarMarkup,
  demoReelGaps,
  createReelLoraDialog,
  reelLoraDialogMarkup,
  demoReelToolbarTools,
  expandDemoReelPrompt,
  formatIdleCountdown,
  moveDemoReelSlot,
  normalizeReelIndexSort,
  reelForCollection,
  reelIndexSections,
} from "../src/demo-reels.mjs";
import { createActivityReporter } from "../src/user-activity.mjs";

test("slot prompts expand every subject placeholder literally and slots reorder without edits", () => {
  assert.equal(expandDemoReelPrompt("{subject}, portrait of {subject}", "$& Alpha"), "$& Alpha, portrait of $& Alpha");
  const slots = [{ id: "a", prompt: "first" }, { id: "b", prompt: "second" }];
  assert.deepEqual(moveDemoReelSlot(slots, "b", 0), [slots[1], slots[0]]);
  assert.deepEqual(slots.map((slot) => slot.id), ["a", "b"]);
  assert.equal(moveDemoReelSlot(slots, "b", -1), slots);
  assert.equal(demoReelPath("krea2", "lr1_a"), "/api/demo-reels/krea2/lr1_a");
});

// A reel owns a real collection, so the only question any view asks is "is the collection I am
// reading one of these". Everything below answers that from the index payload alone.
const reels = [
  { library_key: "krea2", lora_identity: "lr1_a", library_label: "Krea 2", label: "Alpha", subject: "alpha", collection_id: "col-a", image_count: 3, image_url: "/api/lora-library/images/lr1_a/content?v=1", can_manage: false },
  { library_key: "krea2", lora_identity: "lr1_b", library_label: "Krea 2", label: "Beta", subject: "beta", collection_id: "col-b", image_count: 0, image_url: null, can_manage: true },
];

test("a collection is a Demo Reel because the index says it is, and never because it was once", () => {
  assert.equal(reelForCollection(reels, "col-b"), reels[1]);
  assert.equal(reelForCollection(reels, "col-c"), null);
  // Home, and any view without a collection, is the viewer's own rather than a reel.
  for (const id of [null, undefined, ""]) assert.equal(reelForCollection(reels, id), null);
  assert.equal(reelForCollection(null, "col-a"), null);
  // A reel that leaves the index - switched off, or its LoRA deleted - stops being one on the
  // next read rather than keeping a view alive that the appliance no longer offers.
  assert.equal(reelForCollection(reels.slice(1), "col-a"), null);
});

const status = ({ entries = [], ...overrides } = {}) => ({
  library_key: "krea2",
  lora_identity: "lr1_a",
  label: "Alpha",
  subject: "alpha",
  collection_id: "col-a",
  slots: [{ id: "s1", title: "Portrait", prompt: "{subject} portrait", resolutions: [] }, { id: "s2", title: "", prompt: "{subject} beside a lake", resolutions: [] }],
  entries: [{ slot_id: "s1", checkpoint_id: "c1", checkpoint_label: "Flux Dev", state: "ready", error: null, generation_id: "g1" }, ...entries],
  status: "generating",
  completed: 2,
  expected: 6,
  paused: false,
  on_demand: false,
  revision: 7,
  demo_reel_enabled: true,
  can_manage: false,
  rating_username: "admin",
  message: null,
  ...overrides,
});

// The narration is gone: no status word, no row per missing picture. The wall draws the gaps, so
// what the bar carries is the collection's name, its group, a count, and the acts.
test("the bar names the collection and counts it, and says nothing about waiting", () => {
  const markup = demoReelControlBarMarkup(status({ can_manage: true }), {
    reel: { group_name: "Characters" },
  });
  assert.match(markup, /demo-reel-bar-name"[^>]*>Alpha</);
  assert.match(markup, /demo-reel-bar-group"[^>]*>Characters</);
  // The count belongs beside the name it describes.
  assert.match(markup, /demo-reel-bar-count"[^>]*>2 of 6</);
  // Nothing narrates the wait: the status word is not drawn at all.
  assert.doesNotMatch(markup, /demo-reel-status-summary/);
  assert.doesNotMatch(markup, /demo-reel-status-entries/);
  assert.doesNotMatch(markup, /generating ·/);
  // A library label would name every LoRA in the appliance, so it is not drawn.
  assert.doesNotMatch(markup, /Krea 2/);
});

test("the gaps are the wall's own emptiness, grouped by the slot that will make them", () => {
  const gaps = demoReelGaps(status({
    entries: [
      { slot_id: "s1", checkpoint_id: "c2", checkpoint_label: "Realvis", state: "queued", error: null, generation_id: null },
      { slot_id: "s2", checkpoint_id: "c1", checkpoint_label: "Flux Dev", state: "blocked", error: "The workflow has no checkpoint input", generation_id: null },
    ],
  }));
  // A slot left unnamed is still the second prompt, which is what a person needs to find it. The
  // slots come back in the settings' order, whether or not they have any picture yet.
  assert.deepEqual(gaps.map((slot) => [slot.title, slot.gaps]), [
    ["Portrait", [{ checkpointId: "c2", checkpointLabel: "Realvis", blocked: false }]],
    ["Prompt 2", [{ checkpointId: "c1", checkpointLabel: "Flux Dev", blocked: true }]],
  ]);
  // An image that is finished is not a gap, and a payload that never arrived has no slots.
  assert.deepEqual(demoReelGaps(status()).map((slot) => slot.gaps.length), [0, 0]);
  assert.deepEqual(demoReelGaps(null), []);
});

test("an administrator gets one control with three positions, the LoRA's acts, and the settings", () => {
  const user = demoReelControlBarMarkup(status());
  assert.doesNotMatch(user, /data-action="demo-reel-/);
  assert.match(user, /demo-reel-bar-note">These images are made by the appliance while the machine is idle\.</);
  const admin = demoReelControlBarMarkup(status({ can_manage: true }), { reel: { group_name: "Characters" } });
  assert.deepEqual([...admin.matchAll(/data-action="(demo-reel-[a-z-]+)"/g)].map((match) => match[1]), [
    "demo-reel-position", "demo-reel-position", "demo-reel-position",
    "demo-reel-edit-lora", "demo-reel-move-group", "demo-reel-delete-lora", "demo-reel-settings",
  ]);
  // The three positions are mutually exclusive, so exactly one is checked and it is the position
  // the appliance is in.
  const checked = (markup) => [...markup.matchAll(/<button[^>]*data-reel-position="([a-z]+)"[^>]*>/g)]
    .filter((match) => match[0].includes('aria-checked="true"'))
    .map((match) => match[1]);
  assert.deepEqual(checked(admin), ["automatic"]);
  assert.deepEqual(checked(demoReelControlBarMarkup(status({ can_manage: true, paused: true }))), ["off"]);
  assert.deepEqual(checked(demoReelControlBarMarkup(status({ can_manage: true, on_demand: true }))), ["now"]);
  // The LoRA's labels carry no trailing ellipsis: these buttons fit their text, and two of the
  // three open an in-panel confirmation rather than another window.
  assert.match(admin, />Edit details</);
  assert.doesNotMatch(admin, />Edit details…</);
  assert.doesNotMatch(admin, />Move to group…</);
  assert.doesNotMatch(admin, />Delete LoRA…</);
  // The server's own explanation of why nothing is happening still travels.
  assert.match(
    demoReelControlBarMarkup(status({ can_manage: true, message: "No workflow has a checkpoint input." })),
    /No workflow has a checkpoint input\./,
  );
  // Nothing read, nothing to say - unless the read itself failed.
  assert.equal(demoReelControlBarMarkup(null), "");
  assert.match(demoReelControlBarMarkup(null, { error: "Demo Reels are disabled." }), /demo-reel-status-message[^>]*>Demo Reels are disabled\.<\/p>/);
});

test("the quiet period counts down on the strip, and only while the automatic wait is what stands in the way", () => {
  assert.equal(formatIdleCountdown(300), "5:00");
  assert.equal(formatIdleCountdown(272), "4:32");
  assert.equal(formatIdleCountdown(0.4), "0:01");
  assert.equal(formatIdleCountdown(0), "0:00");
  assert.equal(formatIdleCountdown(undefined), "0:00");
  // The countdown belongs to the automatic wait: a waiting reel whose remaining time the
  // server sent counts it, and nothing else does - not generating now, not paused, not a
  // payload with no number in it, and not a reel the appliance is already working on.
  assert.equal(demoReelIdleCountdown(status({ status: "waiting", idle_remaining_seconds: 272 })), "4:32");
  assert.equal(demoReelIdleCountdown(status({ status: "waiting", idle_remaining_seconds: 272, on_demand: true })), null);
  assert.equal(demoReelIdleCountdown(status({ status: "waiting", idle_remaining_seconds: 272, paused: true })), null);
  assert.equal(demoReelIdleCountdown(status({ status: "waiting" })), null);
  assert.equal(demoReelIdleCountdown(status({ status: "waiting", idle_remaining_seconds: 0 })), null);
  assert.equal(demoReelIdleCountdown(status({ status: "generating", idle_remaining_seconds: 272 })), null);
  // The countdown is no longer a sentence above the images: it lives in the count's own tooltip,
  // carried by the element the one-second tick moves between polls. It is informational, so it
  // shows to every account reading the reel, not only to the one that can act on it.
  const waiting = status({ status: "waiting", idle_remaining_seconds: 272 });
  const bar = demoReelControlBarMarkup(waiting);
  assert.match(bar, /data-reel-countdown/);
  assert.match(bar, /title="2 of 6 images made · the appliance starts in 4:32"/);
  assert.doesNotMatch(demoReelControlBarMarkup(status({ status: "waiting" })), /data-reel-countdown/);
  assert.match(
    demoReelControlBarMarkup(status({ status: "waiting", idle_remaining_seconds: 272, can_manage: true })),
    /data-reel-countdown/,
  );
});

// The LoRA's details are asked for in one dialog, not in a sequence of browser prompts. The first
// prompt said only "Display title", so a person who came to change the trigger word was asked about
// the title first and could reasonably conclude the button did not do what its label promised.
test("the LoRA dialog asks for the title and the trigger word together, and says what the trigger does", () => {
  const markup = reelLoraDialogMarkup({
    mode: "details",
    label: "Alpha",
    title: "Alpha",
    trigger: "alphA",
  });
  // Both fields are on screen at once, each holding the value it would save.
  assert.match(markup, /name="display_name"[^>]*value="Alpha"/);
  assert.match(markup, /name="trigger_word"[^>]*>alphA</);
  // The consequence of changing the trigger word is read before anything is saved, because the
  // trigger word is part of what an image is.
  assert.match(markup, /\{subject\}/);
  assert.match(markup, /remake this collection's pictures/);
  assert.match(markup, /the display title alone changes nothing about them/);
  assert.match(markup, />Save details</);
  // No browser prompt anywhere in it.
  assert.doesNotMatch(markup, /prompt\(/);
});

test("the move dialog offers the groups as a choice rather than asking for a name to be typed", () => {
  const markup = reelLoraDialogMarkup({
    mode: "move",
    label: "Alpha",
    groups: [
      { id: "uncategorized", name: "Uncategorized" },
      { id: "g1", name: "Characters" },
    ],
    current: "g1",
  });
  assert.match(markup, /<select name="group_id">/);
  assert.match(markup, /value="g1" selected>Characters</);
  // Moving a LoRA changes where its tile sits in the index, and nothing about its images.
  assert.match(markup, /Nothing about its images changes\./);
  assert.doesNotMatch(markup, /name="trigger_word"/);
});

test("an empty reel says whether it is off or merely waiting for an idle period", () => {
  assert.match(demoReelEmptyMarkup(status({ status: "off", demo_reel_enabled: false })), /Demo Reel is off for this LoRA/);
  assert.match(demoReelEmptyMarkup(status({ status: "waiting" })), /No Demo Reel images yet/);
  // A folder the viewer owns offers to have cards moved in; this one belongs to the appliance.
  assert.doesNotMatch(demoReelEmptyMarkup(status()), /move cards in|Generate images here/);
});

test("the index is a wall of LoRAs that leads into the gallery, and says what it cannot show", () => {
  const markup = demoReelIndexMarkup(reels);
  assert.match(markup, /<h2>Demo Reels<\/h2>/);
  // Clicking a tile is opening a collection, which is the only route a reel has.
  assert.match(markup, /class="demo-reel-tile-open" data-action="open-collection" data-collection-id="col-a"/);
  assert.match(markup, /src="\/api\/lora-library\/images\/lr1_a\/content\?v=1"/);
  assert.match(markup, /class="demo-reel-tile-count">3 images<\/span>/);
  assert.match(markup, /class="demo-reel-tile-subject" title="beta">beta<\/span>/);
  // A LoRA without a picture gets its first letter rather than a broken thumbnail.
  assert.match(markup, /class="demo-reel-tile-letter" aria-hidden="true">B<\/span>/);
  assert.match(markup, /data-collection-id="col-b" aria-label="Open the Demo Reel for Beta, 0 images"/);
  // A payload that names no groups is the plain wall: there is nothing to order by, so no
  // choice is offered and nothing is sectioned.
  assert.doesNotMatch(markup, /set-reel-sort/);
  assert.doesNotMatch(markup, /demo-reel-group/);
  const single = demoReelIndexMarkup([{ ...reels[0], image_count: 1 }]);
  assert.match(single, /Open the Demo Reel for Alpha, 1 image"/);
  assert.match(single, /class="demo-reel-tile-count">1 image<\/span>/);
  assert.match(demoReelIndexMarkup([], { status: "loading" }), /Loading Demo Reels/);
  const failed = demoReelIndexMarkup([], { status: "error", message: "Sign in again." });
  assert.match(failed, /Sign in again\./);
  assert.match(failed, /data-action="retry-demo-reels"/);
  const none = demoReelIndexMarkup([]);
  assert.match(none, /No Demo Reels yet/);
  assert.doesNotMatch(none, /demo-reel-tile"/);
});

test("the index opens in the LoRA dialog's group order, and can be asked for the alphabetical wall", () => {
  // The dialog holds Characters ahead of Portraits even though the names sort the other way,
  // which is the whole point: the index follows the dialog, not the alphabet.
  const grouped = [
    { library_key: "krea2", library_label: "Krea 2", lora_identity: "lr1_a", label: "Alpha", subject: "alpha", collection_id: "col-a", image_count: 1, image_url: null, can_manage: false, group_id: "g-portraits", group_name: "Portraits", group_order: 1 },
    { library_key: "krea2", library_label: "Krea 2", lora_identity: "lr1_b", label: "Beta", subject: "beta", collection_id: "col-b", image_count: 0, image_url: null, can_manage: true, group_id: "g-characters", group_name: "Characters", group_order: 0 },
    { library_key: "krea2", library_label: "Krea 2", lora_identity: "lr1_c", label: "Gamma", subject: "gamma", collection_id: "col-c", image_count: 2, image_url: null, can_manage: false, group_id: "uncategorized", group_name: "Uncategorized", group_order: 2 },
  ];
  const markup = demoReelIndexMarkup(grouped);
  // The dialog's order: Characters, then Portraits, then Uncategorized.
  assert.deepEqual(
    [...markup.matchAll(/class="demo-reel-index-group-name">([^<]+)</g)].map((match) => match[1]),
    ["Characters", "Portraits", "Uncategorized"],
  );
  assert.deepEqual(
    [...markup.matchAll(/data-reel-group="([^"]+)"/g)].map((match) => match[1]),
    ["g-characters", "g-portraits", "uncategorized"],
  );
  // Each section counts the reels under it, the way every other section header counts, and the
  // tiles are the same tiles the wall uses.
  assert.match(markup, /data-reel-group="g-characters"[\s\S]*?class="prompt-group-count">1 image</);
  assert.match(markup, /class="demo-reel-tile-open" data-action="open-collection" data-collection-id="col-b"/);
  // The choice is offered beside the heading, with the dialog's order the one that is pressed.
  assert.match(markup, /aria-label="Demo Reel sort order"/);
  assert.match(markup, /data-action="set-reel-sort" data-reel-sort="group" aria-pressed="true"/);
  assert.match(markup, /data-action="set-reel-sort" data-reel-sort="alpha" aria-pressed="false"/);
  // A–Z keeps every tile and drops the headings, and says which order is now pressed.
  const wall = demoReelIndexMarkup(grouped, { sort: "alpha" });
  assert.doesNotMatch(wall, /demo-reel-group"/);
  assert.match(wall, /data-reel-sort="group" aria-pressed="false"/);
  assert.match(wall, /data-reel-sort="alpha" aria-pressed="true"/);
  assert.match(wall, /class="demo-reel-tile-open" data-action="open-collection" data-collection-id="col-c"/);
  // Within a group the LoRAs stay alphabetical, as the server lists them.
  const renamed = grouped.map((reel) => (reel.label === "Alpha"
    ? { ...reel, label: "Aaa", group_id: "g-portraits" }
    : reel));
  const sections = reelIndexSections(renamed);
  assert.equal(sections.find((section) => section.groupId === "g-portraits").items[0].label, "Aaa");
  // Two families label each section with its family, so groups of the same name stay apart and
  // the families keep the alphabetical order the wall already uses.
  const twoFamilies = demoReelIndexMarkup([
    grouped[1],
    { ...grouped[1], library_key: "other", library_label: "Other", collection_id: "col-d" },
  ]);
  assert.deepEqual(
    [...twoFamilies.matchAll(/class="demo-reel-index-group-name">([^<]+)</g)].map((match) => match[1]),
    ["Krea 2 · Characters", "Other · Characters"],
  );
  // An entry that names no group at all is not lost: it joins Uncategorized rather than vanish.
  const nameless = demoReelIndexMarkup(grouped.map((reel, index) => (index === 0
    ? { ...reel, group_id: undefined, group_name: undefined, group_order: undefined }
    : reel)));
  assert.match(nameless, /data-reel-library="krea2" data-reel-group="uncategorized"[^>]*aria-label="Uncategorized, 2 images/);
});

test("the section order follows the dialog: libraries alphabetical, groups by their held order", () => {
  const reel = (overrides) => ({
    library_key: "krea2", library_label: "Krea 2", lora_identity: "x", label: "Alpha", subject: "alpha",
    collection_id: "col", image_count: 0, image_url: null, can_manage: false,
    group_id: "g", group_name: "G", group_order: 0,
    ...overrides,
  });
  const sections = reelIndexSections([
    reel({ lora_identity: "b", label: "Later", group_id: "g-later", group_name: "Later", group_order: 2 }),
    reel({ lora_identity: "a", label: "Alpha", group_id: "g-first", group_name: "First", group_order: 0 }),
    reel({ library_key: "aaa", library_label: "Aaa family", lora_identity: "c", label: "Gamma", group_id: "g-aaa", group_name: "AAA", group_order: 1 }),
    reel({ lora_identity: "d", label: "Delta", group_id: "g-first", group_name: "First", group_order: 0 }),
  ]);
  // The family that sorts first leads; within it the dialog's order decides, not the alphabet;
  // reels of one group stay together, alphabetical inside it.
  assert.deepEqual(sections.map((section) => [section.libraryLabel, section.groupName, section.items.map((item) => item.label)]), [
    ["Aaa family", "AAA", ["Gamma"]],
    ["Krea 2", "First", ["Alpha", "Delta"]],
    ["Krea 2", "Later", ["Later"]],
  ]);
  // An entry without a group name or order lands in Uncategorized instead of disappearing.
  const fallback = reelIndexSections([reel({ group_id: undefined, group_name: undefined, group_order: undefined })]);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].groupName, "Uncategorized");
  assert.equal(fallback[0].groupOrder, Number.MAX_SAFE_INTEGER);
});

test("the sort choice normalizes to the dialog's order, which is the default", () => {
  assert.equal(normalizeReelIndexSort("alpha"), "alpha");
  assert.equal(normalizeReelIndexSort("group"), "group");
  assert.equal(normalizeReelIndexSort("checkpoints"), "group");
  assert.equal(normalizeReelIndexSort(""), "group");
  assert.equal(normalizeReelIndexSort(undefined), "group");
  assert.equal(normalizeReelIndexSort(null), "group");
});

const reelGeneration = (manage) => ({
  id: "g",
  status: "succeeded",
  workflow_display_name: "Workflow",
  checkpoint_label: "A model",
  checkpoint_id: "checkpoint",
  is_favorite: false,
  recall_available: true,
  image_count: 1,
  artifact_count: 1,
  final_artifact_count: 1,
  expected_width: 1024,
  expected_height: 768,
  accepted_at: "2026-01-01T00:00:00+00:00",
  display_artifact: { id: "artifact", kind: "image", content_url: "/image", thumbnail_url: "/thumb" },
  demo_reel: { can_manage: manage },
});

test("a reel card is a gallery card, and it can still be selected", () => {
  const user = demoReelCardActionsMarkup(reelGeneration(false));
  for (const action of ["open-detail", "toggle-favorite", "recall"]) {
    assert.match(user, new RegExp(`data-action="${action}" data-generation-id="g"`));
  }
  assert.match(user, /class="download-button" href="\/image" download/);
  // Selection is what the toolbar's favorite, download and copy depend on, so the row that
  // replaced the gallery's own has to keep the checkbox the selection module looks for.
  assert.match(user, /class="card-select-button" data-action="select-gallery-card" data-generation-id="g" role="checkbox" aria-checked="false" aria-label="Select image card"/);
  assert.match(user, /data-action="rerun-generation" data-generation-id="g"/);
  // Retiring an image every account is looking at, and asking for a replacement, is the
  // appliance owner's call rather than a viewer's.
  assert.doesNotMatch(user, /data-action="reel-regenerate"|delete-generation-button/);
  const admin = demoReelCardActionsMarkup(reelGeneration(true), { canManage: true });
  assert.match(admin, /data-action="reel-regenerate" data-generation-id="g"/);
  assert.match(admin, /class="delete-generation-button"/);
  // Copying a shared image into your own folder happens through the selection, not the card.
  for (const action of ["copy", "move"]) assert.doesNotMatch(user, new RegExp(`data-action="${action}"`));
});

test("browsing a reel stops offering the tools that would move what everyone is reading", () => {
  assert.deepEqual(demoReelToolbarTools(null), { push: true, move: true, remove: true });
  assert.deepEqual(demoReelToolbarTools(reels[0]), { push: false, move: false, remove: false });
  // Deleting a reel's images is the appliance owner's act on the reel itself — it leaves the
  // reel for every account and asks for replacements — so an administrator is offered the tool,
  // and it travels the reel's own actions route. Everybody else keeps the personal tools' fate:
  // nothing moves and nothing deletes what everyone is reading.
  assert.deepEqual(demoReelToolbarTools(reels[0], true), { push: false, move: false, remove: true });
  assert.deepEqual(demoReelToolbarTools(reels[1], true), { push: false, move: false, remove: true });
  // Even an administrator browsing the reel uses the settings for moving, not the toolbar.
  assert.deepEqual(demoReelToolbarTools(reels[1]).move, false);
  assert.deepEqual(demoReelToolbarTools(reels[1], true).move, false);
});

test("a reel's Prompt Re-run names the reel, and its own scope is what the personal route expects", () => {
  assert.deepEqual(demoReelRerunScope(reels[1]), { library_key: "krea2", lora_identity: "lr1_b" });
  assert.equal(demoReelRerunScope(null), null);
  const seen = [];
  const api = (path, options) => { seen.push([path, JSON.parse(options.body)]); return Promise.resolve({}); };
  const wrapped = demoReelRerunApi(api);
  void wrapped("/api/gallery/prompt-rerun/preview", { body: JSON.stringify({ generation_ids: ["g"], collection_ids: [], demo_reel: demoReelRerunScope(reels[0]) }) });
  assert.equal(seen[0][0], "/api/demo-reels/krea2/lr1_a/prompt-rerun/preview");
  assert.deepEqual(seen[0][1], { generation_ids: ["g"], collection_ids: [] });
  // A personal selection keeps the personal preview route, and keeps its scope with it.
  void wrapped("/api/gallery/prompt-rerun/preview", { body: JSON.stringify({ generation_ids: ["g"], collection_ids: [], scope: { favorites_only: true } }) });
  assert.equal(seen[1][0], "/api/gallery/prompt-rerun/preview");
  assert.deepEqual(seen[1][1].scope, { favorites_only: true });
});

test("a reel closes the LoRA dialog without losing the selections made in it", () => {
  const context = { sourceKey: "library-krea2", control: { id: "library" }, publicationRevision: { publication_id: "p1", workflow_sha256: "w1", api_sha256: "a1", manifest_sha256: "m1" } };
  const draft = { ...context, values: [{ id: "lr1_a", strength: 1.2 }], memory: { lr1_a: 0.8 } };
  const stash = demoReelDraftStash(draft);
  // Coming back to the same workflow, control and publication hands the draft straight back.
  assert.deepEqual(demoReelDraftRestore(stash, context), { values: [{ id: "lr1_a", strength: 1.2 }], memory: { lr1_a: 0.8 } });
  // The stash is a copy: the dialog keeps mutating its own values in the meantime.
  draft.values[0].strength = 0.1;
  assert.deepEqual(demoReelDraftRestore(stash, context).values, [{ id: "lr1_a", strength: 1.2 }]);
  // Any of the three things the selections belong to having changed means they are not these
  // selections any more, and applying a stranger's stack is worse than losing them.
  assert.equal(demoReelDraftRestore(stash, { ...context, sourceKey: "panel" }), null);
  assert.equal(demoReelDraftRestore(stash, { ...context, control: { id: "loras" } }), null);
  assert.equal(demoReelDraftRestore(stash, { ...context, publicationRevision: { ...context.publicationRevision, workflow_sha256: "w2" } }), null);
  assert.equal(demoReelDraftRestore(null, context), null);
  assert.equal(demoReelDraftStash({ values: [] }), null);
});

test("settings keep random seeds implicit and offer independent prompt save and cancel", () => {
  const markup = demoReelSettingsMarkup({ slots: [{ id: "s", title: "", prompt: "{subject}" }], recipes: { krea2: { source_key: "source", strength: 1, parameters: {} } }, strengths: {}, libraries: [{ key: "krea2", label: "Krea", sources: [{ source_key: "source", label: "Workflow" }] }] }, { source: { interface: { inputs: [{ id: "seed", type: "seed" }, { id: "width", type: "integer", semantic_role: "width", default: 512 }] } } });
  assert.doesNotMatch(markup, /data-demo-parameter="seed"/);
  assert.match(markup, /new random seed/);
  assert.match(markup, /data-demo-slot-handle/);
  assert.match(markup, /data-demo-action="cancel-settings"/);
  assert.match(markup, /data-demo-resolution="width"/);
});

// The shared document describes what every reel has in common. "Generate now" is not one of those
// things — it is a request about one collection — so the document carries only the appliance's own
// pause switch, and the help says where the other one went.
test("the settings carry the appliance's pause switch and point at the reel for generate now", () => {
  const config = { slots: [], recipes: {}, strengths: {}, libraries: [] };
  const markup = demoReelSettingsMarkup(config, {}, {}, []);
  assert.match(markup, /<label class="switch demo-reel-pause">/);
  assert.match(markup, /id="demo-reel-paused" data-demo-paused\s*\/>/);
  // There is no second switch to contradict the first, and nothing left that claims one.
  assert.doesNotMatch(markup, /data-demo-generate-now/);
  assert.doesNotMatch(markup, /<em>Generate now<\/em>/);
  // The help says what pausing does and where the per-collection request lives, because a control
  // somebody cannot find is a control somebody leaves alone.
  assert.match(markup, /Pausing stops new images for every reel until someone resumes it\./);
  assert.match(markup, /open a reel and choose <strong>Now<\/strong> on its control bar\./);
  // The dialog's explanation of how generation happens no longer promises an immediate door here.
  assert.match(markup, /Images appear after everyone has been idle for \d+ minutes\./);
});

test("every action the settings markup emits is one the editor dispatches", () => {
  const config = {
    slots: [{ id: "a", title: "Portrait", prompt: "{subject} portrait" }, { id: "b", title: "", prompt: "{subject} beside a lake" }],
    recipes: {},
    strengths: {},
    libraries: [],
  };
  const markup = demoReelSettingsMarkup(config, {}, {}, []);
  // The dispatcher in createDemoReelSettings matches on the emitted name, so a header drawing
  // data-demo-action="slot-slot-up" renders a button that does nothing when clicked.
  const actions = [...new Set([...markup.matchAll(/data-demo-action="([a-z-]+)"/g)].map((match) => match[1]))].sort();
  assert.deepEqual(actions, ["cancel-settings", "slot-add", "slot-delete", "slot-down", "slot-up"]);
  // Each slot gets reorder buttons, disabled at the ends it cannot pass, and one delete.
  assert.match(markup, /data-demo-action="slot-up" data-demo-id="a" aria-label="Move slot 1 up" title="Move slot 1 up" disabled>/);
  assert.match(markup, /data-demo-action="slot-down" data-demo-id="a" aria-label="Move slot 1 down" title="Move slot 1 down">/);
  assert.match(markup, /data-demo-action="slot-down" data-demo-id="b" aria-label="Move slot 2 down" title="Move slot 2 down" disabled>/);
  assert.equal([...markup.matchAll(/data-demo-action="slot-delete"/g)].length, config.slots.length);
  // Duplicating a slot was an option nobody used; it is gone rather than merely hidden.
  assert.doesNotMatch(markup, /slot-slot-|data-demo-action="slot-duplicate"|Duplicate slot/);
});

test("settings pick one checkpoint for every LoRA picture and say what it does not change", () => {
  const details = { source: { interface: { inputs: [] } } };
  const config = (thumbnail_checkpoint_id) => ({
    slots: [],
    recipes: { krea2: { source_key: "source", strength: 1, parameters: {} } },
    strengths: {},
    thumbnail_checkpoint_id,
    thumbnail_checkpoint_choices: [{ id: "lr1_a", label: "Flux Dev" }, { id: "lr1_b", label: "Realvis" }],
    libraries: [{ key: "krea2", label: "Krea", sources: [{ source_key: "source", label: "Workflow" }] }],
  });

  const automatic = demoReelSettingsMarkup(config(null), details);
  assert.match(automatic, /<option value="" selected>Automatic · highest-ranked checkpoint<\/option>/);
  assert.match(automatic, /<option value="lr1_a" >Flux Dev<\/option>/);
  assert.match(automatic, /LoRA pictures use the highest-ranked checkpoint, unless a first-slot image is favorited/);

  const chosen = demoReelSettingsMarkup(config("lr1_b"), details);
  assert.match(chosen, /<option value="lr1_b" selected>Realvis<\/option>/);
  assert.doesNotMatch(chosen, /<option value="" selected>/);
  assert.match(chosen, /LoRA pictures use Realvis/);
  // The choice moves pictures only: it is stated next to what keeps happening regardless.
  assert.match(chosen, /A checkpoint ticked there gets one image per prompt slot/);
  assert.match(chosen, /A favorited first-slot image always supplies that LoRA's picture instead/);

  // A saved checkpoint that can no longer be chosen — downgraded out of A/B, or gone from the
  // installed workflows — is reported as what it is, not quietly shown as Automatic.
  const unavailable = demoReelSettingsMarkup(config("lr1_gone"), details);
  assert.match(unavailable, /<option value="lr1_gone" selected>lr1_gone · no longer available<\/option>/);
  assert.doesNotMatch(unavailable, /Automatic · highest-ranked checkpoint/);
  assert.match(unavailable, /LoRA pictures use lr1_gone, which is no longer available/);
});

test("settings say which checkpoints are developed and let the list be chosen", () => {
  const details = { source: { interface: { inputs: [] } } };
  const choices = [
    { id: "lr1_a", label: "Moody Krea2 V5 BF16", tier: "A", library_label: "Krea 2", images: 6, note: null },
    { id: "lr1_b", label: "Moody Krea2 V4 INT8", tier: "A", library_label: "Krea 2", images: 6, note: null },
    { id: "lr1_c", label: "Flux Realism Engine", tier: "B", library_label: "Flux Dev", images: 0, note: null },
  ];
  const settings = (qualifying_checkpoint_ids, thumbnail_checkpoint_id = null) => demoReelSettingsMarkup({
    slots: [{ id: "s", title: "", prompt: "{subject}" }],
    recipes: { krea2: { source_key: "source", strength: 1, parameters: {} } },
    strengths: {},
    rating_username: "admin",
    thumbnail_checkpoint_id,
    thumbnail_checkpoint_choices: choices,
    qualifying_checkpoint_ids,
    libraries: [{ key: "krea2", label: "Krea", sources: [{ source_key: "source", label: "Workflow" }] }],
  }, details);

  // The automatic state is a meaning rather than an empty list, it says so, and it has nothing to
  // restore because there is nothing to restore to.
  const automatic = settings(null);
  assert.match(automatic, /Develop these checkpoints/);
  assert.match(automatic, /3 of 3 selected · 3 images per LoRA/);
  assert.match(automatic, /Automatic · every checkpoint admin ranks A or B, including any graded later/);
  assert.match(automatic, /data-demo-action="checkpoint-auto"[^>]*hidden/);
  assert.equal([...automatic.matchAll(/data-demo-checkpoint="[^"]+"[^>]*checked/g)].length, 3);

  // A chosen list is named as one, its count follows its ticks, and the way back is offered.
  const chosen = settings(["lr1_a", "lr1_c"]);
  assert.match(chosen, /2 of 3 selected · 2 images per LoRA/);
  assert.match(chosen, /Your choice · only the checkpoints ticked below are developed/);
  assert.match(chosen, /Restore automatic · every A and B checkpoint/);
  assert.match(chosen, /data-demo-checkpoint="lr1_b" aria-label="Moody Krea2 V4 INT8, tier A, Krea 2" \/>/);
  assert.match(chosen, /row is-off">[\s\S]*?Flux Realism Engine/);
  // A ticked row says what it already has, including having nothing yet — which is a queue
  // position, not a failure.
  assert.match(chosen, /6 images/);
  assert.match(chosen, /nothing yet · next in the queue/);
  assert.match(chosen, /class="demo-reel-checkpoint-tier" data-tier="B">B</);
  assert.match(chosen, /class="demo-reel-checkpoint-family">Flux Dev</);
  const actions = [...new Set([...chosen.matchAll(/data-demo-action="(checkpoint-[a-z]+)"/g)].map((match) => match[1]))].sort();
  assert.deepEqual(actions, ["checkpoint-all", "checkpoint-auto", "checkpoint-none"]);

  // An empty list is the destructive one, and reads that way before anything is saved.
  const none = settings([]);
  assert.match(none, /0 of 3 selected · 0 images per LoRA/);
  assert.match(none, /demo-reel-checkpoints-state is-empty/);
  assert.match(none, /every existing Demo Reel image is removed for everyone/);

  // A row the server knows is producing nothing says why, in its own words rather than the
  // frontend guessing which of two reasons it is.
  const blocked = demoReelSettingsMarkup({
    slots: [], recipes: {}, strengths: {}, thumbnail_checkpoint_choices: [
      { id: "lr1_a", label: "Moody Krea2 V5 BF16", tier: "A", library_label: "Krea 2", images: 6, note: null },
      { id: "lr1_d", label: "Flux Dev 1.1 Hires", tier: "B", library_label: "Flux Dev", images: 0, note: "not in the selected workflow" },
    ],
    libraries: [],
  }, details);
  assert.match(blocked, /demo-reel-checkpoint-note is-problem">not in the selected workflow</);
  assert.doesNotMatch(blocked, /nothing yet/);
  // Nothing graded A or B is nothing to choose, and the grading choice below already says that.
  assert.doesNotMatch(
    demoReelSettingsMarkup({ slots: [], recipes: {}, strengths: {}, thumbnail_checkpoint_choices: [], libraries: [] }, details),
    /Develop these checkpoints/,
  );

  // A checkpoint left out has no image to be a picture, so the picker stops offering it and the
  // facts say which of the two reasons a saved choice has for not working.
  const leftOut = settings(["lr1_a"], "lr1_c");
  assert.match(leftOut, /<option value="lr1_c" selected>Flux Realism Engine · not being developed<\/option>/);
  assert.match(leftOut, /LoRA pictures use Flux Realism Engine, which is not being developed/);
  assert.match(leftOut, /demo-reel-checkpoint-picture" data-stale>/);
  assert.match(settings(["lr1_c"], "lr1_c"), /<option value="lr1_c" selected>Flux Realism Engine<\/option>/);
  assert.match(settings(["lr1_c"], "lr1_c"), /demo-reel-checkpoint-picture">/);
});

test("a LoRA's strength override belongs to the family that replaces it, and an unconfigured family still opens", () => {
  const context = { libraryKey: "krea2", identity: "lr1_a", label: "Alpha", subject: "Alpha" };
  const details = { source: { interface: { inputs: [] } } };
  const config = (recipes, strengths = {}) => ({ slots: [], recipes, strengths, libraries: [{ key: "krea2", label: "Krea", sources: [{ source_key: "source", label: "Workflow" }] }] });
  const enabled = demoReelSettingsMarkup(config({ krea2: { source_key: "source", strength: 0.8, parameters: {} } }, { krea2: { lr1_a: 1.4 } }), details, context);
  assert.match(enabled, /data-demo-lora-strength[^>]*value="1.4"/);
  assert.match(enabled, /every other LoRA in Krea uses 0\.8/);
  // A family nobody has enabled yet has no strength to replace; opening the editor
  // from a LoRA still has to draw it as off rather than fail.
  const disabled = demoReelSettingsMarkup(config({}), details, context);
  assert.match(disabled, /no images are generated for this family/);
  assert.doesNotMatch(disabled, /data-demo-lora-strength/);
});

test("recipe settings explain the workflow's own controls and mark what differs from its defaults", () => {
  const detail = { interface: { inputs: [
    { id: "prompt", type: "string", label: "Prompt", semantic_role: "positive_prompt", group: "Basic", order: 1 },
    { id: "loras", type: "lora_stack", label: "LoRAs", group: "Basic", order: 2, items: [] },
    { id: "seed", type: "seed", label: "Seed", group: "Basic", order: 3 },
    { id: "checkpoint", type: "choice", label: "Checkpoint", semantic_role: "model", group: "Basic", order: 4, default: "a", choices: [{ value: "a", label: "A" }] },
    { id: "steps", type: "integer", label: "Steps", group: "Basic", order: 5, default: 20, minimum: 1, maximum: 50, description: "More steps cost more time." },
    { id: "clip_skip", type: "integer", label: "CLIP skip", advanced: true, group: "Advanced", order: 6, default: -2 },
  ] } };
  const config = {
    slots: [],
    strengths: { krea2: { lr1: 1.2 } },
    recipes: { krea2: { source_key: "source", strength: 0.85, parameters: { steps: 34, clip_skip: -2 } } },
    thumbnail_checkpoint_choices: [{ id: "lr1_a", label: "Moody V5", tier: "A", library_label: "Krea 2", images: 1, note: null }],
    libraries: [{ key: "krea2", label: "Krea 2", sources: [{ source_key: "source", label: "Moody" }] }],
  };
  const markup = demoReelSettingsMarkup(config, { source: detail }, { libraryKey: "krea2", identity: "lr1", label: "Alpha", subject: "alpha" }, []);
  // Controls come from the workflow's own renderer, descriptions included.
  assert.match(markup, /data-control-id="steps"/);
  assert.match(markup, /More steps cost more time\./);
  // Checkpoints are chosen on their own card, so that control is explained, not offered.
  assert.doesNotMatch(markup, /data-control-id="checkpoint"/);
  assert.match(markup, /Checkpoint<\/strong><span>one image for each checkpoint ticked below/);
  assert.match(markup, /data-demo-details="advanced-krea2"/);
  // Only a value that differs from the published default is flagged, and it can be undone.
  assert.match(markup, /class="demo-reel-control is-changed"/);
  assert.match(markup, /Restore workflow default 20/);
  assert.doesNotMatch(markup, /Restore workflow default -2/);
  assert.match(markup, /1 setting differs from the workflow defaults/);
  assert.match(markup, /Krea 2 on \(strength 0\.85\)/);
  // A single LoRA's override sits with the family strength it overrides, not at
  // the top of a dialog that is otherwise shared by every LoRA.
  assert.match(markup, /data-demo-recipe="krea2"[^]*?data-demo-lora-strength[^]*?value="1\.2"/);
  assert.match(markup, /Alpha · strength/);
  assert.doesNotMatch(markup, /data-demo-action="reload-settings"|data-demo-action="slot-insert"|class="demo-reel-subject"/);
  assert.match(markup, /<p class="demo-reel-notice form-error" role="alert" data-demo-settings-error hidden>/);
  assert.doesNotMatch(markup, /Preview: /);
  assert.match(demoReelSettingsMarkup({ ...config, error: "Enter a prompt for every slot." }, { source: detail }, {}, []), /data-demo-settings-error>Enter a prompt for every slot\./);
});

test("settings report shared generation progress and pause state", () => {
  const config = { slots: [], recipes: {}, progress: { completed: 2, expected: 8, states: { running: 1 } } };
  assert.match(demoReelSettingsMarkup(config), /2 of 8 images complete · generating/);
  assert.match(demoReelSettingsMarkup({ ...config, paused: true }), /2 of 8 images complete · paused/);
});

test("activity sends immediately after quiet time, coalesces bursts, and ignores unauthenticated input", async () => {
  let now = 0, sends = 0, ready = false;
  const scheduled = new Map(); let next = 0;
  const reporter = createActivityReporter({ send: async () => { sends++; }, ready: () => ready, now: () => now, schedule: (fn) => { scheduled.set(++next, fn); return next; }, cancel: (id) => scheduled.delete(id) });
  reporter.activity(); assert.equal(sends, 0);
  ready = true; reporter.activity(); await Promise.resolve(); assert.equal(sends, 1);
  reporter.activity(); reporter.activity(); assert.equal(sends, 1);
  now = 5000;
  for (const [id, fn] of [...scheduled]) { scheduled.delete(id); await fn(); }
  assert.equal(sends, 2);
  now = 305000; reporter.activity(); await Promise.resolve(); assert.equal(sends, 3);
  reporter.dispose();
});
