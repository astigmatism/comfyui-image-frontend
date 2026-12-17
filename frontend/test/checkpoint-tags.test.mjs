import test from "node:test";
import assert from "node:assert/strict";
import {
  ALL_CHECKPOINTS,
  UNTAGGED,
  matchesSidebarTag,
  normalizeCheckpointTags,
  sidebarEntries,
  tagAccent,
  tagsForIdentity,
  tagIdsForIdentity,
  withIdentityTags,
} from "../src/checkpoint-tags.mjs";

const first = "cp1_" + "a".repeat(64);
const second = "cp1_" + "b".repeat(64);

const grouping = normalizeCheckpointTags({
  revision: 4,
  tags: [
    { id: "tag-2", name: "Portraits", identities: [first, second] },
    { id: "tag-1", name: "anime", identities: [first] },
    { id: "tag-3", name: "portraits", identities: [second] },
    { id: "tag-4", name: "", identities: [first] },
    { id: "tag-5", name: "broken", identities: ["not-an-identity", second] },
  ],
});

test("the vocabulary clamps to the shape the picker renders", () => {
  // Case-insensitive duplicates collapse to the first entry, empty names drop,
  // malformed identities drop, and the result stays alphabetically ordered.
  assert.deepEqual(grouping.tags.map((tag) => tag.name), ["anime", "broken", "Portraits"]);
  assert.equal(grouping.revision, 4);
  assert.deepEqual(grouping.tags[0], { id: "tag-1", name: "anime", identities: [first] });
  assert.deepEqual(grouping.tags[1], { id: "tag-5", name: "broken", identities: [second] });
  assert.deepEqual(grouping.tags[2], { id: "tag-2", name: "Portraits", identities: [first, second] });
  assert.deepEqual(normalizeCheckpointTags(null), { revision: 0, tags: [] });
});

test("tags and tag ids resolve from the shared checkpoint identity", () => {
  assert.deepEqual(tagsForIdentity(grouping, first), ["anime", "Portraits"]);
  assert.deepEqual(tagsForIdentity(grouping, second), ["broken", "Portraits"]);
  assert.deepEqual(tagsForIdentity(grouping, "cp1_missing"), []);
  assert.deepEqual(tagsForIdentity(grouping, null), []);
  assert.deepEqual(tagIdsForIdentity(grouping, first), ["tag-1", "tag-2"]);
  assert.deepEqual(tagIdsForIdentity(grouping, second), ["tag-5", "tag-2"]);
});

test("the sidebar counts every entry over the displayed choices", () => {
  const choices = [
    { value: "one", checkpoint_id: first },
    { value: "two", checkpoint_id: second },
    { value: "three", checkpoint_id: "" },
    { value: "four" },
  ];
  const entries = sidebarEntries(choices, grouping);
  assert.deepEqual(entries.map((entry) => [entry.key, entry.count]), [
    [ALL_CHECKPOINTS, 4],
    ["anime", 1],
    ["broken", 1],
    ["Portraits", 2],
    [UNTAGGED, 2],
  ]);
  assert.equal(entries[0].dot, false);
  assert.equal(entries[1].dot, true);
  assert.equal(entries.at(-1).dot, false);
});

test("the sidebar selection narrows the board and All restores it", () => {
  const tagged = { value: "one", checkpoint_id: first };
  const other = { value: "two", checkpoint_id: second };
  const untagged = { value: "three", checkpoint_id: "" };
  assert.equal(matchesSidebarTag(tagged, grouping, ALL_CHECKPOINTS), true);
  assert.equal(matchesSidebarTag(untagged, grouping, ALL_CHECKPOINTS), true);
  assert.equal(matchesSidebarTag(tagged, grouping, "anime"), true);
  assert.equal(matchesSidebarTag(other, grouping, "anime"), false);
  assert.equal(matchesSidebarTag(other, grouping, "Portraits"), true);
  assert.equal(matchesSidebarTag(untagged, grouping, UNTAGGED), true);
  assert.equal(matchesSidebarTag(tagged, grouping, UNTAGGED), false);
});

test("a local membership edit prunes exactly the tags it empties", () => {
  const emptied = withIdentityTags(grouping, first, ["tag-2"]);
  assert.deepEqual(emptied.tags.map((tag) => tag.name), ["broken", "Portraits"]);
  assert.deepEqual(emptied.tags.find((tag) => tag.name === "Portraits").identities, [second, first]);

  const reassigned = withIdentityTags(grouping, second, ["tag-1", "tag-2"]);
  assert.deepEqual(reassigned.tags.map((tag) => tag.name), ["anime", "Portraits"]);
  assert.deepEqual(reassigned.tags[0].identities, [first, second]);
  assert.deepEqual(reassigned.tags[1].identities, [first, second]);

  // An empty tag keeps its place: it was never a member of this checkpoint.
  const kept = withIdentityTags(
    { revision: 1, tags: [{ id: "empty", name: "empty", identities: [] }] },
    first,
    [],
  );
  assert.deepEqual(kept.tags.map((tag) => tag.name), ["empty"]);
});

test("tag accents are deterministic per name", () => {
  assert.equal(tagAccent("anime"), tagAccent("anime"));
  assert.match(tagAccent("anything"), /^#[0-9a-f]{6}$/u);
});
