// Preview host: forwards the chosen candidate and placeholder to the scene iframe through its
// query string, so a screenshot run can address any state by URL alone.

const frame = document.querySelector("#rcp-preview-frame");
const candidateButtons = [...document.querySelectorAll("[data-preview-candidate]")];
const sizeButtons = [...document.querySelectorAll("[data-preview-size]")];
const placeholderSelect = document.querySelector("#preview-placeholder");

const query = new URLSearchParams(location.search);
let candidate = [
  "bar-inline",
  "bar-inline-icons",
  "segmented",
  "dependent",
  "single",
  "bar",
  "bar-lora",
  "toolbar",
  "shipped",
].includes(query.get("candidate"))
  ? query.get("candidate")
  : "bar-inline";
let placeholder = ["dashed", "dim", "none"].includes(query.get("placeholder"))
  ? query.get("placeholder")
  : "dashed";
let mobile = query.get("size") === "mobile";

function sync() {
  document.body.classList.toggle("rcp-preview-mobile", mobile);
  for (const button of candidateButtons) {
    const selected = button.dataset.previewCandidate === candidate;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  }
  for (const button of sizeButtons) {
    const selected = (button.dataset.previewSize === "mobile") === mobile;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  }
  placeholderSelect.value = placeholder;
  const params = new URLSearchParams({ candidate, placeholder });
  if (mobile) params.set("size", "mobile");
  const next = `./reel-control-panel-scene.html?${params}`;
  if (frame.getAttribute("src") === next) frame.contentWindow?.location.reload();
  else frame.setAttribute("src", next);
}

for (const button of candidateButtons) {
  button.addEventListener("click", () => {
    candidate = button.dataset.previewCandidate;
    sync();
  });
}
for (const button of sizeButtons) {
  button.addEventListener("click", () => {
    mobile = button.dataset.previewSize === "mobile";
    sync();
  });
}
placeholderSelect.addEventListener("change", () => {
  placeholder = placeholderSelect.value;
  sync();
});

sync();