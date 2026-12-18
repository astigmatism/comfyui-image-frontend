import { api } from "./api.mjs";
import { pushSelectionToComfyUI } from "./comfyui-push.mjs";
import { icon } from "./icons.mjs";
import { collectionSubtree, collectionTreeRows, escapeHtml } from "./lib.mjs";
import { effectiveGalleryLayout, favoritesMode, galleryFilterActive, galleryFilterSignature, galleryGenerationMatches, galleryViewChecked, galleryViewKeys, galleryViewParameters, galleryViewScope } from "./gallery-view.mjs";
import { checkpointInventoryUrl, checkpointSelectionScope } from "./gallery-checkpoints.mjs";
// The selection toolbar has to know what a Demo Reel forbids, and that rule belongs to the
// feature rather than being guessed here: a reel's images are the appliance's, not the viewer's.
import { demoReelRerunScope, demoReelToolbarTools } from "./demo-reels.mjs";

const terminal = new Set(["succeeded", "cancelled_with_artifacts", "cancelled_without_artifacts", "failed_with_artifacts", "failed_without_artifacts", "interrupted"]);
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const keyFor = (card) => `${card.dataset.galleryCard}:${card.dataset.generationId || card.dataset.collectionId}`;

export function selectionPlan(keys, state) {
  const collections = galleryFilterActive(state) ? [] : state.collections || [];
  const generations = [...new Map([...(state.selectionGenerations || []), ...(state.generations || [])].map((item) => [item.id, item])).values()];
  const chosenFolders = collections.filter((item) => keys.has(`collection:${item.id}`));
  const chosenCards = generations.filter((item) => keys.has(`generation:${item.id}`) && galleryGenerationMatches(state, item));
  const covered = new Set(chosenFolders.flatMap((item) => collectionSubtree(collections, item.id).map((child) => child.id)));
  const descendants = new Set(chosenFolders.flatMap((item) => collectionSubtree(collections, item.id).filter((child) => child.id !== item.id).map((child) => child.id)));
  const folders = chosenFolders.filter((item) => !descendants.has(item.id));
  const cards = chosenCards.filter((item) => !covered.has(item.collection_id));
  const folderContents = collections.filter((item) => covered.has(item.id));
  return {
    generation_ids: cards.map((item) => item.id),
    collection_ids: folders.map((item) => item.id),
    cards,
    folders,
    covered,
    favorites: {
      generation_ids: chosenCards.map((item) => item.id),
      collection_ids: chosenFolders.map((item) => item.id),
      count: chosenCards.length + chosenFolders.length,
      allFavorited: [...chosenCards, ...chosenFolders].every((item) => item.is_favorite),
    },
    // Review marks belong to folders alone and never travel with a subtree, so the bulk
    // action names every chosen folder card individually.
    review: {
      collection_ids: chosenFolders.map((item) => item.id),
      count: chosenFolders.length,
      allMarked: chosenFolders.every((item) => item.for_review),
    },
    downloadable: cards.some((item) => item.image_count > 0 || item.display_artifact?.content_url)
      || folderContents.some((item) => item.generation_count > 0),
    count: cards.length + folders.length,
    generationCount: cards.length + folderContents.reduce((sum, item) => sum + (Number(item.generation_count) || 0), 0),
    active: cards.some((item) => !terminal.has(item.status)) || folders.some((item) => Number(item.remaining_count) > 0),
    summary: [cards.length ? plural(cards.length, "image card") : "", folders.length ? plural(folders.length, "folder") : ""].filter(Boolean).join(" · "),
  };
}

export function transferDialogMarkup(plan, collections, currentCollectionId, { copyOnly = false } = {}) {
  const chosen = plan.covered.has(currentCollectionId) ? null : currentCollectionId;
  const options = [{ collection: { id: "", name: "Home" }, depth: 0 }, ...collectionTreeRows(collections)];
  return `<div class="dialog-frame">
    <header class="dialog-header"><div><h2>Move or copy</h2><p>${escapeHtml(plan.summary)}</p></div><button type="button" class="icon-button" data-bulk-action="close" aria-label="Close">×</button></header>
    <div class="move-dialog-content">
      <p class="help-text">${copyOnly
        ? "Choose one of your own collections. The images stay where they are and you get a copy."
        : "Choose a destination. Copy keeps the originals in their current location."}</p>
      <div class="transfer-destinations" role="radiogroup" aria-label="Destination collection">${options.map(({ collection, depth }) => {
        const blocked = plan.covered.has(collection.id);
        return `<label class="move-option${blocked ? " destination-unavailable" : ""}" style="--collection-depth: ${depth}"><input type="radio" name="bulk_collection_id" value="${escapeHtml(collection.id)}" ${blocked ? "disabled" : ""} ${collection.id === (chosen || "") ? "checked" : ""} /><span>${escapeHtml(collection.name)}${blocked ? '<small>Inside the selection</small>' : collection.id === (currentCollectionId || "") ? '<small>Current location</small>' : ""}</span></label>`;
      }).join("")}</div>
      ${plan.folders.length ? '<p class="help-text">Folders include their images and nested folders.</p>' : ""}
      <p class="help-text" data-transfer-help></p>
      <p class="field-error" data-operation-error role="alert"></p>
    </div>
    <footer class="dialog-actions"><button type="button" class="button secondary" data-bulk-action="close">Cancel</button><div class="transfer-commit-actions"><button type="button" class="button ${copyOnly ? "primary" : "secondary"}" data-bulk-action="copy">Copy here</button>${copyOnly ? "" : '<button type="button" class="button primary" data-bulk-action="move">Move here</button>'}</div></footer>
  </div>`;
}

export function deleteSelectionMarkup(plan, { reel = false } = {}) {
  // A reel's delete is the appliance's act on a shared image: the pictures leave the reel for
  // every account and the idle worker asks for replacements, which is a different promise than
  // the personal delete's "permanently deletes … cannot be undone". A reel's selection is image
  // cards alone — its collection never lists the viewer's folders — so it counts images.
  const subject = reel ? plural(plan.generation_ids.length, "image") : plural(plan.count, "item");
  return `<div class="dialog-frame">
    <header class="dialog-header"><div><h2>Delete ${subject}?</h2><p>${escapeHtml(plan.summary)}</p></div><button type="button" class="icon-button" data-bulk-action="close" aria-label="Close">×</button></header>
    <div class="collection-dialog-content">
      ${reel
        ? `<p>These images belong to the Demo Reel, and every account reads them. Deleting removes <strong>${plural(plan.generation_ids.length, "image")}</strong> for everyone and asks the idle worker for a fresh random replacement.</p>`
        : `<p>This permanently deletes <strong>${plural(plan.generationCount, "generation")}</strong> and all of their stored images. This cannot be undone.</p>`}
      ${plan.folders.length ? `<p>Includes everything inside ${plan.folders.map((item) => `<strong>“${escapeHtml(item.name)}”</strong>`).join(", ")}, including nested folders.</p>` : ""}
      ${plan.active ? '<p>Active generations in the selection will be cancelled and deleted.</p>' : ""}
      <p class="field-error" data-operation-error role="alert"></p>
    </div>
    <footer class="dialog-actions"><button type="button" class="button secondary" data-bulk-action="close">Cancel</button><button type="button" class="button destructive" data-bulk-action="confirm-delete">Delete ${subject}</button></footer>
  </div>`;
}

// Prompt Re-run needs at least one selected item and no reason from the
// application (auto generation, an in-flight submission) to stay closed.
export function rerunToolState(plan, blockedReason = null, busy = false) {
  if (busy) return { disabled: true, title: "Wait for the current operation to finish" };
  if (!plan.count) return { disabled: true, title: "Select images or folders to re-run their prompts" };
  if (blockedReason) return { disabled: true, title: blockedReason };
  return { disabled: false, title: "Re-run the selected prompts with new settings" };
}

// Handing a selection's checkpoints to the generation panel needs image cards: a folder tile carries
// a count and previews, not the model that made its images, so a folder-only selection has nothing
// to read. The application names the reason this tool cannot run — no source chosen, or a workflow
// that offers no checkpoint choices — the same way Prompt Re-run's tool does.
export function checkpointsToolState(plan, blockedReason = null, busy = false) {
  if (busy) return { disabled: true, title: "Wait for the current operation to finish" };
  if (!plan.cards.length) return { disabled: true, title: "Select image cards to check the checkpoints that made them" };
  if (blockedReason) return { disabled: true, title: blockedReason };
  return {
    disabled: false,
    title: `Check the checkpoints that made the ${plural(plan.cards.length, "selected image")}${plan.folders.length ? " — folder tiles carry no checkpoint of their own" : ""}`,
  };
}

export function bindGallerySelection(root, { getState, refresh, notify, openRerun = null, rerunBlocked = () => null, openCheckpoints = null, checkpointsBlocked = () => null, deleteReelSelection = null }) {
  let selected = new Set();
  let selecting = false;
  let anchor = null;
  let route = null;
  let busy = false;
  let operationPlan = null;
  let returnFocusKey = null;
  let syncQueued = false;
  let selectedScope = null;
  let inventory = null;
  let inventorySignature = null;
  let inventoryController = null;
  let inventoryError = false;
  let viewBusy = false;
  let viewRequest = 0;
  let toolbarHost = null;
  const extraGenerations = new Map();
  const groupMembers = new Map();
  // Which generation IDs each By-source section has contributed to the selection, so its checkbox
  // can tell a whole source from part of one.
  const checkpointMembers = new Map();
  const selectionState = () => ({ ...getState(), selectionGenerations: [...extraGenerations.values()] });
  const cards = () => [...root.querySelectorAll("#gallery [data-gallery-card]")];
  const dialogs = () => [...root.querySelectorAll(".gallery-bulk-dialog")];
  const activeDialog = () => dialogs().find((dialog) => dialog.open);
  const requestBody = (plan = operationPlan) => ({ generation_ids: plan.generation_ids, collection_ids: plan.collection_ids, ...(selectedScope || galleryFilterActive(getState()) ? { scope: selectedScope || galleryViewScope(getState()) } : {}) });
  const viewRoute = () => JSON.stringify([getState().session?.user?.id || getState().session?.user?.username, galleryFilterSignature(getState())]);

  function viewSignature() {
    const state = getState();
    return JSON.stringify([viewRoute(), state.generations.map((item) => [item.id, item.status, item.is_favorite, item.image_count]), state.collections.map((item) => [item.id, item.parent_id, item.is_favorite, item.generation_count])]);
  }

  async function loadInventory() {
    const requestedRoute = viewRoute();
    inventorySignature = viewSignature();
    inventoryController?.abort();
    const controller = new AbortController();
    inventoryController = controller;
    inventoryError = false;
    try {
      const result = await api(`/api/gallery/items?${galleryViewParameters(getState())}`, { signal: controller.signal });
      if (controller.signal.aborted || requestedRoute !== viewRoute()) return null;
      inventory = result;
      if (selectedScope) {
        const keys = new Set(galleryViewKeys(result));
        selected = new Set([...selected].filter((key) => keys.has(key)));
        for (const item of result.generations) if (selected.has(`generation:${item.id}`)) extraGenerations.set(item.id, item);
      }
      return result;
    } catch (error) {
      if (!controller.signal.aborted && requestedRoute === viewRoute()) inventoryError = true;
      return null;
    } finally {
      if (inventoryController === controller) {
        inventoryController = null;
        sync();
      }
    }
  }

  function syncView() {
    const classic = effectiveGalleryLayout(getState()) === "classic";
    if ((classic || selectedScope) && getState().session && inventorySignature !== viewSignature()) void loadInventory();
    const header = root.querySelector(".classic-gallery-header");
    if (!header) return;
    const count = header.querySelector(".classic-gallery-count");
    const label = inventoryError ? "Count unavailable" : inventory ? [plural(inventory.generations.length, "generation"), inventory.collection_ids.length ? plural(inventory.collection_ids.length, "folder") : ""].filter(Boolean).join(" · ") : "Loading count…";
    if (count.textContent !== label) count.textContent = label;
    const control = header.querySelector("[data-select-view]");
    control.setAttribute("aria-checked", galleryViewChecked(inventory, selected));
    control.setAttribute("aria-busy", String(viewBusy));
    control.disabled = busy || viewBusy || (!inventoryError && inventory && !galleryViewKeys(inventory).length);
  }

  async function selectView(toggle = true) {
    if (busy || viewBusy) return;
    // The review list is not a server view: it is the owner's marked folders, drawn from
    // state the gallery already holds, so "select all" can only mean the cards on screen.
    const state = getState();
    if (state.reviewFilter && !state.reel && !state.reelsIndex) {
      const visible = cards();
      if (toggle && visible.length && visible.every((card) => selected.has(keyFor(card)))) { finish(); return; }
      selected = new Set(visible.map(keyFor));
      selecting = selected.size > 0;
      sync();
      return;
    }
    if (toggle && galleryViewChecked(inventory, selected) === "true") { finish(); return; }
    const focusHeader = document.activeElement?.matches("[data-select-view]");
    const restoreFocus = () => { if (focusHeader) root.querySelector("[data-select-view]")?.focus({ preventScroll: true }); };
    const request = ++viewRequest;
    const requestedRoute = viewRoute();
    viewBusy = true;
    sync();
    const result = await loadInventory();
    if (request !== viewRequest || requestedRoute !== viewRoute()) return;
    viewBusy = false;
    if (!result) { notify("Could not select all items. Try again.", "error"); sync(); restoreFocus(); return; }
    selectedScope = galleryViewScope(getState());
    for (const item of result.generations) extraGenerations.set(item.id, item);
    selected = new Set(galleryViewKeys(result));
    selecting = selected.size > 0;
    sync();
    restoreFocus();
  }

  // One source, whole: the server answers with exactly the cards that belong to that source under
  // this view's filters, so a source is selected completely whether or not its history is loaded.
  // A checkpoint on its own can be larger than the explicit-ID cap, and then the selection carries
  // that checkpoint's scope snapshot instead — the same escape hatch the whole-view header uses.
  async function selectCheckpoint(key) {
    if (busy || viewBusy) return;
    const state = getState();
    const request = ++viewRequest;
    const requestedRoute = viewRoute();
    const restoreFocus = () => root.querySelector(`[data-checkpoint-select="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
    viewBusy = true;
    sync();
    let result = null;
    try {
      result = await api(checkpointInventoryUrl(state, key));
    } catch (error) {
      if (request === viewRequest && requestedRoute === viewRoute()) notify(error.message || "Could not load the generations for this checkpoint. Try again.", "error");
    }
    if (request !== viewRequest || requestedRoute !== viewRoute()) return;
    viewBusy = false;
    if (result) {
      const keys = result.generations.map((item) => `generation:${item.id}`);
      const whole = keys.length > 0 && keys.every((item) => selected.has(item));
      if (whole) {
        for (const item of keys) { selected.delete(item); extraGenerations.delete(item.slice("generation:".length)); }
        checkpointMembers.delete(key);
        if (selectedScope?.checkpoint_key === key) selectedScope = null;
      } else {
        const next = new Set([...selected, ...keys]);
        if (next.size > 500 && selected.size) notify("Select at most 500 items at a time. Clear some selections first.", "error");
        else {
          if (next.size > 500) selectedScope = checkpointSelectionScope(state, key);
          selected = next;
          checkpointMembers.set(key, new Set(result.generations.map((item) => item.id)));
          for (const item of result.generations) extraGenerations.set(item.id, item);
        }
      }
      selecting = selected.size > 0;
    }
    sync();
    restoreFocus();
  }

  function sync() {
    const state = getState();
    const currentRoute = viewRoute();
    if (!state.session || route !== currentRoute) {
      selected.clear(); extraGenerations.clear(); groupMembers.clear(); checkpointMembers.clear(); selecting = false; anchor = null; route = currentRoute;
      inventoryController?.abort(); inventoryController = null;
      inventory = null; inventorySignature = null; selectedScope = null; inventoryError = false;
      viewBusy = false; viewRequest += 1;
      if (!busy) activeDialog()?.close();
    }
    const visibleCards = cards();
    const visibleKeys = new Set(visibleCards.map(keyFor));
    // A live update can make an unloaded group member stop matching. Prefer it
    // over the older selection snapshot even though it has no visible card.
    for (const item of state.generations) if (extraGenerations.has(item.id)) extraGenerations.set(item.id, item);
    for (const id of extraGenerations.keys()) if (!selectedScope && visibleKeys.has(`generation:${id}`)) extraGenerations.delete(id);
    selected = new Set([...selected].filter((key) => visibleKeys.has(key) || extraGenerations.has(key.slice("generation:".length))));
    for (const [id] of extraGenerations) if (!selected.has(`generation:${id}`)) extraGenerations.delete(id);
    if (galleryFilterActive(state) && !selectedScope) {
      for (const id of [...extraGenerations.keys()]) {
        if (!galleryGenerationMatches(state, extraGenerations.get(id))) {
          extraGenerations.delete(id);
          selected.delete(`generation:${id}`);
        }
      }
      for (const members of groupMembers.values()) {
        for (const id of [...members]) if (!visibleKeys.has(`generation:${id}`) && !extraGenerations.has(id)) members.delete(id);
      }
      for (const [id, members] of [...groupMembers]) if (!members.size) groupMembers.delete(id);
      for (const members of checkpointMembers.values()) {
        for (const id of [...members]) if (!visibleKeys.has(`generation:${id}`) && !extraGenerations.has(id)) members.delete(id);
      }
      for (const [id, members] of [...checkpointMembers]) if (!members.size) checkpointMembers.delete(id);
    }
    selecting = selected.size > 0;
    for (const card of visibleCards) {
      const checked = selected.has(keyFor(card));
      card.classList.toggle("is-selected", checked);
      const control = card.querySelector(".card-select-button");
      control?.setAttribute("aria-checked", String(checked));
      control?.setAttribute("title", checked ? "Deselect card" : "Select card");
      card.querySelectorAll("[draggable]").forEach((image) => { image.draggable = !selecting; });
    }
    for (const group of root.querySelectorAll("[data-prompt-group]")) {
      const ids = new Set([...(groupMembers.get(group.dataset.promptGroup) || []), ...[...group.querySelectorAll('[data-gallery-card="generation"]')].map((card) => card.dataset.generationId)]);
      const count = [...ids].filter((id) => selected.has(`generation:${id}`)).length;
      group.querySelector("[data-prompt-group-select]")?.setAttribute("aria-checked", count === 0 ? "false" : count === Number(group.dataset.groupCount) ? "true" : "mixed");
    }
    // A checkpoint's own count is the server's, so a section only reads as fully selected once
    // every generation it holds is in the selection, loaded or not.
    for (const section of root.querySelectorAll("[data-checkpoint-group]")) {
      const control = section.querySelector("[data-checkpoint-select]");
      const ids = new Set([...(checkpointMembers.get(section.dataset.checkpointGroup) || []), ...[...section.querySelectorAll('[data-gallery-card="generation"]')].map((card) => card.dataset.generationId)]);
      const count = [...ids].filter((id) => selected.has(`generation:${id}`)).length;
      control?.setAttribute("aria-checked", count === 0 ? "false" : count === Number(section.dataset.groupCount) ? "true" : "mixed");
      control?.setAttribute("aria-busy", String(viewBusy));
      if (control) control.disabled = busy || viewBusy;
    }
    syncView();
    root.querySelector(".app-shell")?.classList.toggle("gallery-selection-mode", selecting);
    const host = root.querySelector("#gallery-selection-toolbar");
    if (!host) return;
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    const plan = selectionPlan(selected, selectionState());
    const tools = demoReelToolbarTools(state.reel, state.session?.user?.role === "admin");
    const classic = effectiveGalleryLayout(state) === "classic";
    // The review list is not a server view: it is the marked folders the gallery drew from
    // state, so "select all" — and what counts as fully selected — can only mean the cards
    // on screen, in any layout.
    const reviewMode = Boolean(state.reviewFilter) && !state.reel && !state.reelsIndex;
    const domView = !classic || reviewMode;
    const all = domView ? visibleCards.length > 0 && visibleCards.every((card) => selected.has(keyFor(card))) : galleryViewChecked(inventory, selected) === "true";
    // Keep buttons connected through pointer presses and focus-driven refreshes.
    // Replacing a focused button fires focusout, which refreshes application state
    // and calls sync again; it also loses a click between pointerdown and pointerup.
    if (toolbarHost !== host) {
      toolbarHost = host;
      host.innerHTML = `<span class="selection-count" role="status">0<span class="selection-count-label"> selected</span></span>
        <button type="button" class="button low selection-tool" data-bulk-action="all"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="7" y="7" width="14" height="14" rx="2" /><path d="M16 3H5a2 2 0 0 0-2 2v11m8-2 2 2 4-4" /></svg></button>
        <button type="button" class="button low selection-tool" data-bulk-action="favorite" aria-label="Add to Favorites"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" /></svg></button>
        <button type="button" class="button low selection-tool" data-bulk-action="review" aria-label="Mark for review" title="Mark the selected folders for review">${icon("review")}</button>
        <button type="button" class="button low selection-tool" data-bulk-action="download" aria-label="Download selection" title="Download all available images, including folder contents, as a ZIP"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5" /></svg></button>
        <button type="button" class="button low selection-tool" data-bulk-action="push-comfyui" aria-label="Send to ComfyUI" title="Copy the selected images into the ComfyUI input folder, where a workflow's file input can pick them up">${icon("push")}</button>
        ${openRerun ? '<button type="button" class="button low selection-tool" data-bulk-action="rerun" aria-label="Prompt Re-run…"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /><path d="m10 9 5 3-5 3Z" /></svg></button>' : ""}
        ${openCheckpoints ? `<button type="button" class="button low selection-tool" data-bulk-action="checkpoints" aria-label="Use these checkpoints" title="Check the checkpoints that made the selected images">${icon("checkpoints")}</button>` : ""}
        <button type="button" class="button low selection-tool" data-bulk-action="transfer" aria-label="Move / Copy…" title="Move or copy selected items"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 7h7l2 2h9v11H3Z" /><path d="M13 17v-5m-3 3 3-3 3 3" /></svg></button>
        <button type="button" class="button low selection-tool" data-bulk-action="delete" aria-label="Delete…" title="Delete selected items"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" /></svg></button>
        <button type="button" class="button low selection-tool" data-bulk-action="clear" aria-label="Clear selection" title="Clear selection (Esc)"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M6 18 18 6" /></svg></button>`;
    }
    const attribute = (node, name, value) => {
      if (node.getAttribute(name) !== value) node.setAttribute(name, value);
    };
    const button = (action, disabled, title, label) => {
      const node = host.querySelector(`[data-bulk-action="${action}"]`);
      if (node.disabled !== disabled) node.disabled = disabled;
      if (title !== undefined) attribute(node, "title", title);
      if (label !== undefined) attribute(node, "aria-label", label);
    };
    if (host.hidden !== !selecting) host.hidden = !selecting;
    attribute(host, "aria-busy", String(busy));
    const count = host.querySelector(".selection-count");
    if (count.firstChild.nodeValue !== String(selected.size)) count.firstChild.nodeValue = String(selected.size);
    attribute(count, "aria-label", `${selected.size} selected`);
    attribute(count, "title", plan.summary);
    button("all", all || (domView && !visibleCards.length) || busy || viewBusy,
      domView ? `Select all ${visibleCards.length} loaded items` : "Select the entire current view, including unloaded items",
      domView ? `Select loaded (${visibleCards.length})` : "Select all items in this view");
    button("favorite", !plan.favorites.count || plan.favorites.allFavorited || busy,
      plan.favorites.allFavorited ? "All selected items are already favorites" : "Add selected image and folder cards to Favorites");
    // The review tool points the way the selection needs: folder cards to mark, or — once
    // every chosen folder is already marked — the way back off the list.
    const reviewDirection = !plan.review.count ? "none" : plan.review.allMarked ? "unmark" : "mark";
    button("review", !plan.review.count || busy,
      reviewDirection === "none"
        ? "Select folders to mark for review"
        : reviewDirection === "unmark"
          ? `Unmark ${plural(plan.review.count, "selected folder")} from review`
          : `Mark ${plural(plan.review.count, "selected folder")} for review`,
      reviewDirection === "none"
        ? "Mark for review"
        : reviewDirection === "unmark"
          ? "Unmark selected folders from review"
          : "Mark selected folders for review");
    button("download", !plan.downloadable || busy);
    // A reel is not a folder the viewer can put things in or take things out of, so the toolbar
    // stops offering the tools that would ask it to: pushing into ComfyUI and moving.
    // "Move or copy" stays, because copying a shared image into one's own collection is exactly
    // what a viewer may do with it - it just stops being half of the sentence. Deleting stays
    // the appliance owner's: an administrator is offered it, and it retires the images on the
    // reel itself for every account rather than through the personal gallery delete.
    const hide = (action, allowed) => {
      const node = host.querySelector(`[data-bulk-action="${action}"]`);
      if (node) node.hidden = !allowed;
    };
    hide("push-comfyui", tools.push);
    hide("delete", tools.remove);
    button("push-comfyui", !plan.downloadable || busy);
    if (openRerun) {
      const tool = rerunToolState(plan, rerunBlocked(), busy);
      button("rerun", tool.disabled, tool.title);
    }
    if (openCheckpoints) {
      const tool = checkpointsToolState(plan, checkpointsBlocked(), busy);
      button("checkpoints", tool.disabled, tool.title);
    }
    button("transfer", !plan.count || busy, tools.move ? "Move or copy selected items" : "Copy selected items to one of your collections", tools.move ? "Move / Copy…" : "Copy…");
    button("delete", !plan.count || busy);
    button("clear", busy);
    if (focused?.disabled && selecting) {
      const clear = host.querySelector('[data-bulk-action="clear"]');
      if (!clear.disabled) clear.focus({ preventScroll: true });
    }
  }

  function choose(card, range) {
    if (busy || viewBusy) return;
    const key = keyFor(card);
    const order = cards().map(keyFor);
    if (range && selecting && order.includes(anchor)) {
      const [start, end] = [order.indexOf(anchor), order.indexOf(key)].sort((a, b) => a - b);
      addKeys(order.slice(start, end + 1));
    } else {
      if (selected.has(key)) selected.delete(key);
      else if (selectedScope || selected.size < 500) selected.add(key);
      else notify("Select at most 500 items at a time.", "error");
      anchor = key;
    }
    selecting = selected.size > 0;
    sync();
    card.querySelector(".card-select-button")?.focus({ preventScroll: true });
  }

  function addKeys(keys) {
    const next = new Set([...selected, ...keys]);
    if (!selectedScope && next.size > 500) { notify("Select at most 500 items at a time, or use Select all in the By Sequence view.", "error"); return; }
    selected = next;
  }

  function finish() {
    if (busy) return;
    viewRequest += 1; viewBusy = false;
    selecting = false; selected.clear(); selectedScope = null; extraGenerations.clear(); sync();
    const card = cards().find((item) => keyFor(item) === anchor) || cards()[0];
    card?.querySelector(".card-select-button")?.focus({ preventScroll: true });
  }

  function updateTransferControls() {
    const dialog = root.querySelector("#gallery-transfer-dialog");
    if (!dialog?.open || busy || !operationPlan) return;
    const selectedDestination = dialog.querySelector('[name="bulk_collection_id"]:checked');
    const destination = selectedDestination?.value || null;
    const sameLocation = operationPlan.cards.every((item) => (item.collection_id || null) === destination)
      && operationPlan.folders.every((item) => (item.parent_id || null) === destination);
    const move = dialog.querySelector('[data-bulk-action="move"]');
    // A copy-only destination has no Move button to keep in step with the choice.
    if (move) move.disabled = !selectedDestination || sameLocation;
    dialog.querySelector('[data-bulk-action="copy"]').disabled = !selectedDestination || operationPlan.active;
    dialog.querySelector("[data-transfer-help]").textContent = operationPlan.active
      ? "Copy is available when the selected generations finish. You can move them now."
      : sameLocation ? "Already in this location. Choose another destination to move, or copy here." : "";
  }

  function openDialog(kind) {
    operationPlan = selectionPlan(selected, selectionState());
    if (!operationPlan.count) return;
    returnFocusKey = document.activeElement?.dataset.bulkAction;
    const state = getState();
    const dialog = root.querySelector(kind === "transfer" ? "#gallery-transfer-dialog" : "#gallery-delete-dialog");
    dialog.innerHTML = kind === "transfer"
      ? transferDialogMarkup(operationPlan, state.collections, state.currentCollectionId, { copyOnly: !demoReelToolbarTools(state.reel).move })
      : deleteSelectionMarkup(operationPlan, { reel: Boolean(state.reel) });
    dialog.oncancel = (event) => { if (busy) event.preventDefault(); };
    dialog.onclose = () => { root.querySelector(`#gallery-selection-toolbar [data-bulk-action="${returnFocusKey}"]`)?.focus({ preventScroll: true }); };
    dialog.showModal();
    updateTransferControls();
    (dialog.querySelector('input:checked') || dialog.querySelector('[data-bulk-action="close"]'))?.focus();
  }

  async function perform(operation) {
    const dialog = activeDialog();
    if (!dialog || busy || !operationPlan) return;
    // A reel's delete is the reel's own act, not the gallery's: it travels the reel's actions
    // route through the application, which retires the images for every account and reloads
    // the wall itself. The personal endpoint could not find a shared image at all.
    const reelDelete = operation === "confirm-delete" && Boolean(getState().reel);
    busy = true;
    const destination = dialog.querySelector('[name="bulk_collection_id"]:checked')?.value || null;
    const controls = [...dialog.querySelectorAll("button, input")].map((node) => [node, node.disabled]);
    controls.forEach(([node]) => { node.disabled = true; });
    dialog.setAttribute("aria-busy", "true");
    const submit = dialog.querySelector(`[data-bulk-action="${operation}"]`);
    const oldLabel = submit.textContent;
    submit.textContent = operation === "copy" ? "Copying…" : operation === "move" ? "Moving…" : "Deleting…";
    dialog.querySelector("[data-operation-error]").textContent = "";
    let succeeded = false;
    let result = null;
    try {
      if (reelDelete) {
        await deleteReelSelection(operationPlan);
        selected.clear();
        selecting = false;
      } else if (operation === "confirm-delete") {
        result = await api("/api/gallery/delete", { method: "POST", body: JSON.stringify(requestBody()) });
        const failures = result.items.filter((item) => item.status === "failed");
        const pending = result.items.filter((item) => item.status === "pending");
        selected = new Set(failures.map((item) => `${item.kind}:${item.id}`));
        selecting = failures.length > 0;
        notify(failures.length ? `${result.items.length - failures.length} items removed; ${failures.length} failed. ${failures[0].message}` : pending.length ? "Selection removed. Active generations are being cancelled and deleted." : "Selection deleted.", failures.length ? "error" : "success");
      } else {
        result = await api("/api/gallery/transfer", { method: "POST", body: JSON.stringify({ ...requestBody(), operation, collection_id: destination }) });
        const name = getState().collections.find((item) => item.id === destination)?.name || "Home";
        notify(`${operation === "copy" ? "Copied" : "Moved"} ${plural(operationPlan.count, "item")} to ${name}.`, "success");
        selected.clear(); selecting = false;
      }
      succeeded = true;
      dialog.close();
      // The reel's callback re-reads the wall itself; the personal paths repaint from the
      // operation's result.
      if (!reelDelete) await refresh({ operation, plan: operationPlan, result, destination });
    } catch (error) {
      if (succeeded) notify("The operation completed, but the gallery could not refresh. Reload to see the latest items.", "error");
      else dialog.querySelector("[data-operation-error]").textContent = error.message || "The operation could not be completed.";
    } finally {
      busy = false;
      dialog.removeAttribute("aria-busy");
      controls.forEach(([node, disabled]) => { node.disabled = disabled; });
      submit.textContent = oldLabel;
      updateTransferControls();
      sync();
    }
  }

  async function performToolbarAction(operation) {
    if (busy) return;
    const plan = selectionPlan(selected, selectionState());
    if (operation === "favorite" ? !plan.favorites.count || plan.favorites.allFavorited : !plan.downloadable) return;
    const selection = operation === "favorite" ? plan.favorites : plan;
    const body = JSON.stringify(requestBody(selection));
    busy = true;
    sync();
    let succeeded = false;
    try {
      if (operation === "download") {
        const blob = await api("/api/gallery/download", { method: "POST", body, responseType: "blob" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "gallery-selection.zip";
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        notify("Selection download started.", "success");
      } else if (operation === "push-comfyui") {
        const notice = await pushSelectionToComfyUI(body);
        notify(notice.message, notice.kind);
      } else {
        const result = await api("/api/gallery/favorite", { method: "POST", body });
        for (const id of result.generation_ids) {
          const item = extraGenerations.get(id);
          if (item) extraGenerations.set(id, { ...item, is_favorite: true });
        }
        succeeded = true;
        // Every favorited item just left an unfavorited view, so the snapshot that
        // backed a whole-view selection no longer describes anything selectable.
        if (favoritesMode(getState()) === "unfavorited") {
          selected.clear(); selecting = false; selectedScope = null; extraGenerations.clear();
        }
        await refresh({ operation, plan, result });
        notify(`Added ${plural(plan.favorites.count, "item")} to Favorites.`, "success");
      }
    } catch (error) {
      notify(succeeded ? "Favorites were saved, but the gallery could not refresh. Reload to see them." : error.message || "The operation could not be completed.", "error");
    } finally {
      busy = false;
      sync();
      if (selecting) {
        const button = root.querySelector(`#gallery-selection-toolbar [data-bulk-action="${operation}"]`);
        (button && !button.disabled ? button : root.querySelector('#gallery-selection-toolbar [data-bulk-action="clear"]'))?.focus({ preventScroll: true });
      }
    }
  }

  // Review marks belong to each folder on its own, so the bulk action walks the selection's
  // folder cards one PATCH at a time: there is no gallery scope to fold them into, and a
  // partial failure still leaves every mark that did save exactly where the owner asked.
  async function performBulkReview() {
    if (busy) return;
    const plan = selectionPlan(selected, selectionState());
    const targets = plan.review.collection_ids;
    if (!targets.length) return;
    const mark = !plan.review.allMarked;
    busy = true;
    sync();
    let succeeded = 0;
    let failure = null;
    try {
      const results = await Promise.allSettled(
        targets.map((id) => api(`/api/collections/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ for_review: mark }),
        })),
      );
      for (const result of results) {
        if (result.status === "fulfilled") succeeded += 1;
        else if (!failure) failure = result.reason;
      }
      if (!succeeded && failure) throw failure;
      await refresh({ operation: "review", plan: { ...plan, review: { ...plan.review, for_review: mark } }, result: null });
      const partial = results.some((result) => result.status === "rejected");
      const marked = plural(succeeded, "folder");
      notify(
        partial
          ? `${marked} ${mark ? "marked" : "unmarked"}; ${results.length - succeeded} failed${failure?.message ? `: ${failure.message}` : ""}.`
          : mark ? `Marked ${marked} for review.` : `Unmarked ${marked} from review.`,
        partial ? "error" : "success",
      );
    } catch (error) {
      notify(error.message || "The review marks could not be saved.", "error");
    } finally {
      busy = false;
      sync();
      if (selecting) {
        const button = root.querySelector('#gallery-selection-toolbar [data-bulk-action="review"]');
        (button && !button.disabled ? button : root.querySelector('#gallery-selection-toolbar [data-bulk-action="clear"]'))?.focus({ preventScroll: true });
      }
    }
  }

  root.addEventListener("gallery-select-group", (event) => {
    if (busy) return;
    const { id, generations } = event.detail;
    const visibleGenerations = generations.filter((item) => galleryGenerationMatches(getState(), item));
    const ids = visibleGenerations.map((item) => item.id);
    const all = ids.length && ids.every((item) => selected.has(`generation:${item}`));
    const next = new Set(selected);
    for (const item of ids) { if (all) next.delete(`generation:${item}`); else next.add(`generation:${item}`); }
    if (!selectedScope && next.size > 500) { notify("Select at most 500 items at a time. Clear some selections first.", "error"); return; }
    groupMembers.set(id, new Set(ids));
    for (const item of visibleGenerations) extraGenerations.set(item.id, item);
    selected = next; selecting = selected.size > 0;
    sync();
  });
  root.addEventListener("click", (event) => {
    if (event.target.closest("[data-select-view]")) {
      event.preventDefault(); event.stopImmediatePropagation(); void selectView(); return;
    }
    const checkpoint = event.target.closest("[data-checkpoint-select]");
    if (checkpoint) {
      event.preventDefault(); event.stopImmediatePropagation(); void selectCheckpoint(checkpoint.dataset.checkpointSelect); return;
    }
    const action = event.target.closest("[data-bulk-action]")?.dataset.bulkAction;
    const card = event.target.closest("#gallery [data-gallery-card]");
    if (card && (selecting || event.target.closest(".card-select-button"))) {
      event.preventDefault(); event.stopImmediatePropagation(); choose(card, event.shiftKey); return;
    }
    if (!action) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (busy) return;
    if (action === "all") {
      if (effectiveGalleryLayout(getState()) === "classic") void selectView(false);
      else { addKeys(cards().map(keyFor)); sync(); }
    }
    else if (action === "clear") finish();
    else if (action === "transfer" || action === "delete") openDialog(action);
    else if (action === "rerun") {
      const plan = selectionPlan(selected, selectionState());
      if (rerunToolState(plan, rerunBlocked(), busy).disabled || !openRerun) return;
      returnFocusKey = "rerun";
      // A reel's images belong to the appliance, so the rerun names them explicitly and carries
      // the reel's scope: the preview reads them through the reel, the run belongs to the viewer.
      const scope = demoReelRerunScope(getState().reel);
      openRerun({ plan, body: scope
        ? { generation_ids: plan.generation_ids, collection_ids: [], demo_reel: scope }
        : requestBody(plan) });
    }
    else if (action === "checkpoints") {
      const plan = selectionPlan(selected, selectionState());
      if (!openCheckpoints || checkpointsToolState(plan, checkpointsBlocked(), busy).disabled) return;
      returnFocusKey = "checkpoints";
      // The picker is handed the images, never the other way round: it opens as a draft the owner
      // confirms, so the gallery selection and every panel setting stay theirs to change.
      openCheckpoints(plan, root.querySelector('#gallery-selection-toolbar [data-bulk-action="checkpoints"]'));
    }
    else if (action === "review") void performBulkReview();
    else if (action === "favorite" || action === "download" || action === "push-comfyui") void performToolbarAction(action);
    else if (action === "close") activeDialog()?.close();
    else void perform(action);
  }, true);
  root.addEventListener("change", (event) => {
    if (event.target.name === "bulk_collection_id") updateTransferControls();
  });
  root.addEventListener("keydown", (event) => {
    if ((!selecting && effectiveGalleryLayout(getState()) !== "classic") || busy || activeDialog() || event.target.closest("input, textarea, select, [contenteditable=true]")) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); finish(); }
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      if (effectiveGalleryLayout(getState()) === "classic") void selectView(false);
      else { addKeys(cards().map(keyFor)); sync(); }
    }
  }, true);
  root.addEventListener("dragstart", (event) => { if (selecting && event.target.closest("#gallery")) event.preventDefault(); }, true);
  const observer = new MutationObserver((records) => {
    const relevant = (node) => node.nodeType === 1 && (node.matches("#gallery, [data-gallery-card], [data-prompt-group], .classic-gallery-header, .card-select-button, [data-prompt-group-select]") ||
      node.querySelector("#gallery, [data-gallery-card], [data-prompt-group], .classic-gallery-header, .card-select-button, [data-prompt-group-select]"));
    if (syncQueued || !records.some((record) =>
      (record.target === root || record.target.closest?.("#gallery")) && [...record.addedNodes, ...record.removedNodes].some(relevant))) return;
    syncQueued = true;
    queueMicrotask(() => { syncQueued = false; sync(); });
  });
  observer.observe(root, { childList: true, subtree: true });
  sync();
  return {
    clear: finish,
    sync,
    restoreFocus: () => root.querySelector('#gallery-selection-toolbar [data-bulk-action="rerun"]')?.focus({ preventScroll: true }),
  };
}
