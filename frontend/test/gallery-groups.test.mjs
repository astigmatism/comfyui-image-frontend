import assert from "node:assert/strict";
import test from "node:test";
import { promptRuns, promptGroupsMarkup, promptChangesMarkup } from "../src/gallery-groups.mjs";
import { selectionPlan } from "../src/gallery-selection.mjs";

const items = ["A", "A", "B", "A", "A"].map((prompt, i) => ({ id: `g${i}`, accepted_at: `2026-09-15T00:00:0${i}Z`, prompt_fingerprint: prompt, status: "succeeded" }));
test("consecutive prompt runs preserve chronology and ignore generation settings", () => {
  items[1].expected_width = 2048;
  assert.deepEqual(promptRuns(items).map((group) => group.items.map((item) => item.id)), [["g4", "g3"], ["g2"], ["g1", "g0"]]);
  const metadata = new Map([["g0", { id: "older" }], ["g4", { id: "newer" }]]);
  assert.equal(promptRuns([items[0], items[4]], metadata).length, 2);
  const cached = new Map([["g3", { id: "stable-group", generation_count: 2 }]]);
  assert.equal(promptRuns(items.slice(3), cached)[0].id, "stable-group");
});
test("collapsed groups keep accessible controls, complete counts, and hidden cards", () => {
  const metadata = new Map(items.slice(3).map((item) => [item.id, { id: "g3", generation_count: 70, previous_generation_id: "g2" }]));
  const markup = promptGroupsMarkup(items.slice(3), (item) => `<article>${item.id}</article>`, { metadata, collapsed: new Set(["g3"]), changes: new Map() });
  assert.match(markup, /aria-label="Expand group of 70 generations"/);
  assert.match(markup, /id="prompt-cards-g3" hidden/);
  assert.match(markup, /data-prompt-group-select="g3"/);
  assert.match(markup, /2 of 70 loaded/);
});
test("a reel's ordered wall sections by prompt slot and titles each section with the slot's title", () => {
  // The reel's fixed order is slot-major, and the acceptance order is not: the first slot's two
  // checkpoints were accepted a minute apart, so the lookup's acceptance-order runs split them.
  const ordered = [
    { id: "r0a", prompt_fingerprint: "slot1", accepted_at: "2026-09-15T00:00:00Z" },
    { id: "r0b", prompt_fingerprint: "slot1", accepted_at: "2026-09-15T00:00:03Z" },
    { id: "r1a", prompt_fingerprint: "slot2", accepted_at: "2026-09-15T00:00:01Z" },
  ];
  const metadata = new Map([
    ["r0a", { id: "run1", generation_count: 1, previous_generation_id: null, slot_title: "Portrait" }],
    ["r0b", { id: "run2", generation_count: 1, previous_generation_id: null, slot_title: "Portrait" }],
    ["r1a", { id: "run3", generation_count: 1, previous_generation_id: null, slot_title: "Prompt 2" }],
  ]);
  // Ordered, the wall's own order forms the sections: two slots, not three acceptance runs.
  assert.deepEqual(promptRuns(ordered, metadata, { ordered: true }).map((group) => group.items.map((item) => item.id)), [
    ["r0a", "r0b"],
    ["r1a"],
  ]);
  // Newest-first would split the slot's checkpoints into the acceptance order's runs.
  assert.equal(promptRuns(ordered, metadata).length, 3);
  const markup = promptGroupsMarkup(ordered, (item) => `<article>${item.id}</article>`, { metadata, collapsed: new Set(), changes: new Map(), ordered: true });
  // The headings are the slots' own titles, named the way the index names its groups, and the
  // count is what the section holds rather than a run the acceptance order split.
  assert.match(markup, /class="demo-reel-index-group-name">Portrait<\/span>/);
  assert.match(markup, /class="demo-reel-index-group-name">Prompt 2<\/span>/);
  // A reel holds images, not generations: the word is the one a person would use for what the
  // section is counting.
  assert.match(markup, /data-group-count="2"[\s\S]*?>2 images</);
  // A reel's heading is the slot's name, not a prompt diff, and its section carries no group
  // selection: the reel's wall is selected whole or card by card.
  assert.doesNotMatch(markup, /data-group-changes/);
  assert.doesNotMatch(markup, /data-prompt-group-select/);
  // A slot the lookup has no title for reads as its own prompt number rather than nothing.
  const unnamed = promptGroupsMarkup(ordered, (item) => `<article>${item.id}</article>`, { metadata: new Map(), collapsed: new Set(), changes: new Map(), ordered: true });
  assert.match(unnamed, /class="demo-reel-index-group-name">Prompt 1<\/span>/);
  assert.match(unnamed, /class="demo-reel-index-group-name">Prompt 2<\/span>/);
});
test("diff text is escaped and long previews describe omitted edits", () => {
  const markup = promptChangesMarkup({ edit_count: 5, omitted_edits: 2, snippets: [[{ kind: "removed", text: "<script>bad</script>" }, { kind: "added", text: "sunset" }]] });
  assert.doesNotMatch(markup, /<script>/);
  assert.match(markup, /<ins>sunset<\/ins>/);
  assert.match(markup, /2 more edits/);
});
test("selection plans include unloaded members and prefer fresh visible details", () => {
  const plan = selectionPlan(new Set(["generation:g0", "generation:g1"]), { generations: [{ ...items[0], image_count: 2 }], selectionGenerations: [{ ...items[0], image_count: 0 }, items[1]] });
  assert.deepEqual(plan.generation_ids, ["g0", "g1"]);
  assert.equal(plan.downloadable, true);
  assert.equal(plan.count, 2);
});
