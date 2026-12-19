// A Demo Reel control panel is a design question before it is an implementation one, so this
// scene draws four candidate layouts over the same reel and the same gallery beneath them.
//
// Every candidate answers the same brief: the progress narration is gone — no status word, no
// "0 of 3 images", no row per missing picture — because the gallery itself now says what is
// missing. A slot's checkpoint with no image yet is drawn as an empty placeholder standing in
// the position that image will occupy, which is the whole of the information a person needs and
// none of the transcription of it. What is left in the control region is controls, and at most a
// count.
//
// The owner chose candidate G — one control with three positions — and its rules moved to
// src/styles.css, so the scene now draws the shipped design from the production stylesheet. The
// candidates that were not chosen stay here as the record of the review, exactly as
// checkpoint-tags.css kept its two.
//
// Serve frontend/ and open mockups/reel-control-panel.html to click through the candidates, or
// address this scene directly with its query string to screenshot any state:
//   ?candidate=segmented|dependent|single|toolbar|bar|bar-lora|shipped&placeholder=dashed|dim|none&size=mobile

const params = new URLSearchParams(location.search);
const CANDIDATES = ["toolbar", "bar", "bar-lora", "bar-inline", "bar-inline-icons", "segmented", "dependent", "single", "shipped"];
const PLACEHOLDERS = ["dashed", "dim", "none"];
const candidate = CANDIDATES.includes(params.get("candidate")) ? params.get("candidate") : "bar";
const placeholder = PLACEHOLDERS.includes(params.get("placeholder")) ? params.get("placeholder") : "dashed";
const mobile = params.get("size") === "mobile";

// The glyphs the shipped application draws for these three acts, copied from src/icons.mjs so a
// mock-up button is the same picture as the button it stands for.
const glyph = (paths) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths}</svg>`;

const ICON = {
  rename: glyph('<path d="M4 20h4L20 8l-4-4L4 16v4Z" /><path d="M14 6l4 4" />'),
  folder: glyph('<path d="M3 6.5h6l2 2H21v9.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /><path d="M3 9h18" />'),
  delete: glyph('<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v6M14 11v6" />'),
};

const escape = (value) =>
  String(value ?? "").replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// The reel this scene stands in for: one LoRA, two prompt slots, and a wall that is half made.
// The second slot's unfinished checkpoint is the one the placeholders are for.
const REEL = { label: "Alpha", subject: "alpha", group: "Characters", library: "Krea 2" };

const SLOTS = [
  {
    title: "Portrait",
    entries: [
      { checkpoint: "Flux Dev", tier: "A", image: 205 },
      { checkpoint: "Realvis", tier: "A", image: 265 },
      { checkpoint: "Juggernaut", tier: "B", image: null },
      { checkpoint: "Dream Shaper", tier: "B", image: null },
    ],
  },
  {
    title: "Studio lighting",
    entries: [
      { checkpoint: "Flux Dev", tier: "A", image: 320 },
      { checkpoint: "Realvis", tier: "A", image: 20 },
      { checkpoint: "Juggernaut", tier: "B", image: null },
    ],
  },
];

const MISSING = SLOTS.reduce((total, slot) => total + slot.entries.filter((entry) => !entry.image).length, 0);
const MADE = SLOTS.reduce((total, slot) => total + slot.entries.filter((entry) => entry.image).length, 0);

// A stand-in picture: a soft two-tone field with a faint horizon, so the wall reads as a wall of
// photographs rather than as a set of empty boxes next to labelled ones.
const picture = (hue) =>
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 42% 34%)"/><stop offset="1" stop-color="hsl(${hue + 24} 38% 13%)"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="200" cy="150" r="58" fill="hsl(${hue} 30% 52%)" opacity=".5"/><path d="M0 300 Q120 250 220 292 T400 268 V400 H0 Z" fill="hsl(${hue + 12} 34% 9%)" opacity=".85"/></svg>`,
  );

// The application's own iPhone-style toggle, drawn with the same markup the left-hand generation
// panel uses for Auto-generate, so a switch here is the same picture as a switch there. The label
// wraps only the track, exactly as production does, and the name sits beside it: `.switch > span`
// is the production rule that draws the track, so a name inserted inside the label would be drawn
// as a second track.
//
// The name is printed rather than left to aria-label alone. Two bare switches side by side reading
// "Off" and "On" tell a person nothing about what either of them governs, and "what does this one
// do" is the question this whole refactor exists to answer.
const toggle = (id, label, on) =>
  `<span class="rcp-switch-field"><span class="rcp-switch-name">${escape(label)}</span><label class="switch rcp-switch"><input type="checkbox" role="switch" id="${id}" aria-label="${escape(label)}"${on ? " checked" : ""} /><span aria-hidden="true"></span><em>${on ? "On" : "Off"}</em></label></span>`;

const settingsButton = `<button type="button" class="button low rcp-settings" title="Open the settings that every Demo Reel shares">Demo Reel settings</button>`;

// ---------------------------------------------------------------------------
// The gallery. A checkpoint with no image is drawn as a placeholder in the position its image
// will take, so the wall reports its own completeness and the control region does not have to.
// ---------------------------------------------------------------------------

const cardMarkup = (entry) => `
  <figure class="gallery-card rcp-card">
    <div class="card-media-frame"><div class="card-media"><img src="${picture(entry.image)}" alt="" /></div></div>
    <figcaption class="card-caption-strip"><span class="rcp-tier" data-tier="${escape(entry.tier)}">${escape(entry.tier)}</span><span class="checkpoint-name">${escape(entry.checkpoint)}</span></figcaption>
  </figure>`;

const placeholderMarkup = (entry) => {
  if (placeholder === "none") return "";
  return `
  <figure class="gallery-card rcp-card rcp-placeholder is-${placeholder}">
    <div class="card-media-frame"><div class="rcp-placeholder-body">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M8 5v14M16 5v14M3 10h5M3 14h5M16 10h5M16 14h5" /></svg>
      <span class="rcp-placeholder-word">No image yet</span>
    </div></div>
    <figcaption class="card-caption-strip"><span class="rcp-tier" data-tier="${escape(entry.tier)}">${escape(entry.tier)}</span><span class="checkpoint-name">${escape(entry.checkpoint)}</span></figcaption>
  </figure>`;
};

const galleryMarkup = () =>
  SLOTS.map(
    (slot) => `<section class="rcp-slot">
      <header class="prompt-group-header"><span>${escape(slot.title)}</span><span class="prompt-group-rule" aria-hidden="true"></span><span class="prompt-group-count">${slot.entries.length} images</span></header>
      <div class="collection-grid">${slot.entries.map((entry) => (entry.image ? cardMarkup(entry) : placeholderMarkup(entry))).join("")}</div>
    </section>`,
  ).join("");

// ---------------------------------------------------------------------------
// The four candidates. Each one is the whole control region and nothing else.
// ---------------------------------------------------------------------------

// A. The controls join the top bar beside the gallery's own filters, so the reel gains no band
//    above its images at all. The cheapest possible footprint, and the controls are one glance
//    away from the breadcrumbs that name the reel.
const toolbarCandidate = () => `
  <div class="rcp-toolbar-controls" role="group" aria-label="Demo Reel controls">
    ${toggle("rcp-generate-now", "Generate now", false)}
    ${toggle("rcp-automatic", "Automatic generation", true)}
    ${settingsButton}
  </div>`;

// B. One thin row above the grid: the reel's name and where it sits on the left, the controls and
//    a bare count on the right. A single line of height, and the count is the only statistic.
const barCandidate = () => `
  <div class="rcp-bar">
    <div class="rcp-bar-identity"><strong>${escape(REEL.label)}</strong><span>${escape(REEL.group)} · ${escape(REEL.library)}</span></div>
    <div class="rcp-bar-actions">
      <span class="rcp-count" title="${MADE} of ${MADE + MISSING} images made">${MADE} of ${MADE + MISSING}</span>
      ${toggle("rcp-generate-now", "Generate now", false)}
      ${toggle("rcp-automatic", "Automatic generation", true)}
      ${settingsButton}
    </div>
  </div>`;

// C. The bar, plus a second row for the LoRA this reel belongs to: its name, its group, and the
//    three acts an administrator needs — edit its details, move it to a group, delete it. This is
//    the candidate that puts the LoRA controls in the panel rather than behind the library.
const barLoraCandidate = () => `
  ${barCandidate()}
  <div class="rcp-lora-row">
    <div class="rcp-lora-identity"><span class="rcp-lora-label">This LoRA</span><strong>${escape(REEL.label)}</strong><span class="rcp-lora-trigger" title="${escape(REEL.subject)}">trigger “${escape(REEL.subject)}”</span></div>
    <div class="rcp-lora-actions">
      <button type="button" class="button low" title="Change the display title and trigger word">Edit details</button>
      <button type="button" class="button low" title="Choose the group this LoRA sits in">Move to group</button>
      <button type="button" class="button low destructive" title="Remove this LoRA from the library">Delete LoRA</button>
    </div>
  </div>`;

// E. Candidate B with everything on one line. The library label is gone — every LoRA in this
//    application is published by Krea 2, so naming it told a reader nothing — and the group takes
//    its place, because the group is the one fact about a LoRA that changes how the reel index is
//    organised. The count moves beside the name: it belongs to the reel being named, not to the
//    controls that act on it. The LoRA's three acts join the generation switches on the same line,
//    separated by a hairline so the two groups of controls do not read as one.
const barInlineCandidate = () => `
  <div class="rcp-bar">
    <div class="rcp-bar-identity">
      <strong>${escape(REEL.label)}</strong>
      <span class="rcp-bar-group" title="The LoRA group this reel is filed under in the LoRA library">${escape(REEL.group)}</span>
      <span class="rcp-count" title="${MADE} of ${MADE + MISSING} images made">${MADE} of ${MADE + MISSING}</span>
    </div>
    <div class="rcp-bar-actions">
      ${toggle("rcp-generate-now", "Generate now", false)}
      ${toggle("rcp-automatic", "Automatic generation", true)}
      <span class="rcp-bar-rule" aria-hidden="true"></span>
      <button type="button" class="button low" title="Change the display title and trigger word">Edit details</button>
      <button type="button" class="button low" title="Choose the group this LoRA sits in">Move to group</button>
      <button type="button" class="button low destructive" title="Remove this LoRA from the library">Delete LoRA</button>
      <span class="rcp-bar-rule" aria-hidden="true"></span>
      ${settingsButton}
    </div>
  </div>`;

// F. The same line, with the LoRA's three acts reduced to icon buttons. Words survive a wide
//    screen and die on a narrow one; glyphs do neither, and each carries a tooltip and an
//    accessible name. Offered beside E so the crowding can be judged rather than assumed.
const barInlineIconsCandidate = () => `
  <div class="rcp-bar">
    <div class="rcp-bar-identity">
      <strong>${escape(REEL.label)}</strong>
      <span class="rcp-bar-group" title="The LoRA group this reel is filed under in the LoRA library">${escape(REEL.group)}</span>
      <span class="rcp-count" title="${MADE} of ${MADE + MISSING} images made">${MADE} of ${MADE + MISSING}</span>
    </div>
    <div class="rcp-bar-actions">
      ${toggle("rcp-generate-now", "Generate now", false)}
      ${toggle("rcp-automatic", "Automatic generation", true)}
      <span class="rcp-bar-rule" aria-hidden="true"></span>
      <button type="button" class="icon-button rcp-lora-icon" title="Edit details" aria-label="Edit details">${ICON.rename}</button>
      <button type="button" class="icon-button rcp-lora-icon" title="Move to group" aria-label="Move to group">${ICON.folder}</button>
      <button type="button" class="icon-button rcp-lora-icon is-destructive" title="Delete LoRA" aria-label="Delete LoRA">${ICON.delete}</button>
      <span class="rcp-bar-rule" aria-hidden="true"></span>
      ${settingsButton}
    </div>
  </div>`;

// G. One control instead of two. "Off", "Automatic", and "Now" are three positions on the one
//    question the two switches were between them asking — when should the appliance make these
//    images — so asking it once removes the state the two switches could otherwise contradict.
//    The scope differs and is said: Off and Automatic govern the whole appliance because the idle
//    worker is one, while Now asks for this collection only.
const segmentedCandidate = () => `
  <div class="rcp-bar">
    <div class="rcp-bar-identity">
      <strong>${escape(REEL.label)}</strong>
      <span class="rcp-bar-group" title="The LoRA group this reel is filed under in the LoRA library">${escape(REEL.group)}</span>
      <span class="rcp-count" title="${MADE} of ${MADE + MISSING} images made">${MADE} of ${MADE + MISSING}</span>
    </div>
    <div class="rcp-bar-actions">
      <div class="rcp-segmented" role="radiogroup" aria-label="Demo Reel generation">
        <button type="button" role="radio" aria-checked="false" data-rcp-segment="off" title="Make no Demo Reel images at all, for every reel">Off</button>
        <button type="button" role="radio" aria-checked="true" data-rcp-segment="automatic" title="Wait for five quiet minutes across all accounts, then make them">Automatic</button>
        <button type="button" role="radio" aria-checked="false" data-rcp-segment="now" title="Make this collection's missing images now, without the wait">Now</button>
      </div>
      <span class="rcp-bar-rule" aria-hidden="true"></span>
      <button type="button" class="button low" title="Change the display title and trigger word">Edit details</button>
      <button type="button" class="button low" title="Choose the group this LoRA sits in">Move to group</button>
      <button type="button" class="button low destructive" title="Remove this LoRA from the library">Delete LoRA</button>
      <span class="rcp-bar-rule" aria-hidden="true"></span>
      ${settingsButton}
    </div>
  </div>`;

// H. The two switches kept, but their relationship made visible. "Generate now" is indented under
//    "Automatic generation" and dimmed while it is off, because turning it on is what turns the
//    worker back on — the dependency the two equal-weight switches were hiding.
const dependentCandidate = () => `
  <div class="rcp-bar">
    <div class="rcp-bar-identity">
      <strong>${escape(REEL.label)}</strong>
      <span class="rcp-bar-group" title="The LoRA group this reel is filed under in the LoRA library">${escape(REEL.group)}</span>
      <span class="rcp-count" title="${MADE} of ${MADE + MISSING} images made">${MADE} of ${MADE + MISSING}</span>
    </div>
    <div class="rcp-bar-actions">
      <span class="rcp-switch-field"><span class="rcp-switch-name">Automatic generation</span><label class="switch rcp-switch"><input type="checkbox" role="switch" aria-label="Automatic generation" checked /><span aria-hidden="true"></span><em>On</em></label></span>
      <span class="rcp-dependant">
        ${toggle("rcp-generate-now", "Generate now", true)}
        <span class="rcp-dependant-note">this reel only</span>
      </span>
      <span class="rcp-bar-rule" aria-hidden="true"></span>
      <button type="button" class="button low" title="Change the display title and trigger word">Edit details</button>
      <button type="button" class="button low" title="Choose the group this LoRA sits in">Move to group</button>
      <button type="button" class="button low destructive" title="Remove this LoRA from the library">Delete LoRA</button>
      <span class="rcp-bar-rule" aria-hidden="true"></span>
      ${settingsButton}
    </div>
  </div>`;

// I. One switch. "Generate now" is the only control on the panel, and pausing the appliance
//    altogether moves into Demo Reel settings, where it already lives. Nothing to contradict,
//    because there is only one thing to set.
const singleCandidate = () => `
  <div class="rcp-bar">
    <div class="rcp-bar-identity">
      <strong>${escape(REEL.label)}</strong>
      <span class="rcp-bar-group" title="The LoRA group this reel is filed under in the LoRA library">${escape(REEL.group)}</span>
      <span class="rcp-count" title="${MADE} of ${MADE + MISSING} images made">${MADE} of ${MADE + MISSING}</span>
    </div>
    <div class="rcp-bar-actions">
      ${toggle("rcp-generate-now", "Generate now", false)}
      <span class="rcp-bar-rule" aria-hidden="true"></span>
      <button type="button" class="button low" title="Change the display title and trigger word">Edit details</button>
      <button type="button" class="button low" title="Choose the group this LoRA sits in">Move to group</button>
      <button type="button" class="button low destructive" title="Remove this LoRA from the library">Delete LoRA</button>
      <span class="rcp-bar-rule" aria-hidden="true"></span>
      ${settingsButton}
    </div>
  </div>`;

// D. What ships today, kept as the comparison: the status word, the count, a row for every
//    missing picture, and four buttons that rename themselves depending on state.
const shippedCandidate = () => `
  <div class="demo-reel-status rcp-shipped">
    <p class="demo-reel-status-summary">waiting · ${MADE} of ${MADE + MISSING} images <span class="demo-reel-status-countdown">starts in 4:32</span></p>
    <ul class="demo-reel-status-entries">
      ${SLOTS.flatMap((slot, slotIndex) =>
        slot.entries
          .filter((entry) => !entry.image)
          .map((entry) => `<li>${escape(slot.title)} · ${escape(entry.checkpoint)} — missing</li>`),
      ).join("")}
    </ul>
    <span class="demo-reel-status-actions">
      <button type="button" class="button low demo-reel-status-action">Generate now</button>
      <button type="button" class="button low demo-reel-status-action">Pause</button>
      <button type="button" class="button low demo-reel-status-action">Retry</button>
      <button type="button" class="button low demo-reel-status-action">Demo Reel settings</button>
    </span>
  </div>`;

const CANDIDATE_MARKUP = {
  // Candidate A lives in the top bar alone; drawing it in the viewport as well would show the
  // same controls twice and misrepresent how little room it takes.
  toolbar: () => galleryMarkup(),
  bar: () => `${barCandidate()}${galleryMarkup()}`,
  "bar-lora": () => `${barLoraCandidate()}${galleryMarkup()}`,
  "bar-inline": () => `${barInlineCandidate()}${galleryMarkup()}`,
  "bar-inline-icons": () => `${barInlineIconsCandidate()}${galleryMarkup()}`,
  segmented: () => `${segmentedCandidate()}${galleryMarkup()}`,
  dependent: () => `${dependentCandidate()}${galleryMarkup()}`,
  single: () => `${singleCandidate()}${galleryMarkup()}`,
  shipped: () => `${shippedCandidate()}${galleryMarkup()}`,
};

const CANDIDATE_NOTES = {
  toolbar: "A · Top bar — the controls join the gallery's own filters; the reel gains no band above its images.",
  bar: "B · Single line — the reel's name and a bare count on the left, the controls on the right.",
  "bar-lora": "C · Two lines — the bar plus a row carrying the LoRA's own controls.",
  "bar-inline": "E · One line, worded — the group and the count beside the name; the LoRA's three acts on the same line.",
  "bar-inline-icons": "F · One line, glyphs — the same line with the LoRA's acts reduced to icon buttons.",
  segmented: "G · One control — Off / Automatic / Now are three positions on the one question.",
  dependent: "H · Two switches, dependency visible — Generate now is nested under Automatic.",
  single: "I · One switch — Generate now only; pausing moves into Demo Reel settings.",
  shipped: "Shipped today — status word, a row per missing picture, and four renaming buttons.",
};

// ---------------------------------------------------------------------------

const root = document.querySelector("#scene-root");
root.classList.toggle("rcp-stage-mobile", mobile);
root.innerHTML = `
  <header class="topbar">
    <div class="topbar-left"><span class="icon-button panel-toggle" aria-hidden="true">☰</span><div class="app-title">ImageGen</div></div>
    <div class="topbar-right">
      <nav class="collection-bar" aria-label="Collections"><div class="collection-crumbs">
        <a href="#">Home</a><span class="collection-crumb-separator">/</span><a href="#">Demo Reels</a><span class="collection-crumb-separator">/</span><span aria-current="location">${escape(REEL.label)}</span>
      </div></nav>
      <div class="topbar-spacer"></div>
      ${candidate === "toolbar" ? toolbarCandidate() : ""}
      <span class="rcp-user">preview</span>
    </div>
  </header>
  <aside class="control-panel" aria-label="Generation controls"><div class="rcp-panel-ghost"></div></aside>
  <main class="gallery-viewport" id="gallery-viewport">
    <p class="rcp-stage-note">${escape(CANDIDATE_NOTES[candidate])} · placeholders: ${escape(placeholder)}</p>
    ${CANDIDATE_MARKUP[candidate]()}
  </main>`;

// The segmented positions are mutually exclusive, so clicking one moves the selection.
for (const button of root.querySelectorAll("[data-rcp-segment]")) {
  button.addEventListener("click", () => {
    for (const sibling of button.parentElement.querySelectorAll("[data-rcp-segment]")) {
      sibling.setAttribute("aria-checked", String(sibling === button));
    }
  });
}

// The switches are the point of the exercise, so they answer to a click rather than sitting still.
for (const input of root.querySelectorAll('.rcp-switch input[type="checkbox"]')) {
  input.addEventListener("change", () => {
    const label = input.closest(".rcp-switch")?.querySelector("em");
    if (label) label.textContent = input.checked ? "On" : "Off";
  });
}

window.previewOpenDialog = () => {};