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
a whole selection at a time (see Actions and invalidation). What a reel still owes, and what is wrong
with it, is the reel's business, so the strip above its grid says how complete it is and offers an
administrator **Generate now**, **Pause**, **Resume**, **Retry**, and **Demo Reel settings**, while
any other account reads the same progress with no buttons. While the automatic quiet period is
still running the strip counts it down — "starts in 4:32" — so the wait is never blind, and the
countdown is information rather than a control: every account sees it, and it appears only while
the timer is what stands between the reel and its next image. Pause and Generate now are the idle
worker's own switches, and the appliance has one of each rather than one per LoRA, so the switch
on a reel's strip governs them all, and the word the strip shows is the word the settings report.
The strip re-reads the reel every few seconds, as the dialog it replaces did, because another
account's idle work never arrives on this browser's stream.

A reel is a hidden directory of the home folder rather than a shelf in it: its collection is
never listed among the account's own collections and is reached by name from the reel list.
Browsing over to the LoRA library and back leaves nothing behind — selections you had not saved
there are still waiting where you left them.

## Setup

Administrators choose **Demo Reel settings** in the LoRA picker header, beside its
close button, or from the strip above any reel they are browsing. Opened from a LoRA it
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

The settings dialog also carries the two appliance-wide switches beside the grading choices —
**Paused/Active** and **Generate now** — and both are saved with the document. Both are offered
as immediate controls on any reel's status strip too, which acts on the appliance right away
rather than waiting for a Save; see Idle generation and cancellation.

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

**Generate now** is the administrator's override for that wait, and it is a durable
appliance-wide switch like pause: one switch for the whole worker, not one per LoRA. It is
set from **Generate now** on a reel's status strip or from **Demo Reel settings**, and it
makes the idle worker dispatch on its next step instead of waiting out the quiet period.
One click expresses one intent — it resumes a paused worker and starts generating at once.
While it is set, ordinary interaction does not interrupt it: pointer, keyboard, touch, and
scrolling input still refresh the quiet-period timer, but they neither cancel the in-progress
image nor end the override, because the appliance was told to keep making images while the
user is around, and a person watching their image arrive should not have to hold the mouse
perfectly still. What ends it is real work — submitting a generation, saving settings, or
any other state-changing request — which retires the in-progress attempt exactly as activity
always has and returns the reel to its automatic routine, or **Back to automatic**, which
does the same by hand. Either way the quiet period restarts, so a full five minutes are
required before the idle worker takes over on its own. The switch is durable: a restart
keeps it and the worker picks the slots up again at once. It bypasses the quiet period and
nothing else — one image still runs at a time, and the order, the backoff, the pool, and the
appliance's other automations are unchanged. When every entry is complete it simply waits for
the next emptied slot, and a countdown on the strip stands aside while it is set, because
there is no wait left to count.

One background image runs globally. Order follows the prompt slots first: every LoRA in every
model family has its first slot filled before any later slot starts, because a LoRA's picture in
the library is one of its first slot's images. Within a slot the order follows model families,
LoRA gallery order, then the developed checkpoints in the rating account's saved A then B order.
Leaving a checkpoint out of the developed list drops its images from the matrix rather than
reordering what is left, so the order stays a property of the grades alone. Failed
or blocked combinations do not hold up other work. Image failures receive three
attempts with one-minute and five-minute retry waits. Unavailable workers wait
without accepting an attempt. Exhausted entries are retried through the reel's
`retry` action, and pausing is offered in **Demo Reel settings**: neither is a
browsing concern, so the reel itself offers no button for either.

Activity durably revokes an in-progress attempt before requesting safe targeted
ComfyUI cancellation. Navigation does not wait for interruption. Late or partial
output is discarded and cleaned up. Replacement attempts receive fresh random
seeds. Already completed images survive returning to the application. Restart
discards unfinished attempts and restarts the five-minute quiet period — unless
**Generate now** is set, in which case the decision survives the restart and the
worker begins again at once.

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
