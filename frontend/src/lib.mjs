import { loraStackError } from "./lora-stack.mjs";
export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function collectionAncestors(collections, collectionId) {
  const byId = new Map(
    (Array.isArray(collections) ? collections : []).map((collection) => [
      collection.id,
      collection,
    ]),
  );
  const result = [];
  const seen = new Set();
  let current = byId.get(collectionId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    result.unshift(current);
    current = current.parent_id ? byId.get(current.parent_id) : null;
  }
  return result;
}

// The deepest level a folder may occupy, counted from Home as 1, mirrored from
// MAX_COLLECTION_DEPTH in backend/app/services/collections.py. The server owns the rule and
// answers a placement past it with a 409; this copy only lets the gallery say so on the button
// instead of after the name was typed.
export const MAX_COLLECTION_DEPTH = 25;

// One wording for both places the limit is announced — the disabled button's tooltip and the
// toast a stale page can still raise — kept identical to the server's conflict message.
export function collectionDepthMessage() {
  return `Collections cannot be nested more than ${MAX_COLLECTION_DEPTH} levels deep.`;
}

export function collectionDepth(collections, collectionId) {
  return collectionAncestors(collections, collectionId).length;
}

export function collectionSubtree(collections, collectionId) {
  const source = Array.isArray(collections) ? collections : [];
  const byParent = new Map();
  for (const collection of source) {
    const key = collection.parent_id ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(collection);
  }
  const result = [];
  const pending = source.some((collection) => collection.id === collectionId)
    ? [collectionId]
    : [];
  const seen = new Set();
  while (pending.length) {
    const id = pending.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    const collection = source.find((item) => item.id === id);
    if (!collection) continue;
    result.push(collection);
    pending.push(...(byParent.get(id) || []).map((item) => item.id));
  }
  return result;
}

export function collectionTreeRows(collections) {
  const source = Array.isArray(collections) ? collections : [];
  const byParent = new Map();
  for (const collection of source) {
    const key = collection.parent_id ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(collection);
  }
  const rows = [];
  const seen = new Set();
  const visit = (parentId, depth) => {
    for (const collection of byParent.get(parentId) || []) {
      if (seen.has(collection.id)) continue;
      seen.add(collection.id);
      rows.push({ collection, depth });
      visit(collection.id, depth + 1);
    }
  };
  visit(null, 1);
  return rows;
}

// Folder order is owner-chosen per parent and the server returns siblings already in it,
// so the flat list's own order is the single source of truth for these three helpers.
export function collectionSiblingIds(collections, parentId = null) {
  return (Array.isArray(collections) ? collections : [])
    .filter((collection) => (collection.parent_id ?? null) === (parentId ?? null))
    .map((collection) => collection.id);
}

// beforeId names the sibling the folder lands in front of; null appends it last. A move
// that changes nothing, or names an unknown folder, returns the input order untouched.
export function reorderedCollectionIds(ids, collectionId, beforeId = null) {
  const source = Array.isArray(ids) ? ids : [];
  const from = source.indexOf(collectionId);
  if (from < 0 || collectionId === beforeId) return source;
  if (beforeId !== null && !source.includes(beforeId)) return source;
  const remaining = source.filter((id) => id !== collectionId);
  const at = beforeId === null ? remaining.length : remaining.indexOf(beforeId);
  if (at === from) return source;
  remaining.splice(at, 0, collectionId);
  return remaining;
}

export function applyCollectionOrder(collections, parentId, orderedIds) {
  const source = Array.isArray(collections) ? collections : [];
  const order = Array.isArray(orderedIds) ? orderedIds : [];
  const slots = [];
  for (const [index, collection] of source.entries()) {
    if ((collection.parent_id ?? null) === (parentId ?? null)) slots.push(index);
  }
  if (slots.length !== order.length) return source;
  const byId = new Map(slots.map((index) => [source[index].id, source[index]]));
  if (order.some((id) => !byId.has(id))) return source;
  // Siblings are rewritten into the slots they already occupied, so entries filed under
  // any other parent keep their place in the flat list.
  const result = [...source];
  for (const [position, index] of slots.entries()) result[index] = byId.get(order[position]);
  return result;
}

const TIMELINE_MONTH_PATTERN = /^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/u;

export function validTimelineMonth(value) {
  return typeof value === "string" && TIMELINE_MONTH_PATTERN.test(value) ? value : "";
}

export function formatTimelineMonth(value, locales = undefined) {
  const monthValue = validTimelineMonth(value);
  if (!monthValue) return "";
  const [year, month] = monthValue.split("-").map(Number);
  return new Intl.DateTimeFormat(locales, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

export function generationSourceModelVariant(generationSource, parameterId, value) {
  if (typeof parameterId !== "string" || typeof value !== "string") return null;
  const variants = generationSource?.base_model?.timeline?.model_variants;
  if (!Array.isArray(variants)) return null;
  return (
    variants.find(
      (variant) =>
        variant &&
        typeof variant === "object" &&
        variant.parameter_id === parameterId &&
        variant.value === value,
    ) || null
  );
}

export function sourceModelSelectors(source) {
  const projected = Array.isArray(source?.model_selectors)
    ? source.model_selectors
    : [];
  const detail = source?.interface || source?.contract;
  const projectedParameterIds = new Set(
    projected
      .map((candidate) =>
        typeof candidate?.parameter_id === "string"
          ? candidate.parameter_id.trim()
          : "",
      )
      .filter(Boolean),
  );
  const detailInputs = interfaceInputs(detail).filter(
    (input) =>
      input?.type === "choice" &&
      (input.semantic_role === "model" ||
        input.semantic_role === "checkpoint" ||
        input.id === "checkpoint" ||
        projectedParameterIds.has(input.id)),
  );
  const candidates = detail
    ? detailInputs.map((input) => {
        const projection = projected.find(
          (candidate) => candidate?.parameter_id === input.id,
        );
        const projectedChoices = new Map(
          (Array.isArray(projection?.choices) ? projection.choices : [])
            .filter((choice) => typeof choice?.value === "string")
            .map((choice) => [choice.value, choice]),
        );
        return {
          parameter_id: input.id,
          label: input.label,
          description: input.description,
          default: input.default,
          choices: (Array.isArray(input.choices) ? input.choices : []).map((choice) => {
            const projectedChoice = projectedChoices.get(choice?.value);
            if (projectedChoice?.checkpoint_id) choice = { ...choice, checkpoint_id: projectedChoice.checkpoint_id };
            const releasedMonth = projectedChoice?.released_month;
            return typeof releasedMonth === "string"
              ? { ...choice, released_month: releasedMonth }
              : choice;
          }),
        };
      })
    : projected;
  const selectors = [];
  for (const candidate of candidates) {
    const parameterId =
      typeof candidate?.parameter_id === "string" ? candidate.parameter_id.trim() : "";
    if (!parameterId || !Array.isArray(candidate.choices)) {
      continue;
    }
    const values = new Set();
    const choices = [];
    for (const option of candidate.choices) {
      if (!option || typeof option !== "object" || typeof option.value !== "string") continue;
      const value = option.value.trim();
      if (!value || values.has(value)) continue;
      values.add(value);
      choices.push({
        ...option,
        value,
        label:
          typeof option.label === "string" && option.label.trim()
            ? option.label.trim()
            : value,
      });
    }
    if (!choices.length) continue;
    const declaredDefault =
      typeof candidate.default === "string" ? candidate.default.trim() : "";
    selectors.push({
      ...candidate,
      parameter_id: parameterId,
      label:
        typeof candidate.label === "string" && candidate.label.trim()
          ? candidate.label.trim()
          : "Model checkpoint",
      description:
        typeof candidate.description === "string" ? candidate.description.trim() : "",
      default: values.has(declaredDefault) ? declaredDefault : choices[0].value,
      choices,
    });
    break;
  }
  return selectors;
}

// Published workflows are ranked once, in one place, so the picker's button
// row and every view that lists sources agree on the order. The row runs from
// the most advanced pipeline on the left to the simplest and quickest on the
// right; the rung a workflow claims is read from its published display name,
// because published tags such as `ultimate_sd_upscale` appear on nearly every
// bundle and say nothing about where a workflow belongs in the row.
export const WORKFLOW_CAPABILITY_LADDER = Object.freeze([
  Object.freeze({ rank: 50, label: "Highest quality", words: ["4k", "4khd", "2160", "upscale", "upscaling", "ultra", "seedvr", "master"] }),
  Object.freeze({ rank: 40, label: "Advanced", words: ["advanced", "premium", "pro", "max"] }),
  Object.freeze({ rank: 30, label: "Balanced", words: ["mix", "standard", "default", "base", "balanced"] }),
  Object.freeze({ rank: 20, label: "Fast", words: ["simple", "quick", "fast", "lite", "turbo", "draft", "rapid", "express"] }),
  Object.freeze({ rank: 10, label: "Simplest", words: ["minimal", "minimum", "micro", "nano"] }),
]);

const UNRANKED_WORKFLOW_RANK = 30;
const UNRANKED_WORKFLOW_LABEL = "Balanced";

function normalizeWorkflowToken(token) {
  return String(token).toLowerCase().replace(/[^a-z0-9]/gu, "");
}

function workflowNameTokens(source) {
  return String(source?.display_name || "").toLowerCase().split(/[^a-z0-9]+/u);
}

// Which rung of the ladder a published workflow claims, from its name alone.
// Whole words of the name only, so "Maximum Detail" cannot be read as "max".
export function workflowCapability(source) {
  const words = new Set(workflowNameTokens(source).map(normalizeWorkflowToken).filter(Boolean));
  const level = WORKFLOW_CAPABILITY_LADDER.findIndex(({ words: rung }) =>
    rung.some((word) => words.has(normalizeWorkflowToken(word))),
  );
  return {
    rank: level === -1 ? UNRANKED_WORKFLOW_RANK : WORKFLOW_CAPABILITY_LADDER[level].rank,
    label: level === -1 ? UNRANKED_WORKFLOW_LABEL : WORKFLOW_CAPABILITY_LADDER[level].label,
  };
}

// How heavy a published pipeline is: upscaling stages first, then graph size.
// Two workflows whose names claim no rung are told apart by this, never by
// their position in the catalog.
function workflowPipelineWeight(source) {
  const inventory = source?.technical_inventory || {};
  const compiled = Number(inventory.node_counts?.compiled_api);
  const upscalers = Array.isArray(inventory.upscalers) ? inventory.upscalers.length : 0;
  return (Number.isFinite(compiled) ? compiled : 0) + upscalers * 1000;
}

// Most advanced first. The catalog's own order (display name) is only ever a
// final tie-break, so the row is stable for a given publication set.
export function orderWorkflowsByCapability(sources) {
  const entries = (Array.isArray(sources) ? sources : []).map((source, index) => ({
    source,
    index,
    rank: workflowCapability(source).rank,
    weight: workflowPipelineWeight(source),
  }));
  return entries
    .sort(
      (left, right) =>
        right.rank - left.rank ||
        (left.rank === right.rank && left.rank === UNRANKED_WORKFLOW_RANK ? right.weight - left.weight : 0) ||
        left.index - right.index,
    )
    .map(({ source }) => source);
}

// "Moody Krea2 i2i 4KHD v1" beside four siblings of the same family reads as
// "i2i 4KHD": the leading words every sibling shares and a trailing version
// are not what distinguishes them. The published full name is always kept as
// the tooltip and accessible name.
export function workflowShortName(source, catalog) {
  const names = (Array.isArray(catalog) ? catalog : [])
    .map((item) => String(item?.display_name || "").trim())
    .filter(Boolean);
  const tokens = String(source?.display_name || "").trim().split(/\s+/u);
  if (names.length < 2 || !tokens.length) return tokens.join(" ");
  // Whole words only: "Primary Workflow" beside "Prompt Lab" shares a letter,
  // not a name, and must keep every word it has.
  const wordlists = names.map((name) => name.split(/\s+/u).map(normalizeWorkflowToken));
  let shared = 0;
  for (;;) {
    const candidate = wordlists[0][shared];
    if (!candidate || !wordlists.every((words) => words[shared] === candidate)) break;
    shared += 1;
  }
  if (!shared || shared >= tokens.length) return tokens.join(" ");
  const rest = tokens.slice(shared);
  if (rest.length > 1 && /^v\d+$/iu.test(rest[rest.length - 1])) rest.pop();
  return rest.join(" ");
}

// Why this workflow sits where it sits, in the units the rest of the
// application already uses. Node and upscale counts are published facts; the
// leading figure is a standing estimate of one generation modelled from the
// same pipeline — sampler and upscaling stages, a source-image (4K) output
// counted four times, SeedVR2 where published — so the row can be compared
// left to right. It is a modelled comparison, not a promise about an image.
const WORKFLOW_STAGE_SECONDS = Object.freeze({ base: 6, sampler: 11, upscale: 6, seedvr: 50 });
const WORKFLOW_OUTPUT_MULTIPLIER = Object.freeze({ source_image: 4, explicit: 1 });

export function workflowPipelineSummary(source) {
  const inventory = source?.technical_inventory || {};
  const metadata = source?.generation_source || {};
  const tags = Array.isArray(metadata.tags) ? metadata.tags : [];
  const samplers = Array.isArray(inventory.samplers)
    ? inventory.samplers.length
    : Number(inventory.samplers) || 0;
  const upscales = Array.isArray(inventory.upscalers) ? inventory.upscalers.length : 0;
  const nodes = Number(inventory.node_counts?.compiled_api) || 0;
  if (!samplers && !upscales && !nodes) return "";
  const size = WORKFLOW_OUTPUT_MULTIPLIER[metadata.dimension_policy] || 1;
  const seconds = Math.round(
    WORKFLOW_STAGE_SECONDS.base +
      samplers * WORKFLOW_STAGE_SECONDS.sampler * size +
      upscales * WORKFLOW_STAGE_SECONDS.upscale * size +
      (tags.includes("seedvr2") ? WORKFLOW_STAGE_SECONDS.seedvr : 0),
  );
  const estimate =
    seconds >= 60
      ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
      : `${seconds}s`;
  return [`~${estimate}`, `${nodes} nodes`, `${upscales} upscale${upscales === 1 ? "" : "s"}`].join(" · ");
}

export const CHECKPOINT_TIER_DEFINITIONS = Object.freeze([
  Object.freeze({ id: "A", label: "A" }),
  Object.freeze({ id: "B", label: "B" }),
  Object.freeze({ id: "C", label: "C" }),
  Object.freeze({ id: "D", label: "D" }),
  Object.freeze({ id: "F", label: "F" }),
]);

export function normalizeCheckpointRanks(value = {}, selectors = []) {
  const seen = new Set();
  const result = Object.fromEntries(CHECKPOINT_TIER_DEFINITIONS.map(({ id }) => [id,
    (Array.isArray(value?.[id]) ? value[id] : []).filter((identity) => {
      if (typeof identity !== "string" || !/^cp1_[0-9a-f]{64}$/.test(identity) || seen.has(identity)) return false;
      seen.add(identity);
      return true;
    }),
  ]));
  for (const selector of selectors) for (const choice of selector?.choices || []) {
    const identity = choice.checkpoint_id;
    if (typeof identity === "string" && /^cp1_[0-9a-f]{64}$/.test(identity) && !seen.has(identity)) {
      result.C.push(identity);
      seen.add(identity);
    }
  }
  return result;
}

export function checkpointRank(identity, ranks = {}) {
  return CHECKPOINT_TIER_DEFINITIONS.find(({ id }) => Array.isArray(ranks?.[id]) && ranks[id].includes(identity))?.id || "C";
}

export function moveCheckpointRank(ranks, identity, destination, before = null) {
  const result = normalizeCheckpointRanks(ranks);
  if (before === identity) return result;
  if (!/^cp1_[0-9a-f]{64}$/.test(identity || "") || !Object.hasOwn(result, destination)) return result;
  for (const values of Object.values(result)) {
    const index = values.indexOf(identity);
    if (index >= 0) values.splice(index, 1);
  }
  const values = result[destination];
  const index = before ? values.indexOf(before) : -1;
  values.splice(index < 0 ? values.length : index, 0, identity);
  return result;
}

export function normalizeCheckpointTierLayout(selector, ranks = {}) {
  const choices = Array.isArray(selector?.choices) ? selector.choices : [];
  const seen = new Set();
  const result = Object.fromEntries(CHECKPOINT_TIER_DEFINITIONS.map(({ id }) => {
    const values = [];
    for (const identity of Array.isArray(ranks?.[id]) ? ranks[id] : []) {
      for (const choice of choices) {
        if (choice.checkpoint_id !== identity || seen.has(choice.value)) continue;
        values.push(choice.value);
        seen.add(choice.value);
      }
    }
    return [id, values];
  }));
  for (const choice of choices) {
    if (!choice?.value || seen.has(choice.value)) continue;
    result.C.push(choice.value);
    seen.add(choice.value);
  }
  return result;
}

export function normalizeSourceModelSelections(source, selections = {}, fallbackValues = {}) {
  const result = {};
  for (const selector of sourceModelSelectors(source)) {
    const raw = selections?.[selector.parameter_id];
    const requested =
      raw instanceof Set
        ? [...raw]
        : Array.isArray(raw)
          ? raw
          : typeof raw === "string"
            ? [raw]
            : [];
    const requestedValues = new Set(
      requested.filter((value) => typeof value === "string"),
    );
    let selected = selector.choices
      .filter((choice) => requestedValues.has(choice.value))
      .map((choice) => choice.value);
    const fallback = fallbackValues?.[selector.parameter_id];
    if (!selected.length && typeof fallback === "string") {
      selected = selector.choices
        .filter((choice) => choice.value === fallback)
        .map((choice) => choice.value);
    }
    if (!selected.length) selected = [selector.default];
    result[selector.parameter_id] = selected;
  }
  return result;
}

export function sourceModelParameterVariants(source, selections = {}, fallbackValues = {}) {
  const selectors = sourceModelSelectors(source);
  if (!selectors.length) return [{}];
  const normalized = normalizeSourceModelSelections(source, selections, fallbackValues);
  let variants = [{}];
  for (const selector of selectors) {
    variants = variants.flatMap((variant) =>
      normalized[selector.parameter_id].map((value) => ({
        ...variant,
        [selector.parameter_id]: value,
      })),
    );
  }
  return variants;
}

// A bracketed template slot such as "[DESCRIBE THE NEW POSE HERE]" asks the model for a change
// it was never given, so refinement can return the prompt unchanged.
const CREATIVE_DIRECTION_PLACEHOLDER = /\[[^\]\n]{0,200}\b(?:HERE|TODO|TBD)\b[^\]\n]{0,200}\]/i;

export function creativeDirectionPlaceholder(text) {
  const match = String(text ?? "").match(CREATIVE_DIRECTION_PLACEHOLDER);
  return match ? match[0] : null;
}

export function creativeDirectionWarningText(text) {
  const placeholder = creativeDirectionPlaceholder(text);
  if (!placeholder) return "";
  const shown = placeholder.length > 80 ? `${placeholder.slice(0, 78)}…]` : placeholder;
  return `Creative Direction contains an unfilled placeholder: “${shown}”. Replace it with the intended change.`;
}

export function insertTranscription(value, transcript, selectionStart, selectionEnd) {
  const source = String(value ?? "");
  const spoken = String(transcript ?? "").trim();
  const start = Math.max(0, Math.min(source.length, Number(selectionStart) || 0));
  const end = Math.max(start, Math.min(source.length, Number(selectionEnd) || start));
  if (!spoken) return { value: source, cursor: start };

  let insertion = spoken;
  const before = source[start - 1] || "";
  const after = source[end] || "";
  if (before && !/\s/u.test(before) && !/^[,.;:!?)]/u.test(insertion)) insertion = ` ${insertion}`;
  if (after && !/\s/u.test(after) && !/[([{]$/u.test(insertion)) insertion = `${insertion} `;
  return {
    value: `${source.slice(0, start)}${insertion}${source.slice(end)}`,
    cursor: start + insertion.length,
  };
}

export function createLatestRequestGate() {
  let sequence = 0;
  const latest = new Map();
  return {
    issue(key) {
      const token = ++sequence;
      latest.set(key, token);
      return token;
    },
    isCurrent(key, token) {
      return latest.get(key) === token;
    },
    invalidate(key) {
      latest.set(key, ++sequence);
    },
    clear() {
      latest.clear();
    },
  };
}

function acceptedAtUtc(value) {
  const timestamp = String(value || "");
  // Older API responses omitted the timezone on timestamps stored as UTC.
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(timestamp)
    ? `${timestamp}Z`
    : timestamp;
}

function acceptedAtFraction(value) {
  const match = String(value || "").match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/);
  return (match?.[1] || "").padEnd(9, "0").slice(0, 9);
}

export function compareGenerationsNewestFirst(left, right) {
  const leftAcceptedAt = acceptedAtUtc(left?.accepted_at);
  const rightAcceptedAt = acceptedAtUtc(right?.accepted_at);
  const leftTime = Date.parse(leftAcceptedAt);
  const rightTime = Date.parse(rightAcceptedAt);
  const leftHasTime = Number.isFinite(leftTime);
  const rightHasTime = Number.isFinite(rightTime);

  if (leftHasTime && rightHasTime) {
    if (leftTime !== rightTime) return rightTime - leftTime;
    const fractionOrder = acceptedAtFraction(rightAcceptedAt).localeCompare(
      acceptedAtFraction(leftAcceptedAt),
    );
    if (fractionOrder) return fractionOrder;
  } else if (leftHasTime !== rightHasTime) {
    return leftHasTime ? -1 : 1;
  } else if (leftAcceptedAt !== rightAcceptedAt) {
    return rightAcceptedAt.localeCompare(leftAcceptedAt);
  }

  return String(right?.id || "").localeCompare(String(left?.id || ""));
}

export function sortGenerationsNewestFirst(generations) {
  return [...(generations || [])].sort(compareGenerationsNewestFirst);
}

const ACTIVE_GENERATION_STATUSES = new Set([
  "queued",
  "dispatching",
  "running",
  "cancel_requested",
]);

export function hasActiveGeneration(generations) {
  return (generations || []).some((generation) =>
    ACTIVE_GENERATION_STATUSES.has(generation?.status),
  );
}

export function latestCompletedImageGeneration(generations) {
  return (
    sortGenerationsNewestFirst(generations).find(
      (generation) =>
        generation?.status === "succeeded" && generation.display_artifact?.kind === "image",
    ) || null
  );
}

export function scaleToLayout(value) {
  const normalized = Math.max(0, Math.min(100, Number(value) || 0));
  if (normalized >= 96) return { full: true, cardWidth: 1200 };
  const cardWidth = Math.round(170 + Math.pow(normalized / 100, 1.6) * 850);
  return { full: false, cardWidth };
}

// What this browser was last told to show, held apart from the account so the same account on a
// second browser and a second account on this browser each keep the size and layout chosen there.
// Every route keeps its own view: Home and each collection hold a record under the v2 map, so a
// collection reopens the way this browser last saw that collection and a collection this browser
// has never chosen for opens on the default view.
export const GALLERY_VIEW_STORAGE_KEY = "cif.gallery-view.v1";
export const GALLERY_VIEWS_STORAGE_KEY = "cif.gallery-view.v2";
// The reserved route key for Home — no collection id can collide with it.
export const GALLERY_VIEWS_ROOT_KEY = "root";
export const DEFAULT_GALLERY_SCALE = 45;
export const DEFAULT_GALLERY_LAYOUT = "grouped";
// The three gallery layouts, in the order the toolbar offers them: sections by prompt, sections by
// the checkpoint that produced each card, and one plain sequence. The stored names predate the
// labels these three wear and stay as they are, so a browser's chosen layout survives the rename.
export const GALLERY_LAYOUTS = ["grouped", "checkpoints", "classic"];
// The checkpoint layout grouped by published source before it grouped by checkpoint. A browser
// that chose it still holds that name in storage and a tab may still send it, and it means the
// same slot, so the name upgrades in place of being read as a browser that never chose.
const RETIRED_GALLERY_LAYOUTS = { sources: "checkpoints" };

function upgradeGalleryLayout(value) {
  return Object.hasOwn(RETIRED_GALLERY_LAYOUTS, value) ? RETIRED_GALLERY_LAYOUTS[value] : value;
}

export function normalizeGalleryLayout(value) {
  const layout = upgradeGalleryLayout(value);
  return GALLERY_LAYOUTS.includes(layout) ? layout : "grouped";
}

export function normalizeGalleryScale(value) {
  const scale = Number(value);
  if (!Number.isFinite(scale)) return DEFAULT_GALLERY_SCALE;
  return Math.max(0, Math.min(100, Math.round(scale)));
}

// One view record: the layout and the scale, always written together. A record missing either
// one — or a number written where a layout name belongs — is untrusted and becomes null, so the
// caller falls back to the account seed on Home and finally to the defaults.
function normalizeGalleryViewRecord(stored) {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  const layout = upgradeGalleryLayout(stored.layout);
  // A layout name this browser could not have meant — not current, not retired — makes the whole
  // record untrusted, so the account value gets its chance to seed this browser instead.
  if (!GALLERY_LAYOUTS.includes(layout)) return null;
  if (stored.scale === null || stored.scale === "" || !Number.isFinite(Number(stored.scale))) return null;
  return { layout, scale: normalizeGalleryScale(stored.scale) };
}

// The legacy single-view record, kept readable so a browser that chose before per-collection
// views existed can migrate that choice into its Home view.
export function parseGalleryView(value) {
  if (typeof value !== "string" || !value) return null;
  let stored;
  try {
    stored = JSON.parse(value);
  } catch {
    return null;
  }
  return normalizeGalleryViewRecord(stored);
}

export function formatGalleryView({ layout, scale }) {
  return JSON.stringify({ layout: normalizeGalleryLayout(layout), scale: normalizeGalleryScale(scale) });
}

// The whole map this browser holds: a route key ("root" for Home, a collection id otherwise) to
// its view record. A payload that is not a JSON object counts as this browser never having
// chosen and becomes null; individual records that fail validation are dropped on their own, so
// one corrupt collection never discards the others.
export function parseGalleryViews(value) {
  if (typeof value !== "string" || !value) return null;
  let stored;
  try {
    stored = JSON.parse(value);
  } catch {
    return null;
  }
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  const views = {};
  for (const [routeKey, record] of Object.entries(stored)) {
    const view = normalizeGalleryViewRecord(record);
    if (view) views[routeKey] = view;
  }
  return views;
}

export function formatGalleryViews(views) {
  const formatted = {};
  for (const [routeKey, record] of Object.entries(views)) {
    formatted[routeKey] = { layout: normalizeGalleryLayout(record.layout), scale: normalizeGalleryScale(record.scale) };
  }
  return JSON.stringify(formatted);
}

export function galleryViewRouteKey(collectionId) {
  return collectionId || GALLERY_VIEWS_ROOT_KEY;
}

// Two dialogs scale their cards with a slider of their own — the LoRA library and an individual
// Demo Reel — and both cover 50% to 150% in steps of five so the two controls cannot drift apart.
// Like the gallery scale above, the chosen size belongs to the browser that chose it.
export function normalizeThumbnailScale(value) {
  const scale = Number(value);
  return value === null || value === "" || !Number.isFinite(scale) ? 100 : Math.max(50, Math.min(150, Math.round(scale / 5) * 5));
}

export function photoViewerImageLayout(imageWidth, imageHeight, viewportWidth, viewportHeight) {
  const dimensions = [imageWidth, imageHeight, viewportWidth, viewportHeight].map(Number);
  if (dimensions.some((value) => !Number.isFinite(value) || value <= 0)) return null;
  const [naturalWidth, naturalHeight, availableWidth, availableHeight] = dimensions;
  const fitScale = Math.min(availableWidth / naturalWidth, availableHeight / naturalHeight);
  const width = naturalWidth * fitScale;
  const height = naturalHeight * fitScale;
  const fillZoom = Math.max(availableWidth / width, availableHeight / height);
  return {
    width,
    height,
    fillZoom,
    fillPanY: Math.max(0, (height * fillZoom - availableHeight) / 2),
    oneToOneZoom: 1 / fitScale,
  };
}

export function statusLabel(status) {
  const labels = {
    queued: "Queued",
    dispatching: "Preparing",
    running: "Running",
    cancel_requested: "Stopping…",
    succeeded: "Complete",
    cancelled_with_artifacts: "Cancelled generation · best available",
    cancelled_without_artifacts: "Cancelled generation",
    failed_with_artifacts: "Failed · best available",
    failed_without_artifacts: "Failed",
    interrupted: "Interrupted",
  };
  return labels[status] || status;
}

export function isTerminal(status) {
  return [
    "succeeded",
    "cancelled_with_artifacts",
    "cancelled_without_artifacts",
    "failed_with_artifacts",
    "failed_without_artifacts",
    "interrupted",
  ].includes(status);
}

export function formatLocalDate(value, locale = undefined) {
  const date = new Date(value);
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(date);
}

export function evaluateWhen(when, values) {
  const current = values?.[when?.control];
  const expected = when?.value;
  switch (when?.operator || "equals") {
    case "equals":
    case "eq":
      return current === expected;
    case "not_equals":
    case "ne":
      return current !== expected;
    case "in":
      return Array.isArray(expected) && expected.includes(current);
    case "not_in":
      return Array.isArray(expected) && !expected.includes(current);
    case "truthy":
      return Boolean(current);
    case "falsy":
      return !current;
    case "gt":
      return current > expected;
    case "gte":
      return current >= expected;
    case "lt":
      return current < expected;
    case "lte":
      return current <= expected;
    default:
      return false;
  }
}

export function controlPresentation(control, values, capabilityStates = {}) {
  let visible = true;
  let enabled = true;
  let required = Boolean(control.required);
  let forbidden = false;
  if (control.available === false) enabled = false;
  if (control.capability && capabilityStates[control.capability]?.available === false) {
    enabled = false;
  }
  for (const condition of control.conditions || []) {
    if (!evaluateWhen(condition.when, values)) continue;
    switch (condition.effect) {
      case "visible":
        visible = true;
        break;
      case "hidden":
        visible = false;
        break;
      case "enabled":
        enabled = true;
        break;
      case "disabled":
        enabled = false;
        break;
      case "required":
        required = true;
        break;
      case "forbidden":
        forbidden = true;
        enabled = false;
        break;
    }
  }
  return {
    visible,
    enabled,
    required,
    forbidden,
    reason:
      control.available === false
        ? control.unavailable_reason || "This control is unavailable."
        : control.capability && capabilityStates[control.capability]?.available === false
          ? capabilityStates[control.capability]?.reason || "Capability unavailable."
          : null,
  };
}

export function interfaceInputs(contract) {
  const inputs = contract?.inputs || contract?.controls || [];
  return Array.isArray(inputs) ? inputs.filter((item) => item && typeof item === "object") : [];
}

export function isAdvancedInput(input) {
  return input?.advanced === true || input?.tier === "advanced";
}

export function sortInterfaceInputs(inputs) {
  return [...(inputs || [])].sort((first, second) => {
    const tier = Number(isAdvancedInput(first)) - Number(isAdvancedInput(second));
    if (tier) return tier;
    const seed = Number(!isSeedInput(first)) - Number(!isSeedInput(second));
    if (seed) return seed;
    const firstOrder = Number.isFinite(Number(first?.order)) ? Number(first.order) : Number.MAX_SAFE_INTEGER;
    const secondOrder = Number.isFinite(Number(second?.order)) ? Number(second.order) : Number.MAX_SAFE_INTEGER;
    if (firstOrder !== secondOrder) return firstOrder - secondOrder;
    const group = compareText(String(first?.group || ""), String(second?.group || ""));
    if (group) return group;
    return compareText(String(first?.id || ""), String(second?.id || ""));
  });
}

function isSeedInput(input) {
  return input?.type === "seed" || input?.semantic_role === "seed";
}

function compareText(first, second) {
  if (first === second) return 0;
  return first < second ? -1 : 1;
}

export function positivePromptInput(contract) {
  return interfaceInputs(contract).find((input) => input.semantic_role === "positive_prompt") || null;
}

export function autoGenerationPromptAssistantFingerprint({
  sourceKey,
  sourceRevision = null,
  mode,
  creativeDirection,
  prompt,
  think = true,
  instructions = "",
}) {
  const direction = String(creativeDirection || "");
  if (!direction.trim()) return null;
  return JSON.stringify([
    String(sourceKey || ""),
    sourceRevision,
    mode === "create" ? "create" : "refine",
    direction,
    String(prompt || ""),
    think !== false,
    String(instructions || ""),
  ]);
}

export function promptInstructionsForMode(assistant, mode = assistant.mode) {
  const selectedMode = mode === "create" ? "create" : "refine";
  return assistant.instructionOverrides?.[selectedMode] ??
    assistant.defaultInstructions?.[selectedMode] ?? "";
}

// The "applied" creative-direction signal means "this exact text is the
// composed result and is ready to generate". Any other current value (user
// edits, paste, recall, presets, form restore) invalidates it; "composing"
// persists until the in-flight request resolves.
export function directionSignalNextStatus({ status, appliedValue, currentValue }) {
  if (status === "composing") return "composing";
  if (status === "applied" && appliedValue === currentValue) return "applied";
  return "idle";
}

export const MIN_GENERATION_QUANTITY = 1;
export const MAX_GENERATION_QUANTITY = 16;
// The per-request item cap for one submission (backend MAX_BATCH_GENERATION_ITEMS in
// app/schemas.py): the batch endpoint, a prepared batch, an automatic cycle, and the
// Prompt Re-run plan of prompts × checkpoints × quantity.
export const MAX_BATCH_GENERATION_ITEMS = 1024;

export function clampGenerationQuantity(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return MIN_GENERATION_QUANTITY;
  return Math.min(MAX_GENERATION_QUANTITY, Math.max(MIN_GENERATION_QUANTITY, parsed));
}

// Creative Direction expectations (backend domain/expectations.py limits).
export const EXPECTATION_LIMITS = Object.freeze({
  maxItems: 12,
  maxLength: 300,
  maxTextLength: 4000,
  defaultThreshold: 80,
  maxThreshold: 100,
  defaultMaxAttempts: 5,
  maxAttempts: 10,
});

function boundedInteger(value, minimum, maximum, fallback) {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

// Panel expectation settings in browser shape. Accepts the panel shape, the saved
// preference shape (max_attempts), or a recalled snapshot (items instead of text).
export function normalizeExpectationSettings(value) {
  const source = value && typeof value === "object" ? value : {};
  const text = typeof source.text === "string"
    ? source.text
    : Array.isArray(source.items) ? source.items.filter((item) => typeof item === "string").join("\n") : "";
  return {
    enabled: source.enabled === true,
    text: text.slice(0, EXPECTATION_LIMITS.maxTextLength),
    threshold: boundedInteger(source.threshold, 1, EXPECTATION_LIMITS.maxThreshold, EXPECTATION_LIMITS.defaultThreshold),
    maxAttempts: boundedInteger(source.maxAttempts ?? source.max_attempts, 1, EXPECTATION_LIMITS.maxAttempts, EXPECTATION_LIMITS.defaultMaxAttempts),
  };
}

export const AUTO_GENERATE_COMPOSITION_MAX_ATTEMPTS = 3;
export const AUTO_GENERATE_COMPOSITION_RETRY_BASE_MS = 1_000;
export const AUTO_GENERATE_COMPOSITION_RETRY_MAX_MS = 5_000;

const RETRYABLE_PROMPT_ASSISTANT_ERROR_CODES = new Set([
  "ollama_output_budget_exhausted",
  "ollama_generate_unavailable",
  "ollama_generate_transport_error",
  "ollama_generate_timeout",
  "ollama_generate_invalid_json",
  "ollama_unavailable",
]);

export function isRetryablePromptAssistantError(error) {
  return RETRYABLE_PROMPT_ASSISTANT_ERROR_CODES.has(error?.code);
}

export function autoGenerateCompositionRetryDelayMs(failedAttempts) {
  const normalizedAttempts = Math.max(1, Math.trunc(Number(failedAttempts) || 1));
  return Math.min(
    AUTO_GENERATE_COMPOSITION_RETRY_MAX_MS,
    AUTO_GENERATE_COMPOSITION_RETRY_BASE_MS * 2 ** (normalizedAttempts - 1),
  );
}

function inputConstraint(input, name) {
  return input?.[name] ?? input?.constraints?.[name];
}

function fixedSeedFallback(input) {
  const declaredDefault = input?.default;
  if (declaredDefault !== undefined && declaredDefault !== null && declaredDefault !== "random") {
    return String(declaredDefault);
  }
  return String(inputConstraint(input, "minimum") ?? 0);
}

export function seedAllowsRandom(input) {
  if (input?.default_mode === "random") return true;
  if (input?.default_mode === "fixed") return false;
  return input?.default === undefined || input?.default === null || input?.default === "random";
}

export function seedFormValue(input, value = undefined) {
  const fallback = fixedSeedFallback(input);
  const allowsRandom = seedAllowsRandom(input);
  if (value && typeof value === "object") {
    const requestedFixed = value.mode === "fixed";
    return {
      mode: allowsRandom && !requestedFixed ? "random" : "fixed",
      value: String(!allowsRandom && !requestedFixed ? fallback : (value.value ?? fallback)),
    };
  }
  if (!allowsRandom && (value === undefined || value === null || value === "" || value === "random")) {
    return { mode: "fixed", value: fallback };
  }
  const random =
    allowsRandom &&
    (value === "random" || value === null || value === "" || value === undefined);
  return { mode: random ? "random" : "fixed", value: random ? fallback : String(value) };
}

export function defaultsForInterface(contract) {
  const values = {};
  for (const input of interfaceInputs(contract)) {
    if (input.type === "seed") {
      values[input.id] = seedFormValue(input);
    } else if (Object.hasOwn(input, "default")) {
      values[input.id] = structuredClone(input.default);
    }
  }
  return applyChoiceStrengthDefaults(contract, values);
}

export function defaultsForContract(contract) {
  return defaultsForInterface(contract);
}

export function choiceOptions(input) {
  return Array.isArray(input?.choices)
    ? input.choices.filter((option) => option && typeof option === "object")
    : [];
}

export function choiceStrengthCompanion(contract, choice) {
  const inputs = interfaceInputs(contract);
  const choices = inputs.filter((input) => input.type === "choice");
  const numbers = inputs.filter((input) => input.type === "number");
  const exactByChoice = new Map();
  for (const candidate of choices) {
    const exact = numbers.find(
      (input) =>
        input.id === `${candidate.id}_strength` &&
        input.semantic_role === candidate.semantic_role,
    );
    if (exact) exactByChoice.set(candidate.id, exact);
  }
  if (exactByChoice.has(choice?.id)) return exactByChoice.get(choice.id);
  if (!choice?.semantic_role) return null;
  const matchedNumbers = new Set([...exactByChoice.values()].map((input) => input.id));
  const roleChoices = choices.filter(
    (input) =>
      !exactByChoice.has(input.id) && input.semantic_role === choice.semantic_role,
  );
  const roleNumbers = numbers.filter(
    (input) =>
      !matchedNumbers.has(input.id) && input.semantic_role === choice.semantic_role,
  );
  return roleChoices.length === 1 && roleChoices[0].id === choice.id && roleNumbers.length === 1
    ? roleNumbers[0]
    : null;
}

export function applyChoiceStrengthDefaults(
  contract,
  values = {},
  explicitInputIds = [],
  changedChoiceId = null,
) {
  const result = structuredClone(values || {});
  const explicit = new Set(explicitInputIds || []);
  for (const choice of interfaceInputs(contract)) {
    if (choice.type !== "choice" || (changedChoiceId && choice.id !== changedChoiceId)) continue;
    const companion = choiceStrengthCompanion(contract, choice);
    if (!companion || explicit.has(companion.id)) continue;
    const option = choiceOptions(choice).find((item) => item.value === result[choice.id]);
    const hintedStrength = option?.default_strength;
    if (typeof hintedStrength === "number" && Number.isFinite(hintedStrength)) {
      result[companion.id] = hintedStrength;
    } else if (Object.hasOwn(companion, "default")) {
      result[companion.id] = structuredClone(companion.default);
    } else {
      delete result[companion.id];
    }
  }
  return result;
}

function wellFormedLoraStack(value) {
  if (!Array.isArray(value)) return false;
  const seen = new Set();
  for (const entry of value) {
    if (
      !entry ||
      Array.isArray(entry) ||
      Object.keys(entry).sort().join() !== "id,strength" ||
      typeof entry.id !== "string" ||
      typeof entry.strength !== "number" ||
      !Number.isFinite(entry.strength) ||
      seen.has(entry.id)
    ) return false;
    seen.add(entry.id);
  }
  return true;
}

function reconcileLoraStack(input, value) {
  if (!wellFormedLoraStack(value)) return structuredClone(input.default);
  const currentIds = new Set(input.items.map((item) => item.id));
  const seen = new Set();
  const result = [];
  for (const entry of value) {
    seen.add(entry.id);
    if (currentIds.has(entry.id)) result.push({ id: entry.id, strength: entry.strength });
  }
  // Preserve the user's application order; add newly published items in catalog order.
  const defaults = new Map(input.default.map((entry) => [entry.id, entry.strength]));
  for (const { id } of input.items) {
    if (!seen.has(id)) result.push({ id, strength: defaults.get(id) });
  }
  return result;
}

export function reconcileInterfaceValues(
  contract,
  values = {},
  previousContract = null,
  explicitInputIds = [],
) {
  const result = defaultsForInterface(contract);
  const previousInputs = new Map(interfaceInputs(previousContract).map((input) => [input.id, input]));
  for (const input of interfaceInputs(contract)) {
    if (!Object.hasOwn(values, input.id)) continue;
    const previous = previousInputs.get(input.id);
    if (previousContract && (!previous || previous.type !== input.type)) continue;
    if (
      input.type === "choice" &&
      !choiceOptions(input).some((option) => option.value === values[input.id])
    )
      continue;
    if (input.type === "lora_stack") {
      result[input.id] = reconcileLoraStack(input, values[input.id]);
    } else {
      result[input.id] =
        input.type === "seed" ? seedFormValue(input, values[input.id]) : structuredClone(values[input.id]);
    }
  }
  return applyChoiceStrengthDefaults(contract, result, explicitInputIds);
}

function interfaceMigrationPairs(targetContract, sourceContract) {
  const targets = interfaceInputs(targetContract);
  const sources = interfaceInputs(sourceContract);
  const sourcesById = new Map(sources.map((input) => [input.id, input]));
  const roleKey = (input) =>
    input.semantic_role && input.type ? `${input.type}\u0000${input.semantic_role}` : null;
  const sourcesByRole = new Map();
  const targetsByRole = new Map();
  for (const input of sources) {
    const key = roleKey(input);
    if (key) sourcesByRole.set(key, [...(sourcesByRole.get(key) || []), input]);
  }
  for (const input of targets) {
    const key = roleKey(input);
    if (key) targetsByRole.set(key, [...(targetsByRole.get(key) || []), input]);
  }
  return targets.flatMap((target) => {
    const exact = sourcesById.get(target.id);
    if (exact?.type === target.type) return [{ source: exact, target }];
    const key = roleKey(target);
    const roleSources = key ? sourcesByRole.get(key) || [] : [];
    const roleTargets = key ? targetsByRole.get(key) || [] : [];
    return roleSources.length === 1 && roleTargets.length === 1
      ? [{ source: roleSources[0], target }]
      : [];
  });
}

// Workflows of one LoRA library share item IDs; the shared lr1_ identity (a hash of the
// weight file) still proves two differently named entries apply the same LoRA.
function loraItemMapper(sourceControl, targetControl) {
  const targetItems = Array.isArray(targetControl?.items) ? targetControl.items : [];
  const targetIds = new Set(targetItems.map((item) => item?.id).filter((id) => typeof id === "string"));
  const targetByIdentity = new Map();
  for (const item of targetItems) {
    if (typeof item?.lora_identity === "string" && !targetByIdentity.has(item.lora_identity)) {
      targetByIdentity.set(item.lora_identity, item.id);
    }
  }
  const sourceIdentities = new Map(
    (Array.isArray(sourceControl?.items) ? sourceControl.items : [])
      .filter((item) => typeof item?.id === "string")
      .map((item) => [item.id, item.lora_identity]),
  );
  return (id) => {
    if (typeof id !== "string") return null;
    if (targetIds.has(id)) return id;
    const identity = sourceIdentities.get(id);
    return typeof identity === "string" ? targetByIdentity.get(identity) ?? null : null;
  };
}

function migrateLoraStackValue(sourceControl, targetControl, value) {
  // A malformed stack restores the destination's complete default, as reconciliation does.
  if (!wellFormedLoraStack(value)) return structuredClone(targetControl.default);
  const mapId = loraItemMapper(sourceControl, targetControl);
  const mapped = [];
  for (const entry of value) {
    const id = mapId(entry.id);
    if (id && !mapped.some((item) => item.id === id)) mapped.push({ id, strength: entry.strength });
  }
  // Nothing in common: keep the destination's own picks rather than resetting them.
  if (!mapped.length) return null;
  return reconcileLoraStack(targetControl, mapped);
}

function carriedValueRejected(input, value, contract, values) {
  const probe = { ...structuredClone(values), [input.id]: value };
  return Boolean(clientValidate(contract, probe)[input.id]);
}

export function migrateInterfaceState(
  targetContract,
  sourceContract,
  sourceValues = {},
  sourceExplicitInputIds = [],
  baseValues = defaultsForInterface(targetContract),
  baseExplicitInputIds = [],
  { rejectInvalid = false } = {},
) {
  const result = structuredClone(baseValues || {});
  const explicit = new Set(baseExplicitInputIds || []);
  const baseExplicit = new Set(baseExplicitInputIds || []);
  const sourceExplicit = new Set(sourceExplicitInputIds || []);
  const carried = [];
  for (const { source, target } of interfaceMigrationPairs(targetContract, sourceContract)) {
    if (!Object.hasOwn(sourceValues || {}, source.id)) continue;
    const value = sourceValues[source.id];
    if (
      target.type === "choice" &&
      !choiceOptions(target).some((option) => option.value === value)
    )
      continue;
    if (target.type === "lora_stack") {
      const stack = migrateLoraStackValue(source, target, value);
      if (!stack) continue;
      result[target.id] = stack;
    } else {
      result[target.id] =
        target.type === "seed" ? seedFormValue(target, value) : structuredClone(value);
    }
    carried.push(target);
    if (sourceExplicit.has(source.id)) explicit.add(target.id);
    else explicit.delete(target.id);
  }
  const targetIds = new Set(interfaceInputs(targetContract).map((input) => input.id));
  let explicitInputIds = [...explicit].filter((id) => targetIds.has(id));
  let values = applyChoiceStrengthDefaults(targetContract, result, explicitInputIds);
  if (rejectInvalid && carried.length) {
    // A carried value the destination rejects falls back to the destination's own value.
    const base = applyChoiceStrengthDefaults(
      targetContract,
      structuredClone(baseValues || {}),
      [...baseExplicit].filter((id) => targetIds.has(id)),
    );
    const errors = clientValidate(targetContract, values);
    let reverted = false;
    for (const target of carried) {
      if (!errors[target.id]) continue;
      if (!Object.hasOwn(base, target.id)) continue;
      if (carriedValueRejected(target, base[target.id], targetContract, values)) continue;
      values[target.id] = structuredClone(base[target.id]);
      if (baseExplicit.has(target.id)) explicit.add(target.id);
      else explicit.delete(target.id);
      reverted = true;
    }
    if (reverted) {
      explicitInputIds = [...explicit].filter((id) => targetIds.has(id));
      values = applyChoiceStrengthDefaults(targetContract, values, explicitInputIds);
    }
  }
  return { values, explicitInputIds };
}

// Remembered LoRA strengths follow their stack: replaced exactly when the stack carries.
export function migrateLoraStrengthMemory(
  targetContract,
  sourceContract,
  sourceValues = {},
  sourceMemory = {},
  baseMemory = {},
) {
  const result = structuredClone(baseMemory || {});
  for (const { source, target } of interfaceMigrationPairs(targetContract, sourceContract)) {
    if (target.type !== "lora_stack") continue;
    const value = sourceValues?.[source.id];
    const mapId = loraItemMapper(source, target);
    if (!wellFormedLoraStack(value) || !value.some((entry) => mapId(entry.id))) continue;
    const remembered = sourceMemory?.[source.id];
    const mapped = {};
    for (const [itemId, strength] of Object.entries(remembered && typeof remembered === "object" ? remembered : {})) {
      const id = mapId(itemId);
      if (id && !Object.hasOwn(mapped, id)) mapped[id] = strength;
    }
    result[target.id] = mapped;
  }
  return result;
}

function modelChoiceMatcher(fromSource, toSource) {
  const from = sourceModelSelectors(fromSource)[0];
  const to = sourceModelSelectors(toSource)[0];
  if (!from || !to) return null;
  const toByIdentity = new Map();
  for (const choice of to.choices) {
    if (typeof choice.checkpoint_id === "string" && !toByIdentity.has(choice.checkpoint_id)) {
      toByIdentity.set(choice.checkpoint_id, choice.value);
    }
  }
  const toValues = new Set(to.choices.map((choice) => choice.value));
  const fromByValue = new Map(from.choices.map((choice) => [choice.value, choice]));
  return {
    from,
    to,
    map(value) {
      if (typeof value !== "string") return null;
      const identity = fromByValue.get(value)?.checkpoint_id;
      if (typeof identity === "string" && toByIdentity.has(identity)) return toByIdentity.get(identity);
      return toValues.has(value) ? value : null;
    },
  };
}

// Map a checkpoint selection between workflows: the shared cp1_ checkpoint identity
// first, then an identical public value. Null when nothing carries.
export function mapModelSelections(fromSource, fromSelections = {}, toSource) {
  const matcher = modelChoiceMatcher(fromSource, toSource);
  if (!matcher) return null;
  const raw = fromSelections?.[matcher.from.parameter_id];
  const requested = raw instanceof Set ? [...raw] : Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  const selected = [];
  for (const value of requested) {
    const mapped = matcher.map(value);
    if (mapped && !selected.includes(mapped)) selected.push(mapped);
  }
  return selected.length ? { [matcher.to.parameter_id]: selected } : null;
}

export function mapModelChoiceValue(fromSource, toSource, value) {
  return modelChoiceMatcher(fromSource, toSource)?.map(value) ?? null;
}

export function applyRecallSeedMode(currentParameters, contract, parameters) {
  for (const input of interfaceInputs(contract)) {
    if (!isSeedInput(input)) continue;
    const current = currentParameters?.[input.id];
    if (!current || typeof current !== "object") continue;
    const mode = current.mode;
    if (
      (mode === "fixed" || mode === "random") &&
      parameters[input.id] &&
      typeof parameters[input.id] === "object"
    ) {
      parameters[input.id].mode = mode;
    }
  }
  return parameters;
}

export function overwriteWithRecall(current, recall, currentContract = null) {
  const sourceKey = recall.source_key ?? recall.profile_id;
  const sourceAvailable = recall.source_available !== false;
  const historicalParameters = structuredClone(recall.parameters || recall.controls || {});
  const historicalExplicitInputIds = Object.entries(historicalParameters)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([id]) => id);
  // History predating stacks must not inherit the current form's nonzero strengths.
  // Seed defaults before migration so stacks matched by semantic role still carry over.
  const recallBaseValues = { ...(current.parameters || current.controls || {}) };
  for (const input of interfaceInputs(currentContract)) {
    if (input.type === "lora_stack") recallBaseValues[input.id] = structuredClone(input.default);
  }
  const migrated = !sourceAvailable && currentContract
    ? migrateInterfaceState(
        currentContract,
        { inputs: recall.input_definitions || [] },
        historicalParameters,
        historicalExplicitInputIds,
        recallBaseValues,
        current.explicitParameterIds || [],
      )
    : { values: historicalParameters, explicitInputIds: historicalExplicitInputIds };
  const parameters = migrated.values;
  for (const input of interfaceInputs(currentContract)) {
    if (input.type === "lora_stack") {
      parameters[input.id] = reconcileLoraStack(input, parameters[input.id]);
    }
  }
  const historicalRevision = structuredClone(recall.revision || recall.identity || null);
  const recalledExpectations = recall.prompt_assistant?.expectations;
  return {
    ...current,
    // Expectations restore only when the recall carries them; older recalls
    // keep the panel's current expectations.
    ...(recalledExpectations && typeof recalledExpectations === "object"
      ? { expectations: normalizeExpectationSettings(recalledExpectations) }
      : {}),
    activeSourceKey: sourceAvailable ? sourceKey : current.activeSourceKey,
    activeProfileId: sourceAvailable ? sourceKey : current.activeProfileId,
    parameters,
    controls: structuredClone(parameters),
    explicitParameterIds: new Set(migrated.explicitInputIds),
    selectedRevision: sourceAvailable ? historicalRevision : current.selectedRevision,
    recallIdentity: historicalRevision,
    compositionId: null,
    promptAssistant: {
      ...(current.promptAssistant || {}),
      mode: recall.prompt_assistant?.mode || "refine",
      creativeDirection: recall.prompt_assistant?.creative_direction || "",
      // Thinking mode is restored only when the recall carries it; legacy
      // recalls without the field keep the current value.
      ...(typeof recall.prompt_assistant?.thinking_enabled === "boolean"
        ? { think: recall.prompt_assistant.thinking_enabled }
        : {}),
      historicalModel: recall.prompt_assistant?.model || null,
      instructionOverrides: {
        ...(current.promptAssistant?.instructionOverrides || {}),
        [recall.prompt_assistant?.mode === "create" ? "create" : "refine"]:
          recall.prompt_assistant?.instructions ?? undefined,
      },
      error: null,
    },
    // Both prompt-rewriting switches come back off whatever the generation ran
    // with: either one would turn Generate into a fresh composition instead of a
    // re-send of the restored prompt. Everything else about Creative Direction
    // above is still restored, and the prompt generator keeps its per-source
    // configuration so re-enabling the switch resumes the old setup.
    autoGenerateCreativeDirection: false,
    promptGeneration: { ...(current.promptGeneration || {}), enabled: false },
    fieldErrors: {},
    formError: null,
  };
}

export function recalledComfyuiInstanceState(current, recall) {
  // New images are dispatched to the first free image worker, so a historical
  // worker is only worth mentioning when no worker can run the recalled source.
  const poolUnavailable = recall?.comfyui_pool_available === false;
  return {
    state: {},
    notice: poolUnavailable
      ? recall?.comfyui_instance_warning ||
        "No image worker is currently available. New images queue until one recovers."
      : null,
  };
}

export function normalizeInputValue(control, raw) {
  switch (control.type) {
    case "integer": {
      if (raw === "") return null;
      const parsed = Number(raw);
      return Number.isSafeInteger(parsed) ? parsed : raw;
    }
    case "number":
      return raw === "" ? null : Number(raw);
    case "boolean":
      return Boolean(raw);
    default:
      return raw;
  }
}

function decimalInteger(value) {
  const text = String(value ?? "").trim();
  if (!/^-?\d+$/.test(text)) return null;
  try {
    return { text, number: BigInt(text) };
  } catch {
    return null;
  }
}

function seedParts(input, value) {
  const state = seedFormValue(input, value);
  return { random: state.mode === "random", value: state.value.trim() };
}

export function parametersForRequest(contract, values) {
  const parameters = {};
  for (const input of interfaceInputs(contract)) {
    if (!Object.hasOwn(values || {}, input.id)) continue;
    const value = values[input.id];
    if (input.type === "seed") {
      const seed = seedParts(input, value);
      if (seed.random) {
        if (input.required) parameters[input.id] = "random";
        continue;
      }
      if (!seed.value) continue;
      const parsed = decimalInteger(seed.value);
      parameters[input.id] = parsed ? parsed.number.toString() : seed.value;
    } else if (input.type === "image" && value !== undefined && value !== null) {
      const assetId = typeof value === "string" ? value : value?.asset_id;
      if (assetId) parameters[input.id] = { asset_id: assetId };
    } else if (value !== undefined && value !== null) {
      parameters[input.id] = structuredClone(value);
    }
  }
  return parameters;
}

function numericStepMatches(value, minimum, step) {
  const numericStep = Number(step);
  if (!Number.isFinite(numericStep) || numericStep <= 0) return true;
  const base = Number.isFinite(Number(minimum)) ? Number(minimum) : 0;
  const quotient = (value - base) / numericStep;
  return Math.abs(quotient - Math.round(quotient)) <= 1e-9 * Math.max(1, Math.abs(quotient));
}

export function resolutionConstraints(control) {
  const constraints = control?.constraints || {};
  const multiple = Number(constraints.multiple || constraints.step || 1);
  return {
    minimumWidth: constraints.width?.minimum ?? constraints.minimum_width ?? constraints.minimum ?? null,
    maximumWidth: constraints.width?.maximum ?? constraints.maximum_width ?? constraints.maximum ?? null,
    minimumHeight: constraints.height?.minimum ?? constraints.minimum_height ?? constraints.minimum ?? null,
    maximumHeight: constraints.height?.maximum ?? constraints.maximum_height ?? constraints.maximum ?? null,
    widthStep: constraints.width?.step ?? multiple,
    heightStep: constraints.height?.step ?? multiple,
    multiple: Number.isFinite(multiple) && multiple > 0 ? multiple : 1,
    maximumPixels: constraints.maximum_pixels ?? null,
  };
}

export function resolutionGridConstraints(control) {
  const limits = resolutionConstraints(control);
  const maximumWidth = Number(limits.maximumWidth);
  const maximumHeight = Number(limits.maximumHeight);
  // Use the 2K long edge in either orientation, respecting smaller workflow limits.
  const maximumDimension = 2048;
  return {
    minimumWidth: 0,
    maximumWidth: Number.isFinite(maximumWidth) && maximumWidth > 0 ? Math.min(maximumWidth, maximumDimension) : maximumDimension,
    minimumHeight: 0,
    maximumHeight: Number.isFinite(maximumHeight) && maximumHeight > 0 ? Math.min(maximumHeight, maximumDimension) : maximumDimension,
    widthStep: 64,
    heightStep: 64,
  };
}

export function snapResolutionValue(value, minimum, maximum, step = 64) {
  const safeMinimum = Number.isFinite(Number(minimum)) ? Number(minimum) : 0;
  const safeMaximum = Number.isFinite(Number(maximum)) ? Number(maximum) : 2048;
  const safeStep = Number.isFinite(Number(step)) && Number(step) > 0 ? Number(step) : 64;
  const numeric = Number.isFinite(Number(value)) ? Number(value) : safeMinimum;
  const snapped = safeMinimum + Math.round((numeric - safeMinimum) / safeStep) * safeStep;
  return Math.max(safeMinimum, Math.min(safeMaximum, snapped));
}

export function resolutionSummary(width, height) {
  const safeWidth = Math.max(0, Math.round(Number(width) || 0));
  const safeHeight = Math.max(0, Math.round(Number(height) || 0));
  const megapixels = ((safeWidth * safeHeight) / 1_000_000).toFixed(2);
  const divisor = greatestCommonDivisor(safeWidth, safeHeight);
  const aspectRatio = safeWidth > 0 && safeHeight > 0 ? `${safeWidth / divisor}:${safeHeight / divisor}` : "—";
  return {
    width: safeWidth,
    height: safeHeight,
    megapixels,
    aspectRatio,
    text: `${safeWidth} × ${safeHeight} · ${megapixels} MP · ${aspectRatio}`,
  };
}

export const RECENT_RESOLUTIONS_LIMIT = 5;

export function recentResolutionKey(userId, sourceKey) {
  return `cif.recent-resolutions.${userId || "anonymous"}.${sourceKey}`;
}

export function isValidRecentResolution(entry) {
  const width = Number(entry?.width);
  const height = Number(entry?.height);
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0;
}

export function loadRecentResolutions(raw, limit = RECENT_RESOLUTIONS_LIMIT) {
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries = [];
  for (const item of parsed) {
    if (!isValidRecentResolution(item)) continue;
    const width = Number(item.width);
    const height = Number(item.height);
    if (entries.some((entry) => entry.width === width && entry.height === height)) continue;
    entries.push({ width, height });
    if (entries.length >= limit) break;
  }
  return entries;
}

export function recordRecentResolution(entries, value, limit = RECENT_RESOLUTIONS_LIMIT) {
  const width = Math.round(Number(value?.width));
  const height = Math.round(Number(value?.height));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return entries;
  return [{ width, height }, ...(entries || []).filter((entry) => entry.width !== width || entry.height !== height)].slice(
    0,
    limit,
  );
}

function resolutionInputsOf(contract) {
  const inputs = interfaceInputs(contract);
  const composite = inputs.filter((input) => input.type === "resolution");
  if (composite.length) return { composite: composite[0] };
  const widths = inputs.filter((input) => input.type === "integer" && input.semantic_role === "width");
  const heights = inputs.filter((input) => input.type === "integer" && input.semantic_role === "height");
  return widths.length === 1 && heights.length === 1 ? { width: widths[0], height: heights[0] } : null;
}

// The recent-resolutions row a source change carries: entries the destination's
// resolution control accepts, or null when the destination has no resolution control.
export function recentResolutionsForInterface(entries, contract) {
  const controls = resolutionInputsOf(contract);
  if (!controls) return null;
  const unconditional = (input) => ({ ...input, conditions: [], available: true, capability: undefined });
  const accepts = (entry) => {
    if (controls.composite) {
      const control = unconditional(controls.composite);
      return !clientValidate({ inputs: [control] }, { [control.id]: { width: entry.width, height: entry.height } })[control.id];
    }
    const width = unconditional(controls.width);
    const height = unconditional(controls.height);
    const errors = clientValidate({ inputs: [width, height] }, { [width.id]: entry.width, [height.id]: entry.height });
    return !errors[width.id] && !errors[height.id];
  };
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => isValidRecentResolution(entry))
    .map((entry) => ({ width: Number(entry.width), height: Number(entry.height) }))
    .filter(accepts)
    .slice(0, RECENT_RESOLUTIONS_LIMIT);
}

export function removeRecentResolution(entries, width, height) {
  return (entries || []).filter((entry) => entry.width !== width || entry.height !== height);
}

// Session persistence. Every stored key is scoped by user id so several
// accounts sharing one browser keep distinct settings. The normalizers
// accept whatever localStorage returns (including corrupt payloads) and
// degrade to safe defaults instead of throwing.
export function parameterStateStorageKey(userId) {
  return `cif.parameter-state.${userId || "anonymous"}`;
}

export function activeSourceStorageKey(userId) {
  return `cif.active-source.${userId || "anonymous"}`;
}

export function controlSectionStorageKey(userId) {
  return `cif.control-sections.${userId || "anonymous"}`;
}

export function creativeDirectionStorageKey(userId) {
  return `cif.creative-direction.${userId || "anonymous"}`;
}

function isStoredObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseStoredJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function normalizeStoredParameterState(raw) {
  const parsed = parseStoredJson(raw);
  if (!isStoredObject(parsed)) return {};
  const result = {};
  for (const [sourceKey, entry] of Object.entries(parsed)) {
    if (!sourceKey || !isStoredObject(entry) || !isStoredObject(entry.values)) continue;
    const explicitInputIds = Array.isArray(entry.explicitInputIds)
      ? entry.explicitInputIds.filter((id) => typeof id === "string" && id)
      : [];
    result[sourceKey] = {
      interface: isStoredObject(entry.interface) ? entry.interface : null,
      revision: isStoredObject(entry.revision) ? entry.revision : null,
      values: entry.values,
      explicitInputIds,
      lora_strength_memory: isStoredObject(entry.lora_strength_memory) ? entry.lora_strength_memory : {},
      selectedPreset: typeof entry.selectedPreset === "string" && entry.selectedPreset
        ? entry.selectedPreset
        : null,
    };
  }
  return result;
}

export function normalizeStoredActiveSource(raw) {
  const parsed = parseStoredJson(raw);
  if (typeof parsed === "string") {
    const key = parsed.trim();
    if (key) return key;
  }
  return null;
}

export function normalizeStoredControlSections(raw) {
  const parsed = parseStoredJson(raw);
  if (!isStoredObject(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed)
      .filter(([key, value]) => typeof key === "string" && key && typeof value === "boolean")
      .map(([key, value]) => [key, value]),
  );
}

export function normalizeStoredCreativeDirectionDraft(raw) {
  const parsed = parseStoredJson(raw);
  if (!isStoredObject(parsed)) {
    return { creativeDirection: "", mode: "refine", think: true, model: "" };
  }
  return {
    creativeDirection: typeof parsed.creativeDirection === "string" ? parsed.creativeDirection : "",
    mode: parsed.mode === "create" ? "create" : "refine",
    think: parsed.think !== false,
    // "" is the LLM Router deciding for itself, which is what a draft with no model means too.
    model: typeof parsed.model === "string" ? parsed.model : "",
  };
}

// Sections the control panel opens without any stored preference: the
// minimal set a generation needs. Everything else (creative direction,
// optional extras, LoRAs and other groups, advanced) stays collapsed until the
// user expands it, and that choice is persisted.
export const DEFAULT_OPEN_CONTROL_SECTION_KINDS = new Set(["prompt", "seed", "resolution"]);

// Common AI-image-generation resolutions. Square, Landscape, and Portrait are
// 180-degree symmetric: every landscape entry also appears as its portrait
// swap. Ultra-wide is intentionally landscape-only. Long edges stay within the
// 2048px grid limit and every dimension is a multiple of 8.
export const RESOLUTION_PRESET_GROUPS = [
  {
    label: "Square",
    options: [
      { width: 512, height: 512, tag: "1:1" },
      { width: 768, height: 768, tag: "1:1" },
      { width: 1024, height: 1024, tag: "1:1" },
      { width: 1344, height: 1344, tag: "1:1" },
      { width: 2048, height: 2048, tag: "1:1" },
    ],
  },
  {
    label: "Landscape",
    options: [
      { width: 768, height: 512, tag: "3:2" },
      { width: 1024, height: 576, tag: "16:9" },
      { width: 1152, height: 896, tag: "9:7" },
      { width: 1216, height: 832, tag: "3:2" },
      { width: 1344, height: 768, tag: "7:4" },
      { width: 1536, height: 1024, tag: "3:2" },
      { width: 1664, height: 928, tag: "16:9" },
      { width: 1920, height: 1080, tag: "16:9 · FHD" },
      { width: 2048, height: 1152, tag: "16:9" },
      { width: 2048, height: 1536, tag: "4:3" },
    ],
  },
  {
    label: "Portrait",
    options: [
      { width: 512, height: 768, tag: "2:3" },
      { width: 576, height: 1024, tag: "9:16" },
      { width: 832, height: 1216, tag: "2:3" },
      { width: 896, height: 1152, tag: "7:9" },
      { width: 768, height: 1344, tag: "4:7" },
      { width: 1024, height: 1536, tag: "2:3" },
      { width: 928, height: 1664, tag: "9:16" },
      { width: 1080, height: 1920, tag: "9:16 · FHD" },
      { width: 1152, height: 2048, tag: "9:16" },
      { width: 1536, height: 2048, tag: "3:4" },
    ],
  },
  {
    label: "Ultra-wide",
    options: [
      { width: 1792, height: 768, tag: "21:9" },
      { width: 1920, height: 800, tag: "12:5 · 32:9" },
      { width: 2048, height: 880, tag: "≈21:9" },
    ],
  },
];

export function resolutionPresets() {
  return RESOLUTION_PRESET_GROUPS.flatMap((group) =>
    group.options.map((option) => ({
      ...option,
      key: `${option.width}x${option.height}`,
      label: `${option.width} × ${option.height} · ${option.tag}`,
    })),
  );
}

export function resolutionPresetForValue(value) {
  const width = Number(value?.width);
  const height = Number(value?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return resolutionPresets().find((preset) => preset.width === width && preset.height === height) || null;
}

export function resolutionPresetChoiceMarkup(value) {
  const selected = resolutionPresetForValue(value);
  const choice = (label) => (selected?.label === label ? " selected" : "");
  const groups = RESOLUTION_PRESET_GROUPS.map((group) =>
    `<optgroup label="${group.label}">` +
    group.options
      .map((option) => {
        const label = `${option.width} × ${option.height} · ${option.tag}`;
        return `<option value="${option.width}x${option.height}"${choice(label)}>${label}</option>`;
      })
      .join("") +
    `</optgroup>`,
  ).join("");
  const custom = selected ? "" : `<option value="custom" selected>Custom${value?.width && value?.height ? ` (${value.width} × ${value.height})` : ""}</option>`;
  return `<select class="resolution-preset-select" data-resolution-preset${selected ? "" : " data-resolution-preset-custom"}>
    ${custom}
    ${groups}
  </select>`;
}

function greatestCommonDivisor(first, second) {
  let a = Math.abs(Math.round(Number(first))) || 1;
  let b = Math.abs(Math.round(Number(second))) || 1;
  while (b !== 0) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a;
}

export function clientValidate(contract, values) {
  const errors = {};
  const capabilities = contract?.capability_states || {};
  for (const control of interfaceInputs(contract)) {
    const presentation = controlPresentation(control, values, capabilities);
    if (!presentation.visible || !presentation.enabled || presentation.forbidden) continue;
    const value = values[control.id];
    if (control.type === "lora_stack") {
      const error = loraStackError(control, value === undefined ? control.default : value);
      if (error) errors[control.id] = error;
      continue;
    }
    if (control.type === "choice" && value === "") {
      errors[control.id] = `Choose one of: ${choiceOptions(control)
        .map((option) => option.value)
        .join(", ")}.`;
      continue;
    }
    if (
      control.type !== "seed" &&
      presentation.required &&
      (value === undefined || value === null || value === "")
    ) {
      errors[control.id] = "Required.";
      continue;
    }
    if (value === undefined || value === null || value === "") continue;
    if (
      control.type === "image" &&
      (typeof value !== "object" || typeof value.asset_id !== "string" || !value.asset_id)
    ) {
      errors[control.id] = "Choose or drop a valid image.";
      continue;
    }
    if (
      control.type === "choice" &&
      !choiceOptions(control).some((option) => option.value === value)
    ) {
      errors[control.id] = `Choose one of: ${choiceOptions(control)
        .map((option) => option.value)
        .join(", ")}.`;
      continue;
    }
    const minimum = inputConstraint(control, "minimum");
    const maximum = inputConstraint(control, "maximum");
    const step = inputConstraint(control, "step");
    if (control.type === "integer" && !Number.isSafeInteger(value)) {
      errors[control.id] = "Enter a safe whole number.";
      continue;
    }
    if (["integer", "number"].includes(control.type)) {
      if (!Number.isFinite(value)) {
        errors[control.id] = "Enter a valid number.";
        continue;
      }
      if (minimum !== undefined && value < Number(minimum)) errors[control.id] = `Minimum ${minimum}.`;
      else if (maximum !== undefined && value > Number(maximum)) errors[control.id] = `Maximum ${maximum}.`;
      else if (!numericStepMatches(value, minimum, step)) errors[control.id] = `Use increments of ${step}.`;
    }
    if (["string", "multiline_string"].includes(control.type)) {
      const constraints = control.constraints || {};
      if (constraints.minimum_length && value.length < constraints.minimum_length)
        errors[control.id] = `Use at least ${constraints.minimum_length} characters.`;
      if (constraints.maximum_length && value.length > constraints.maximum_length)
        errors[control.id] = `Use at most ${constraints.maximum_length} characters.`;
    }
    if (control.type === "seed") {
      const seed = seedParts(control, value);
      if (seed.random) continue;
      const parsed = decimalInteger(seed.value);
      if (!parsed) {
        errors[control.id] = "Enter a whole-number seed.";
        continue;
      }
      const minimumSeed = minimum === undefined ? null : decimalInteger(minimum);
      const maximumSeed = maximum === undefined ? null : decimalInteger(maximum);
      if (minimumSeed && parsed.number < minimumSeed.number) errors[control.id] = `Minimum ${minimum}.`;
      else if (maximumSeed && parsed.number > maximumSeed.number) errors[control.id] = `Maximum ${maximum}.`;
    }
    if (control.type === "resolution") {
      const width = Number(value?.width);
      const height = Number(value?.height);
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        errors[control.id] = "Width and height are required.";
        continue;
      }
      const limits = resolutionConstraints(control);
      if (limits.minimumWidth !== null && width < limits.minimumWidth)
        errors[control.id] = `Width must be at least ${limits.minimumWidth}.`;
      else if (limits.maximumWidth !== null && width > limits.maximumWidth)
        errors[control.id] = `Width must be at most ${limits.maximumWidth}.`;
      else if (limits.minimumHeight !== null && height < limits.minimumHeight)
        errors[control.id] = `Height must be at least ${limits.minimumHeight}.`;
      else if (limits.maximumHeight !== null && height > limits.maximumHeight)
        errors[control.id] = `Height must be at most ${limits.maximumHeight}.`;
      else if (width % limits.multiple || height % limits.multiple)
        errors[control.id] = `Width and height must be multiples of ${limits.multiple}.`;
      else if (limits.maximumPixels !== null && width * height > limits.maximumPixels)
        errors[control.id] = `Resolution exceeds ${limits.maximumPixels.toLocaleString()} pixels.`;
    }
  }
  return errors;
}
// Coalesce event bursts by key, keeping at most one follow-up for a running key.
// Clearing drops queued work without allowing old completions to restart it.
export function createCoalescedTaskQueue(run, concurrency = 3) {
  const pending = new Map();
  const running = new Set();
  let epoch = 0;
  const drain = () => {
    for (const [key, value] of pending) {
      if (running.size >= concurrency) break;
      if (running.has(key)) continue;
      pending.delete(key);
      running.add(key);
      const startedEpoch = epoch;
      Promise.resolve()
        .then(() => startedEpoch === epoch ? run(key, value) : undefined)
        .catch(() => {})
        .finally(() => {
          running.delete(key);
          drain();
        });
    }
  };
  return {
    enqueue(key, value) {
      pending.set(key, value);
      drain();
    },
    clear() {
      epoch += 1;
      pending.clear();
    },
  };
}
