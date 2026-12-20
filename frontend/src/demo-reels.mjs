import { icon } from "./icons.mjs";
import { isAdvancedInput, sortInterfaceInputs } from "./lib.mjs";
import { MAX_TRIGGER_WORD } from "./admin-loras.mjs";
import { cardSelectButtonMarkup, controlMarkup, deleteGenerationButtonMarkup, galleryCardControlsMarkup } from "./render.mjs";

const escape = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const encoded = encodeURIComponent;

export function demoReelPath(libraryKey, identity) {
  return `/api/demo-reels/${encoded(libraryKey)}/${encoded(identity)}`;
}

export function demoReelRerunApi(api) {
  return (path, options) => {
    if (path === "/api/gallery/prompt-rerun/preview" && options?.body) {
      const body = JSON.parse(options.body);
      const scope = body.demo_reel;
      if (scope) {
        delete body.demo_reel;
        return api(`${demoReelPath(scope.library_key, scope.lora_identity)}/prompt-rerun/preview`, { ...options, body: JSON.stringify(body) });
      }
    }
    return api(path, options);
  };
}

export function expandDemoReelPrompt(prompt, subject) {
  return String(prompt || "").replaceAll("{subject}", () => subject || "");
}

export function moveDemoReelSlot(slots, id, destination) {
  const index = slots.findIndex((slot) => slot.id === id);
  if (index < 0 || destination < 0 || destination >= slots.length) return slots;
  const result = [...slots];
  result.splice(destination, 0, result.splice(index, 1)[0]);
  return result;
}

// A Demo Reel is browsed in the main viewport, as the collection its row in `demo_reels` owns, so
// this module no longer draws a gallery of its own. What it still draws is the small set of
// surfaces the feature owns: the index of reels, the status strip above a reel's images, the action
// row those images carry, and the settings dialog that configures every reel at once.

// A slot is named by its title; a slot left unnamed is still the first prompt or the third, which
// is what someone reading a blocked entry needs in order to find it in the settings.
export function slotLabel(slot, index) {
  return String(slot?.title || "").trim() || `Prompt ${Number(index) + 1}`;
}

// A reel's own collection is its address: the gallery reads it the way it reads any other folder,
// so the only thing that marks a view as a Demo Reel is that the collection it is showing is one.
export function reelForCollection(reels, collectionId) {
  if (!collectionId || !Array.isArray(reels)) return null;
  return reels.find((entry) => entry.collection_id === collectionId) || null;
}

// The words the appliance uses for what a reel is doing. The control bar no longer narrates them —
// the wall's empty frames say what is missing — but the countdown below still keys off the word,
// because only the automatic wait has a countdown to show.
const statusWords = new Set(["off", "paused", "generating", "blocked", "failed", "complete", "waiting"]);

// The quiet period as a person reads it: minutes and seconds, never a decimal of a second.
export function formatIdleCountdown(seconds) {
  const total = Math.max(0, Math.ceil(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// The countdown belongs to the automatic wait alone: while the appliance is generating on
// demand, paused, or blocked on something that is not the timer, there is no countdown to show,
// and a payload that carries no remaining time carries nothing to count. The server decides
// whether the wait is what stands in the way; this only says it out loud while it does.
export function demoReelIdleCountdown(status) {
  const word = statusWords.has(status?.status) ? status.status : "waiting";
  if (word !== "waiting" || status.on_demand || status.paused) return null;
  const remaining = Number(status?.idle_remaining_seconds);
  if (!Number.isFinite(remaining) || remaining <= 0) return null;
  return formatIdleCountdown(remaining);
}

// The reel's control bar: what the collection is, how far it got, and the acts an administrator
// can take on it.
//
// This replaced a status strip that narrated the reel — a status word, a count, and a row for
// every picture it still owed. The narration is gone because the wall underneath now says the same
// thing better: a checkpoint with no image is drawn as an empty frame standing in the position its
// image will take, which shows a person what is missing and where, without transcribing it into a
// list they have to read. What is left here is controls, a count, and the reel's name.
//
// The three generation positions are mutually exclusive on purpose. Two independent appliance-wide
// switches could reach a state in which the worker generated nothing at all — paused, and asked to
// generate now — and the appliance had to un-pause inside the same act to avoid the contradiction.
// One control with three positions cannot express it.
export function demoReelControlBarMarkup(status, { reel = null, error = null } = {}) {
  // A view that never got a payload says it failed rather than showing nothing above the grid;
  // one that read a payload once keeps showing it while the next poll is on its way.
  if (!status) {
    return error ? `<p class="demo-reel-status-message" role="status">${escape(error)}</p>` : "";
  }
  const completed = Number(status.completed) || 0;
  const expected = Number(status.expected) || 0;
  const position = status.paused ? "off" : status.on_demand ? "now" : "automatic";
  // The count belongs beside the name it describes, not beside the controls that act on the reel.
  // The quiet period is a title rather than a sentence: "starts in 4:32" is an answer to a question
  // nobody asked out loud, and the wall's empty frames are the answer to the one that was.
  const countdown = demoReelIdleCountdown(status);
  const count = expected
    ? `<span class="demo-reel-bar-count"${countdown ? ` data-reel-countdown data-reel-countdown-seconds="${Number(status.idle_remaining_seconds) || 0}"` : ""} title="${escape(countdown ? `${completed} of ${expected} images made · the appliance starts in ${countdown}` : `${completed} of ${expected} images made`)}">${completed} of ${expected}</span>`
    : "";
  // The reel's name travels in both the index entry and the status payload, and a view can be
  // holding one without the other. Whichever arrived names the collection.
  const label = String(status.label || reel?.label || "");
  const identity = `<div class="demo-reel-bar-identity"><strong class="demo-reel-bar-name" title="${escape(label)}">${escape(label)}</strong>${
    reel?.group_name
      ? `<span class="demo-reel-bar-group" title="The LoRA group this reel is filed under in the LoRA library">${escape(reel.group_name)}</span>`
      : ""
  }${count}</div>`;
  if (!status.can_manage) {
    return `<div class="demo-reel-bar">${identity}<span class="demo-reel-bar-note">These images are made by the appliance while the machine is idle.</span></div>`;
  }
  const positionButton = (value, label, title) =>
    `<button type="button" role="radio" aria-checked="${position === value}" data-action="demo-reel-position" data-reel-position="${value}" title="${escape(title)}">${escape(label)}</button>`;
  const actions = `<div class="demo-reel-bar-actions">
    <div class="demo-reel-segmented" role="radiogroup" aria-label="Demo Reel generation">
      ${positionButton("off", "Off", "Make no Demo Reel images at all, for every reel")}
      ${positionButton("automatic", "Automatic", "Wait for five quiet minutes across all accounts, then make them")}
      ${positionButton("now", "Now", "Make this collection's missing images now, without the wait")}
    </div>
    <span class="demo-reel-bar-rule" aria-hidden="true"></span>
    <button type="button" class="button low" data-action="demo-reel-edit-lora" title="Change the display title and trigger word">Edit details</button>
    <button type="button" class="button low" data-action="demo-reel-move-group" title="Choose the group this LoRA sits in">Move to group</button>
    <button type="button" class="button low demo-reel-bar-destructive" data-action="demo-reel-delete-lora" title="Remove this LoRA from the library">Delete LoRA</button>
    <span class="demo-reel-bar-rule" aria-hidden="true"></span>
    <button type="button" class="button low" data-action="demo-reel-settings" title="Open the settings that every Demo Reel shares">Demo Reel settings</button>
  </div>`;
  // The bar is not where the reel's problems are narrated, but the server's own explanation of why
  // nothing is happening is not narration: it is the one sentence that says what to do about it, and
  // it travels with the state it explains.
  const message = status.message
    ? `<p class="demo-reel-status-message" role="status">${escape(status.message)}</p>`
    : "";
  return `<div class="demo-reel-bar">${identity}${actions}</div>${message}`;
}

// The reel's own gaps, in the order its wall is read: one entry per checkpoint that has no image
// yet, grouped by the prompt slot that will make it and named by the checkpoint that will.
//
// An entry with no `generation_id` genuinely has no picture. That is a different fact from "not on
// the page I have loaded", which the gallery's paging sentinel answers, so a gap is bounded by the
// reel's own matrix and paging can never draw the same one twice.
export function demoReelGaps(status) {
  // One entry per prompt slot, in the settings' order, whether or not the slot has any picture yet:
  // a slot that is entirely missing is the case the wall most needs to speak for.
  const slots = (status?.slots || []).map((slot, index) => ({
    title: slotLabel(slot, index),
    gaps: [],
  }));
  const byId = new Map((status?.slots || []).map((slot, index) => [slot.id, slots[index]]));
  for (const entry of status?.entries || []) {
    if (entry.generation_id) continue;
    // An entry whose slot is no longer in the payload names nothing the settings can find, and a
    // gap nobody can head a section with is not one the wall can draw.
    const slot = byId.get(entry.slot_id);
    if (!slot) continue;
    slot.gaps.push({
      checkpointId: String(entry.checkpoint_id ?? ""),
      checkpointLabel: String(entry.checkpoint_label || "checkpoint"),
      blocked: entry.state === "blocked" || entry.state === "failed",
    });
  }
  return slots;
}

// A reel with no images is either switched off or still waiting for an idle period, and that is
// the one thing an empty grid cannot show.
export function demoReelEmptyMarkup(status) {
  if (status?.demo_reel_enabled === false || status?.status === "off") {
    return '<section class="empty-gallery"><h2>Demo Reel is off for this LoRA.</h2><p>Its images were removed. An administrator can turn the Demo Reel back on from this LoRA in the LoRA library.</p></section>';
  }
  return '<section class="empty-gallery"><h2>No Demo Reel images yet.</h2><p>Images appear after prompts, a generation recipe, and A/B checkpoints are configured, then all users have been idle for five minutes.</p></section>';
}

// The index is a wall of LoRAs rather than a list of them: the picture is the reel's own, so a
// person recognizes the LoRA before they read its name.
//
// The order it opens in is the LoRA dialog's: the reels under their library's groups, each group
// under its own heading, in the order the administrator placed the groups there. A browser that
// prefers the plain alphabetical wall can ask for it, and that choice is kept for the browser
// that made it. The server carries each reel's group and the group's position in the dialog
// (`group_id`, `group_name`, `group_order` on every index entry), so the two views cannot
// disagree about what order the dialog holds.
export const REEL_INDEX_SORTS = ["group", "alpha"];
export const REEL_INDEX_SORT_LABELS = { group: "By LoRA group", alpha: "A–Z" };
export const REEL_INDEX_SORT_TITLES = {
  group: "Group the reels under their LoRA dialog groups, in the order the dialog holds them",
  alpha: "One alphabetical wall of every reel",
};
export const REEL_INDEX_SORT_STORAGE_KEY = "cif.reel-index-sort.v1";

export function normalizeReelIndexSort(value) {
  return REEL_INDEX_SORTS.includes(value) ? value : "group";
}

const compareText = (first, second) => (first === second ? 0 : first < second ? -1 : 1);

// The dialog's order applied to the index: one section per group the reels fall into, libraries
// alphabetical, groups in the order the dialog holds them, and the LoRAs under each heading
// alphabetical as the server lists them. An entry that names no group at all joins its library's
// Uncategorized section rather than vanishing.
export function reelIndexSections(reels) {
  const sections = new Map();
  for (const reel of reels || []) {
    const libraryKey = String(reel?.library_key || "");
    const groupId = reel?.group_id == null ? "uncategorized" : String(reel.group_id);
    const key = `${libraryKey}\u0000${groupId}`;
    if (!sections.has(key)) {
      sections.set(key, {
        libraryKey,
        libraryLabel: String(reel?.library_label || ""),
        groupId,
        groupName: reel?.group_name == null ? "Uncategorized" : String(reel.group_name),
        groupOrder: Number.isFinite(Number(reel?.group_order))
          ? Number(reel.group_order)
          : Number.MAX_SAFE_INTEGER,
        items: [],
      });
    }
    sections.get(key).items.push(reel);
  }
  return [...sections.values()]
    .sort(
      (first, second) =>
        compareText(first.libraryLabel, second.libraryLabel)
        || first.groupOrder - second.groupOrder
        || compareText(first.groupName, second.groupName),
    )
    .map((section) => ({
      ...section,
      items: [...section.items].sort(
        (first, second) =>
          compareText(String(first.label || "").toLowerCase(), String(second.label || "").toLowerCase())
          || compareText(String(first.lora_identity || ""), String(second.lora_identity || "")),
      ),
    }));
}

const demoReelTileMarkup = (reel) => {
  const label = String(reel.label || reel.lora_identity || "");
  const count = Number(reel.image_count) || 0;
  // A LoRA that has no picture yet has a broken thumbnail rather than a wrong one, so it keeps
  // a letter where the picture would be, the way a LoRA card without an image keeps its name.
  const picture = reel.image_url
    ? `<img src="${escape(reel.image_url)}" alt="" loading="lazy" />`
    : `<span class="demo-reel-tile-letter" aria-hidden="true">${escape(label.charAt(0).toUpperCase())}</span>`;
  return `<div class="demo-reel-tile"><button type="button" class="demo-reel-tile-open" data-action="open-collection" data-collection-id="${escape(reel.collection_id)}" aria-label="Open the Demo Reel for ${escape(label)}, ${count} ${count === 1 ? "image" : "images"}"><span class="demo-reel-tile-preview">${picture}</span><span class="demo-reel-tile-caption"><span class="demo-reel-tile-name" title="${escape(label)}">${escape(label)}</span><span class="demo-reel-tile-subject" title="${escape(reel.subject || "")}">${escape(reel.subject || "")}</span><span class="demo-reel-tile-count">${count} ${count === 1 ? "image" : "images"}</span></span></button></div>`;
};

export function demoReelIndexMarkup(reels, { status = "ready", message = null, sort = "group" } = {}) {
  if (status === "loading") {
    return '<section class="gallery-status" role="status"><h2>Loading Demo Reels…</h2><p>Images shared with every account will appear here.</p></section>';
  }
  if (status === "error") {
    return `<section class="gallery-status gallery-error" role="alert"><h2>Demo Reels temporarily unavailable</h2><p>${escape(message || "The shared reels could not be loaded.")}</p><button type="button" class="button secondary" data-action="retry-demo-reels">Retry Demo Reels</button></section>`;
  }
  if (!reels.length) {
    return '<section class="empty-gallery"><h2>No Demo Reels yet</h2><p>A Demo Reel is a set of images the appliance makes for one LoRA and shows to every account. An administrator turns them on from that LoRA in the LoRA library.</p></section>';
  }
  // The choice between the two orders is only a choice while the payload carries groups to
  // order by; a payload without them is the plain wall, with nothing to offer.
  const grouped = reels.some((reel) => reel?.group_id != null);
  const current = normalizeReelIndexSort(sort);
  const control = grouped
    ? `<div class="gallery-layout-control demo-reel-sort-control" role="group" aria-label="Demo Reel sort order">${REEL_INDEX_SORTS.map((value) => `<button type="button" data-action="set-reel-sort" data-reel-sort="${value}" aria-pressed="${value === current}" title="${REEL_INDEX_SORT_TITLES[value]}">${REEL_INDEX_SORT_LABELS[value]}</button>`).join("")}</div>`
    : "";
  const heading = `<div class="demo-reel-index-heading"><div class="demo-reel-index-heading-text"><h2>Demo Reels</h2><p>Images the appliance made for each LoRA, shared with every account.</p></div>${control}</div>`;
  if (grouped && current === "group") {
    // One library alone needs no label beside a group's name; a wall spanning several would
    // otherwise repeat "Characters" twice with no way to tell the families apart.
    const acrossLibraries = new Set(reels.map((reel) => reel.library_key)).size > 1;
    const sections = reelIndexSections(reels).map((section) => {
      const name = acrossLibraries ? `${section.libraryLabel} · ${section.groupName}` : section.groupName;
      const count = section.items.length;
      return `<section class="demo-reel-index-group" data-reel-library="${escape(section.libraryKey)}" data-reel-group="${escape(section.groupId)}" aria-label="${escape(name)}, ${count} ${count === 1 ? "image" : "images"}"><header class="prompt-group-header"><span class="demo-reel-index-group-name">${escape(name)}</span><span class="prompt-group-rule" aria-hidden="true"></span><span class="prompt-group-count">${count} ${count === 1 ? "image" : "images"}</span></header><div class="collection-grid demo-reel-grid">${section.items.map(demoReelTileMarkup).join("")}</div></section>`;
    }).join("");
    return `${heading}${sections}`;
  }
  return `${heading}<div class="collection-grid demo-reel-grid">${reels.map(demoReelTileMarkup).join("")}</div>`;
}

// A Demo Reel image is a gallery card with the reel's action row: the same media frame, hover scrim
// and selection control as a personal card, plus the two things only the account that owns the
// appliance may do to an image every account is looking at. The one thing the reel does differently
// is its caption: the card names its checkpoint in a strip under the picture rather than hiding the
// name behind a hover, because inside a prompt slot the checkpoints are the only difference between
// neighboring images. Copying one into your own folder is not an appliance act: select it and copy
// it, as in any other folder.
export function demoReelCardActionsMarkup(generation, { canManage = false } = {}) {
  const control = (action, label, glyph) => `<button type="button" class="reel-action-button ${action}-button" data-action="${action}" data-generation-id="${escape(generation.id)}" aria-label="${escape(label)}" title="${escape(label)}">${glyph}</button>`;
  return `<div class="card-actions card-hover-reveal demo-reel-card-actions" role="group" aria-label="Demo Reel image actions">${galleryCardControlsMarkup(generation)}${control("rerun-generation", "Re-run prompt", icon("rerun"))}${cardSelectButtonMarkup(generation)}${canManage ? control("reel-regenerate", "Regenerate this image", icon("retry")) : ""}${canManage ? deleteGenerationButtonMarkup(generation) : ""}</div>`;
}

// Browsing a reel is browsing a gallery, but the images are the appliance's: what a selection may
// do here stops at looking, favoriting, downloading and copying into one's own folders, because
// nothing a viewer selects can move what every other account is reading. Deleting is the one
// exception, and it is the appliance owner's: it leaves the reel for every account and asks the
// idle worker for replacements, which is an act on the reel itself rather than on the viewer's
// history. Only an administrator is offered the tool, and it travels the reel's own actions
// route — never the personal gallery delete, which cannot find a shared image at all.
export function demoReelToolbarTools(reel, canManage = false) {
  return reel ? { push: false, move: false, remove: canManage } : { push: true, move: true, remove: true };
}

// Prompt Re-run reads the selected images through the reel's own preview and hands the new
// generations to the viewer, which is what the personal rerun route calls its `demo_reel` scope.
export function demoReelRerunScope(reel) {
  return reel ? { library_key: reel.library_key, lora_identity: reel.lora_identity } : null;
}

// A reel opens as a page, so opening one from the LoRA dialog closes that dialog - and the dialog
// holds selections nobody has applied yet. The stash is keyed by everything those selections
// belong to, so coming back cannot hand them to another workflow's stack.
const draftKeys = ["publication_id", "workflow_sha256", "api_sha256", "manifest_sha256"];

export function demoReelDraftKey(context) {
  return JSON.stringify([
    context?.sourceKey || null,
    context?.control?.id ?? context?.controlId ?? null,
    draftKeys.map((key) => context?.publicationRevision?.[key] || null),
  ]);
}

export function demoReelDraftStash(draft) {
  if (!draft?.control) return null;
  return {
    key: demoReelDraftKey(draft),
    values: structuredClone(draft.values || []),
    memory: { ...(draft.memory || {}) },
  };
}

export function demoReelDraftRestore(stash, context) {
  if (!stash || !context?.control) return null;
  if (stash.key !== demoReelDraftKey(context)) return null;
  return { values: structuredClone(stash.values), memory: { ...stash.memory } };
}


// Controls the Demo Reel never asks the recipe for. The first three are rewritten
// for every image by the server (slot prompt, fresh seed, the target LoRA) and the
// checkpoint is chosen by A/B grades, so offering them as editable settings would
// only produce values that are silently thrown away.
const reelOwnedTypes = new Set(["image", "image_upload", "mask_upload", "lora_stack", "seed"]);
const checkpointRoles = new Set(["model", "checkpoint"]);

const isCheckpointControl = (control) => checkpointRoles.has(control.semantic_role) || control.id === "checkpoint";
const recipeInputs = (detail) => (detail?.interface?.inputs || []).filter((control) => !reelOwnedTypes.has(control.type) && control.semantic_role !== "positive_prompt");
const recipeControls = (detail) => sortInterfaceInputs(recipeInputs(detail).filter((control) => !isCheckpointControl(control)));
const dimensionControls = (detail) => recipeInputs(detail).filter((control) => ["width", "height"].includes(control.semantic_role));
const recipeValues = (controls, recipe) => Object.fromEntries(controls.map((control) => [control.id, recipe?.parameters?.[control.id] ?? control.default]));
const ownedFacts = (config) => [
  ["Prompt", "each prompt slot, with {subject} replaced by the LoRA trigger phrase"],
  ["Seed", "a new random seed for every image"],
  ["LoRAs", "only this image's LoRA, at the strength set above"],
  // With nothing graded A or B there is no list to point at, and a fact that points at a card
  // that was never drawn explains nothing.
  ["Checkpoint", `${checkpointRows(config).length ? "one image for each checkpoint ticked below" : "nothing until a checkpoint is graded A or B"} · LoRA pictures use ${thumbnailCheckpointFact(config)}`],
];
// The graded checkpoints a Demo Reel may draw from, in the order the server says to list them: the
// rating account's A then B. Being listed is not being developed — that is
// `qualifying_checkpoint_ids`, which is what the list below lets someone choose.
const checkpointRows = (config) => config.thumbnail_checkpoint_choices || [];
const developedIds = (config) => new Set(config.qualifying_checkpoint_ids ?? checkpointRows(config).map((choice) => choice.id));
// Only a developed checkpoint has an image to be a picture, so a checkpoint left out of the list
// is not on offer here either.
const thumbnailChoices = (config) => checkpointRows(config).filter((choice) => developedIds(config).has(choice.id));
const pictureCheckpoint = (config) => checkpointRows(config).find((choice) => choice.id === config.thumbnail_checkpoint_id);
// A saved picture choice can stop being usable in two different ways, and the settings say which:
// a checkpoint left out of the developed list is one tick away from working again, while one the
// rating account no longer ranks A or B needs a different account or a different checkpoint. A
// choice that is merely waiting for its first image keeps its label and no complaint.
const thumbnailCheckpointFact = (config) => {
  if (!config.thumbnail_checkpoint_id) return "the highest-ranked checkpoint, unless a first-slot image is favorited";
  const choice = pictureCheckpoint(config);
  if (!choice) return `${config.thumbnail_checkpoint_id}, which is no longer available`;
  return developedIds(config).has(choice.id) ? choice.label : `${choice.label}, which is not being developed`;
};

// A reel's stuck pictures, and the one act that unsticks them.
//
// "Retry" was a button on a reel's control bar that nobody could explain, because what it does is
// not obvious from the word: an image that failed three times stops being attempted, and this puts
// those attempts back in the queue. It belongs where the reel's configuration lives rather than
// beside a switch, and it appears only when there is something to retry — a button that is always
// there and usually does nothing is the button people stop reading.
//
// The count comes from the reel this dialog was opened for, not from the shared document, whose
// progress counts every reel in the appliance and would therefore mislead.
function retryMarkup(config) {
  const stuck = Number(config.retries) || 0;
  if (!stuck) return "";
  return `<p class="demo-reel-retry"><span>${stuck} ${stuck === 1 ? "image" : "images"} stopped before finishing. They are not being attempted again on their own.</span><button type="button" class="button low" data-demo-action="retry-entries">Try them again</button></p>`;
}

function statusMarkup(config) {
  const states = config.progress?.states || {};
  const paused = config.saved_paused ?? config.paused;
  const [tone, word] = paused
    ? ["is-drifted", "paused"]
    : states.running
      ? ["is-busy", "generating"]
      : states.blocked
        ? ["is-alert", "blocked"]
        : states.failed
          ? ["is-alert", "failed"]
          : config.progress?.expected && config.progress.completed === config.progress.expected
            ? ["is-synced", "complete"]
            : ["", "waiting"];
  const progress = config.progress ? `${config.progress.completed} of ${config.progress.expected} images complete · ${word}` : word;
  return `<span class="lm-status-chip ${tone}" role="status" data-demo-settings-status>${escape(progress)}</span>`;
}

// One labelled row per model family that publishes width and height, so a slot can
// keep the family size or override it, with the inherited value in plain sight.
function resolutionRowMarkup(slot, config, details) {
  const families = (config.libraries || [])
    .map((library) => ({ library, recipe: config.recipes[library.key], dimensions: dimensionControls(details[config.recipes[library.key]?.source_key]) }))
    .filter((entry) => entry.recipe && entry.dimensions.length);
  if (!families.length) return "";
  const rows = families.map(({ library, recipe, dimensions }) => {
    const value = slot.resolutions?.[library.key] || {};
    const custom = dimensions.some((control) => value[control.id] !== undefined);
    const defaults = dimensions.map((control) => recipe.parameters?.[control.id] ?? control.default).join(" × ");
    const dimension = (control, index) => `${index ? '<span class="demo-reel-size-times" aria-hidden="true">×</span>' : ""}<input class="demo-reel-dim" type="number" id="demo-reel-resolution-${escape(library.key)}-${escape(slot.id)}-${escape(control.id)}" data-demo-resolution="${escape(control.id)}" data-demo-family="${escape(library.key)}" data-demo-id="${escape(slot.id)}" value="${escape(value[control.id] ?? "")}" min="${escape(control.minimum)}" max="${escape(control.maximum)}" step="${escape(control.step || 1)}" placeholder="${escape(recipe.parameters?.[control.id] ?? control.default)}" aria-label="${escape(`${library.label} ${control.label}`)}" />`;
    const state = custom
      ? `<span class="demo-reel-size-state is-custom">custom · family default ${escape(defaults)}</span>`
      : '<span class="demo-reel-size-state">inherited from the family</span>';
    return `<div class="demo-reel-size-family"><span class="demo-reel-size-name">${escape(library.label)}</span>${dimensions.map(dimension).join("")}${state}<button type="button" class="button low demo-reel-size-reset" data-demo-action="size-reset" data-demo-id="${escape(slot.id)}" data-demo-family="${escape(library.key)}" aria-label="Use the family size for ${escape(library.label)}"${custom ? "" : " hidden"}>Reset</button></div>`;
  });
  return `<div class="demo-reel-size-row"><span class="demo-reel-size-label">Image size</span>${rows.join("")}</div>`;
}

// The slot header reuses the LoRA dialog's group header classes, so its title
// and icon buttons stay identical to it by construction. Its hairline is left
// out: inside a card the tinted band already says where the header ends.
function slotMarkup(slot, index, config, details) {
  const total = config.slots.length;
  // The kind arrives without its prefix and the attribute adds it here: one prefix site is
  // what keeps a header button from being drawn with a name the dispatcher never sees.
  const move = (kind, label, disabled, extraClass = "") => `<button type="button" class="icon-button${extraClass}" data-demo-action="slot-${kind}" data-demo-id="${escape(slot.id)}" aria-label="${escape(label)}" title="${escape(label)}"${disabled ? " disabled" : ""}>${icon(kind === "up" ? "up" : kind === "down" ? "down" : "delete")}</button>`;
  return `<li class="demo-reel-slot-editor" data-demo-slot="${escape(slot.id)}">
    <header class="lm-group-heading demo-reel-slot-heading">
      <button type="button" class="icon-button demo-reel-slot-handle" draggable="true" tabindex="0" data-demo-slot-handle="${escape(slot.id)}" aria-label="Reorder slot ${index + 1}" title="Drag, or press arrow keys, to reorder">${icon("grip")}</button>
      <input class="demo-reel-slot-title" id="demo-reel-slot-title-${escape(slot.id)}" data-demo-slot-field="title" data-demo-id="${escape(slot.id)}" maxlength="120" value="${escape(slot.title)}" placeholder="Untitled slot" aria-label="Slot ${index + 1} title (optional)" />
      <div class="lm-group-actions demo-reel-slot-actions">${move("up", `Move slot ${index + 1} up`, index === 0)}${move("down", `Move slot ${index + 1} down`, index === total - 1)}${move("delete", `Delete slot ${index + 1}`, false, " is-destructive")}</div>
    </header>
    <div class="demo-reel-slot-body">
      <label class="field demo-reel-prompt-field"><span>Prompt</span><textarea rows="3" maxlength="100000" required id="demo-reel-slot-prompt-${escape(slot.id)}" data-demo-slot-field="prompt" data-demo-id="${escape(slot.id)}" placeholder="Describe the image this slot should produce">${escape(slot.prompt)}</textarea></label>
      <p class="demo-reel-slot-hint"><code>{subject}</code> becomes each LoRA's trigger phrase, so one slot serves every LoRA.</p>
      ${resolutionRowMarkup(slot, config, details)}
    </div>
  </li>`;
}

function controlsMarkup(controls, values, detail, { family = "", idPrefix = "", headings = true } = {}) {
  let group = null;
  let markup = "";
  for (const control of controls) {
    const current = String(control.group || "");
    if (current !== group) {
      if (group !== null) markup += "</div>";
      const heading = headings && current && current.trim().toLowerCase() !== "basic" ? `<h4 class="control-group-heading">${escape(current)}</h4>` : "";
      markup += `<div class="demo-reel-group" data-interface-group="${escape(current)}">${heading}`;
      group = current;
    }
    // controlMarkup already carries the label, constraints, and conditional
    // behaviour; the interface description it ignores is added below the field,
    // and a value that differs from the published default says so.
    const changed = values[control.id] !== control.default;
    markup += `<div class="demo-reel-control${changed ? " is-changed" : ""}">${controlMarkup(control, values, detail, {}, { idPrefix })}${control.description ? `<p class="demo-reel-help">${escape(control.description)}</p>` : ""}${changed ? `<button type="button" class="button low demo-reel-restore" data-demo-action="control-reset" data-demo-family="${escape(family)}" data-demo-control="${escape(control.id)}">Restore workflow default ${escape(control.default)}</button>` : ""}</div>`;
  }
  return group !== null ? `${markup}</div>` : markup;
}

function familyMarkup(library, config, details, context) {
  const recipe = config.recipes[library.key];
  const detail = details[recipe?.source_key];
  const controls = recipeControls(detail);
  const values = recipeValues(controls, recipe);
  const advanced = (control) => isAdvancedInput(control) || String(control.group || "").trim().toLowerCase() === "advanced";
  const basic = controls.filter((control) => !advanced(control));
  const extra = controls.filter(advanced);
  const changed = controls.filter((control) => values[control.id] !== control.default).length;
  const summary = recipe
    ? [
        escape(library.sources.find((source) => source.source_key === recipe.source_key)?.label || "Workflow"),
        escape(dimensionControls(detail).map((control) => values[control.id]).join("×")),
        `LoRA strength ${escape(recipe.strength)}`,
      ].filter(Boolean).join(" · ")
    : "";
  // Opened from a LoRA, this family is where its strength gets replaced, so the
  // override belongs here and is named for the LoRA it applies to.
  const saved = context.identity ? config.strengths?.[context.libraryKey]?.[context.identity] : undefined;
  const override = recipe && context.identity && library.key === context.libraryKey
    ? `<div class="demo-reel-override"><label class="field demo-reel-override-field"><span>${escape(context.label)} · strength</span><input type="number" min="0.000001" step="any" id="demo-reel-lora-strength" data-demo-lora-strength value="${escape(saved ?? "")}" placeholder="${escape(recipe.strength)}" /></label><span class="demo-reel-override-hint">Only ${escape(context.label)} uses a strength here; every other LoRA in ${escape(library.label)} uses ${escape(recipe.strength)}.</span><button type="button" class="button low demo-reel-override-reset" data-demo-action="lora-strength-reset"${saved === undefined ? " hidden" : ""}>Use the family strength</button></div>`
    : "";
  return `<section class="demo-reel-family" data-demo-recipe="${escape(library.key)}">
    <header class="lm-group-heading demo-reel-family-heading">
      <h3>${escape(library.label)}</h3>
      <span class="demo-reel-family-summary">${summary}</span>
      <div class="lm-group-actions"><label class="switch demo-reel-family-switch"><input type="checkbox" id="demo-reel-recipe-enabled-${escape(library.key)}" data-demo-recipe-enabled="${escape(library.key)}" ${recipe ? "checked" : ""} aria-label="Generate images for ${escape(library.label)}" /><span aria-hidden="true"></span><em>${recipe ? "On" : "Off"}</em></label></div>
    </header>
    ${recipe ? `<div class="demo-reel-family-body">
      <div class="demo-reel-family-grid">
        <label class="field"><span>Workflow</span><select id="demo-reel-source-${escape(library.key)}" data-demo-source="${escape(library.key)}">${library.sources.map((source) => `<option value="${escape(source.source_key)}" ${source.source_key === recipe.source_key ? "selected" : ""}>${escape(source.label)}</option>`).join("")}</select></label>
        <label class="field"><span>LoRA strength</span><input type="number" min="0.000001" step="any" required id="demo-reel-strength-${escape(library.key)}" data-demo-strength="${escape(library.key)}" value="${escape(recipe.strength)}" /></label>
      </div>
      ${override}
      <p class="demo-reel-help">Every Demo Reel image in this family is generated with this workflow. It has to publish a seed control and must not require an uploaded image.</p>
      <ul class="demo-reel-facts">${ownedFacts(config).map(([term, fact]) => `<li><strong>${escape(term)}</strong><span>${escape(fact)}</span></li>`).join("")}</ul>
      <div class="demo-reel-controls">${controlsMarkup(basic, values, detail, { family: library.key, idPrefix: `${library.key}-` })}</div>
      ${extra.length ? `<details class="demo-reel-advanced" data-demo-details="advanced-${escape(library.key)}"><summary><strong>Advanced</strong><span>${extra.length} settings · leave these alone unless a workflow author says otherwise</span></summary><div class="demo-reel-controls">${controlsMarkup(extra, values, detail, { family: library.key, idPrefix: `${library.key}-`, headings: false })}</div></details>` : ""}
      <p class="demo-reel-family-foot"><button type="button" class="button low" data-demo-action="recipe-reset" data-demo-family="${escape(library.key)}">Reset to workflow defaults</button><span class="muted">${changed ? `${changed} setting${changed === 1 ? "" : "s"} ${changed === 1 ? "differs" : "differ"} from the workflow defaults` : "Everything is at the workflow defaults"}</span></p>
    </div>` : '<p class="demo-reel-family-off">Off · no images are generated for this family, and its existing images are removed.</p>'}
  </section>`;
}

const familySummary = (config, details) => (config.libraries || [])
  .map((library) => {
    const recipe = config.recipes[library.key];
    if (!recipe) return `${library.label} off`;
    const size = dimensionControls(details[recipe.source_key]).map((control) => recipe.parameters?.[control.id] ?? control.default).join("×");
    return `${library.label} on (${size ? `${size} · ` : ""}strength ${recipe.strength})`;
  })
  .join(" · ");

// Half of every Demo Reel image is chosen here: the prompt slots say what an image is about, this
// says which checkpoints it is made with. A checkpoint left out stops being developed and its
// images go, which is the same rule an administrator already knows from switching a model family
// or a single LoRA off, so it is said on the card rather than discovered after a Save.
function checkpointRowMarkup(config, choice) {
  const developing = developedIds(config).has(choice.id);
  const note = choice.note
    ? `<span class="demo-reel-checkpoint-note is-problem">${escape(choice.note)}</span>`
    : developing
      ? `<span class="demo-reel-checkpoint-note">${choice.images ? `${choice.images} ${choice.images === 1 ? "image" : "images"}` : "nothing yet · next in the queue"}</span>`
      : "";
  const picture = choice.id === config.thumbnail_checkpoint_id;
  // One label wraps the row, so the whole line is the hit area and the checkbox is announced with
  // its checkpoint, its grade, and the family that publishes it rather than as "checkbox".
  const name = [choice.label, choice.tier && `tier ${choice.tier}`, choice.library_label].filter(Boolean).join(", ");
  return `<li class="demo-reel-checkpoint-row${developing ? "" : " is-off"}">
    <label class="demo-reel-checkpoint-pick"><input type="checkbox" data-demo-checkpoint="${escape(choice.id)}" aria-label="${escape(name)}"${developing ? " checked" : ""} /><span class="demo-reel-checkpoint-tier" data-tier="${escape(choice.tier || "")}">${escape(choice.tier || "?")}</span><span class="demo-reel-checkpoint-name">${escape(choice.label)}</span><span class="demo-reel-checkpoint-family">${escape(choice.library_label || "")}</span><span class="demo-reel-checkpoint-aside">${note}${picture ? `<span class="demo-reel-checkpoint-picture"${developing ? "" : " data-stale"}>${icon("reel")}<span>LoRA picture${developing ? "" : " · not being developed"}</span></span>` : ""}</span></label>
  </li>`;
}

function checkpointCardMarkup(config) {
  const rows = checkpointRows(config);
  // With nothing graded A or B there is no list to edit and nothing is developed, which the
  // grading choice below already explains; an empty card here would only repeat it.
  if (!rows.length) return "";
  const developing = developedIds(config);
  const automatic = config.qualifying_checkpoint_ids === null || config.qualifying_checkpoint_ids === undefined;
  const perLora = developing.size * config.slots.length;
  const state = !developing.size
    ? '<p class="demo-reel-checkpoints-state is-empty">No checkpoints selected · on Save, no Demo Reel images are generated and every existing Demo Reel image is removed for everyone.</p>'
    : automatic
      ? `<p class="demo-reel-checkpoints-state">Automatic · every checkpoint ${escape(config.rating_username || "the rating account")} ranks A or B, including any graded later. Change a tick to choose the list yourself.</p>`
      : `<p class="demo-reel-checkpoints-state">Your choice · only the checkpoints ticked below are developed; the others keep no Demo Reel images. ${escape(config.rating_username || "The rating account")} still decides the order they are made and shown in.</p>`;
  return `<section class="demo-reel-checkpoints" data-demo-checkpoints>
    <header class="lm-group-heading demo-reel-checkpoints-heading">
      <h3>Develop these checkpoints</h3>
      <span class="demo-reel-checkpoints-count">${escape(`${developing.size} of ${rows.length} selected · ${perLora} image${perLora === 1 ? "" : "s"} per LoRA`)}</span>
      <div class="lm-group-actions"><button type="button" class="button low demo-reel-checkpoint-tool" data-demo-action="checkpoint-all">Select all</button><button type="button" class="button low demo-reel-checkpoint-tool" data-demo-action="checkpoint-none">Clear</button></div>
    </header>
    ${state}
    <ul class="demo-reel-checkpoint-list">${rows.map((choice) => checkpointRowMarkup(config, choice)).join("")}</ul>
    <p class="demo-reel-checkpoints-foot"><button type="button" class="button low" data-demo-action="checkpoint-auto"${automatic ? " hidden" : ""}>Restore automatic · every A and B checkpoint</button><span class="demo-reel-help">Unchecking a checkpoint removes the Demo Reel images it made for every LoRA, the same as switching a model family off. Nothing else is regenerated or invalidated.</span></p>
  </section>`;
}

function generationMarkup(config, details, users, context) {
  const idle = Math.max(1, Math.round((config.idle_seconds || 300) / 60));
  // A LoRA switched off sits on the LoRA card, not in these settings, so the settings say that
  // far away LoRAs are excluded rather than leaving the count to be discovered image by image.
  const excluded = Number(config.disabled_reels) || 0;
  const excludedNote = excluded
    ? ` ${excluded} LoRA${excluded === 1 ? "" : "s"} ${excluded === 1 ? "has" : "have"} been taken out of the Demo Reel with Disable Demo Reel in a LoRA card menu.`
    : "";
  // One choice for the whole library, because a LoRA's picture is shared by every account:
  // favorites still win, and this decides the picture for every LoRA that has none.
  const saved = config.thumbnail_checkpoint_id || "";
  const choices = thumbnailChoices(config);
  const choosable = choices.some((choice) => choice.id === saved);
  // A saved picture checkpoint that is graded but left out of the developed list still has a
  // label, and the reason it is not on offer is one the card above can fix in one tick; only a
  // checkpoint outside the grades entirely is a name with no story to tell.
  const unavailable = saved && !choosable
    ? `<option value="${escape(saved)}" selected>${escape(pictureCheckpoint(config) ? `${pictureCheckpoint(config).label} · not being developed` : `${saved} · no longer available`)}</option>`
    : "";
  const checkpointOptions = `${unavailable || `<option value=""${saved ? "" : " selected"}>Automatic · highest-ranked checkpoint</option>`}${choices.map((choice) => `<option value="${escape(choice.id)}" ${choice.id === saved ? "selected" : ""}>${escape(choice.label)}</option>`).join("")}`;
  return `<details class="demo-reel-generation" data-demo-details="generation">
    <summary class="demo-reel-generation-summary"><span class="demo-reel-generation-title">Model families</span><span class="demo-reel-generation-state">${escape(familySummary(config, details))}</span></summary>
    <p class="demo-reel-how"><strong>How this works.</strong> Prompt slots decide what is drawn. A model family decides how — the workflow, its settings, and how strongly each LoRA is applied. Images appear after everyone has been idle for ${idle} minutes.</p>
    ${checkpointCardMarkup(config)}
    <div class="demo-reel-families">${(config.libraries || []).map((library) => familyMarkup(library, config, details, context)).join("") || '<p class="demo-reel-empty">No published LoRA libraries are available.</p>'}</div>
    <div class="demo-reel-grading">
      <label class="field demo-reel-grading-user"><span>A/B ratings from</span><select id="demo-reel-rating-user" data-demo-rating-user>${users.map((user) => `<option value="${escape(user.id)}" ${user.id === config.rating_user_id ? "selected" : ""}>${escape(user.username)}</option>`).join("")}</select></label>
      <label class="field demo-reel-grading-checkpoint"><span>LoRA pictures from</span><select id="demo-reel-thumbnail-checkpoint" data-demo-thumbnail-checkpoint>${checkpointOptions}</select></label>
      <label class="switch demo-reel-pause"><input type="checkbox" id="demo-reel-paused" data-demo-paused ${config.paused ? "checked" : ""} /><span aria-hidden="true"></span><em>${config.paused ? "Paused" : "Active"}</em></label>
      <p class="demo-reel-help">Only this account's A/B grades decide which checkpoints qualify, and they set the order of the list above and of this picture choice. A checkpoint ticked there gets one image per prompt slot for every LoRA; one left out gets none, and its images go away. Naming one here only chooses which of those images the LoRA gallery shows, and changes nothing about what is generated. A favorited first-slot image always supplies that LoRA's picture instead, and a checkpoint with no image in the first slot yet falls back to the highest-ranked one until it has. Pausing stops new images for every reel until someone resumes it. Asking for images without waiting for the quiet period belongs to a collection rather than to this document: open a reel and choose <strong>Now</strong> on its control bar.${excludedNote}</p>
    </div>
  </details>`;
}

export function demoReelSettingsMarkup(config, details = {}, context = {}, users = []) {
  const idle = Math.max(1, Math.round((config.idle_seconds || 300) / 60));
  const slots = config.slots.map((slot, index) => slotMarkup(slot, index, config, details)).join("");
  return `<form class="dialog-frame demo-reel-settings-frame" data-demo-settings-form>
    <header class="dialog-header demo-reel-settings-header">
      <div class="demo-reel-header-copy"><h2 id="demo-reel-settings-title">Demo Reel settings</h2><p>Shared prompts · every installed LoRA gets one image per slot</p></div>
      <div class="demo-reel-header-side">${statusMarkup(config)}<button type="button" class="icon-button lm-close-button" data-demo-action="cancel-settings" aria-label="Close Demo Reel settings" title="Close Demo Reel settings">${icon("close")}</button></div>
    </header>
    <p class="demo-reel-notice form-error" role="alert" data-demo-settings-error${config.error ? "" : " hidden"}>${escape(config.error || "")}</p>
    ${retryMarkup(config)}
    <div class="demo-reel-content">
      <section class="demo-reel-section">
        <header class="demo-reel-section-heading">
          <h3>Prompt slots</h3>
          <span class="demo-reel-section-count">${config.slots.length} slot${config.slots.length === 1 ? "" : "s"}</span>
          <div class="lm-group-actions"><button type="button" class="button secondary demo-reel-add" data-demo-action="slot-add">${icon("plus")}Add prompt slot</button></div>
        </header>
        <ol class="demo-reel-slots">${slots}</ol>
        ${slots ? "" : '<p class="demo-reel-empty">No prompt slots yet. Add one to start generating.</p>'}
      </section>
      ${generationMarkup(config, details, users, context)}
    </div>
    <footer class="dialog-actions"><span class="muted">Saves after ${idle} quiet minutes across all accounts. Prompt and size changes replace affected images.</span><button type="button" class="button secondary" data-demo-action="cancel-settings">Cancel</button><button type="submit" class="button primary">Save</button></footer>
  </form>`;
}

// The settings dialog is the one surface a Demo Reel still owns outright: every reel shares one
// list of prompt slots, one recipe per model family, and one choice of which checkpoints the
// appliance develops. It is opened from the LoRA library and from a reel's own status strip, and
// it owns nothing else - browsing a reel is browsing a collection.
export function createDemoReelSettings({ root, api, isAdmin = () => false, user, notify = () => {}, onSaved = () => {} }) {
  const editor = document.createElement("dialog");
  editor.id = "demo-reel-settings-dialog";
  editor.className = "demo-reel-settings-dialog";
  editor.setAttribute("aria-labelledby", "demo-reel-settings-title");
  root.append(editor);
  let context = {}, settings = null, users = [], dragId = null;
  const details = {};
  const caret = (element) => {
    try {
      return [element.selectionStart, element.selectionEnd];
    } catch {
      return [null, null];
    }
  };
  const captureSettings = () => ({
    scroll: editor.querySelector(".demo-reel-content")?.scrollTop || 0,
    open: new Map([...editor.querySelectorAll("details[data-demo-details]")].map((node) => [node.dataset.demoDetails, node.open])),
    focus: editor.contains(document.activeElement) && document.activeElement.id ? document.activeElement.id : null,
    caret: editor.contains(document.activeElement) ? caret(document.activeElement) : [null, null],
  });
  const restoreSettings = (snapshot) => {
    const content = editor.querySelector(".demo-reel-content");
    if (content) content.scrollTop = snapshot.scroll;
    for (const [key, open] of snapshot.open) {
      const node = editor.querySelector(`details[data-demo-details="${CSS.escape(key)}"]`);
      if (node) node.open = open;
    }
    if (!snapshot.focus) return;
    const node = document.getElementById(snapshot.focus);
    if (!node || !editor.contains(node)) return;
    node.focus();
    if (node.setSelectionRange && snapshot.caret[0] !== null) node.setSelectionRange(snapshot.caret[0], snapshot.caret[1]);
  };
  // Re-rendering the whole editor is the simplest way to keep markup and state in
  // step, so everything a person was busy with - how far they scrolled, which
  // disclosures they opened, which field they were typing in - is put back after.
  const renderSettings = (options = {}) => {
    if (!settings) return;
    const snapshot = captureSettings();
    editor.innerHTML = demoReelSettingsMarkup(settings, details, context, users);
    restoreSettings(snapshot);
    if (options.focus) {
      const node = document.getElementById(options.focus);
      if (node) {
        node.focus();
        if (node.setSelectionRange) node.setSelectionRange(node.value.length, node.value.length);
      }
    }
  };
  const clearSettingsError = () => {
    if (!settings?.error) return;
    settings.error = "";
    const notice = editor.querySelector("[data-demo-settings-error]");
    if (notice) { notice.hidden = true; notice.textContent = ""; }
  };
  async function loadRecipe(sourceKey) {
    details[sourceKey] = await api(`/api/workflows/${encoded(sourceKey)}`);
  }
  async function open(nextContext = context) {
    if (!isAdmin()) return;
    if (!editor.isConnected) root.append(editor);
    context = nextContext || {};
    const [saved, accounts] = await Promise.all([api("/api/admin/demo-reels"), api("/api/admin/users")]);
    settings = structuredClone(saved);
    settings.saved_paused = saved.paused;
    settings.rating_user_id ||= user()?.id;
    users = accounts;
    settings.retries = 0;
    await Promise.all(Object.values(settings.recipes).map((recipe) => loadRecipe(recipe.source_key)));
    renderSettings();
    // The repair line needs the reel's own entries, which the shared document does not carry. It is
    // read after the first paint so a slow status read never holds the dialog open.
    void loadRetries();
    if (!editor.open) editor.showModal();
  }
  // How many of this reel's pictures stopped before finishing. Read only when the dialog was
  // opened for a reel, and never allowed to fail the dialog: a repair line that cannot be read is
  // simply no repair line.
  async function loadRetries() {
    if (!context.libraryKey || !context.identity) return;
    const opened = context;
    try {
      const status = await api(`/api/demo-reels/${encodeURIComponent(context.libraryKey)}/${encodeURIComponent(context.identity)}/status`);
      if (context !== opened || !settings) return;
      settings.retries = (status.entries || []).filter((entry) => entry.state === "failed" || entry.state === "blocked").length;
      renderSettings();
    } catch { /* Nothing to repair, or nothing to say about it. */ }
  }
  editor.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-demo-action]");
    if (!button || button.disabled) return;
    const kind = button.dataset.demoAction, id = button.dataset.demoId;
    try {
      if (kind === "cancel-settings") editor.close();
      else if (kind === "retry-entries") {
        // The act belongs to the reel, not to this document: it posts the reel's own retry and
        // reports what happened, rather than being part of a Save that may never come.
        button.disabled = true;
        await api(
          `/api/demo-reels/${encodeURIComponent(context.libraryKey)}/${encodeURIComponent(context.identity)}/actions`,
          { method: "POST", body: JSON.stringify({ action: "retry", generation_ids: [], revision: settings.revision }) },
        );
        settings.retries = 0;
        renderSettings();
        notify("The stopped images are back in the queue. They will be attempted during the next idle period.", "success");
        onSaved();
      }
      else if (kind === "slot-add") {
        const slot = { id: crypto.randomUUID(), title: "", prompt: "", resolutions: {} };
        settings.slots.push(slot);
        renderSettings({ focus: `demo-reel-slot-prompt-${slot.id}` });
      }
      else if (kind === "size-reset") {
        const slot = settings.slots.find((slot) => slot.id === id);
        delete slot.resolutions?.[button.dataset.demoFamily];
        renderSettings();
      }
      else if (kind === "control-reset") {
        const family = button.dataset.demoFamily;
        const control = recipeInputs(details[settings.recipes[family].source_key]).find((input) => input.id === button.dataset.demoControl);
        settings.recipes[family].parameters[control.id] = structuredClone(control.default);
        renderSettings();
      }
      else if (kind === "recipe-reset") {
        const family = button.dataset.demoFamily;
        const recipe = settings.recipes[family];
        recipe.parameters = Object.fromEntries(recipeInputs(details[recipe.source_key]).map((control) => [control.id, structuredClone(control.default)]));
        renderSettings();
      }
      else if (kind === "lora-strength-reset") {
        if (settings.strengths[context.libraryKey]) delete settings.strengths[context.libraryKey][context.identity];
        renderSettings();
      }
      else if (["checkpoint-all", "checkpoint-none", "checkpoint-auto"].includes(kind)) {
        // All and none are still a choice the administrator made; only automatic gives the list
        // back, so that a checkpoint graded next week joins without anyone remembering to widen it.
        settings.qualifying_checkpoint_ids = kind === "checkpoint-all"
          ? checkpointRows(settings).map((choice) => choice.id)
          : kind === "checkpoint-none" ? [] : null;
        renderSettings();
      }
      else if (kind === "slot-delete") {
        const index = settings.slots.findIndex((slot) => slot.id === id);
        if (index < 0) return;
        // A slot is shared, so saving its removal takes every Demo Reel image made for it out of
        // every account's gallery. That belongs on the click, not in a document nobody opens.
        if (!window.confirm(`Delete prompt slot “${slotLabel(settings.slots[index], index)}”? On Save, every Demo Reel image made for this slot is removed for everyone. Your personal copies are kept.`)) return;
        settings.slots = settings.slots.filter((slot) => slot.id !== id);
        renderSettings();
      }
      else if (["slot-up", "slot-down"].includes(kind)) {
        settings.slots = moveDemoReelSlot(settings.slots, id, settings.slots.findIndex((slot) => slot.id === id) + (kind === "slot-up" ? -1 : 1)); renderSettings();
      }
    } catch (error) { notify(error.message, "error"); }
  });
  editor.addEventListener("input", (event) => {
    const input = event.target, data = input.dataset;
    clearSettingsError();
    if (data.demoSlotField) {
      const slot = settings.slots.find((slot) => slot.id === data.demoId);
      slot[data.demoSlotField] = input.value;
    } else if (data.controlId) {
      const family = input.closest("[data-demo-recipe]")?.dataset.demoRecipe;
      settings.recipes[family].parameters[data.controlId] = input.type === "checkbox" ? input.checked : input.type === "number" ? Number(input.value) : input.value;
    } else if (data.demoStrength) settings.recipes[data.demoStrength].strength = Number(input.value);
    else if (input.matches("[data-demo-paused]")) settings.paused = input.checked;
    else if (input.matches("[data-demo-rating-user]")) settings.rating_user_id = input.value;
    else if (input.matches("[data-demo-thumbnail-checkpoint]")) settings.thumbnail_checkpoint_id = input.value || null;
    else if (input.matches("[data-demo-lora-strength]")) {
      settings.strengths[context.libraryKey] ||= {};
      if (input.value === "") delete settings.strengths[context.libraryKey][context.identity];
      else settings.strengths[context.libraryKey][context.identity] = Number(input.value);
    } else if (input.matches("[data-demo-checkpoint]")) {
      // One tick moves from the automatic state to a chosen list, and from a chosen list back to
      // nothing chosen; the order stored is always the grading account's, never the click order.
      const picked = developedIds(settings);
      const identity = input.dataset.demoCheckpoint;
      if (input.checked) picked.add(identity);
      else picked.delete(identity);
      settings.qualifying_checkpoint_ids = checkpointRows(settings).map((choice) => choice.id).filter((id) => picked.has(id));
      renderSettings();
      editor.querySelector(`[data-demo-checkpoint="${CSS.escape(identity)}"]`)?.focus();
    } else if (data.demoResolution) {
      const slot = settings.slots.find((slot) => slot.id === data.demoId);
      slot.resolutions ||= {}; slot.resolutions[data.demoFamily] ||= {};
      if (input.value === "") delete slot.resolutions[data.demoFamily][data.demoResolution];
      else slot.resolutions[data.demoFamily][data.demoResolution] = Number(input.value);
      if (!Object.keys(slot.resolutions[data.demoFamily]).length) delete slot.resolutions[data.demoFamily];
    }
  });
  editor.addEventListener("change", async (event) => {
    const input = event.target;
    const family = input.dataset.demoRecipeEnabled || input.dataset.demoSource;
    if (!family) return;
    clearSettingsError();
    try {
      if (input.matches("[data-demo-recipe-enabled]") && !input.checked) delete settings.recipes[family];
      else {
        const sourceKey = input.dataset.demoSource ? input.value : settings.libraries.find((entry) => entry.key === family).sources[0].source_key;
        await loadRecipe(sourceKey);
        settings.recipes[family] = { source_key: sourceKey, strength: settings.recipes[family]?.strength || 1, parameters: Object.fromEntries(recipeInputs(details[sourceKey]).map((control) => [control.id, structuredClone(control.default)])) };
      }
      renderSettings();
    } catch (error) { notify(error.message, "error"); }
  });
  editor.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = editor.querySelector('[type="submit"]');
    // The only settings change here that deletes something somebody else is looking at, and the
    // card has been saying so since the last tick; an empty list still gets one more question.
    if (!developedIds(settings).size && !window.confirm("No checkpoints are selected. Saving removes every Demo Reel image for every account and generates nothing new until a checkpoint is selected. Save anyway?")) return;
    button.disabled = true;
    try {
      const payload = Object.fromEntries(["revision", "paused", "rating_user_id", "thumbnail_checkpoint_id", "qualifying_checkpoint_ids", "slots", "recipes", "strengths"].map((key) => [key, settings[key]]));
      await api("/api/admin/demo-reels", { method: "PUT", body: JSON.stringify(payload) });
      editor.close();
      const quiet = Math.max(1, Math.round((settings.idle_seconds || 300) / 60));
      notify(`Demo Reel settings saved. Generation waits for ${quiet} quiet minutes.`, "success");
      // The strip above the reel quotes the settings' revision, so a save invalidates it.
      onSaved();
    } catch (error) { settings.error = error.message; renderSettings(); }
    finally { button.disabled = false; }
  });
  editor.addEventListener("keydown", (event) => {
    const handle = event.target.closest("[data-demo-slot-handle]");
    if (!handle || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const id = handle.dataset.demoSlotHandle;
    settings.slots = moveDemoReelSlot(settings.slots, id, settings.slots.findIndex((slot) => slot.id === id) + (event.key === "ArrowUp" ? -1 : 1));
    renderSettings(); editor.querySelector(`[data-demo-slot-handle="${CSS.escape(id)}"]`)?.focus();
  });
  editor.addEventListener("dragstart", (event) => {
    const handle = event.target.closest("[data-demo-slot-handle]");
    if (handle) { dragId = handle.dataset.demoSlotHandle; event.dataTransfer.setData("text/plain", dragId); }
  });
  editor.addEventListener("dragover", (event) => { if (dragId && event.target.closest("[data-demo-slot]")) event.preventDefault(); });
  editor.addEventListener("drop", (event) => {
    const row = event.target.closest("[data-demo-slot]");
    if (!dragId || !row) return;
    event.preventDefault(); settings.slots = moveDemoReelSlot(settings.slots, dragId, settings.slots.findIndex((slot) => slot.id === row.dataset.demoSlot)); dragId = null; renderSettings();
  });
  editor.addEventListener("dragend", () => { dragId = null; });
  return { open, close: () => editor.close(), isOpen: () => editor.open };
}

// ---------------------------------------------------------------------------
// The LoRA this reel belongs to, edited in a dialog.
//
// This was two browser prompts in a row: one for the display title and then one for the trigger
// word. The first of them said only "Display title", so a person who came to change the trigger
// word was asked about the title first and could reasonably conclude the button did not do what
// its label promised — and the trigger word, the field that actually changes what the images are,
// was never on screen at the same time as the title it belongs beside.
//
// The LoRA library's own edit form shows both at once. This does the same, in the application's
// own modal rather than the browser's, so the two fields can be compared and the consequence of
// changing the trigger word can be read before anything is saved.
// ---------------------------------------------------------------------------

export function reelLoraDialogMarkup({ mode, label, title = "", trigger = "", groups = [], current = "" } = {}) {
  const details = mode !== "move";
  const name = escape(label);
  const heading = details ? "Edit LoRA details" : "Move to group";
  const subject = `<p>${name}</p>`;
  const body = details
    ? `<div class="demo-reel-lora-dialog-content">
      <label class="field"><span>Display title</span><input name="display_name" maxlength="120" required value="${escape(title)}" autocomplete="off" /></label>
      <label class="field"><span>Trigger word</span><textarea name="trigger_word" rows="4" maxlength="${MAX_TRIGGER_WORD}" placeholder="One word, or a full phrase describing the character">${escape(trigger)}</textarea></label>
      <p class="help-text">Every image's prompt is the slot's text with <code>{subject}</code> replaced by the trigger word, so the trigger word is part of what an image is. Saving a new one makes the appliance remake this collection's pictures; the display title alone changes nothing about them.</p>
    </div>`
    : `<div class="demo-reel-lora-dialog-content">
      <label class="field"><span>Group</span><select name="group_id">${groups.map((group) => `<option value="${escape(group.id)}"${group.id === current ? " selected" : ""}>${escape(group.name)}</option>`).join("")}</select></label>
      <p class="help-text">The Demo Reel index opens in the LoRA library's group order, so moving this LoRA moves its tile there too. Nothing about its images changes.</p>
    </div>`;
  return `<form class="dialog-frame demo-reel-lora-dialog-frame" data-reel-lora-form="${details ? "details" : "move"}" aria-labelledby="demo-reel-lora-title">
    <header class="dialog-header"><div><h2 id="demo-reel-lora-title">${heading}</h2>${subject}</div><button type="button" class="icon-button" data-reel-lora-cancel aria-label="Close" title="Close">×</button></header>
    ${body}
    <footer class="dialog-actions"><button type="button" class="button secondary" data-reel-lora-cancel>Cancel</button><button type="submit" class="button primary">${details ? "Save details" : "Move"}</button></footer>
  </form>`;
}

// A one-field-at-a-time promise over the application's own dialog, so a caller reads as
// "ask, then act" rather than as a sequence of browser prompts it has to interpret.
export function createReelLoraDialog({ root }) {
  const dialog = document.createElement("dialog");
  dialog.className = "demo-reel-lora-dialog";
  dialog.setAttribute("aria-labelledby", "demo-reel-lora-title");
  let settle = null;
  let context = {};
  const close = (result) => {
    const pending = settle;
    settle = null;
    if (dialog.open) dialog.close(result === null ? "cancel" : "confirm");
    pending?.(result);
  };
  dialog.addEventListener("close", () => { if (settle) settle(null); });
  dialog.addEventListener("click", (event) => {
    if (event.target.closest("[data-reel-lora-cancel]")) { close(null); return; }
    const form = event.target.closest("[data-reel-lora-form]");
    if (!form || event.target.type !== "submit") return;
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(form).entries());
    // The caller's own context rides along, so a caller can compare what was chosen against what
    // was already so and quote the revision it needs, without closing over a second copy.
    close({
      ...context,
      displayName: String(fields.display_name ?? "").trim(),
      triggerWord: String(fields.trigger_word ?? "").trim(),
      groupId: String(fields.group_id ?? ""),
    });
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && dialog.open) { event.preventDefault(); close(null); }
  });
  return {
    ask(options) {
      context = options;
      dialog.innerHTML = reelLoraDialogMarkup(options);
      if (!dialog.open) {
        if (!dialog.isConnected) root.append(dialog);
        dialog.showModal();
      }
      dialog.querySelector("input, textarea, select")?.focus();
      return new Promise((resolve) => { settle = resolve; });
    },
    busy(value) {
      const button = dialog.querySelector('[type="submit"]');
      if (button) button.disabled = Boolean(value);
    },
    close,
  };
}
