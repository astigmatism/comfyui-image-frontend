import assert from "node:assert/strict";
import test from "node:test";
import { checkpointsToolState, deleteSelectionMarkup, selectionPlan, transferDialogMarkup } from "../src/gallery-selection.mjs";
import { galleryCardMarkup, collectionTileMarkup } from "../src/render.mjs";

const collections = [
  { id: "parent", name: "Studies", parent_id: null, generation_count: 2 },
  { id: "child", name: "Winter", parent_id: "parent", generation_count: 3 },
  { id: "other", name: "Archive", parent_id: null, generation_count: 0 },
];
const generations = [
  { id: "inside", collection_id: "child", status: "succeeded" },
  { id: "outside", collection_id: null, status: "succeeded" },
];

test("mixed favorite selection processes a folder and its descendants once", () => {
  const plan = selectionPlan(new Set(["collection:parent", "collection:child", "generation:inside", "generation:outside"]), {
    collections, generations,
  });
  assert.deepEqual(plan.collection_ids, ["parent"]);
  assert.deepEqual(plan.generation_ids, ["outside"]);
  assert.equal(plan.generationCount, 6);
  assert.equal(plan.count, 2);
  assert.deepEqual(plan.favorites.collection_ids, ["parent", "child"]);
  assert.deepEqual(plan.favorites.generation_ids, ["inside", "outside"]);
  assert.equal(plan.favorites.count, 4);
  assert.equal(plan.downloadable, true);
});

test("the bulk review tool names every chosen folder and points the way the selection needs", () => {
  const plan = selectionPlan(new Set(["collection:parent", "collection:child", "generation:inside"]), {
    collections, generations,
  });
  // Review marks never travel with a subtree, so both chosen folders are named even when
  // one contains the other; image cards never join the mark.
  assert.deepEqual(plan.review.collection_ids, ["parent", "child"]);
  assert.equal(plan.review.count, 2);
  assert.equal(plan.review.allMarked, false);

  const marked = collections.map((item) => ({ ...item, for_review: true }));
  assert.equal(selectionPlan(new Set(["collection:parent"]), { collections: marked, generations }).review.allMarked, true);
  assert.equal(selectionPlan(new Set(["generation:inside"]), { collections: marked, generations }).review.count, 0);
});

test("already-favorited selections disable the bulk favorite tool and downloads need content", () => {
  const state = { collections, generations: [{ ...generations[0], is_favorite: true, image_count: 0 }] };
  const plan = selectionPlan(new Set(["generation:inside"]), state);
  assert.equal(plan.favorites.allFavorited, true);
  assert.equal(plan.downloadable, false);
  assert.equal(selectionPlan(new Set(["collection:other"]), state).downloadable, false);
  assert.equal(selectionPlan(new Set(["collection:parent", "generation:inside"]), state).favorites.allFavorited, false);
});

test("each filter limits the selection plan to the generations that view shows", () => {
  const state = {
    collections,
    favoritesMode: "favorites",
    generations: [
      { ...generations[0], is_favorite: true, image_count: 1 },
      { ...generations[1], is_favorite: false },
    ],
  };
  const keys = new Set(["generation:inside", "generation:outside"]);
  const plan = selectionPlan(keys, state);
  assert.deepEqual(plan.generation_ids, ["inside"]);
  assert.deepEqual(plan.favorites.generation_ids, ["inside"]);
  assert.equal(plan.count, 1);
  assert.equal(plan.downloadable, true);
  const unfiltered = selectionPlan(keys, { ...state, favoritesMode: "all" });
  assert.deepEqual(unfiltered.generation_ids, ["inside", "outside"]);
  assert.deepEqual(unfiltered.favorites.generation_ids, ["inside", "outside"]);
  // The unfavorited view is the mirror image: the favorited card is not selectable,
  // and what remains can still be favorited in bulk.
  const unfavorited = selectionPlan(keys, { ...state, favoritesMode: "unfavorited" });
  assert.deepEqual(unfavorited.generation_ids, ["outside"]);
  assert.deepEqual(unfavorited.favorites.generation_ids, ["outside"]);
  assert.equal(unfavorited.count, 1);
  assert.equal(unfavorited.favorites.allFavorited, false);
  assert.equal(unfavorited.downloadable, false);
});

test("destination dialog supports both operations and excludes selected subtree", () => {
  const plan = selectionPlan(new Set(["collection:parent"]), { collections, generations });
  const html = transferDialogMarkup(plan, collections, null);
  assert.match(html, /data-bulk-action="copy">Copy here/);
  assert.match(html, /data-bulk-action="move">Move here/);
  assert.match(html, /value="parent" disabled/);
  assert.match(html, /value="child" disabled/);
  assert.doesNotMatch(html, /value="other" disabled/);
  assert.match(deleteSelectionMarkup(plan), /5 generations/);
  assert.match(deleteSelectionMarkup(plan), /including nested folders/);
});

test("active descendants disable copy and deletion explains cancellation", () => {
  const plan = selectionPlan(new Set(["collection:parent"]), { collections: [{ ...collections[0], remaining_count: 1 }], generations });
  assert.equal(plan.active, true);
  assert.match(deleteSelectionMarkup(plan), /cancelled and deleted/);
});

test("a reel's delete dialog promises a shared retirement, not a personal deletion", () => {
  const plan = selectionPlan(new Set(["generation:inside", "generation:outside"]), { collections, generations });
  assert.deepEqual(plan.generation_ids, ["inside", "outside"]);
  const html = deleteSelectionMarkup(plan, { reel: true });
  // The images belong to the reel and every account reads them: deleting them is the reel's
  // act, and the idle worker asks for replacements in their place.
  assert.match(html, /Delete 2 images\?/);
  assert.match(html, /belong to the Demo Reel, and every account reads them/);
  assert.match(html, /removes <strong>2 images<\/strong> for everyone/);
  assert.match(html, /asks the idle worker for a fresh random replacement/);
  assert.match(html, /data-bulk-action="confirm-delete">Delete 2 images</);
  // None of the personal delete's promises carry over: nothing here is "permanent" for the
  // viewer's history, because the viewer's history never held these images.
  assert.doesNotMatch(html, /permanently deletes/);
  assert.doesNotMatch(html, /cannot be undone/);
  // The personal dialog keeps its own wording untouched.
  const personal = deleteSelectionMarkup(plan);
  assert.match(personal, /Delete 2 items\?/);
  assert.match(personal, /permanently deletes/);
  assert.doesNotMatch(personal, /Demo Reel/);
});

test("image and folder cards keep a selection control and individual delete, without individual move", () => {
  const imageCard = galleryCardMarkup({ id: "g", status: "succeeded" });
  const folderCard = collectionTileMarkup(collections[0]);
  for (const html of [imageCard, folderCard]) {
    assert.match(html, /role="checkbox" aria-checked="false"/);
    assert.match(html, /data-action="select-gallery-card"/);
    assert.doesNotMatch(html, /data-action="move-generation"/);
  }
  assert.match(imageCard, /data-action="delete-generation"/);
  assert.match(folderCard, /data-action="delete-collection"/);
});

test("the checkpoint tool reads image cards, and says why it cannot when it cannot", () => {
  const images = selectionPlan(new Set(["generation:outside"]), { collections, generations });
  const foldersOnly = selectionPlan(new Set(["collection:other"]), { collections, generations });
  const mixed = selectionPlan(new Set(["collection:other", "generation:outside"]), { collections, generations });

  // A folder tile carries a count and previews, not the model that made its images.
  assert.deepEqual(checkpointsToolState(foldersOnly), { disabled: true, title: "Select image cards to check the checkpoints that made them" });
  const enabled = checkpointsToolState(images);
  assert.equal(enabled.disabled, false);
  assert.equal(enabled.title, "Check the checkpoints that made the 1 selected image");
  assert.equal(checkpointsToolState(mixed).title, "Check the checkpoints that made the 1 selected image — folder tiles carry no checkpoint of their own");

  // The application names the reason: no source chosen, or a workflow with no checkpoint choices.
  assert.equal(checkpointsToolState(images, "Choose a generation source in the control panel first.").disabled, true);
  assert.equal(checkpointsToolState(images, "This workflow offers no checkpoint choices.").title, "This workflow offers no checkpoint choices.");
  assert.equal(checkpointsToolState(foldersOnly, "This workflow offers no checkpoint choices.").title, "Select image cards to check the checkpoints that made them");
  assert.equal(checkpointsToolState(images, null, true).title, "Wait for the current operation to finish");
});
