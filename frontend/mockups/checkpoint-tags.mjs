// Interactive design preview: checkpoint tags in the generation source picker.
//
// The dialog chrome, tier board and card markup mirror the production
// sourcePickerDialogMarkup() in src/render.mjs, so every proposal here sits on
// the real design instead of a lookalike. Query-string state lets a screenshot
// run address any candidate by URL alone; the scene also stays clickable for a
// live review in the preview host.
//
//   ?choice=sections|filter|sidebar|none   which candidate layout to render
//   ?mode=tiers|tags                       the sections candidate's board mode
//   ?filters=photoreal,anime               active filter chips (filter candidate)
//   ?sidebar=portrait|untagged|all         selected sidebar entry (sidebar candidate)
//   ?popover=open&for=<checkpoint-value>   the tag editor open on one checkpoint
//   ?open=false                            render without showing the dialog

const params = new URLSearchParams(location.search);
const dialog = document.querySelector("#source-picker-dialog");

const escape = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const identity = (letter) => "cp1_" + letter.repeat(64);

// A small deterministic palette keeps tags scannable the way the tier colors do.
const TAG_PALETTE = ["#7bab87", "#d9a06c", "#8e8bc9", "#d98383", "#6fa8c9", "#c9a86f", "#79b7a2", "#b48ec9"];
function tagColor(tag) {
  let hash = 0;
  for (const character of String(tag)) hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  return TAG_PALETTE[hash % TAG_PALETTE.length];
}

// ---------------------------------------------------------------- fixtures ---

const WORKFLOWS = [
  { key: "moody-krea2-mix-v4", tier: "Krea 2", name: "Moody Krea 2 Mix V4", meta: "~1m 30s · 42 nodes · 1 upscale" },
  { key: "flux-dev-hires", tier: "Flux", name: "Flux Dev 1.1 Hires", meta: "~2m 10s · 55 nodes · 2 upscales" },
];

const CHECKPOINTS = [
  { value: "krea2-v5", label: "Moody Krea2 V5", badge: "BF16", tier: "A", id: identity("a") },
  { value: "krea2-v4", label: "Moody Krea2 V4", badge: "INT8", tier: "A", id: identity("b") },
  { value: "flux-dev-hires", label: "Flux Dev 1.1 Hires", badge: "", tier: "B", id: identity("c") },
  { value: "flux-realism", label: "Flux Realism Engine", badge: "", tier: "B", id: identity("d") },
  { value: "realvis-xl", label: "Realistic Vision V6.1", badge: "", tier: "B", id: identity("e") },
  { value: "krea2-fast", label: "Moody Krea2 Fast v4", badge: "", tier: "C", id: identity("f") },
  { value: "juggernaut-xl", label: "Juggernaut XL X", badge: "", tier: "C", id: identity("g") },
  { value: "dreamshaper-xl", label: "DreamShaper XL Turbo", badge: "", tier: "C", id: identity("h") },
  { value: "toonyou-v2", label: "ToonYou V2", badge: "", tier: "D", id: identity("i") },
  { value: "sdxl-base", label: "SDXL Base 1.0", badge: "", tier: "D", id: identity("j") },
];

// The seeded curation: goal-shaped tags over the checkpoint identities, with
// multi-tag models, single-tag models and one model nobody has tagged yet.
const SEED_TAGS = {
  [identity("a")]: ["photoreal", "portraits"],
  [identity("b")]: ["photoreal"],
  [identity("c")]: ["photoreal", "landscapes"],
  [identity("d")]: ["photoreal"],
  [identity("e")]: ["photoreal", "portraits"],
  [identity("f")]: ["quick drafts"],
  [identity("g")]: ["photoreal", "nsfw"],
  [identity("h")]: ["anime", "quick drafts"],
  [identity("i")]: ["anime"],
  [identity("j")]: [],
};

const TIERS = ["A", "B", "C", "D", "F"];
const UNTAGGED = "untagged";
const MAX_TAG_LENGTH = 24;

const state = {
  choice: ["sections", "filter", "sidebar", "none"].includes(params.get("choice")) ? params.get("choice") : "sections",
  mode: params.get("mode") === "tiers" ? "tiers" : "tags",
  filters: new Set(String(params.get("filters") || "").split(",").map((tag) => decodeURIComponent(tag)).filter(Boolean)),
  sidebar: params.get("sidebar") || "all",
  popover: params.get("popover") === "open" ? (params.get("for") || CHECKPOINTS[0].value) : null,
  tags: structuredClone(SEED_TAGS),
  selected: new Set([CHECKPOINTS[0].value, CHECKPOINTS[2].value]),
};

// ------------------------------------------------------------ tag helpers ---

function vocabulary() {
  const names = new Set();
  for (const list of Object.values(state.tags)) for (const name of list) names.add(name);
  return [...names].sort((first, second) => first.localeCompare(second));
}

function tagsOf(checkpoint) {
  return state.tags[checkpoint.id] || [];
}

function isUntagged(checkpoint) {
  return tagsOf(checkpoint).length === 0;
}

function matchesFilters(checkpoint) {
  if (!state.filters.size) return true;
  if (state.filters.has(UNTAGGED) && isUntagged(checkpoint)) return true;
  const tags = tagsOf(checkpoint);
  for (const filter of state.filters) if (filter !== UNTAGGED && tags.includes(filter)) return true;
  return false;
}

function checkpointsForTag(tag) {
  if (tag === UNTAGGED) return CHECKPOINTS.filter(isUntagged);
  return CHECKPOINTS.filter((checkpoint) => tagsOf(checkpoint).includes(tag));
}

function addTagTo(checkpoint, name) {
  const trimmed = String(name || "").trim().slice(0, MAX_TAG_LENGTH);
  if (!trimmed) return null;
  const existing = vocabulary().find((tag) => tag.toLocaleLowerCase() === trimmed.toLocaleLowerCase());
  const list = (state.tags[checkpoint.id] ||= []);
  if (!list.includes(existing || trimmed)) list.push(existing || trimmed);
  list.sort((first, second) => first.localeCompare(second));
  return existing || trimmed;
}

function removeTagFrom(checkpoint, tag) {
  const list = state.tags[checkpoint.id];
  if (!list) return;
  const index = list.indexOf(tag);
  if (index >= 0) list.splice(index, 1);
}

// ------------------------------------------------------------- markup parts ---

function headerMarkup() {
  return `<header class="dialog-header source-picker-dialog-header">
      <div><h2 id="source-picker-title">Generation source</h2><p>Choose one workflow, then select the checkpoints to run.</p></div>
      <button type="button" class="icon-button source-picker-dialog-close" data-action="cancel-generation-source-dialog" aria-label="Cancel source selection" title="Cancel source selection"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
    </header>`;
}

function workflowRowMarkup() {
  return `<div class="source-workflow-field">
        <span class="source-workflow-label" id="source-workflow-label">Workflow</span>
        <div class="source-workflow-row" role="radiogroup" aria-labelledby="source-workflow-label">${WORKFLOWS.map((workflow, index) => `<button type="button" role="radio" class="source-workflow-option" aria-checked="${index === 0}" tabindex="${index === 0 ? "0" : "-1"}" title="${escape(workflow.name)}">
            <span class="source-workflow-option-tier">${escape(workflow.tier)}</span>
            <strong class="source-workflow-option-name">${escape(workflow.name)}</strong>
            <small class="source-workflow-option-meta">${escape(workflow.meta)}</small>
          </button>`).join("")}
        </div>
      </div>`;
}

function headingMarkup() {
  const total = CHECKPOINTS.length;
  const selectedCount = state.selected.size;
  const hints = {
    none: "Drag checkpoints between tiers. New checkpoints start at C.",
    sections: state.mode === "tags"
      ? "Checkpoints are grouped by the tags you gave them. A model listed under several tags is selected once."
      : "Drag checkpoints between tiers. New checkpoints start at C.",
    filter: "Drag checkpoints between tiers. The tag chips narrow this list; an empty tier keeps its place.",
    sidebar: "Pick a tag to see only its checkpoints. Dragging still ranks models within tiers.",
  };
  const viewSwitch = state.choice === "sections"
    ? `<div class="checkpoint-view-switch" role="group" aria-label="Checkpoint board">
          <button type="button" data-action="set-mode" data-mode="tiers" aria-pressed="${state.mode === "tiers"}">Tiers</button>
          <button type="button" data-action="set-mode" data-mode="tags" aria-pressed="${state.mode === "tags"}">By Tag</button>
        </div>`
    : "";
  return `<div class="checkpoint-picker-heading">
        <div><span><h3>Checkpoints</h3><small data-source-selection-count>${escape(`${selectedCount} of ${total} selected`)}</small></span><p>${escape(hints[state.choice] || hints.none)}</p></div>
        <div class="checkpoint-picker-tools">
          ${viewSwitch}
          <label class="checkpoint-search"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4" /></svg><input type="search" placeholder="Search checkpoints" aria-label="Search checkpoints" /></label>
          <button type="button" class="button low" data-action="select-all-checkpoints" ${selectedCount === total ? "disabled" : ""}>Select all</button>
          <button type="button" class="button low" data-action="clear-all-checkpoints" ${selectedCount ? "" : "disabled"}>Clear all</button>
        </div>
      </div>`;
}

function dragHandleMarkup(checkpoint, disabled) {
  return `<button type="button" class="checkpoint-drag-handle" data-checkpoint-drag-handle aria-label="Move ${escape(checkpoint.label)} between tiers" title="Drag, or Alt+Arrow keys, to change tier" draggable="${disabled ? "false" : "true"}" ${disabled ? "disabled" : ""}><span aria-hidden="true"></span></button>`;
}

function tagChipMarkup(checkpoint, tag) {
  return `<button type="button" class="checkpoint-tag-chip" style="--tag-accent: ${tagColor(tag)}" data-action="edit-tags" data-checkpoint-value="${escape(checkpoint.value)}" title="Edit the tags of ${escape(checkpoint.label)}">${escape(tag)}</button>`;
}

function tagEditorMarkup(checkpoint) {
  const assigned = new Set(tagsOf(checkpoint));
  const tags = vocabulary();
  const options = tags.map((tag) => `<li>
          <label class="checkpoint-tag-option" style="--tag-accent: ${tagColor(tag)}">
            <input type="checkbox" data-action="toggle-tag" data-checkpoint-value="${escape(checkpoint.value)}" data-tag="${escape(tag)}" ${assigned.has(tag) ? "checked" : ""} />
            <span aria-hidden="true"></span><em aria-hidden="true"></em>${escape(tag)}
          </label>
        </li>`).join("");
  return `<div class="checkpoint-tag-popover" role="dialog" aria-label="Tags for ${escape(checkpoint.label)}">
        <header><strong>Tags</strong><small title="${escape(checkpoint.label)}">${escape(checkpoint.label)}</small>
          <button type="button" class="icon-button" data-action="close-tag-popover" aria-label="Close the tag editor" title="Close"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
        </header>
        <ul class="checkpoint-tag-options">${options || '<li class="checkpoint-tag-none">No tags yet — create the first one below.</li>'}</ul>
        <div class="checkpoint-tag-new" data-action="create-tag" data-checkpoint-value="${escape(checkpoint.value)}">
          <input name="tag" maxlength="${MAX_TAG_LENGTH}" placeholder="New tag…" aria-label="Name of a new tag" autocomplete="off" />
          <button type="button" class="button low" data-action="create-tag-submit">Add</button>
        </div>
        <p class="checkpoint-tag-hint">Uncheck a tag to remove it. Tags follow the model across every workflow and stay private to your account.</p>
      </div>`;
}

function cardMarkup(checkpoint, { handle = true } = {}) {
  const selected = state.selected.has(checkpoint.value);
  const showTags = state.choice !== "none";
  const chips = showTags
    ? `<div class="checkpoint-card-tags">${tagsOf(checkpoint).map((tag) => tagChipMarkup(checkpoint, tag)).join("")}<button type="button" class="checkpoint-tag-add" data-action="edit-tags" data-checkpoint-value="${escape(checkpoint.value)}" aria-label="Edit the tags of ${escape(checkpoint.label)}" title="Edit tags">+</button></div>`
    : "";
  const popover = showTags && state.popover === checkpoint.value ? tagEditorMarkup(checkpoint) : "";
  return `<article class="checkpoint-card${selected ? " is-selected" : ""}${handle ? "" : " no-handle"}" data-checkpoint-card data-checkpoint-value="${escape(checkpoint.value)}" role="listitem">
      ${handle ? dragHandleMarkup(checkpoint, false) : ""}
      <div class="checkpoint-card-main">
        <label class="checkpoint-choice-body"><input type="checkbox" data-source-model-choice data-checkpoint-value="${escape(checkpoint.value)}" aria-label="${escape(checkpoint.label)}" ${selected ? "checked" : ""} /><span aria-hidden="true"></span><strong title="${escape(checkpoint.label)}">${escape(checkpoint.label)}</strong>${checkpoint.badge ? `<small>${escape(checkpoint.badge)}</small>` : ""}</label>
        ${chips}
        ${popover}
      </div>
    </article>`;
}

function tierSelectToggleMarkup({ action, key, label, items }) {
  const selectedCount = items.filter((checkpoint) => state.selected.has(checkpoint.value)).length;
  const allSelected = items.length > 0 && selectedCount === items.length;
  const someSelected = selectedCount > 0 && !allSelected;
  return `<label class="checkpoint-tier-toggle" title="${escape(label)}">
          <input type="checkbox" data-action="${action}" data-key="${escape(key)}" aria-label="${escape(label)}" ${allSelected ? "checked" : ""} ${someSelected ? 'data-indeterminate="true"' : ""} ${items.length ? "" : "disabled"} />
          <span aria-hidden="true"></span><small>${selectedCount}/${items.length}</small>
        </label>`;
}

function tierBoardMarkup({ visible = null, emptyCopy = "Drop checkpoints here" } = {}) {
  const choices = visible || CHECKPOINTS;
  const tiers = TIERS.map((tier) => {
    const inTier = CHECKPOINTS.filter((checkpoint) => checkpoint.tier === tier);
    const visibleInTier = inTier.filter((checkpoint) => choices.includes(checkpoint));
    const cards = visibleInTier.map((checkpoint) => cardMarkup(checkpoint)).join("");
    return `<section class="checkpoint-tier checkpoint-tier-${tier}" data-checkpoint-tier="${tier}" aria-label="${tier} tier">
        <div class="checkpoint-tier-rail">
          <strong><span>${tier}</span></strong>
          ${tierSelectToggleMarkup({ action: "toggle-tier", key: tier, label: `Select every checkpoint in tier ${tier}`, items: inTier })}
        </div>
        <div class="checkpoint-tier-grid" role="list">${cards || `<p class="checkpoint-tier-empty">${escape(visibleInTier.length || choices === null ? emptyCopy : emptyCopy)}</p>`}</div>
      </section>`;
  }).join("");
  return `<div class="checkpoint-tier-board" data-checkpoint-tier-board>${tiers}</div>`;
}

function tagSectionMarkup(tag, items) {
  const label = tag === UNTAGGED ? "Untagged" : tag;
  const accent = tag === UNTAGGED ? "#718096" : tagColor(tag);
  return `<section class="checkpoint-tag-section" data-tag="${escape(label)}" style="--tag-accent: ${accent}; --tier-accent: ${accent}">
        <header class="checkpoint-tag-section-header">
          <span class="checkpoint-tag-section-dot" aria-hidden="true"></span>
          <span class="checkpoint-tag-section-name">${escape(label)}</span>
          <span class="checkpoint-tag-section-count">${items.length} checkpoint${items.length === 1 ? "" : "s"}</span>
          <span class="checkpoint-tag-section-rule" aria-hidden="true"></span>
          ${tierSelectToggleMarkup({ action: "toggle-tag-section", key: label, label: `Select every checkpoint tagged ${label}`, items })}
        </header>
        <div class="checkpoint-tier-grid" role="list">${items.map((checkpoint) => cardMarkup(checkpoint, { handle: false })).join("")}</div>
      </section>`;
}

function tagBoardMarkup() {
  const sections = [...vocabulary().map((tag) => tagSectionMarkup(tag, checkpointsForTag(tag))), tagSectionMarkup(UNTAGGED, checkpointsForTag(UNTAGGED))];
  return `<div class="checkpoint-tier-board checkpoint-tag-board" data-checkpoint-tag-board>${sections.join("")}</div>`;
}

function filterChipMarkup(tag, count) {
  const accent = tag === UNTAGGED ? "#718096" : tagColor(tag);
  const pressed = state.filters.has(tag);
  return `<button type="button" class="checkpoint-tag-filter-chip" style="--tag-accent: ${accent}" data-action="filter-tag" data-tag="${escape(tag)}" aria-pressed="${pressed}">${escape(tag)} <small>${count}</small></button>`;
}

function filterRailMarkup() {
  const chips = vocabulary().map((tag) => filterChipMarkup(tag, checkpointsForTag(tag).length)).join("");
  const untagged = filterChipMarkup(UNTAGGED, checkpointsForTag(UNTAGGED).length);
  const clear = state.filters.size ? `<button type="button" class="checkpoint-tag-filter-clear" data-action="clear-filters">Clear</button>` : "";
  return `<div class="checkpoint-tag-filter" role="group" aria-label="Filter checkpoints by tag">
        <span class="checkpoint-tag-filter-label" aria-hidden="true">Tags</span>
        ${chips}${untagged}${clear}
      </div>`;
}

function sidebarItemMarkup({ key, label, count, accent, current }) {
  return `<button type="button" class="checkpoint-tag-sidebar-item" style="--tag-accent: ${accent}" data-action="sidebar-tag" data-tag="${escape(key)}" aria-current="${current}">
          <span class="checkpoint-tag-sidebar-name"><span class="checkpoint-tag-section-dot" aria-hidden="true"></span>${escape(label)}</span><small>${count}</small>
        </button>`;
}

function sidebarMarkup() {
  const entries = [
    sidebarItemMarkup({ key: "all", label: "All checkpoints", count: CHECKPOINTS.length, accent: "#5b9cf5", current: state.sidebar === "all" }),
    '<span class="checkpoint-tag-sidebar-sep" aria-hidden="true"></span>',
    ...vocabulary().map((tag) => sidebarItemMarkup({ key: tag, label: tag, count: checkpointsForTag(tag).length, accent: tagColor(tag), current: state.sidebar === tag })),
    sidebarItemMarkup({ key: UNTAGGED, label: "Untagged", count: checkpointsForTag(UNTAGGED).length, accent: "#718096", current: state.sidebar === UNTAGGED }),
  ];
  return `<nav class="checkpoint-tag-sidebar" aria-label="Checkpoint tags">${entries.join("")}</nav>`;
}

function footerMarkup() {
  const count = state.selected.size;
  return `<footer class="dialog-actions">
      <p class="source-picker-summary">${escape(`${count} checkpoint${count === 1 ? "" : "s"} selected · ${count} generation${count === 1 ? "" : "s"} will be queued`)}</p>
      <button type="button" class="button secondary" data-action="cancel-generation-source-dialog">Cancel</button>
      <button type="button" class="button primary" data-action="apply-generation-source-dialog" ${count ? "" : "disabled"}>Apply</button>
    </footer>`;
}

// ------------------------------------------------------------------- render ---

function render() {
  let middle = headingMarkup();
  let contentClass = "source-picker-dialog-content";
  if (state.choice === "filter") {
    middle += filterRailMarkup();
    middle += tierBoardMarkup({ visible: CHECKPOINTS.filter(matchesFilters), emptyCopy: "No matching checkpoints" });
    contentClass += " has-filter-row";
  } else if (state.choice === "sidebar") {
    const visible = state.sidebar === "all"
      ? CHECKPOINTS
      : state.sidebar === UNTAGGED
        ? CHECKPOINTS.filter(isUntagged)
        : CHECKPOINTS.filter((checkpoint) => tagsOf(checkpoint).includes(state.sidebar));
    middle += `<div class="checkpoint-tag-layout">${sidebarMarkup()}${tierBoardMarkup({ visible, emptyCopy: "No matching checkpoints" })}</div>`;
  } else if (state.choice === "sections" && state.mode === "tags") {
    middle += tagBoardMarkup();
  } else {
    middle += tierBoardMarkup();
  }
  dialog.innerHTML = `<form class="dialog-frame source-picker-dialog-frame" method="dialog">${headerMarkup()}<div class="${contentClass}">${workflowRowMarkup()}${middle}</div>${footerMarkup()}</form>`;
}

function openDialog() {
  render();
  if (!dialog.open) dialog.showModal();
}

// ----------------------------------------------------------------- events ---

function rerenderKeepingPopover() {
  render();
}

dialog.addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) {
    if (state.popover && !event.target.closest(".checkpoint-tag-popover")) {
      state.popover = null;
      rerenderKeepingPopover();
    }
    return;
  }
  const action = target.dataset.action;
  if (action === "edit-tags") {
    state.popover = state.popover === target.dataset.checkpointValue ? null : target.dataset.checkpointValue;
    rerenderKeepingPopover();
  } else if (action === "close-tag-popover") {
    state.popover = null;
    rerenderKeepingPopover();
  } else if (action === "set-mode") {
    state.mode = target.dataset.mode === "tiers" ? "tiers" : "tags";
    state.popover = null;
    rerenderKeepingPopover();
  } else if (action === "filter-tag") {
    const tag = target.dataset.tag;
    if (state.filters.has(tag)) state.filters.delete(tag);
    else state.filters.add(tag);
    state.popover = null;
    rerenderKeepingPopover();
  } else if (action === "clear-filters") {
    state.filters.clear();
    rerenderKeepingPopover();
  } else if (action === "sidebar-tag") {
    state.sidebar = target.dataset.tag;
    state.popover = null;
    rerenderKeepingPopover();
  } else if (action === "select-all-checkpoints") {
    for (const checkpoint of CHECKPOINTS) state.selected.add(checkpoint.value);
    rerenderKeepingPopover();
  } else if (action === "clear-all-checkpoints") {
    state.selected.clear();
    rerenderKeepingPopover();
  }
});

dialog.addEventListener("change", (event) => {
  const input = event.target;
  const action = input.dataset?.action;
  const checkpoint = CHECKPOINTS.find((item) => item.value === input.dataset.checkpointValue);
  if (input.matches("[data-source-model-choice]") && checkpoint) {
    if (input.checked) state.selected.add(checkpoint.value);
    else state.selected.delete(checkpoint.value);
    rerenderKeepingPopover();
  } else if (action === "toggle-tag" && checkpoint) {
    if (input.checked) addTagTo(checkpoint, input.dataset.tag);
    else removeTagFrom(checkpoint, input.dataset.tag);
    rerenderKeepingPopover();
  } else if (action === "toggle-tier") {
    const items = CHECKPOINTS.filter((item) => item.tier === input.dataset.key);
    const allSelected = items.every((item) => state.selected.has(item.value));
    for (const item of items) {
      if (allSelected) state.selected.delete(item.value);
      else state.selected.add(item.value);
    }
    rerenderKeepingPopover();
  } else if (action === "toggle-tag-section") {
    const items = input.dataset.key === UNTAGGED ? CHECKPOINTS.filter(isUntagged) : CHECKPOINTS.filter((item) => tagsOf(item).includes(input.dataset.key));
    const allSelected = items.length > 0 && items.every((item) => state.selected.has(item.value));
    for (const item of items) {
      if (allSelected) state.selected.delete(item.value);
      else state.selected.add(item.value);
    }
    rerenderKeepingPopover();
  }
});

// The dialog frame is a <form> and a form cannot nest inside it, so the
// new-tag field is a div: the Add button and Enter both come through here,
// exactly as the shipped picker handles them.
function submitNewTag(control) {
  const wrapper = control?.closest?.(".checkpoint-tag-new");
  const input = wrapper?.querySelector('input[name="tag"]');
  if (!wrapper || !input) return;
  const checkpoint = CHECKPOINTS.find((item) => item.value === wrapper.dataset.checkpointValue);
  if (!checkpoint) return;
  addTagTo(checkpoint, input.value);
  state.popover = checkpoint.value;
  rerenderKeepingPopover();
  document
    .querySelector(`[data-checkpoint-card][data-checkpoint-value="${CSS.escape(checkpoint.value)}"] .checkpoint-tag-new input[name="tag"]`)
    ?.focus();
}

dialog.addEventListener("click", (event) => {
  const target = event.target.closest('[data-action="create-tag-submit"]');
  if (target) submitNewTag(target);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.popover) {
    state.popover = null;
    rerenderKeepingPopover();
    return;
  }
  if (event.key === "Enter" && event.target.matches?.('.checkpoint-tag-new input[name="tag"]')) {
    event.preventDefault();
    submitNewTag(event.target);
  }
});

openDialog();
window.previewOpenDialog = openDialog;
