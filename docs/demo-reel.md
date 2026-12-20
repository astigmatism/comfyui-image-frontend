# LoRA Demo Reels

A Demo Reel is browsed where every other image is browsed: in the main gallery.
**Demo Reels** in the top bar lists the LoRAs that are being developed, each with the
picture its reel already supplies for it, and choosing one opens that reel as the
collection it is — the gallery's own cards, paging, selection, filters, photo
viewer, and details dialog, with nothing reel-specific rebuilt behind them. The list
opens the way the LoRA dialog presents the library: the reels under their group
headings, in the order the administrator placed the groups there, because the dialog is
where the groups were placed and an index that re-sorted them alphabetically would
contradict it. A browser that prefers the old wall keeps it: the index's own **By LoRA
group / A–Z** control switches between the two, and the choice is kept in that browser
alone. The order is never a guess — every entry of the index names its group and the
position that group holds in the dialog's order, read from the same grouping the dialog
reads. The reel's wall itself is read in the reel's own fixed order, and that is the only
order there is: prompt slot first — the order the settings hold the slots in — and within a
slot the reel's checkpoint order, which is the rating account's A-then-B ranking. The order
is a property of the reel and never of acceptance: a checkpoint graded later slides its
images into their rank position inside every slot, one taken off the developed list leaves
the rest exactly where they were, and re-ranking the grades moves the wall with them, so the
newest image never sits at the top merely because it was made last. The wall is read in that
fixed order and headed by the slots it is made of: one section per prompt slot, titled the way
the settings title the slot — and "Prompt N" for a slot left unnamed — with the run's count
beside it and the slot's checkpoints in the reel's checkpoint order beneath it, so consecutive
images sharing a prompt are one slot's checkpoints under one heading. Because those neighbors
differ only by the model that made them, a reel's card captions itself in a slim strip under its
picture: the rank chip and the checkpoint name on the card's own surface, readable without a
hover, sitting outside the media frame so the hover scrim and the action row never cover it. A
card with no checkpoint name draws no strip, and a personal folder keeps its hover reveal — the
strip is the reel's, not the gallery's. The gallery's own layout
controls step aside while a reel is on screen, because the reel, not the browser, decides the
order; a browser's stored layout choice is never rewritten and is waiting for the viewer when
they walk back to a folder. Paging reads that same fixed order, and the classic header still
counts the view and selects all of it.

The images belong to the reel rather than to whoever is looking, so a browsing account can
favorite, download, copy, recall, and re-run them, and cannot move them: moving what everybody
is looking at is not a personal act. Deleting is the appliance owner's exception. An
administrator's selection toolbar offers **Delete**, and the act retires the selected images on
the reel itself for every account, asking the idle worker for fresh replacements — one image or
a whole selection at a time (see Actions and invalidation).

What a reel still owes is the reel's business, and the reel says so by drawing it. A checkpoint
with no picture is an empty frame standing in the position its image will take, inside the prompt
slot's own section and captioned with the checkpoint that will make it, ranked the way a finished
card is. It is not a card a person can act on — there is no image to open, favourite, copy or
delete — so it carries no action row and no selection control, and it is announced as what it is.
A slot with no pictures at all still has its section, because a brand-new reel is otherwise an
empty page that explains nothing. The wall therefore reports its own completeness, and the count
above it is a number rather than a narration: no status word, and no row per missing picture.

Above the grid sits the reel's control bar: the LoRA's name, the group it is filed under in the
LoRA library, and the count of images made. The model family is not named, because every LoRA in
the appliance is published by one and naming it told a reader nothing. On the right, for an
administrator only, is one control with three mutually exclusive positions — **Off**,
**Automatic**, and **Now** — then the LoRA's own acts, then **Demo Reel settings**. Every other
account reads the same bar with the count and one sentence saying where the images come from.

The three positions exist because two independent appliance-wide switches could reach a state in
which the worker generated nothing at all: paused, and asked to generate now. The appliance had to
un-pause inside the same act to avoid the contradiction, and a reader could not tell which switch
governed which. One control with three positions cannot express it. **Off** and **Automatic**
govern the whole appliance, because the idle worker is one; **Now** asks for this collection only,
and the difference is said in each position's tooltip. Choosing the position already held posts
nothing at all.

The quiet period is no longer a sentence above the images. It is a number in the count's own
tooltip, and it appears only while the timer is what stands between the reel and its next image,
because "starts in 4:32" is an answer to a question nobody asked out loud. The bar re-reads the
reel every few seconds, as the dialog it replaces did, because another account's idle work never
arrives on this browser's stream; a poll redraws the wall only when the gaps it would draw have
changed, so frames do not flicker under a pointer that is reading them.

A reel is a hidden directory of the home folder rather than a shelf in it: its collection is
never listed among the account's own collections and is reached by name from the reel list.
Browsing over to the LoRA library and back leaves nothing behind — selections you had not saved
there are still waiting where you left them.

## The LoRA this reel belongs to

A reel is one LoRA's, and an administrator looking at its wall is looking at that LoRA's work, so
the acts that belong to the LoRA are on the reel's control bar rather than three clicks away in
the library: **Edit details**, **Move to group**, and **Delete LoRA**. They are the library's own
operations over the same endpoints, with the library's own confirmations, and their labels carry no
trailing ellipsis — these buttons fit their text, and two of the three open a dialog of the
application's own rather than another window.

**Edit details** opens one dialog carrying the display title and the trigger word together, the way
the library's own edit form does. They were once asked for in two browser prompts in a row, title
first, and the first of them named only the title — so a person who came to change the trigger word
was asked about the title first and could reasonably conclude the button did not do what its label
promised, while the field that actually changes what the images are never appeared beside the one it
belongs with. The dialog says, before anything is saved, that the trigger word is part of what an
image is and that saving a new one remakes this collection's pictures.

**Move to group** offers the groups as a choice. Asking for a group's name to be typed made the
dialog a spelling test: a name that did not match exactly was refused, with no list to check.

The library is read when the bar is first used rather than with the reel's status, because the
status is polled every few seconds and this data is not.

Editing the **trigger word** is not a cosmetic act. Every image's prompt is the slot's text with
`{subject}` replaced by the trigger word, and the prompt is part of what an image is, so saving a
new trigger word invalidates this collection's pictures and the wall is re-read rather than left
showing images that are about to be replaced. Editing the **display title** alone invalidates
nothing.

**Move to group** changes where the LoRA sits in the library, and the reel index opens in that
order, so the LoRA's tile moves with it. **Delete LoRA** retires the reel for every account, so
the viewer is handed back to the index of reels rather than left looking at a collection that is
about to stop existing.

## Setup

Administrators choose **Demo Reel settings** in the LoRA picker header, beside its
close button, or from the control bar above any reel they are browsing. Opened from a LoRA it
additionally offers that LoRA's own strength override inside the family card whose
strength it replaces, named for the LoRA it applies to.

1. Add shared prompt slots. A slot's optional title is its heading. Literal
   `{subject}` expands to each LoRA's published trigger phrase, falling back to its
   published title.
2. Reorder slots with the heading's drag handle, arrow keys, or up and down buttons.
   **Delete slot** asks before removing it: on Save, every Demo Reel image made for
   that slot is removed for everyone, and only personal copies survive.
3. Leave a slot's **Image size** empty to inherit the family size, or give it its
   own width and height.
4. Open **Model families** to enable a family and choose its workflow, LoRA
   strength, and workflow settings. Those settings are the workflow's own controls
   with their published descriptions and Basic/Advanced split; a value that
   differs from the workflow default is marked and can be restored on its own or
   reset for the whole family. Individual LoRAs can override strength.
5. Choose whose checkpoint grades qualify models. Initial setup uses the current
   administrator's account. Only that account's A/B grades affect eligibility.
6. Choose which checkpoints the reel develops. Left on **Automatic** it develops every checkpoint
   the rating account ranks A or B, including one graded after the choice was made. A list you keep
   yourself develops only the checkpoints ticked on it; one left out gets no images at all, and the
   images it had made are removed the same way a switched-off model family's are. The grades stay
   the gate: the list narrows the checkpoints they let through and cannot widen it, so naming a
   checkpoint nobody ranks A or B is refused.
7. Choose which checkpoint supplies a LoRA's picture in the library. Left on **Automatic**, the
   picture comes from the highest-ranked checkpoint that has an image in the first prompt slot;
   naming one checkpoint chooses that checkpoint's image for every LoRA instead. The choice is
   library-wide, because a LoRA's picture is shared, and it never changes what is generated. Only a
   developed checkpoint can be a picture, since nothing else has an image to be one.
8. Save. These changes are independent of selection Apply/Cancel. Canceling the
   picker does not undo saved Demo Reel settings.

The settings dialog carries the appliance's one switch beside the grading choices —
**Paused/Active** — and it is saved with the document. It is the same fact as the **Off** position
on a reel's control bar, and the bar acts on it immediately rather than waiting for a Save; see
Idle generation and cancellation.

"Generate now" is not in the document, because it is not a fact the appliance shares: it is a
request about one collection, and it travels that reel's own actions route. The dialog says where
it went. When the reel the dialog was opened for has pictures that stopped before finishing, the
dialog also offers **Try them again**, which posts the reel's `retry` act; the line appears only
when there is something stuck, because a button that is always there and usually does nothing is a
button people stop reading. The count comes from that reel's own entries rather than from the
document's progress, which counts every reel in the appliance and would mislead.

Recipes require a published seed control and cannot require uploaded images.
Every new attempt randomizes its seed, including workflows whose normal default
is fixed. Only the target selectable LoRA is enabled, and each image's checkpoint
comes from the rating account's A/B grades, narrowed to the checkpoints the settings develop; the
family card lists those three as things the Demo Reel decides rather than offering settings that it
overwrites.
Prompts run directly after
subject substitution, without Prompt Generation or Creative Direction. The
configured workflow is exclusive; eligible checkpoints exposed by another library
workflow but missing from that workflow appear as blocked.

## Idle generation and cancellation

The server waits five minutes after interaction and user work across all accounts.
Entry, foregrounding, navigation, pointer, keyboard, touch, and scrolling input
count. Passive polling, SSE, image loading, and programmatic scrolling do not.
Browsers immediately report the first interaction and coalesce continued input.

**Now** is the administrator's override for that wait, and it belongs to the collection it was
asked for. It is set from the **Now** position on that reel's control bar, and it does two things:
it makes the idle worker dispatch on its next step instead of waiting out the quiet period, and it
puts that collection's missing pictures ahead of every other reel's. The intent it carries is per
collection — make *this* reel's pictures now — which is why it is not an appliance-wide switch.
Choosing **Now** expresses one intent: the appliance is not paused underneath the request, and this
collection is what gets made.

While any reel has asked, ordinary interaction does not interrupt it: pointer, keyboard, touch,
and scrolling input still refresh the quiet-period timer, but they neither cancel the in-progress
image nor end the request, because the appliance was told to keep making images while the user is
around, and a person watching their image arrive should not have to hold the mouse perfectly
still. What ends it is real work — submitting a generation, saving settings, or any other
state-changing request — which retires the in-progress attempt exactly as activity always has and
clears the request on every reel that made it, or choosing **Automatic** on the reel's bar, which
does the same by hand. Either way the quiet period restarts, so a full five minutes are required
before the idle worker takes over on its own. The request is durable: a restart keeps it and the
worker picks the slots up again at once. It bypasses the quiet period and changes the order and
nothing else — one image still runs at a time, the backoff, the pool, and the appliance's other
automations are unchanged.

A request ends when the collection it was made for has nothing dispatchable left. The worker checks
that on its next pass and clears it, because a request that stayed set would keep skipping the
quiet period forever. A countdown stands aside while one is set, because there is no wait left to
count.

One background image runs globally. Order follows the prompt slots first: every LoRA in every
model family has its first slot filled before any later slot starts, because a LoRA's picture in
the library is one of its first slot's images. Within a slot the order follows model families,
LoRA gallery order, then the developed checkpoints in the rating account's saved A then B order.
Leaving a checkpoint out of the developed list drops its images from the matrix rather than
reordering what is left, so the order stays a property of the grades alone.

A collection that has asked to be generated now keeps that order inside itself and is placed ahead
of the others: the partition is stable, so nothing is reordered within either group and the rule
that a LoRA's library picture comes from its first slot still holds inside the reel being made.
What changes is only which collection the worker reaches for first.

Failed or blocked combinations do not hold up other work. Image failures receive three
attempts with one-minute and five-minute retry waits. Unavailable workers wait
without accepting an attempt. An entry that has exhausted its attempts stops being attempted on
its own, and **Try them again** in **Demo Reel settings** — offered only for the reel the dialog
was opened for, and only when that reel has such entries — posts the reel's `retry` act and puts
them back in the queue. Pausing is the appliance's own switch and is offered in **Demo Reel
settings** and as the **Off** position on a reel's control bar.

Activity durably revokes an in-progress attempt before requesting safe targeted
ComfyUI cancellation. Navigation does not wait for interruption. Late or partial
output is discarded and cleaned up. Replacement attempts receive fresh random
seeds. Already completed images survive returning to the application. Restart
discards unfinished attempts and restarts the five-minute quiet period — unless a
collection has asked to be generated now, in which case the request survives the restart
and the worker begins again at once.

## Actions and invalidation

Signed-in users can download, privately favorite, copy, recall, and re-run prompts.
Copies and re-runs belong to the acting user, and every one of those acts is the gallery's
own act on the reel's collection, so it behaves exactly as it does among the account's own
images: the copy has its own files and survives anything the reel does afterwards, and a copy
that fails halfway leaves neither rows nor files behind. Administrators can additionally
delete or regenerate shared results — one image from its own card, or a whole selection from
the toolbar's **Delete** — which retires each named entry, cancelling an attempt still in
flight like any other, and asks the idle loop for another picture in every emptied slot's place.

Delete, move, and regenerate leave missing combinations for the next idle period.
Prompt/resolution changes invalidate affected slots; recipe changes invalidate the
family; strength or expanded-subject changes invalidate that LoRA. Removed LoRAs,
removed checkpoints, and checkpoints downgraded below B lose their results.
Promotions into A/B add missing work. Slot titles/order, tier order, and A↔B moves
preserve results.

Compatible catalog additions and descriptive changes preserve images. So do LoRA defaults,
widget ranges and steps, node labels, and the output file names ComfyUI stamps with the
publication date: none of them can change a rendered pixel, and the last of them changes on
every publication. A workflow change that reaches the picture — a binding, a connection, or
an executable input — invalidates the family and requires recipe review and Save.
If the rating account disappears, generation blocks and existing images remain
available until an administrator chooses a replacement account.

## Opting a LoRA out

A LoRA that carries a style rather than a subject has nothing of its own to show, so an
administrator takes it out of the Demo Reel from its card menu: **Disable Demo Reel**, which
reads **Enable Demo Reel** while it is out. The choice belongs to that LoRA in one model
family, and it is offered to administrators only — anyone else simply finds no reel images
for it. Settings say how many LoRAs are out, because they are switched from a LoRA card and
not from the settings themselves.

Disabling is the same retirement that happens when a LoRA leaves the library. Its work leaves
the queue, so nothing new is generated for it and the family's progress counts only the LoRAs
still taking part, and everything its reel produced is deleted: its images and their files,
their entries, the favorites marked on them, and the LoRA's picture in the library. Personal
copies other accounts made of those images belong to those accounts and survive. The
confirmation names what will be removed before anything happens.

Enabling returns the LoRA to the queue wherever the family's idle loop next reaches it, and
its reel starts from nothing: images deleted while it was out do not come back, and its
library picture reappears once the first slot holds an image again.

## LoRA display picture

The library picture of a LoRA is one of these images: the earliest image any signed-in
account has favorited in the reel's **first prompt slot**; while nothing in that slot is
favorited, that slot's image of the checkpoint named in **Demo Reel settings**; and when that
checkpoint has no image in the slot — it is not installed in that family's workflow, or its image
is still waiting to be generated, or no checkpoint was named — the slot's own first image. Within a
slot, checkpoints follow the rating account's A then B checkpoint order. A later slot never supplies
it, and making another slot first moves the picture to that slot.

That choice is one setting for the whole library, decided where the reels are configured rather
than LoRA by LoRA, because a LoRA's picture belongs to its shared identity. It is presentation
only: which checkpoints are developed is the list above, and saving or clearing the picture choice
regenerates and invalidates nothing. The affected pictures are
re-derived on the next idle pass. A choice that stops being a graded checkpoint — the grading
account changed, or the checkpoint dropped below B — is kept and simply stops matching, which
leaves every LoRA on the highest-ranked image.

Nothing is uploaded or deleted by hand. A picture appears as soon as the first slot
holds an image, follows a favorite the moment it is favorited or removed, and goes away
when that image is deleted or invalidated, when the LoRA leaves the library, when an
administrator takes the LoRA out of the reel, or when the first slot is emptied. Favorites
stay private to each account; the picture they choose is shared, because a LoRA's picture
belongs to its shared identity. The background loop works slot by slot, so the whole library
gains its pictures one slot at a time instead of finishing one LoRA's reel before the next LoRA
has any.

The LoRA gallery draws a LoRA as a card while it has a picture and as a compact row
while it does not. Reconciling pictures is presentation work: it runs after reel
reconciliation on the idle loop, rewrites only LoRAs whose source image actually
changed, and never interrupts or fails reel work. See
[LoRA display images](api.md#shared-lora-images).

## Storage and access

Migration `c43d89e12a70` adds `users.is_system`, `demo_reel_config`, `demo_reels`,
`demo_reel_entries`, and `demo_reel_transfers` — the last of which `c8f1a4d70e25` drops again,
once copying out of a reel became an ordinary gallery copy with the gallery's own retry behaviour
instead of a reel endpoint needing receipts of its own. Configuration stores ordered slots,
family recipes and overrides as revision-checked JSON. Entries uniquely identify
each reel/slot/checkpoint combination, with durable failure/backoff state.
Migration `7d1a4c8e5b32` adds the two columns by which a LoRA's display image names
the reel image it was made from; that row is a cache rebuilt from these entries and
never something the reel itself depends on. Migration `3f9c2a7d5b14` adds
`demo_reels.disabled`. It is the only thing a disabled LoRA keeps: the reel row and its
hidden collection stay so that re-enabling has somewhere to return to, and both are
collected as usual once the LoRA leaves the library. Migration `9c5b27e0a416` adds
`demo_reel_config.thumbnail_checkpoint_id`, the one checkpoint allowed to supply LoRA pictures.
NULL means no preference, so an upgraded installation changes nothing until an administrator
chooses, and no entry, image, or signature takes part in that column.
Migration `b5d1e8a3c092` adds `demo_reel_config.qualifying_checkpoint_ids`: which of the graded
checkpoints the reel develops at all. NULL is again a meaning rather than a missing value — every
checkpoint the rating account ranks A or B, as every installation had been doing — so it is not
backfilled from the grades of the moment, which would turn automatic behaviour into a choice nobody
made and stop developing a checkpoint graded the following week. An empty list is the opposite
choice, made deliberately. Like the picture column it changes no signature and no file name, but it
does decide how many entries the matrix holds, so a downgrade forgets the list and the next idle
pass develops every graded checkpoint again.

Generations, hidden collections, and artifacts use a protected internal account.
It cannot sign in, be reset/deleted, or appear in account-management choices.
Once initialized, downgrade requires backup recovery instead of silently dropping
system-owned content. What may be read is decided once, in `services/shared_reads.py`: a
collection is shared exactly when `demo_reels` says it is a reel's, so an account reads a reel
through the ordinary personal routes and reads nobody else's private work at all, and a reel
that has been switched off shares nothing. What may be *written* stays personal: favorites,
downloads, and copies are the actor's own rows, while emptying a reel is the administrator's
`actions` route. Only successful, current final results are shared, and artifact access is
revalidated instead of cached immutably.

See [API routes](api.md), [database](database.md), and [testing](testing.md).
