// Household-shared checkpoint tags: a presentation-only vocabulary over the
// opaque checkpoint identities the workflows publish, so a tag follows a model
// into every workflow that offers it. The server owns the vocabulary; everything
// here is reading it, narrowing a picker by it, and applying local optimistic
// edits while a write is in flight.
//
// The vocabulary is exactly the tags someone carries: untagging a checkpoint's
// last member deletes the tag, while a tag created empty keeps its place until
// it is filled or deleted. One revision guards concurrent writers.

import { api } from "./api.mjs";

export const ALL_CHECKPOINTS = "all";
export const UNTAGGED = "untagged";

const IDENTITY = /^cp1_[0-9a-f]{64}$/;

// A small deterministic palette keeps tags scannable the way tier colors do.
const TAG_PALETTE = ["#7bab87", "#d9a06c", "#8e8bc9", "#d98383", "#6fa8c9", "#c9a86f", "#79b7a2", "#b48ec9"];

export function tagAccent(tag) {
  let hash = 0;
  for (const character of String(tag ?? "")) hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  return TAG_PALETTE[hash % TAG_PALETTE.length];
}

// Clamp a server grouping to the shape the picker renders; a malformed entry is
// dropped rather than trusted, mirroring normalizeCheckpointRanks for tiers.
export function normalizeCheckpointTags(value) {
  const seen = new Set();
  const tags = [];
  for (const tag of Array.isArray(value?.tags) ? value.tags : []) {
    const id = typeof tag?.id === "string" ? tag.id : "";
    const name = String(tag?.name ?? "").trim();
    const normalized = name.toLocaleLowerCase();
    if (!id || !name || seen.has(normalized)) continue;
    seen.add(normalized);
    tags.push({
      id,
      name,
      identities: [
        ...new Set(
          (Array.isArray(tag.identities) ? tag.identities : []).filter(
            (identity) => typeof identity === "string" && IDENTITY.test(identity),
          ),
        ),
      ],
    });
  }
  tags.sort((first, second) => first.name.localeCompare(second.name));
  return { revision: Number.isFinite(value?.revision) ? value.revision : 0, tags };
}

export function tagsForIdentity(grouping, identity) {
  if (typeof identity !== "string" || !identity) return [];
  return (grouping?.tags ?? [])
    .filter((tag) => tag.identities.includes(identity))
    .map((tag) => tag.name);
}

export function tagIdsForIdentity(grouping, identity) {
  if (typeof identity !== "string" || !identity) return [];
  return (grouping?.tags ?? [])
    .filter((tag) => tag.identities.includes(identity))
    .map((tag) => tag.id);
}

// The sidebar navigator: every entry, its count over the displayed choices, and
// the accent its dot wears. Counts are per displayed choice, so a model offered
// twice in one workflow counts twice while its identity keeps curation unified.
export function sidebarEntries(choices, grouping) {
  const list = Array.isArray(choices) ? choices : [];
  const entries = [
    { key: ALL_CHECKPOINTS, label: "All checkpoints", count: list.length, dot: false, accent: "#5b9cf5" },
  ];
  for (const tag of grouping?.tags ?? []) {
    entries.push({
      key: tag.name,
      label: tag.name,
      count: list.filter((choice) => tagsForIdentity(grouping, choice.checkpoint_id).includes(tag.name)).length,
      dot: true,
      accent: tagAccent(tag.name),
    });
  }
  entries.push({
    key: UNTAGGED,
    label: "Untagged",
    count: list.filter((choice) => tagsForIdentity(grouping, choice.checkpoint_id).length === 0).length,
    dot: false,
    accent: "#718096",
  });
  return entries;
}

export function matchesSidebarTag(choice, grouping, selection) {
  if (!selection || selection === ALL_CHECKPOINTS) return true;
  const tags = tagsForIdentity(grouping, choice?.checkpoint_id);
  if (selection === UNTAGGED) return tags.length === 0;
  return tags.includes(selection);
}

// Local optimistic replacement of one checkpoint's membership set. A tag that
// loses its last member here disappears, exactly as the server prunes it; a tag
// that was already empty keeps its place.
export function withIdentityTags(grouping, identity, tagIds) {
  const wanted = new Set(tagIds);
  const tags = [];
  for (const tag of grouping?.tags ?? []) {
    const carried = tag.identities.includes(identity);
    const identities = tag.identities.filter((entry) => entry !== identity);
    if (wanted.has(tag.id)) identities.push(identity);
    if (carried && identities.length === 0) continue;
    tags.push({ ...tag, identities });
  }
  return { revision: grouping?.revision ?? 0, tags };
}

export function loadCheckpointTags(options = {}) {
  return api("/api/checkpoint-tags", options);
}

export function createCheckpointTag(name, revision, options = {}) {
  return api("/api/checkpoint-tags", {
    ...options,
    method: "POST",
    body: JSON.stringify({ name, revision }),
  });
}

export function renameCheckpointTag(tagId, name, revision, options = {}) {
  return api(`/api/checkpoint-tags/${encodeURIComponent(tagId)}`, {
    ...options,
    method: "PATCH",
    body: JSON.stringify({ name, revision }),
  });
}

export function deleteCheckpointTag(tagId, revision, options = {}) {
  return api(`/api/checkpoint-tags/${encodeURIComponent(tagId)}`, {
    ...options,
    method: "DELETE",
    body: JSON.stringify({ revision }),
  });
}

export function setIdentityTags(identity, tagIds, revision, options = {}) {
  return api(`/api/checkpoint-tags/memberships/${encodeURIComponent(identity)}`, {
    ...options,
    method: "PUT",
    body: JSON.stringify({ tag_ids: tagIds, revision }),
  });
}
