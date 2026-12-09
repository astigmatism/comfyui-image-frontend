import assert from "node:assert/strict";
import test from "node:test";
import { galleryMarkup } from "../src/render.mjs";
import {
  favoritesFilterActive,
  favoritesFilterPresentation,
  favoritesMode,
  favoritesModeMatches,
  galleryLayoutMarkup,
  galleryViewChecked,
  galleryViewKeys,
  galleryViewScope,
  nextFavoritesMode,
  reviewFilterPresentation,
} from "../src/gallery-view.mjs";

test("classic removes prompt boundaries while retaining card order, folders and image proportions", () => {
  const generations = [
    { id: "older", accepted_at: "2026-09-01", status: "succeeded", prompt_fingerprint: "A", expected_width: 512, expected_height: 1024 },
    { id: "newer", accepted_at: "2026-09-02", status: "succeeded", prompt_fingerprint: "B", expected_width: 1024, expected_height: 512 },
  ];
  const options = { promptGroups: { metadata: new Map(), collapsed: new Set(), changes: new Map() }, collections: [{ id: "folder", name: "Studies", parent_id: null }] };
  const grouped = galleryMarkup(generations, options);
  const classic = galleryMarkup(generations, { ...options, galleryLayout: "classic" });
  assert.equal((grouped.match(/data-prompt-group=/g) || []).length, 2);
  assert.doesNotMatch(classic, /data-prompt-group=|Select group|Prompt changes/);
  assert.equal((classic.match(/data-select-view /g) || []).length, 1);
  assert.ok(classic.indexOf('data-collection-id="folder"') < classic.indexOf('class="classic-gallery-grid"'));
  assert.ok(classic.indexOf('data-generation-id="newer"') < classic.indexOf('data-generation-id="older"'));
  for (const match of grouped.matchAll(/style="--gallery-media-aspect: ([^"]+)"/g)) assert.ok(classic.includes(match[0]));
});

test("whole-view checked state includes unloaded items and never selects a new arrival", () => {
  const inventory = { generations: Array.from({ length: 525 }, (_, i) => ({ id: String(i) })), collection_ids: ["folder"] };
  const selected = new Set(galleryViewKeys(inventory));
  assert.equal(selected.size, 526);
  assert.equal(galleryViewChecked(inventory, selected), "true");
  inventory.generations.push({ id: "new-arrival" });
  assert.equal(galleryViewChecked(inventory, selected), "mixed");
  assert.equal(selected.has("generation:new-arrival"), false);
  selected.clear();
  assert.equal(galleryViewChecked(inventory, selected), "false");
  selected.add("collection:folder");
  assert.equal(galleryViewChecked(inventory, selected), "mixed");
});

test("layout defaults to By Prompt; scope restricts Home and Favorites explicitly", () => {
  assert.match(galleryLayoutMarkup(), /data-gallery-layout="grouped" aria-pressed="true"/);
  assert.match(galleryLayoutMarkup("classic"), /data-gallery-layout="classic" aria-pressed="true"/);
  // Three layouts, exactly one ever pressed: By Checkpoint is another answer about the same cards,
  // not a filter that hides them, so it sits here rather than beside Favorites.
  for (const layout of ["grouped", "classic", "checkpoints"]) {
    const markup = galleryLayoutMarkup(layout);
    assert.equal((markup.match(/aria-pressed="true"/g) || []).length, 1);
    assert.match(markup, new RegExp(`data-gallery-layout="${layout}" aria-pressed="true"`));
  }
  // The three names, and the order the toolbar offers them in: By Prompt, By Checkpoint, By
  // Sequence. The stored layout names are older than these labels and are not renamed with them,
  // so a browser keeps the layout it chose.
  const toolbar = galleryLayoutMarkup();
  assert.deepEqual(
    [...toolbar.matchAll(/data-gallery-layout="(\w+)"[^>]*>([^<]+)</g)].map((match) => [match[1], match[2]]),
    [["grouped", "By Prompt"], ["checkpoints", "By Checkpoint"], ["classic", "By Sequence"]],
  );
  assert.match(toolbar, />By Checkpoint<\/button>/);
  // The name the third layout had while it grouped by published source means this same slot.
  assert.equal((galleryLayoutMarkup("sources").match(/aria-pressed="true"/g) || []).length, 1);
  assert.match(galleryLayoutMarkup("sources"), /data-gallery-layout="checkpoints" aria-pressed="true"/);
  assert.deepEqual(galleryViewScope({}), { collection_id: null, favorites_only: false, unfavorited_only: false });
  assert.deepEqual(galleryViewScope({ currentCollectionId: "studies", favoritesMode: "favorites" }), { collection_id: "studies", favorites_only: true, unfavorited_only: false });
  assert.deepEqual(galleryViewScope({ currentCollectionId: "studies", favoritesMode: "unfavorited" }), { collection_id: "studies", favorites_only: false, unfavorited_only: true });
  assert.match(galleryMarkup([], { galleryLayout: "classic" }), /data-select-view/);
  // The whole-view header belongs to By Sequence alone; By Checkpoint selects one section at a time.
  assert.doesNotMatch(galleryMarkup([], { galleryLayout: "checkpoints", checkpointGroups: {} }), /data-select-view|classic-gallery-header/);
});

test("the favorites control cycles all, favorites, unfavorited and filters each way", () => {
  assert.equal(favoritesMode({}), "all");
  assert.equal(favoritesMode({ favoritesMode: "nonsense" }), "all");
  assert.equal(nextFavoritesMode("all"), "favorites");
  assert.equal(nextFavoritesMode("favorites"), "unfavorited");
  assert.equal(nextFavoritesMode("unfavorited"), "all");
  assert.equal(nextFavoritesMode(undefined), "favorites");
  assert.deepEqual(["all", "favorites", "unfavorited"].map(favoritesFilterActive), [false, true, true]);

  const favorited = { id: "a", is_favorite: true };
  const plain = { id: "b", is_favorite: false };
  assert.deepEqual([favorited, plain].filter((item) => favoritesModeMatches("all", item)), [favorited, plain]);
  assert.deepEqual([favorited, plain].filter((item) => favoritesModeMatches("favorites", item)), [favorited]);
  assert.deepEqual([favorited, plain].filter((item) => favoritesModeMatches("unfavorited", item)), [plain]);

  // One accessible name across the cycle; aria-pressed carries the tri-state.
  assert.deepEqual(favoritesFilterPresentation("all"), { pressed: "false", title: "Show only favorites", label: "Favorites" });
  assert.deepEqual(favoritesFilterPresentation("favorites"), { pressed: "true", title: "Showing only favorites", label: "Favorites" });
  assert.deepEqual(favoritesFilterPresentation("unfavorited"), { pressed: "mixed", title: "Showing only unfavorited items", label: "Unfavorited" });
});

test("the review filter reports one identity and the pending count in both states", () => {
  // One accessible name across both states; aria-pressed carries the two states. The
  // backlog is reported in both: while off it waits in the title, while on it rides the label.
  assert.deepEqual(reviewFilterPresentation(false), { pressed: "false", title: "Show only collections marked for review", label: "For review" });
  assert.deepEqual(reviewFilterPresentation(false, 1), { pressed: "false", title: "Show only collections marked for review (1 folder waiting)", label: "For review" });
  assert.deepEqual(reviewFilterPresentation(false, 3), { pressed: "false", title: "Show only collections marked for review (3 folders waiting)", label: "For review" });
  assert.deepEqual(reviewFilterPresentation(true, 1), { pressed: "true", title: "Showing 1 collection marked for review", label: "For review · 1" });
  assert.deepEqual(reviewFilterPresentation(true, 4), { pressed: "true", title: "Showing 4 collections marked for review", label: "For review · 4" });
  // An empty list still turns the filter on; it says so rather than counting nothing.
  assert.deepEqual(reviewFilterPresentation(true, 0), { pressed: "true", title: "No collections are marked for review", label: "For review" });
  assert.deepEqual(reviewFilterPresentation(true), { pressed: "true", title: "No collections are marked for review", label: "For review" });
});
