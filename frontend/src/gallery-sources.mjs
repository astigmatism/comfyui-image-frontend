import { api } from "./api.mjs";
import { galleryFilterSignature, galleryViewParameters, galleryViewScope } from "./gallery-view.mjs";
import { escapeHtml, sortGenerationsNewestFirst } from "./lib.mjs";

// The By-source layout answers a question Grouped cannot: which published workflow made these
// images. Cards keep their chronological order inside a section, and sections are ordered by their
// newest member, so the view never has to know the whole history up front — while a section can
// still say how much of it is on screen, because the server counts that source directly.

// A generation belongs to the published source recorded when it was accepted, which survives
// republishing. Generations predating that recording are keyed apart by the workflow name they
// retained, so two old workflows never share a section — mirroring the server's own expression.
export function sourceGroupKey(generation) {
  return (
    String(generation?.source_key || "") ||
    `name:${String(generation?.workflow_display_name || "")}`
  );
}

export function sourceGroupLabel(items) {
  const newest = items[0];
  const name = String(newest?.workflow_display_name || "").trim();
  if (!sourceGroupKey(newest).startsWith("name:")) return name || "Published source";
  // The cards still name the workflow they ran, but no published source backs this section.
  return name ? `Unknown source — ${name}` : "Unknown source";
}

// Sections in newest-activity order; a section grows and rises as more history loads.
export function sourceRuns(generations) {
  const sections = new Map();
  for (const generation of sortGenerationsNewestFirst(generations)) {
    const key = sourceGroupKey(generation);
    const section = sections.get(key);
    if (section) section.items.push(generation);
    else sections.set(key, { key, items: [generation] });
  }
  return [...sections.values()];
}

export function sourceGroupsMarkup(generations, cardMarkup, { counts = new Map(), collapsed = new Set() } = {}) {
  return sourceRuns(generations)
    .map((section) => {
      const id = escapeHtml(section.key);
      const closed = collapsed.has(section.key);
      const loaded = section.items.length;
      const total = Math.max(counts.get(section.key) || 0, loaded);
      const plural = total === 1 ? "generation" : "generations";
      const label = escapeHtml(sourceGroupLabel(section.items));
      return `<section class="prompt-group source-group" data-source-group="${id}" data-group-count="${total}" aria-label="Generation source ${label}, ${total} ${plural}">
      <header class="prompt-group-header">
        <button type="button" class="prompt-group-collapse" data-source-toggle="${id}" aria-expanded="${!closed}" aria-controls="source-cards-${id}" aria-label="${closed ? "Expand" : "Collapse"} ${label}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg></button>
        <span class="source-group-name">${label}</span>
        <span class="prompt-group-rule" aria-hidden="true"></span>
        <span class="prompt-group-count">${total} ${plural}${total > loaded ? `<span class="source-group-loaded">${loaded} of ${total} loaded · keep scrolling for more</span>` : ""}</span>
        <button type="button" class="prompt-group-select" data-source-select="${id}" role="checkbox" aria-checked="false" aria-label="Select all ${total} ${plural} from ${label}"><span class="prompt-group-check" aria-hidden="true"></span><span>Select source</span></button>
      </header>
      <div class="prompt-group-grid" id="source-cards-${id}" ${closed ? "hidden" : ""}>${section.items.map(cardMarkup).join("")}</div>
    </section>`;
    })
    .join("");
}

// One whole-source request path: the same inventory the browser selected this source from, so the
// IDs it sends are exactly the ones the server agrees belong here.
export function sourceInventoryUrl(state, key) {
  return `/api/gallery/items?${galleryViewParameters(state, { source_key: key })}`;
}

export function sourceSelectionScope(state, key) {
  return { ...galleryViewScope(state), source_key: key };
}

// Per-source counts come from one aggregate over the same membership the page itself pages, on the
// same triggers as the prompt-group lookup. A failure never hides or invents a section: the header
// simply claims nothing beyond the cards that are loaded.
export function bindGallerySources(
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
  const active = () =>
    getState().galleryLayout === "sources" && Boolean(getState().session?.authenticated);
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
        const rows = await api(`/api/gallery/sources?${galleryViewParameters(state)}`, {
          signal,
          operation: "Generation sources",
        });
        if (signal.aborted || requestedRoute !== stateRoute() || signature !== next) return;
        counts = new Map(rows.map((row) => [row.source_key, row.generation_count]));
        retryCount = 0;
        render();
      } catch (error) {
        if (signal.aborted || requestedRoute !== stateRoute()) return;
        if (retryCount++ < 2) retryTimer = setTimeout(() => { signature = null; afterRender(); }, 1500 * retryCount);
        else notify(error.message || "Could not load generation sources. Refresh to retry.", "error");
      }
    })();
  }

  root.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-source-toggle]");
    if (!toggle) return;
    event.preventDefault();
    const key = toggle.dataset.sourceToggle;
    if (collapsed.has(key)) collapsed.delete(key);
    else collapsed.add(key);
    render();
    root.querySelector(`[data-source-toggle="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  });

  return {
    options,
    afterRender,
    invalidate() {
      signature = null;
    },
  };
}
