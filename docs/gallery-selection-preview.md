# Gallery selection preview

Run from the repository with Docker available:

```sh
bash scripts/gallery-preview.sh
```

Open [the local preview](http://127.0.0.1:8765) and sign in with username `preview` and password
`GalleryPreview123!`. The script builds the production application image and starts the
`cif-gallery-preview` container on host loopback. Its synthetic data lives in the separate
`cif-gallery-preview-data` Docker volume and survives preview restarts. Two in-process fake
ComfyUI services provide workflow discovery and generation; household runtimes are not used.

The initial gallery contains consecutive prompt groups, a three-image batch, favorites, and nested collections.
Optional JPEGs from `backend/data/gallery-preview-input/` are used when the empty database is
seeded; without them, the fixture generates labeled sample images. The current preview uses
these Unsplash samples: [mountain](https://images.unsplash.com/photo-1464822759023-fed622ff2c3b),
[lake](https://images.unsplash.com/photo-1470770841072-f978cf4d019e),
[forest](https://images.unsplash.com/photo-1441974231531-c6227db76b6e), and
[sunrise](https://images.unsplash.com/photo-1470252649378-9c29740c9fa8).

## Try the interaction

Use **By Prompt / By Checkpoint / By Sequence** beside Favorites to change the gallery layout. By Prompt is the default, and
the choice — like the **Gallery scale** slider next to it — belongs to the browser it was made in: it
is still there after a reload or a walk into a folder and back, and a second browser keeps its own.
By Sequence keeps the existing
thumbnail proportions and scale in one continuous grid, with folder tiles above it. Its **All items**
header counts the entire current view. **Select all** includes unloaded generations and matching
folder tiles, including collections with more than 500 items. The Favorites button cycles three
states — all items, favorites only, unfavorited only. Either filtered state lists generation cards
alone (no folder tiles), so **Select all** there resolves to matching images only: that is how every
card without a heart is selected in one gesture and then deleted, moved, copied, or favorited, with
no risk of touching a favorite stored inside a folder. Individual deselection produces a mixed
checkbox. Switching layouts
preserves selection, while new arrivals stay unselected. By Sequence also resumes any history skipped
by collapsed prompt groups. Changing location or either filter clears selection.

**By Checkpoint** gathers the generations made by one model into one section, whatever prompt,
workflow, or settings they used. A section is the checkpoint itself, identified by the private
binding it resolved to when the generation was accepted, so the same model offered by four different
published workflows stays one section while two models offered by one workflow split in two.
Relabelling a published choice renames a section without splitting or merging it. A generation
accepted before the app recorded a checkpoint has none to name, and its section says **No checkpoint
recorded** instead of guessing one. Each header counts that checkpoint in the open view and, until
its history has scrolled past, adds how much of it is on screen. **Select checkpoint** takes the
whole checkpoint, including generations that were never loaded, and clicking it again gives them
back; a second checkpoint adds itself to the selection rather than replacing it, which is how every
image one model made gets copied out to the clipboard or moved in one gesture. Collapse closes a
section's thumbnails and keeps its selection. This sample's sixteen generations were all accepted
with one checkpoint, so it opens as a single section; a history with more than one model splits,
newest activity first.

The five **A / B / C / D / F** buttons beside Favorites start enabled. Their controls are currently
withdrawn from the toolbar, so this describes the filtering that stays in force behind them and what
returns if the control is put back. Click a rank to hide it;
colored buttons with a checkmark remain visible, and muted buttons can be turned back on.
Enabled ranks combine with OR; Favorites narrows that set further. For example, A and B with
Favorites active shows only favorites made with currently A- or B-ranked models. Unranked models
and older images with missing model information fall under C. Filters persist across folders and
layout changes, and reset on reload or sign-out. With all ranks off, **Show all ranks** restores them
without changing Favorites. The controls remain together and get their own row on narrow screens.
Rank changes update matching gallery images, counts, selection inventories, and viewer navigation.

Prompt groups have neutral headers with a generation count, collapse arrow, **Prompt changes**,
and **Select group**. Hover or focus Prompt changes to compare with the immediately older group;
click to keep the preview open. The first group has no earlier comparison. Groups follow the exact
positive prompt and the gallery's chronological order, so A → B → A remains three groups. Changing
resolution, seed, or model alone does not start another group. Grouping applies within Home or the
current collection. The layout choice also applies with Favorites enabled.

Collapse keeps the header and selection available. **Select group** resolves the complete group,
including unloaded cards, before using the toolbar below. Individual deselection produces a mixed
group checkbox. Loading more, collapsing, and ordinary gallery refreshes preserve selection;
new arrivals remain unselected. A large collapsed group can be skipped during gallery pagination;
expand it and use **Load more in group** to retrieve its remaining cards.

Drag a folder tile by its caption strip — the bar with its name and count — to rearrange the
folders in the open view; a marker shows the slot before you release. Focus a tile and hold Alt
with Left, Right, Home, or End for the same move without a pointer. The order is saved per folder
level for your account, so reload the preview and it stays. Dragging a folder onto another folder
does not file it inside; use **Move / Copy…** for that. Reordering is unavailable while cards are
selected or while a Favorites or rank filter hides folder tiles.

1. Hover an image or folder and click the checkbox in its lower-right toolkit. It appears
   with the existing tools after the hover delay (or keyboard focus). Touch screens keep the
   existing toolkit available. Selection reveals checkboxes on every card. A small count and a row of
   outlined icons replace the collection breadcrumb in the title bar, which wraps when needed; Favorites,
   gallery scale, activity and account controls stay available. On narrow screens, selection actions
   use the second title-bar row and the other controls share the first row with the panel toggle.
   The icons select loaded items, add Favorites, mark folders for review, download a ZIP, send checked
   cards to ComfyUI, re-run the selected prompts, hand the selection's checkpoints to the generation
   panel, open Move / Copy, open Delete, and clear the selection. Hover for their labels. The toolbar
   fades and slides in over 190ms on the first selection, respecting reduced-motion preferences.
2. Click more cards, Shift-click a range, or use **Select loaded** / Cmd/Ctrl+A. Newly arriving
   cards remain unselected. **Clear selection** (the × icon), Escape, or deselecting the last item exits
   selection mode and restores the hover-only tools. Changing the gallery location clears the selection.
3. Choose **Move / Copy…**, pick a destination, then use **Copy here** or **Move here** in the
   same dialog. Copy preserves the originals, including all images in a batch; folders include
   their nested contents. Copy is available after selected generations finish. Moving to the
   current location is disabled; copying there is allowed.
4. Choose **Delete…** to inspect the confirmation. It shows the affected generation count and
   warns when folder contents or active generations are included. Confirming permanently deletes
   this sample content. A failed operation keeps the selection available for retry.
5. Choose **Add to Favorites** (the heart icon) to bookmark all selected cards. Selected folders
   are bookmarked themselves; their unselected contents are not favorited. Existing favorites
   remain set, and the action is disabled when every selected card is already a favorite.
6. Choose **Download selection** (the down arrow) to save one ZIP containing every available image
   from selected cards and folders, including batches and nested folders. Overlapping selections
   appear once. The ZIP extracts as a flat set of image files with no folders inside it: contents of
   selected folders and of image batches are all included, but each image lands directly in the
   chosen location rather than inside its own directory. Both Favorites and Download keep the
   selection so you can use another action next,
   except in the unfavorited-only state, where favoriting empties that view of the selected cards and
   clears the selection with them.
   The archive is assembled under `CIF_TEMP_DIR` (by default `$CIF_DATA_DIR/tmp`, on the data
   volume) rather than the container's `/tmp`, which deployments mount as a small tmpfs under a
   read-only root filesystem. Images are stored uncompressed, so the archive needs roughly the sum
   of its image sizes: a selection above `CIF_DOWNLOAD_MAX_BYTES`, or one that would not fit in the
   staging filesystem, is refused up front with the size it needs instead of failing part-way
   through. A missing or pruned image file is skipped rather than failing the whole archive, and an
   archive abandoned by a disconnected client is reclaimed on the next startup.
7. Choose **Use these checkpoints** (the chip icon) to hand the selection's models to the generation
   panel. The source picker opens with exactly the checkpoints those images were made with checked —
   matched by the shared checkpoint identity, so a model a different workflow offered it still checks
   where the panel's workflow offers it — and every other checkpoint unchecked, including whatever the
   panel was set to run before. A line under **Checkpoints** says how many were checked, how many that
   replaced, which of the selection's models this workflow does not offer, and how many selected images
   recorded no checkpoint at all. **Cancel** leaves the panel and the selection exactly as they were;
   **Apply** makes the panel generate with those checkpoints and nothing else changes — your ranks,
   quantity, and the other workflows' selections stay put. The tool needs image cards: a folder tile
   carries a count, not a model, and with no generation source chosen or a workflow that offers no
   checkpoint choices the tooltip says which of those is true. When the panel's workflow offers none
   of the selection's models, the tool reports them by name instead of opening a picker with nothing
   to confirm.

Blue checks and outlines identify selected cards; existing gold favorite indicators remain
distinct. In the By Prompt view, **Select loaded** applies to loaded cards, while **Select group** includes
unloaded members. By Checkpoint keeps that shape — **Select loaded** for the cards on screen, and
**Select checkpoint** in each header for that checkpoint's full membership, unloaded members
included.
By Sequence's toolbar and Cmd/Ctrl+A use the full view. The API accepts up to 500
unscoped explicit IDs per request; oversized groups show a limit message without selecting a partial
group. By Sequence sends a fixed list of selected IDs with a collection scope, allowing larger selections
without including later arrivals; a checkpoint too big for the list does the same with its own
checkpoint scope. The server validates ownership and current scope before bulk actions.
Ordinary card controls for
details, download, favorite, recall, preview preference and rename remain available outside
selection mode; individual card Move/Delete controls have been replaced by selection.

Stop only this preview with `docker stop cif-gallery-preview`. Re-running the script rebuilds
and replaces the labeled preview container without removing its sample volume.

## Focused validation

With Python development dependencies and Playwright Chromium installed:

```sh
pytest backend/tests/integration/test_gallery_selection.py backend/tests/integration/test_collections.py
cd frontend
npm test
npm run lint
npm run format:check
CIF_E2E_PORT=8766 npx playwright test e2e/gallery-selection.spec.mjs e2e/gallery-hover.spec.mjs
```

The alternate browser-test port avoids the live preview on 8765. The new backend tests cover
ownership, overlapping selections, independent copied files and recall, rollback, nesting limits,
recursive deletion, explicit favorites, ZIP contents and temporary-file cleanup. Browser coverage
includes keyboard selection, incoming cards, failed operations, bulk favorites and downloads,
shared destination controls and toolbar/modal bounds at 320–1440px with generation activity visible.

Prompt grouping has additional coverage in `backend/tests/integration/test_prompt_groups.py` and
`frontend/e2e/gallery-groups.spec.mjs`, including page boundaries, reused prompts, complete membership,
owner isolation, group selection, compact diffs, collapse, and responsive sizing. The fingerprint
migration backfills existing generations without putting full prompts in gallery summaries.

The By Sequence layout and whole-view selection are covered by `backend/tests/integration/test_gallery_view.py`,
`frontend/test/gallery-view.test.mjs`, and `frontend/e2e/gallery-view.spec.mjs`. These include unloaded
membership, exclusions, bulk operations over 500 cards, scoped downloads, Favorites, ownership,
saved layout and scale, pagination after collapse, new arrivals, keyboard controls, and toolbar bounds.
By-checkpoint grouping has its own coverage in `backend/tests/integration/test_gallery_checkpoints.py`,
`frontend/test/gallery-checkpoints.test.mjs`, and the same Playwright spec: one section per model
however many workflows offered it, one workflow holding several models splitting into sections,
generations with no recorded checkpoint sharing one honest section, per-checkpoint counts under every
filter, checkpoint-scoped pages, inventories and bulk selections, and ownership.

For a native preview, configure `CIF_DATA_DIR`, `CIF_DATABASE_PATH`, `CIF_FRONTEND_DIST`,
`CIF_PREVIEW_ASSETS`, `CIF_PREVIEW_HOST=127.0.0.1`, and `CIF_PREVIEW_PORT`, then run
`PYTHONPATH=backend python -m tests.gallery_preview` after building the frontend.
