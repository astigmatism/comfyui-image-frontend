import assert from "node:assert/strict";
import test from "node:test";
import { checkpointGroupKey, checkpointGroupLabel, checkpointGroupsMarkup, checkpointInventoryUrl, checkpointRuns, checkpointSelectionNotice, checkpointSelectionReport, checkpointSelectionScope, checkpointSelectionSummary } from "../src/gallery-checkpoints.mjs";
import { galleryMarkup } from "../src/render.mjs";

const card = (id, checkpointId, label, acceptedAt, workflow = "Moody Krea2 v1") => ({
  id,
  checkpoint_id: checkpointId,
  checkpoint_label: label,
  workflow_display_name: workflow,
  accepted_at: acceptedAt,
  status: "succeeded",
  expected_width: 512,
  expected_height: 512,
});
const FIRST = `cp1_${"a".repeat(64)}`;
const SECOND = `cp1_${"b".repeat(64)}`;
const cardMarkup = (generation) => `<i data-card="${generation.id}"></i>`;

test("a checkpoint section is one model, and neither renaming nor republishing splits it", () => {
  // The identity comes from the workflow's private checkpoint binding, so the same model under a new
  // workflow name, or under a name one workflow republished with, stays one section. The newest card
  // names it, which is what the model is called now.
  const runs = checkpointRuns([
    card("new", FIRST, "Realism V2.5", "2026-09-03T00:00:00Z", "Portrait v3"),
    card("old", FIRST, "Realism V2.5 (NVFP4)", "2026-09-01T00:00:00Z", "Portrait v2"),
    card("other", SECOND, "Utopic World V4.0", "2026-09-02T00:00:00Z", "Portrait v2"),
  ]);
  assert.deepEqual(runs.map((section) => section.key), [FIRST, SECOND]);
  assert.deepEqual(runs[0].items.map((item) => item.id), ["new", "old"]);
  assert.equal(checkpointGroupLabel(runs[0].items), "Realism V2.5");
});

test("two checkpoints inside one workflow name are two sections", () => {
  // The case a folder of a checkpoint sweep is made of: one published workflow, many models. The
  // workflow name cannot tell them apart, and does not try to.
  const runs = checkpointRuns([
    card("a", FIRST, "Realism V2.5", "2026-09-05T00:00:00Z"),
    card("b", SECOND, "Utopic World V4.0", "2026-09-04T00:00:00Z"),
    card("c", FIRST, "Realism V2.5", "2026-09-03T00:00:00Z"),
  ]);
  assert.deepEqual(runs.map((section) => section.key), [FIRST, SECOND]);
  assert.deepEqual(runs[0].items.map((item) => item.id), ["a", "c"]);
});

test("generations with no recorded checkpoint share one section that admits it", () => {
  // Nothing is guessed from a workflow name here: an absent identity and an empty one are the same
  // absence, and the section says so instead of naming a model it does not know.
  const runs = checkpointRuns([
    card("paint-2", null, "Realism V2.5", "2026-09-05T00:00:00Z", "Legacy Paint"),
    card("sketch", "", "Utopic World V4.0", "2026-09-04T00:00:00Z", "Legacy Sketch"),
    card("paint-1", null, "Realism V2.5", "2026-09-03T00:00:00Z", "Legacy Paint"),
  ]);
  assert.deepEqual(runs.map((section) => section.key), ["unkeyed"]);
  assert.deepEqual(runs[0].items.map((item) => item.id), ["paint-2", "sketch", "paint-1"]);
  assert.equal(checkpointGroupLabel(runs[0].items), "No checkpoint recorded");
  assert.equal(checkpointGroupKey({ checkpoint_id: "" }), "unkeyed");
  assert.equal(checkpointGroupKey({}), "unkeyed");
  // A checkpoint that is identified but unnamed still gets a name that is not a guess.
  assert.equal(checkpointGroupLabel([card("x", FIRST, "   ", "2026-09-01T00:00:00Z")]), "Unnamed checkpoint");
});

test("sections order by their newest generation and rise as more history loads", () => {
  const before = checkpointRuns([
    card("recent-b", SECOND, "B", "2026-09-09T00:00:00Z"),
    card("old-a-1", FIRST, "A", "2026-09-08T00:00:00Z"),
    card("old-a-2", FIRST, "A", "2026-09-07T00:00:00Z"),
  ]);
  assert.deepEqual(before.map((section) => section.key), [SECOND, FIRST]);
  // Loading an older page adds a card to the section it belongs to; the section itself only
  // changes when a newer member arrives, which is why scrolling never reorders the whole view.
  const after = checkpointRuns([
    ...before.flatMap((section) => section.items),
    card("newest-a", FIRST, "A", "2026-09-10T00:00:00Z"),
  ]);
  assert.deepEqual(after.map((section) => section.key), [FIRST, SECOND]);
  assert.deepEqual(after[0].items.map((item) => item.id), ["newest-a", "old-a-1", "old-a-2"]);
});

test("a checkpoint section states the server's count and never borrows prompt controls", () => {
  const generations = [
    card("one", FIRST, "Realism V2.5", "2026-09-02T00:00:00Z"),
    card("two", FIRST, "Realism V2.5", "2026-09-01T00:00:00Z"),
  ];
  const partial = checkpointGroupsMarkup(generations, cardMarkup, { counts: new Map([[FIRST, 26]]) });
  assert.ok(partial.includes(`data-checkpoint-group="${FIRST}"`));
  assert.match(partial, /data-group-count="26"/);
  assert.match(partial, /26 generations<span class="checkpoint-group-loaded">2 of 26 loaded/);
  assert.ok(partial.includes(`data-checkpoint-toggle="${FIRST}"`));
  assert.ok(partial.includes(`data-checkpoint-select="${FIRST}"`));
  // Prompt history belongs to the By Prompt layout: a checkpoint header says which model, not which
  // prompt, so nothing here can be mistaken for the diff control.
  assert.doesNotMatch(partial, /Prompt changes|data-group-changes|data-prompt-group=|Select group/);
  const exact = checkpointGroupsMarkup(generations, cardMarkup, { counts: new Map([[FIRST, 2]]) });
  assert.doesNotMatch(exact, /checkpoint-group-loaded/);
  // A count that has not arrived, or that lost a race with a deletion, never claims less than the
  // cards on screen.
  assert.match(checkpointGroupsMarkup(generations, cardMarkup, {}), /data-group-count="2"/);
  assert.match(checkpointGroupsMarkup(generations, cardMarkup, { counts: new Map([[FIRST, 1]]) }), /data-group-count="2"/);
});

test("collapse keeps the header and its selection control while hiding only the cards", () => {
  const generations = [card("one", FIRST, "Realism V2.5", "2026-09-02T00:00:00Z")];
  const closed = checkpointGroupsMarkup(generations, cardMarkup, { counts: new Map(), collapsed: new Set([FIRST]) });
  assert.ok(closed.includes(`data-checkpoint-toggle="${FIRST}" aria-expanded="false"`));
  assert.ok(closed.includes(`id="checkpoint-cards-${FIRST}" hidden`));
  assert.ok(closed.includes(`data-checkpoint-select="${FIRST}"`));
  // Collapse hides the grid rather than dropping the cards, so a collapsed checkpoint still holds its
  // loaded thumbnails and their selection, exactly as a collapsed prompt group does.
  assert.match(closed, /<div class="prompt-group-grid"[^>]*hidden><i data-card="one"/);
});

test("a checkpoint label is text, never markup", () => {
  const nasty = card("one", FIRST, '<img src=x onerror="alert(1)">', "2026-09-02T00:00:00Z");
  const markup = checkpointGroupsMarkup([nasty], cardMarkup, {});
  assert.doesNotMatch(markup, /<img src=x/);
  assert.match(markup, /&lt;img src=x/);
});

test("the By Checkpoint layout keeps folder tiles above its sections and one grid per section", () => {
  const collections = [{ id: "folder", name: "Studies", parent_id: null, generation_count: 3 }];
  const markup = galleryMarkup([card("one", FIRST, "Realism V2.5", "2026-09-02T00:00:00Z")], {
    collections,
    galleryLayout: "checkpoints",
    checkpointGroups: { counts: new Map(), collapsed: new Set() },
  });
  assert.ok(
    markup.indexOf('data-collection-id="folder"') < markup.indexOf(`data-checkpoint-group="${FIRST}"`),
    "folder tiles stay above the generations of the open view",
  );
  assert.equal((markup.match(/class="prompt-group-grid"/g) || []).length, 1);
  // A filtered view lists generation cards only — the app withholds the folder tiles it would
  // otherwise pass — and the sections carry on regardless.
  const filtered = galleryMarkup([card("one", FIRST, "Realism V2.5", "2026-09-02T00:00:00Z")], {
    collections: [],
    favoritesMode: "favorites",
    galleryLayout: "checkpoints",
    checkpointGroups: { counts: new Map(), collapsed: new Set() },
  });
  assert.doesNotMatch(filtered, /collection-grid/);
  assert.ok(filtered.includes(`data-checkpoint-group="${FIRST}"`));
});

test("one checkpoint's requests name it beside the view's own filters", () => {
  const state = { currentCollectionId: "studies", favoritesMode: "unfavorited" };
  const url = new URL(checkpointInventoryUrl(state, "unkeyed"), "https://frontend.invalid");
  assert.equal(url.pathname, "/api/gallery/items");
  assert.equal(url.searchParams.get("collection_id"), "studies");
  assert.equal(url.searchParams.get("unfavorited_only"), "true");
  assert.equal(url.searchParams.get("checkpoint_key"), "unkeyed");
  assert.deepEqual(checkpointSelectionScope(state, FIRST), {
    collection_id: "studies",
    favorites_only: false,
    unfavorited_only: true,
    checkpoint_key: FIRST,
  });
});

const selectorFor = (choices) => ({ parameter_id: "checkpoint", label: "Checkpoint", default: choices[0]?.value, choices });

test("a selection's checkpoints are matched by identity, across the workflows that offered them", () => {
  // The images were made by two workflows; the panel's workflow offers one of those models under a
  // choice of its own. The identity is what survives a workflow switch, so it is what matches.
  const report = checkpointSelectionReport(
    [
      card("new", FIRST, "Realism V2.5 (NVFP4)", "2026-09-05T00:00:00Z", "Portrait v2"),
      card("old", FIRST, "Realism V2.5", "2026-09-01T00:00:00Z", "Portrait v3"),
      card("elsewhere", SECOND, "Utopic World V4.0", "2026-09-03T00:00:00Z", "Moody Krea2 v1"),
    ],
    selectorFor([
      { value: "other-model", label: "Something else", checkpoint_id: `cp1_${"c".repeat(64)}` },
      { value: "realism", label: "Realism V2.5", checkpoint_id: FIRST },
    ]),
  );
  assert.deepEqual(report.values, ["realism"]);
  assert.equal(report.matchedCards, 2);
  assert.equal(report.unkeyed, 0);
  // The model the workflow does not offer is named by the newest image that used it, and the
  // relabelled duplicate of a matched model is never reported as missing.
  assert.deepEqual(report.unmatched, [{ identity: SECOND, label: "Utopic World V4.0" }]);
  assert.equal(report.total, 3);
});

test("two choices of one workflow carrying one identity check once", () => {
  const report = checkpointSelectionReport([card("one", FIRST, "Realism V2.5", "2026-09-02T00:00:00Z")], selectorFor([
    { value: "first", label: "Realism V2.5", checkpoint_id: FIRST },
    { value: "second", label: "Realism V2.5 (republished)", checkpoint_id: FIRST },
  ]));
  assert.deepEqual(report.values, ["first"]);
  assert.deepEqual(report.unmatched, []);
});

test("a label change never moves a selection's checkpoint, and an unnamed one is still named", () => {
  const report = checkpointSelectionReport(
    [card("new", SECOND, "", "2026-09-02T00:00:00Z"), card("old", SECOND, "Utopic World V4.0", "2026-09-01T00:00:00Z")],
    selectorFor([{ value: "utopic", label: "Utopic", checkpoint_id: SECOND }]),
  );
  assert.deepEqual(report.values, ["utopic"]);
  assert.deepEqual(report.unmatched, []);
  const missing = checkpointSelectionReport([card("one", SECOND, "", "2026-09-02T00:00:00Z")], selectorFor([]));
  assert.deepEqual(missing.unmatched, [{ identity: SECOND, label: "Unnamed checkpoint" }]);
});

test("an image that recorded no checkpoint is counted, never guessed at", () => {
  const offered = selectorFor([{ value: "realism", label: "Realism V2.5", checkpoint_id: FIRST }]);
  const report = checkpointSelectionReport(
    [card("keyed", FIRST, "Realism V2.5", "2026-09-02T00:00:00Z"), card("legacy", "", "", "2026-09-01T00:00:00Z"), card("older", "", "", "2026-08-30T00:00:00Z")],
    offered,
  );
  assert.deepEqual(report.values, ["realism"]);
  assert.equal(report.unkeyed, 2);
  assert.equal(report.matchedCards, 1);
  // The same selection against a workflow that offers none of it: the report is the whole answer.
  const unoffered = checkpointSelectionReport(
    [card("keyed", FIRST, "Realism V2.5", "2026-09-02T00:00:00Z"), card("legacy", "", "", "2026-09-01T00:00:00Z")],
    selectorFor([{ value: "utopic", label: "Utopic World V4.0", checkpoint_id: SECOND }]),
  );
  assert.deepEqual(unoffered.values, []);
  assert.equal(checkpointSelectionSummary(unoffered, "Portrait v3"), "Portrait v3 does not offer the 1 checkpoint your 2 selected images used: “Realism V2.5”. Its checkpoint choice is unchanged.");
  const allLegacy = checkpointSelectionReport([card("legacy", "", "", "2026-09-01T00:00:00Z")], offered);
  assert.equal(checkpointSelectionSummary(allLegacy, "Portrait v3"), "Your 1 selected image recorded no checkpoint, so there is nothing to check.");
});

test("the picker's notice says what it checked, what it replaced, and what is missing", () => {
  const report = checkpointSelectionReport(
    [
      card("one", FIRST, "Realism V2.5", "2026-09-05T00:00:00Z"),
      card("two", SECOND, "Utopic World V4.0", "2026-09-04T00:00:00Z"),
      card("three", "", "", "2026-09-03T00:00:00Z"),
    ],
    selectorFor([{ value: "realism", label: "Realism V2.5", checkpoint_id: FIRST }]),
  );
  assert.equal(
    checkpointSelectionNotice(report, "Portrait v3", 4),
    "Pre-checked the 1 checkpoint that made 1 of your 3 selected images, replacing the 4 checkpoints this workflow was set to run. Portrait v3 does not offer 1 of them: “Utopic World V4.0”. 1 selected image recorded no checkpoint.",
  );
  const complete = checkpointSelectionReport([card("one", FIRST, "Realism V2.5", "2026-09-05T00:00:00Z")], selectorFor([{ value: "realism", label: "Realism V2.5", checkpoint_id: FIRST }]));
  assert.equal(
    checkpointSelectionNotice(complete, "Portrait v3", 0),
    "Pre-checked the 1 checkpoint that made 1 of your 1 selected image, replacing the 0 checkpoints this workflow was set to run.",
  );
});

test("a long list of missing models is capped, and says how many were left out", () => {
  const choices = Array.from({ length: 6 }, (_, index) => ({ value: `kept-${index}`, label: `Kept ${index}`, checkpoint_id: `cp1_${index.toString(16).padStart(64, "0")}` }));
  const selected = Array.from({ length: 8 }, (_, index) => card(`g${index}`, `cp1_${(index + 10).toString(16).padStart(64, "0")}`, `Missing ${index}`, `2026-09-${String(20 - index).padStart(2, "0")}T00:00:00Z`));
  const report = checkpointSelectionReport(selected, selectorFor(choices));
  assert.deepEqual(report.values, []);
  const summary = checkpointSelectionSummary(report, "Portrait v3");
  assert.ok(summary.includes("“Missing 0”, “Missing 1”, “Missing 2”, “Missing 3”, “Missing 4”, and 3 more"), summary);
  assert.ok(summary.startsWith("Portrait v3 does not offer the 8 checkpoints your 8 selected images used:"), summary);
});
