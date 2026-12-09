import assert from "node:assert/strict";
import test from "node:test";
import { galleryBrowsingOrder } from "../src/gallery-order.mjs";
import { checkpointRuns } from "../src/gallery-checkpoints.mjs";
import { promptRuns } from "../src/gallery-groups.mjs";
import { galleryMarkup } from "../src/render.mjs";

const FIRST = `cp1_${"a".repeat(64)}`;
const SECOND = `cp1_${"b".repeat(64)}`;
const card = (id, acceptedAt, overrides = {}) => ({
  id,
  accepted_at: acceptedAt,
  status: "succeeded",
  prompt_fingerprint: `fp-${id}`,
  expected_width: 512,
  expected_height: 512,
  ...overrides,
});
// Newest first, so acceptance order is g0 then g1 then g2 then g3.
const mixed = () => [
  card("g0", "2026-09-05T00:00:00Z", { checkpoint_id: FIRST }),
  card("g1", "2026-09-04T00:00:00Z", { checkpoint_id: SECOND }),
  card("g2", "2026-09-03T00:00:00Z", { checkpoint_id: FIRST }),
  card("g3", "2026-09-02T00:00:00Z", { checkpoint_id: SECOND }),
];
const ids = (order) => order.map((generation) => generation.id);
// The order the gallery's own markup puts the cards on the page, which is what the arrows have to
// walk. Folder tiles are not part of it.
const painted = (generations, layout, options) =>
  [...galleryMarkup(generations, { galleryLayout: layout, ...options }).matchAll(/data-gallery-card="generation" data-generation-id="([^"]+)"/g)]
    .map((match) => match[1]);

test("By Checkpoint steps one model's cards at a time, not in acceptance order", () => {
  // The case the viewer used to get wrong: the gallery draws two sections, and the arrows have to
  // walk them the way they are drawn rather than falling back to the acceptance order underneath.
  const order = galleryBrowsingOrder("checkpoints", mixed());
  assert.deepEqual(ids(order), ["g0", "g2", "g1", "g3"]);
  assert.deepEqual(ids(order), ids(checkpointRuns(mixed()).flatMap((section) => section.items)));
  // A generation with no recorded checkpoint joins the section that admits it rather than forming
  // one of its own, and nothing is dropped from the walk.
  const legacy = galleryBrowsingOrder("checkpoints", [
    ...mixed(),
    card("g4", "2026-09-01T00:00:00Z", { checkpoint_id: null }),
  ]);
  assert.deepEqual(ids(legacy), ["g0", "g2", "g1", "g3", "g4"]);
  assert.equal(new Set(ids(legacy)).size, 5);
});

test("By Prompt steps the prompt runs the gallery's sections are built from", () => {
  // The lookup's group ids decide the sections. A prompt that appears in two separated runs is two
  // sections, and the walk follows the screen through both of them.
  const metadata = new Map([
    ["g0", { id: "A" }],
    ["g1", { id: "B" }],
    ["g2", { id: "A" }],
    ["g3", { id: "B" }],
  ]);
  const order = galleryBrowsingOrder("grouped", mixed(), { metadata });
  assert.deepEqual(ids(order), ids(promptRuns(mixed(), metadata).flatMap((group) => group.items)));
  // With the lookup still in flight — or failed — the runs fall back to each card's prompt
  // fingerprint, which is exactly what the gallery paints in that moment, so the two still agree.
  assert.deepEqual(
    ids(galleryBrowsingOrder("grouped", mixed())),
    ids(promptRuns(mixed(), new Map()).flatMap((group) => group.items)),
  );
});

test("By Sequence keeps acceptance order newest first, as it always has", () => {
  assert.deepEqual(ids(galleryBrowsingOrder("classic", mixed())), ["g0", "g1", "g2", "g3"]);
  // An unknown or absent layout name falls through to the plain sequence rather than throwing or
  // emptying the walk.
  assert.deepEqual(ids(galleryBrowsingOrder(undefined, mixed())), ["g0", "g1", "g2", "g3"]);
});

test("the browsing order is the order the gallery paints, for every layout", () => {
  // The viewer and the grid are two readings of one order. This is the assertion that keeps them
  // from drifting: whatever the layout, walking the arrows visits the cards in the order the
  // gallery's own markup puts them on the page.
  const checkpointOptions = { checkpointGroups: { counts: new Map(), collapsed: new Set() } };
  const promptOptions = { promptGroups: { metadata: new Map(), collapsed: new Set(), changes: new Map() } };
  const spread = [
    ...mixed(),
    card("g4", "2026-09-01T00:00:00Z", { checkpoint_id: null }),
    card("g5", "2026-08-31T00:00:00Z", { checkpoint_id: FIRST }),
  ];
  for (const generations of [mixed(), spread]) {
    assert.deepEqual(ids(galleryBrowsingOrder("checkpoints", generations)), painted(generations, "checkpoints", checkpointOptions));
    assert.deepEqual(ids(galleryBrowsingOrder("classic", generations)), painted(generations, "classic", {}));
    assert.deepEqual(ids(galleryBrowsingOrder("grouped", generations)), painted(generations, "grouped", promptOptions));
  }
  // The By Checkpoint walk really is section-major rather than acceptance order, so the assertion
  // above is not passing by coincidence.
  assert.notDeepEqual(ids(galleryBrowsingOrder("checkpoints", mixed())), ids(galleryBrowsingOrder("classic", mixed())));
});