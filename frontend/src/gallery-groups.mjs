import { api } from "./api.mjs";
import { galleryFilterSignature, galleryViewParameters, galleryViewScope } from "./gallery-view.mjs";
import { escapeHtml, sortGenerationsNewestFirst } from "./lib.mjs";

export function promptRuns(generations, metadata = new Map(), { ordered = false } = {}) {
  const groups = [];
  // A Demo Reel's wall arrives in the reel's own fixed order and its sections are its prompt
  // slots: consecutive cards sharing a prompt are one slot's checkpoints, whatever order those
  // cards were accepted in. Every other view re-sorts newest-first and keeps the lookup's
  // acceptance-order runs, which is what a folder's prompt edits form.
  for (const generation of ordered ? generations || [] : sortGenerationsNewestFirst(generations)) {
    const info = metadata.get(generation.id);
    const last = groups.at(-1);
    const same = ordered
      ? Boolean(generation.prompt_fingerprint) && generation.prompt_fingerprint === last?.fingerprint
      : info && last?.info
        ? info.id === last.info.id
        : generation.prompt_fingerprint && generation.prompt_fingerprint === last?.fingerprint;
    if (same) {
      last.items.push(generation);
      // A new arrival can precede cached members of a collapsed run, and the lookup's run id
      // then names the section. A reel's section is its slot, named by its fingerprint, so the
      // arrival only fills in its title.
      if (!last.info && info) { last.info = info; if (!ordered) last.id = info.id; }
    }
    else groups.push({
      id: ordered ? generation.prompt_fingerprint || generation.id : info?.id || generation.id,
      info,
      fingerprint: generation.prompt_fingerprint,
      items: [generation],
    });
  }
  return groups;
}

export function promptGroupsMarkup(generations, cardMarkup, { metadata, collapsed, changes, ordered = false, reelSlots = null, placeholderMarkup = null }) {
  // A reel's wall is read in the reel's own order, and a slot with no picture yet is still a slot
  // the reel owes pictures for. Assembling the sections from the reel's slots rather than from the
  // cards in hand is what lets an empty slot draw its gaps: a section built from the cards alone
  // would simply not exist until its first image arrived, which is exactly when the viewer most
  // needs to see that it is missing.
  const runs = promptRuns(generations, metadata, { ordered });
  const sections = ordered && reelSlots ? reelSections(runs, reelSlots) : runs.map((group) => ({ group, gaps: [] }));
  return sections.map(({ group, gaps }, index) => {
    const id = escapeHtml(group.id);
    const closed = collapsed.has(group.id);
    // A reel's section is headed by the prompt slot it holds: the lookup carries the slot's own
    // title for a reel's runs, and a slot the settings left unnamed reads as its "Prompt N". Its
    // count is what it holds, gaps included, because the acceptance order's runs are not what a
    // slot is. A reel's heading is the slot's name rather than a prompt diff: the settings own the
    // prompt and the reel shows the slot, so there is no edit between two slots to compare here.
    const count = ordered ? group.items.length + gaps.length : Math.max(group.info?.generation_count || 0, group.items.length);
    const change = changes.get(group.id);
    const heading = ordered
      ? `<span class="demo-reel-index-group-name">${escapeHtml(group.info?.slot_title || `Prompt ${index + 1}`)}</span>`
      : `<button type="button" class="prompt-group-changes" data-group-changes="${id}" aria-expanded="false" aria-controls="prompt-group-preview">${group.info?.previous_generation_id === null ? "First prompt"
        : change ? `${change.edit_count} prompt ${change.edit_count === 1 ? "change" : "changes"}` : "Prompt changes"}</button>`;
    const select = ordered ? "" : `<button type="button" class="prompt-group-select" data-prompt-group-select="${id}" role="checkbox" aria-checked="false" aria-label="Select group of ${count} generations" ${group.info ? "" : "disabled"}><span class="prompt-group-check" aria-hidden="true"></span><span>Select group</span></button>`;
    const more = !ordered && count > group.items.length ? `<button type="button" class="button low prompt-group-more" data-group-more="${id}" ${closed ? "hidden" : ""}>Load more in group · ${group.items.length} of ${count} loaded</button>` : "";
    // A reel holds images; a personal folder holds generations. The word is the one a person would
    // use for what the section is counting.
    const word = ordered ? "image" : "generation";
    const plural = count === 1 ? word : `${word}s`;
    return `<section class="prompt-group" data-prompt-group="${id}" data-group-count="${count}" aria-label="Prompt group, ${count} ${plural}">
      <header class="prompt-group-header">
        <button type="button" class="prompt-group-collapse" data-group-toggle="${id}" aria-expanded="${!closed}" aria-controls="prompt-cards-${id}" aria-label="${closed ? "Expand" : "Collapse"} group of ${count} ${plural}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg></button>
        ${heading}
        <span class="prompt-group-rule" aria-hidden="true"></span>
        <span class="prompt-group-count">${count} ${plural}${ordered || group.info ? "" : "+"}</span>
        ${select}
      </header>
      <div class="prompt-group-grid" id="prompt-cards-${id}" ${closed ? "hidden" : ""}>${group.items.map(cardMarkup).join("")}${gaps.length ? gaps.map(placeholderMarkup).join("") : ""}</div>
      ${more}
    </section>`;
  }).join("");
}

// A reel's wall, assembled slot by slot in the order the reel decides in.
//
// `reelSlots` is the reel's own matrix: one entry per prompt slot, in the settings' order, each
// carrying the gaps that slot still owes. A slot that already has pictures keeps the section the
// gallery built for it and gains its gaps after them; a slot with no pictures at all still gets a
// section, because a brand-new reel is otherwise an empty page that explains nothing.
//
// The slot's title is how a section is matched to its gaps: the settings title a slot the same way
// the gallery's lookup does, so "Prompt 3" here is the same "Prompt 3" there.
function reelSections(groups, reelSlots) {
  const byTitle = new Map();
  for (const group of groups) {
    const title = String(group.info?.slot_title || "").trim();
    if (title && !byTitle.has(title)) byTitle.set(title, group);
  }
  const sections = [];
  const used = new Set();
  for (const slot of reelSlots) {
    const group = byTitle.get(slot.title);
    if (group) {
      used.add(group);
      sections.push({ group, gaps: slot.gaps });
      continue;
    }
    if (!slot.gaps.length) continue;
    // A slot the gallery holds no cards for: its section is built from its gaps alone, and carries
    // the identity a real section would, so collapsing it behaves as it does everywhere else.
    sections.push({
      group: { id: `reel-slot-${slot.title}`, info: { slot_title: slot.title }, items: [] },
      gaps: slot.gaps,
    });
  }
  // A section whose slot the payload no longer names keeps its place after the ones it can match.
  for (const group of groups) if (!used.has(group)) sections.push({ group, gaps: [] });
  return sections;
}

export function promptChangesMarkup(change) {
  if (change.first_prompt) return '<p class="prompt-diff-note">First prompt in this folder. There is no earlier group to compare.</p>';
  const snippets = change.snippets.map((parts) => `<p class="prompt-diff-snippet">${parts.map((part) => {
    const tag = part.kind === "removed" ? "del" : part.kind === "added" ? "ins" : "span";
    return `<${tag}>${escapeHtml(part.text)}</${tag}>`;
  }).join("")}</p>`).join("");
  return `<p class="prompt-diff-note">Compared with the previous prompt group · ${change.edit_count} ${change.edit_count === 1 ? "edit" : "edits"}</p>${snippets}${change.omitted_edits ? `<p class="prompt-diff-note">${change.omitted_edits} more edits. Full prompt in generation details.</p>` : ""}<div class="prompt-diff-legend"><del>Removed</del><ins>Added</ins></div>`;
}

export function bindGalleryGroups(root, { getState, render, appendMembers, notify, visibleGenerations = () => (getState().generations || []) }) {
  let route = null;
  let routeRevision = 0;
  let signature = null;
  let controller = null;
  let metadata = new Map();
  const collapsed = new Set();
  const changes = new Map();
  const diffCache = new Map();
  let preview = null;
  let active = null;
  let pinned = false;
  let openTimer, closeTimer;
  let previewRequest = 0;
  let retryTimer;
  let retryCount = 0;
  let suppressFocus = false;
  const pending = new Set();
  const stateRoute = () => {
    const state = getState();
    return `${state.session?.user?.id || state.session?.user?.username || ""}:${galleryFilterSignature(state)}`;
  };
  const url = (id, suffix, extras = {}) => `/api/gallery/prompt-groups/${encodeURIComponent(id)}/${suffix}?${galleryViewParameters(getState(), extras)}`;

  function closePreview() {
    clearTimeout(openTimer); clearTimeout(closeTimer);
    previewRequest += 1;
    active?.setAttribute("aria-expanded", "false");
    active = null; pinned = false;
    if (preview) preview.hidden = true;
  }

  function closeAndFocus() {
    const target = active;
    closePreview();
    suppressFocus = true;
    target?.focus({ preventScroll: true });
    suppressFocus = false;
  }

  function options() {
    if (route !== stateRoute()) {
      controller?.abort(); closePreview(); clearTimeout(retryTimer);
      route = stateRoute(); signature = null; metadata = new Map();
      routeRevision += 1;
      pending.clear();
      collapsed.clear(); changes.clear(); diffCache.clear(); retryCount = 0;
    }
    return { metadata, collapsed, changes };
  }

  function positionPreview() {
    if (!active?.isConnected || preview?.hidden) { closePreview(); return; }
    const bounds = active.getBoundingClientRect();
    const width = preview.offsetWidth;
    preview.style.left = `${Math.max(12, Math.min(bounds.left, window.innerWidth - width - 12))}px`;
    const below = bounds.bottom + 9;
    const top = below + preview.offsetHeight < window.innerHeight - 12 ? below : bounds.top - preview.offsetHeight - 9;
    preview.style.top = `${Math.max(12, top)}px`;
  }

  async function showPreview(button, pin = false) {
    clearTimeout(openTimer); clearTimeout(closeTimer);
    if (active !== button) closePreview();
    active = button; pinned = pin || pinned;
    if (!preview?.isConnected) {
      preview = document.createElement("section");
      preview.id = "prompt-group-preview"; preview.className = "prompt-group-preview";
      preview.setAttribute("role", "dialog"); preview.setAttribute("aria-label", "Prompt changes");
      root.append(preview);
      preview.addEventListener("pointerenter", () => clearTimeout(closeTimer));
      preview.addEventListener("pointerleave", scheduleClose);
      preview.addEventListener("focusin", () => clearTimeout(closeTimer));
      preview.addEventListener("focusout", scheduleClose);
    }
    const request = ++previewRequest;
    const id = button.dataset.groupChanges;
    const group = metadata.get(id) || [...metadata.values()].find((item) => item.id === id);
    const cacheKey = `${id}:${group?.previous_generation_id || ""}`;
    preview.hidden = false;
    button.setAttribute("aria-expanded", "true");
    preview.innerHTML = '<header><strong>Prompt changes</strong><button type="button" class="icon-button" data-close-prompt-preview aria-label="Close prompt changes">×</button></header><div data-prompt-diff-body role="status">Loading changes…</div>';
    positionPreview();
    try {
      const change = diffCache.get(cacheKey) || await api(url(id, "changes"));
      if (request !== previewRequest || active !== button) return;
      diffCache.set(cacheKey, change); changes.set(id, change);
      button.textContent = change.first_prompt ? "First prompt" : `${change.edit_count} prompt ${change.edit_count === 1 ? "change" : "changes"}`;
      preview.querySelector("[data-prompt-diff-body]").innerHTML = promptChangesMarkup(change);
      positionPreview();
    } catch (error) {
      if (request !== previewRequest) return;
      preview.querySelector("[data-prompt-diff-body]").textContent = error.message || "Could not load prompt changes. Reopen to retry.";
      positionPreview();
    }
  }

  function scheduleClose() {
    if (!pinned) closeTimer = setTimeout(() => {
      if (!preview?.contains(document.activeElement) && document.activeElement !== active) closePreview();
    }, 200);
  }

  function afterRender() {
    options();
    if (active && !active.isConnected) closePreview();
    const state = getState();
    if (!state.session?.authenticated) return;
    // The prompt-group lookup serves the By Prompt layout and a Demo Reel's wall: a folder's By
    // Sequence and By Checkpoint layouts list cards plainly and never ask which prompt made them,
    // while a reel asks so that its sections can be headed by the prompt slot they hold.
    if (state.galleryLayout !== "grouped" && !state.reel) {
      controller?.abort(); closePreview(); clearTimeout(retryTimer); signature = null;
      return;
    }
    for (const button of root.querySelectorAll("[data-prompt-group-select], [data-group-more]")) {
      if (pending.has(button.dataset.promptGroupSelect || button.dataset.groupMore)) button.disabled = true;
    }
    const next = visibleGenerations().map((item) => `${item.id}:${item.prompt_fingerprint}`).join("|");
    if (next === signature) return;
    signature = next;
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    const requestedRoute = route;
    const ids = visibleGenerations().map((item) => item.id);
    if (!ids.length) return;
    void (async () => {
      const found = new Map();
      try {
        for (let offset = 0; offset < ids.length; offset += 500) {
          const rows = await api("/api/gallery/prompt-groups/lookup", { method: "POST", signal, body: JSON.stringify({ ...galleryViewScope(state), generation_ids: ids.slice(offset, offset + 500) }) });
          for (const row of rows) found.set(row.generation_id, row.group);
        }
        if (signal.aborted || requestedRoute !== stateRoute() || signature !== next) return;
        for (const [id, info] of found) if (collapsed.has(id) || collapsed.has(metadata.get(id)?.id)) collapsed.add(info.id);
        for (const [id, info] of found) {
          const previous = metadata.get(id);
          if (previous && previous.previous_generation_id !== info.previous_generation_id) changes.delete(info.id);
        }
        metadata = found;
        retryCount = 0;
        render();
      } catch (error) {
        if (signal.aborted || requestedRoute !== stateRoute()) return;
        if (retryCount++ < 2) retryTimer = setTimeout(() => { signature = null; afterRender(); }, 1500 * retryCount);
        else notify(error.message || "Could not load prompt groups. Refresh to retry.", "error");
      }
    })();
  }

  root.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-group-toggle], [data-prompt-group-select], [data-group-changes], [data-close-prompt-preview], [data-group-more]");
    if (!button) return;
    event.preventDefault();
    if (button.hasAttribute("data-close-prompt-preview")) { closeAndFocus(); return; }
    if (button.dataset.groupChanges) {
      if (active === button && pinned) closePreview();
      else await showPreview(button, true);
      return;
    }
    const id = button.dataset.groupToggle || button.dataset.promptGroupSelect || button.dataset.groupMore;
    if (button.dataset.groupToggle) {
      if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
      render();
      root.querySelector(`[data-group-toggle="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
      return;
    }
    const requestRoute = stateRoute();
    const requestRevision = routeRevision;
    if (pending.has(id)) return;
    pending.add(id);
    const selection = Boolean(button.dataset.promptGroupSelect);
    button.disabled = true; button.setAttribute("aria-busy", "true");
    try {
      const group = promptRuns(visibleGenerations(), metadata).find((item) => item.id === id);
      const oldest = group?.items.at(-1);
      const cursor = oldest ? btoa(JSON.stringify({ accepted_at: oldest.accepted_at, id: oldest.id })).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") : "";
      const page = await api(url(id, "members", selection ? { selection: "true" } : { cursor }));
      if (requestRoute !== stateRoute() || requestRevision !== routeRevision) return;
      if (selection) root.dispatchEvent(new CustomEvent("gallery-select-group", { detail: { id, generations: page.items } }));
      else appendMembers(page.items);
    } catch (error) { if (requestRoute === stateRoute() && requestRevision === routeRevision) notify(error.message, "error"); }
    finally {
      if (requestRevision === routeRevision) pending.delete(id);
      button.disabled = false; button.removeAttribute("aria-busy");
      if (requestRoute === stateRoute() && requestRevision === routeRevision) for (const control of root.querySelectorAll("[data-prompt-group-select], [data-group-more]")) {
        if ((control.dataset.promptGroupSelect || control.dataset.groupMore) === id) {
          control.disabled = false;
          if (selection && control.dataset.promptGroupSelect && (document.activeElement === document.body || document.activeElement === root)) control.focus({ preventScroll: true });
        }
      }
    }
  });
  root.addEventListener("pointerover", (event) => {
    const button = event.target.closest("[data-group-changes]");
    if (!button || button.contains(event.relatedTarget) || pinned) return;
    clearTimeout(closeTimer); clearTimeout(openTimer);
    openTimer = setTimeout(() => void showPreview(button), 200);
  });
  root.addEventListener("pointerout", (event) => {
    if (event.target.closest("[data-group-changes]") && !event.target.closest("[data-group-changes]").contains(event.relatedTarget)) { clearTimeout(openTimer); scheduleClose(); }
  });
  root.addEventListener("focusin", (event) => { if (!suppressFocus && event.target.matches("[data-group-changes]")) void showPreview(event.target); });
  root.addEventListener("focusout", (event) => { if (event.target.matches("[data-group-changes]")) scheduleClose(); });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && active) { event.preventDefault(); event.stopImmediatePropagation(); closeAndFocus(); }
  }, true);
  document.addEventListener("pointerdown", (event) => { if (active && !active.contains(event.target) && !preview?.contains(event.target)) closePreview(); }, true);
  document.addEventListener("scroll", (event) => { if (active && !preview?.contains(event.target)) closePreview(); }, true);
  window.addEventListener("resize", () => { if (active) positionPreview(); });
  return {
    options, afterRender,
    invalidate() { signature = null; },
    paginationCursor(cursor) {
      const last = promptRuns(visibleGenerations(), metadata).at(-1);
      return cursor && last?.info && collapsed.has(last.id) ? last.info.after_cursor : cursor;
    },
  };
}
