import { api } from "./api.mjs";
import { galleryFilterSignature, galleryViewParameters, galleryViewScope } from "./gallery-view.mjs";
import { escapeHtml, sortGenerationsNewestFirst } from "./lib.mjs";

// The By Checkpoint layout answers a question By Prompt does not: which model made these images.
// Cards keep their chronological order inside a section, and sections are ordered by their newest
// member, so the view never has to know the whole history up front — while a section can still say
// how much of it is on screen, because the server counts that checkpoint directly.

// A generation belongs to the checkpoint identity recorded when it was accepted. That identity is
// resolved from the workflow's private checkpoint binding, so the same model stays one section
// across every published workflow that offered it and whatever name it was labelled with, while two
// checkpoints inside one workflow are two sections. Generations accepted before the identity
// existed share one section that admits it, mirroring the server's own expression.
export const UNKEYED_CHECKPOINT = "unkeyed";

export function checkpointGroupKey(generation) {
  return String(generation?.checkpoint_id || "") || UNKEYED_CHECKPOINT;
}

export function checkpointGroupLabel(items) {
  const newest = items[0];
  if (checkpointGroupKey(newest) === UNKEYED_CHECKPOINT) return "No checkpoint recorded";
  // The name is whatever the workflow this generation ran on called the model.
  return String(newest?.checkpoint_label || "").trim() || "Unnamed checkpoint";
}

// Sections in newest-activity order; a section grows and rises as more history loads.
export function checkpointRuns(generations) {
  const sections = new Map();
  for (const generation of sortGenerationsNewestFirst(generations)) {
    const key = checkpointGroupKey(generation);
    const section = sections.get(key);
    if (section) section.items.push(generation);
    else sections.set(key, { key, items: [generation] });
  }
  return [...sections.values()];
}

export function checkpointGroupsMarkup(generations, cardMarkup, { counts = new Map(), collapsed = new Set() } = {}) {
  return checkpointRuns(generations)
    .map((section) => {
      const id = escapeHtml(section.key);
      const closed = collapsed.has(section.key);
      const loaded = section.items.length;
      const total = Math.max(counts.get(section.key) || 0, loaded);
      const plural = total === 1 ? "generation" : "generations";
      const label = escapeHtml(checkpointGroupLabel(section.items));
      return `<section class="prompt-group checkpoint-group" data-checkpoint-group="${id}" data-group-count="${total}" aria-label="Checkpoint ${label}, ${total} ${plural}">
      <header class="prompt-group-header">
        <button type="button" class="prompt-group-collapse" data-checkpoint-toggle="${id}" aria-expanded="${!closed}" aria-controls="checkpoint-cards-${id}" aria-label="${closed ? "Expand" : "Collapse"} ${label}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg></button>
        <span class="checkpoint-group-name">${label}</span>
        <span class="prompt-group-rule" aria-hidden="true"></span>
        <span class="prompt-group-count">${total} ${plural}${total > loaded ? `<span class="checkpoint-group-loaded">${loaded} of ${total} loaded · keep scrolling for more</span>` : ""}</span>
        <button type="button" class="prompt-group-select" data-checkpoint-select="${id}" role="checkbox" aria-checked="false" aria-label="Select all ${total} ${plural} on ${label}"><span class="prompt-group-check" aria-hidden="true"></span><span>Select checkpoint</span></button>
      </header>
      <div class="prompt-group-grid" id="checkpoint-cards-${id}" ${closed ? "hidden" : ""}>${section.items.map(cardMarkup).join("")}</div>
    </section>`;
    })
    .join("");
}

// One whole-checkpoint request path: the same inventory the browser selected this checkpoint from, so
// the IDs it sends are exactly the ones the server agrees belong here.
export function checkpointInventoryUrl(state, key) {
  return `/api/gallery/items?${galleryViewParameters(state, { checkpoint_key: key })}`;
}

export function checkpointSelectionScope(state, key) {
  return { ...galleryViewScope(state), checkpoint_key: key };
}

// Per-checkpoint counts come from one aggregate over the same membership the page itself pages, on
// the same triggers as the prompt-group lookup. A failure never hides or invents a section: the
// header simply claims nothing beyond the cards that are loaded.
export function bindGalleryCheckpoints(
  root,
  { getState, render, notify, visibleGenerations = () => getState().generations || [] },
) {
  let route = null;
  let signature = null;
  let controller = null;
  let counts = new Map();
  let retryTimer = null;
  let retryCount = 0;
  const collapsed = new Set();
  // A Demo Reel's wall reads in the reel's own fixed order, so the By Checkpoint layout never
  // applies to it and its counts are never asked for.
  const active = () =>
    getState().galleryLayout === "checkpoints" && !getState().reel && Boolean(getState().session?.authenticated);
  const stateRoute = () =>
    `${getState().session?.user?.id || getState().session?.user?.username || ""}:${galleryFilterSignature(getState())}`;

  function options() {
    if (route !== stateRoute()) {
      controller?.abort();
      clearTimeout(retryTimer);
      route = stateRoute();
      signature = null;
      counts = new Map();
      collapsed.clear();
      retryCount = 0;
    }
    return { counts, collapsed };
  }

  function afterRender() {
    options();
    const state = getState();
    if (!active()) {
      controller?.abort();
      clearTimeout(retryTimer);
      signature = null;
      return;
    }
    const next = visibleGenerations()
      .map((item) => item.id)
      .join("|");
    if (next === signature) return;
    signature = next;
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const requestedRoute = route;
    void (async () => {
      try {
        const rows = await api(`/api/gallery/checkpoints?${galleryViewParameters(state)}`, {
          signal,
          operation: "Checkpoints",
        });
        if (signal.aborted || requestedRoute !== stateRoute() || signature !== next) return;
        counts = new Map(rows.map((row) => [row.checkpoint_key, row.generation_count]));
        retryCount = 0;
        render();
      } catch (error) {
        if (signal.aborted || requestedRoute !== stateRoute()) return;
        if (retryCount++ < 2) retryTimer = setTimeout(() => { signature = null; afterRender(); }, 1500 * retryCount);
        else notify(error.message || "Could not load checkpoint counts. Refresh to retry.", "error");
      }
    })();
  }

  root.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-checkpoint-toggle]");
    if (!toggle) return;
    event.preventDefault();
    const key = toggle.dataset.checkpointToggle;
    if (collapsed.has(key)) collapsed.delete(key);
    else collapsed.add(key);
    render();
    root.querySelector(`[data-checkpoint-toggle="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  });

  return {
    options,
    afterRender,
    invalidate() {
      signature = null;
    },
  };
}
