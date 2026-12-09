import { CHECKPOINT_TIER_DEFINITIONS, GALLERY_LAYOUTS, checkpointRank, escapeHtml, normalizeGalleryLayout } from "./lib.mjs";

export function excludedCheckpointRanks(state) {
  return CHECKPOINT_TIER_DEFINITIONS.map(({ id }) => id).filter((id) => state?.excludedCheckpointRanks?.includes(id));
}

export function galleryFilterActive(state) {
  return favoritesFilterActive(favoritesMode(state)) || excludedCheckpointRanks(state).length > 0;
}

export function galleryGenerationMatches(state, item) {
  const excluded = excludedCheckpointRanks(state);
  return favoritesModeMatches(favoritesMode(state), item)
    && (!excluded.length || !excluded.includes(checkpointRank(item?.checkpoint_id, state?.checkpointTiers)));
}

export function galleryFilterSignature(state) {
  return JSON.stringify([
    galleryViewScope(state),
    excludedCheckpointRanks(state).length ? state?.checkpointTiers : null,
  ]);
}

export function galleryViewParameters(state, extras = {}) {
  const scope = galleryViewScope(state);
  const parameters = new URLSearchParams({ collection_id: scope.collection_id || "", favorites_only: String(scope.favorites_only), unfavorited_only: String(scope.unfavorited_only), ...extras });
  for (const rank of scope.excluded_checkpoint_ranks || []) parameters.append("excluded_checkpoint_ranks", rank);
  return parameters;
}

// The rank filter's controls are withdrawn from the toolbar while its filtering stays in force:
// the toggles' state, the request parameter, membership, group counts, and scoped bulk operations
// all behave as they did. Setting this back to true puts the segmented control back in the header
// beside Favorites, with no other change.
export const RANK_FILTER_CONTROLS_VISIBLE = false;

export function checkpointRankFilterMarkup(state) {
  const excluded = excludedCheckpointRanks(state);
  return `<div class="checkpoint-rank-filter" role="group" aria-label="Visible model ranks"><div class="rank-filter-segments">${CHECKPOINT_TIER_DEFINITIONS.map(({ id }) => `<button type="button" class="rank-filter-button checkpoint-tier-${id}" data-action="toggle-checkpoint-rank-filter" data-checkpoint-rank="${id}" aria-label="Show rank ${id}" aria-pressed="${!excluded.includes(id)}" title="${excluded.includes(id) ? "Show" : "Hide"} images from rank ${id}${id === "C" ? " (includes unranked models)" : ""}">${id}</button>`).join("")}</div></div>`;
}

// Each layout answer a different question about the same cards: which prompt made them, which
// generation source produced them, and what order they arrived in. Only one is pressed at a time,
// and the choice belongs to this browser alone. The stored layout names predate these labels and
// are not renamed with them, so a browser keeps the layout it chose.
const GALLERY_LAYOUT_LABELS = { grouped: "By Prompt", classic: "By Sequence", checkpoints: "By Checkpoint" };
const GALLERY_LAYOUT_HINTS = {
  grouped: "Group repeat generations of the same prompt",
  classic: "List every generation newest first in one grid",
  checkpoints: "Group every generation by the checkpoint that produced it",
};

// A Demo Reel's wall is read in the reel's own fixed order - prompt slot first, then the reel's
// checkpoint order - as one flat wall: the reel decides that order, so the browser's layout choice
// does not apply while a reel is on screen and the layout control steps aside. The stored choice
// itself is never rewritten, and it is waiting for the viewer when they walk back to a folder.
export function effectiveGalleryLayout(state) {
  return state?.reel ? "classic" : normalizeGalleryLayout(state?.galleryLayout);
}

export function galleryLayoutMarkup(layout = "grouped") {
  const current = normalizeGalleryLayout(layout);
  return `<div id="gallery-layout-control" class="gallery-layout-control" role="group" aria-label="Gallery layout">${GALLERY_LAYOUTS.map((value) => `<button type="button" data-action="set-gallery-layout" data-gallery-layout="${value}" aria-pressed="${value === current}" title="${escapeHtml(GALLERY_LAYOUT_HINTS[value])}">${escapeHtml(GALLERY_LAYOUT_LABELS[value])}</button>`).join("")}</div>`;
}

export function classicGalleryHeaderMarkup() {
  return `<header class="classic-gallery-header">
    <span>All items</span><span class="prompt-group-rule" aria-hidden="true"></span>
    <span class="classic-gallery-count" role="status">Loading count…</span>
    <button type="button" class="prompt-group-select" data-select-view role="checkbox" aria-checked="false" aria-label="Select all items in this view"><span class="prompt-group-check" aria-hidden="true"></span><span>Select all</span></button>
  </header>`;
}

// The Favorites control is one button with three states: show everything, show
// favorites only, show unfavorited only. Both filtered states list generation
// cards alone, because a folder tile would offer a subtree that ignores the filter.
export const FAVORITES_MODES = ["all", "favorites", "unfavorited"];

function normalizeFavoritesMode(mode) {
  return FAVORITES_MODES.includes(mode) ? mode : "all";
}

export function favoritesMode(state) {
  return normalizeFavoritesMode(state?.favoritesMode);
}

export function nextFavoritesMode(mode) {
  const index = FAVORITES_MODES.indexOf(normalizeFavoritesMode(mode));
  return FAVORITES_MODES[(index + 1) % FAVORITES_MODES.length];
}

export function favoritesFilterActive(mode) {
  return mode === "favorites" || mode === "unfavorited";
}

export function favoritesModeMatches(mode, item) {
  if (mode === "favorites") return Boolean(item?.is_favorite);
  if (mode === "unfavorited") return !item?.is_favorite;
  return true;
}

// The accessible name stays "Favorites" so the control keeps one identity across
// the cycle; aria-pressed carries the tri-state, while the title and the visible
// label say which way the view is filtered.
const FAVORITES_PRESENTATION = {
  all: { pressed: "false", title: "Show only favorites", label: "Favorites" },
  favorites: { pressed: "true", title: "Showing only favorites", label: "Favorites" },
  unfavorited: { pressed: "mixed", title: "Showing only unfavorited items", label: "Unfavorited" },
};

export function favoritesFilterPresentation(mode) {
  return FAVORITES_PRESENTATION[normalizeFavoritesMode(mode)];
}

// The review filter is a two-state toggle over the folder grid: the ordinary gallery, or the
// owner's marked folders as one flat list. Its accessible name stays "For review" so the
// control keeps one identity across the two states, while the title and the visible label say
// which way the view is filtered. The pending count is reported in both states: it is the
// backlog the button exists for, and while the list is on it rides in the label as well.
export function reviewFilterPresentation(active, pending = 0) {
  const count = Math.max(0, Number(pending) || 0);
  if (!active) {
    return {
      pressed: "false",
      title: count
        ? `Show only collections marked for review (${count} ${count === 1 ? "folder" : "folders"} waiting)`
        : "Show only collections marked for review",
      label: "For review",
    };
  }
  return {
    pressed: "true",
    title: count
      ? `Showing ${count} ${count === 1 ? "collection" : "collections"} marked for review`
      : "No collections are marked for review",
    label: count ? `For review · ${count}` : "For review",
  };
}

export function galleryViewScope(state) {
  const mode = favoritesMode(state);
  return {
    collection_id: state.currentCollectionId || null,
    favorites_only: mode === "favorites",
    unfavorited_only: mode === "unfavorited",
    ...(excludedCheckpointRanks(state).length ? { excluded_checkpoint_ranks: excludedCheckpointRanks(state) } : {}),
  };
}

export function galleryViewKeys(inventory) {
  return [...inventory.generations.map((item) => `generation:${item.id}`), ...inventory.collection_ids.map((id) => `collection:${id}`)];
}

export function galleryViewChecked(inventory, selected) {
  if (!inventory) return selected.size ? "mixed" : "false";
  const keys = galleryViewKeys(inventory);
  const count = keys.filter((key) => selected.has(key)).length;
  return count === 0 ? "false" : count === keys.length ? "true" : "mixed";
}
