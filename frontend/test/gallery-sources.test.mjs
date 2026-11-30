import assert from "node:assert/strict";
import test from "node:test";
import { sourceGroupKey, sourceGroupLabel, sourceGroupsMarkup, sourceInventoryUrl, sourceRuns, sourceSelectionScope } from "../src/gallery-sources.mjs";
import { galleryMarkup } from "../src/render.mjs";

const card = (id, sourceKey, name, acceptedAt) => ({
  id,
  source_key: sourceKey,
  workflow_display_name: name,
  accepted_at: acceptedAt,
  status: "succeeded",
  expected_width: 512,
  expected_height: 512,
});
const FIRST = "a".repeat(64);
const SECOND = "b".repeat(64);
const cardMarkup = (generation) => `<i data-card="${generation.id}"></i>`;

test("a source section is one published workflow, and republishing never splits it", () => {
  // Two published revisions of one workflow keep the stable source key, so they stay one section;
  // the newest card names it, which is the name that source answers to now.
  const runs = sourceRuns([
    card("new", FIRST, "Portrait v3", "2026-09-03T00:00:00Z"),
    card("old", FIRST, "Portrait v2", "2026-09-01T00:00:00Z"),
    card("other", SECOND, "Landscape v1", "2026-09-02T00:00:00Z"),
  ]);
  assert.deepEqual(runs.map((section) => section.key), [FIRST, SECOND]);
  assert.deepEqual(runs[0].items.map((item) => item.id), ["new", "old"]);
  assert.equal(sourceGroupLabel(runs[0].items), "Portrait v3");
});

test("generations with no recorded source stay apart by the workflow they retained", () => {
  const runs = sourceRuns([
    card("paint-2", null, "Legacy Paint", "2026-09-05T00:00:00Z"),
    card("sketch", null, "Legacy Sketch", "2026-09-04T00:00:00Z"),
    card("paint-1", null, "Legacy Paint", "2026-09-03T00:00:00Z"),
  ]);
  assert.deepEqual(runs.map((section) => section.key), ["name:Legacy Paint", "name:Legacy Sketch"]);
  assert.deepEqual(runs[0].items.map((item) => item.id), ["paint-2", "paint-1"]);
  // Honest naming: these cards keep their workflow names, but no published source stands behind them.
  assert.equal(sourceGroupLabel(runs[0].items), "Unknown source — Legacy Paint");
  assert.equal(sourceGroupKey({ source_key: "", workflow_display_name: "" }), "name:");
  assert.equal(sourceGroupLabel([card("x", null, "", "2026-09-01T00:00:00Z")]), "Unknown source");
});

test("sections order by their newest generation and rise as more history loads", () => {
  const before = sourceRuns([
    card("recent-b", SECOND, "B", "2026-09-09T00:00:00Z"),
    card("old-a-1", FIRST, "A", "2026-09-08T00:00:00Z"),
    card("old-a-2", FIRST, "A", "2026-09-07T00:00:00Z"),
  ]);
  assert.deepEqual(before.map((section) => section.key), [SECOND, FIRST]);
  // Loading an older page adds a card to the section it belongs to; the section itself only
  // changes when a newer member arrives, which is why scrolling never reorders the whole view.
  const after = sourceRuns([
    ...before.flatMap((section) => section.items),
    card("newest-a", FIRST, "A", "2026-09-10T00:00:00Z"),
  ]);
  assert.deepEqual(after.map((section) => section.key), [FIRST, SECOND]);
  assert.deepEqual(after[0].items.map((item) => item.id), ["newest-a", "old-a-1", "old-a-2"]);
});

test("a source section states the server's count and never borrows prompt controls", () => {
  const generations = [
    card("one", FIRST, "Portrait", "2026-09-02T00:00:00Z"),
    card("two", FIRST, "Portrait", "2026-09-01T00:00:00Z"),
  ];
  const partial = sourceGroupsMarkup(generations, cardMarkup, { counts: new Map([[FIRST, 26]]) });
  assert.ok(partial.includes(`data-source-group="${FIRST}"`));
  assert.match(partial, /data-group-count="26"/);
  assert.match(partial, /26 generations<span class="source-group-loaded">2 of 26 loaded/);
  assert.ok(partial.includes(`data-source-toggle="${FIRST}"`));
  assert.ok(partial.includes(`data-source-select="${FIRST}"`));
  // Prompt history belongs to the grouped layout: a source header says which workflow, not which
  // prompt, so nothing here can be mistaken for the diff control.
  assert.doesNotMatch(partial, /Prompt changes|data-group-changes|data-prompt-group=|Select group/);
  const exact = sourceGroupsMarkup(generations, cardMarkup, { counts: new Map([[FIRST, 2]]) });
  assert.doesNotMatch(exact, /source-group-loaded/);
  // A count that has not arrived, or that lost a race with a deletion, never claims less than the
  // cards on screen.
  assert.match(sourceGroupsMarkup(generations, cardMarkup, {}), /data-group-count="2"/);
  assert.match(sourceGroupsMarkup(generations, cardMarkup, { counts: new Map([[FIRST, 1]]) }), /data-group-count="2"/);
});

test("collapse keeps the header and its selection control while hiding only the cards", () => {
  const generations = [card("one", FIRST, "Portrait", "2026-09-02T00:00:00Z")];
  const closed = sourceGroupsMarkup(generations, cardMarkup, { counts: new Map(), collapsed: new Set([FIRST]) });
  assert.ok(closed.includes(`data-source-toggle="${FIRST}" aria-expanded="false"`));
  assert.ok(closed.includes(`id="source-cards-${FIRST}" hidden`));
  assert.ok(closed.includes(`data-source-select="${FIRST}"`));
  // Collapse hides the grid rather than dropping the cards, so a collapsed source still holds its
  // loaded thumbnails and their selection, exactly as a collapsed prompt group does.
  assert.match(closed, /<div class="prompt-group-grid"[^>]*hidden><i data-card="one"/);
});

test("a workflow name is text, never markup", () => {
  const nasty = card("one", FIRST, '<img src=x onerror="alert(1)">', "2026-09-02T00:00:00Z");
  const markup = sourceGroupsMarkup([nasty], cardMarkup, {});
  assert.doesNotMatch(markup, /<img src=x/);
  assert.match(markup, /&lt;img src=x/);
});

test("the by-source layout keeps folder tiles above its sections and one grid per section", () => {
  const collections = [{ id: "folder", name: "Studies", parent_id: null, generation_count: 3 }];
  const markup = galleryMarkup([card("one", FIRST, "Portrait", "2026-09-02T00:00:00Z")], {
    collections,
    galleryLayout: "sources",
    sourceGroups: { counts: new Map(), collapsed: new Set() },
  });
  assert.ok(
    markup.indexOf('data-collection-id="folder"') < markup.indexOf(`data-source-group="${FIRST}"`),
    "folder tiles stay above the generations of the open view",
  );
  assert.equal((markup.match(/class="prompt-group-grid"/g) || []).length, 1);
  // A filtered view lists generation cards only — the app withholds the folder tiles it would
  // otherwise pass — and the sections carry on regardless.
  const filtered = galleryMarkup([card("one", FIRST, "Portrait", "2026-09-02T00:00:00Z")], {
    collections: [],
    favoritesMode: "favorites",
    galleryLayout: "sources",
    sourceGroups: { counts: new Map(), collapsed: new Set() },
  });
  assert.doesNotMatch(filtered, /collection-grid/);
  assert.ok(filtered.includes(`data-source-group="${FIRST}"`));
});

test("one source's requests name it beside the view's own filters", () => {
  const state = { currentCollectionId: "studies", favoritesMode: "unfavorited" };
  const url = new URL(sourceInventoryUrl(state, "name:Legacy Paint"), "https://frontend.invalid");
  assert.equal(url.pathname, "/api/gallery/items");
  assert.equal(url.searchParams.get("collection_id"), "studies");
  assert.equal(url.searchParams.get("unfavorited_only"), "true");
  assert.equal(url.searchParams.get("source_key"), "name:Legacy Paint");
  assert.deepEqual(sourceSelectionScope(state, FIRST), {
    collection_id: "studies",
    favorites_only: false,
    unfavorited_only: true,
    source_key: FIRST,
  });
});
