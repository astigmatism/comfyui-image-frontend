// Preview host: forwards the control panel state to the scene iframe through
// its query string, so a screenshot run can address any candidate and state by
// URL alone.

const frame = document.querySelector("#ctp-preview-frame");
const choiceButtons = [...document.querySelectorAll("[data-preview-choice]")];
const sizeButtons = [...document.querySelectorAll("[data-preview-size]")];
const modeSelect = document.querySelector("#preview-mode");
const filtersSelect = document.querySelector("#preview-filters");
const sidebarSelect = document.querySelector("#preview-sidebar");
const popoverSelect = document.querySelector("#preview-popover");

const query = new URLSearchParams(location.search);
let choice = ["sections", "filter", "sidebar", "none"].includes(query.get("choice")) ? query.get("choice") : "sections";
let mode = query.get("mode") === "tiers" ? "tiers" : "tags";
let filters = String(query.get("filters") || "");
let sidebar = query.get("sidebar") || "all";
let popover = query.get("popover") === "open" ? "open" : "closed";
let mobile = query.get("size") === "mobile";

function sync() {
  document.body.classList.toggle("ctp-preview-mobile", mobile);
  for (const button of choiceButtons) {
    const selected = button.dataset.previewChoice === choice;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  }
  for (const button of sizeButtons) {
    const selected = (button.dataset.previewSize === "mobile") === mobile;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  }
  modeSelect.value = mode;
  filtersSelect.value = filters;
  sidebarSelect.value = sidebar;
  popoverSelect.value = popover;
  const params = new URLSearchParams({ choice, mode, filters, sidebar, popover });
  if (mobile) params.set("size", "mobile");
  const next = `./checkpoint-tags-scene.html?${params}`;
  if (frame.getAttribute("src") === next) frame.contentWindow?.location.reload();
  else frame.setAttribute("src", next);
}

for (const button of choiceButtons) button.addEventListener("click", () => { choice = button.dataset.previewChoice; sync(); });
for (const button of sizeButtons) button.addEventListener("click", () => { mobile = button.dataset.previewSize === "mobile"; sync(); });
modeSelect.addEventListener("change", () => { mode = modeSelect.value; sync(); });
filtersSelect.addEventListener("change", () => { filters = filtersSelect.value; sync(); });
sidebarSelect.addEventListener("change", () => { sidebar = sidebarSelect.value; sync(); });
popoverSelect.addEventListener("change", () => { popover = popoverSelect.value; sync(); });
document.querySelector('[data-preview-action="open"]').addEventListener("click", () => frame.contentWindow?.previewOpenDialog?.());

sync();
