import { sortGenerationsNewestFirst } from "./lib.mjs";
import { promptRuns } from "./gallery-groups.mjs";
import { checkpointRuns } from "./gallery-checkpoints.mjs";

// The order the gallery paints its cards in, flattened to one list: what the full-screen viewer
// has to step through. Each layout answers with the sections it draws, so the arrows and the cards
// on screen agree by construction rather than by two orders that have to be kept in step.
//
// By Sequence is acceptance order newest first. By Checkpoint is section-major: one model's cards
// together, in the sections' own newest-activity order. By Prompt reads the same prompt runs the
// gallery's sections are built from, which today happens to be acceptance order too — a run only
// ever merges with the run immediately before it — but reading them here keeps the viewer honest
// if that grouping ever changes. A caller with no prompt-group lookup yet passes no metadata, and
// the runs fall back to each generation's prompt fingerprint, exactly as the gallery does.
export function galleryBrowsingOrder(layout, generations, { metadata } = {}) {
  if (layout === "checkpoints") return checkpointRuns(generations).flatMap((section) => section.items);
  if (layout === "grouped") return promptRuns(generations, metadata).flatMap((group) => group.items);
  return sortGenerationsNewestFirst(generations);
}