import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  access,
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
} from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

function buildFrontend() {
  execFileSync(process.execPath, ["scripts/build.mjs"], {
    cwd: root,
    stdio: "pipe",
  });
}

async function buildManifest() {
  return JSON.parse(await readFile(join(dist, "build.json"), "utf8"));
}

test("production build emits one content-addressed frontend module graph", async () => {
  buildFrontend();
  const first = await buildManifest();
  assert.match(first.asset_version, /^[0-9a-f]{64}$/u);
  const prefix = `/assets/${first.asset_version}/`;
  assert.ok(Object.values(first.assets).every((path) => path.startsWith(prefix)));

  const emittedPaths = new Set(Object.values(first.assets));
  for (const path of emittedPaths) {
    await access(join(dist, path.replace(/^\//u, "")));
  }
  const index = await readFile(join(dist, "index.html"), "utf8");
  assert.match(index, new RegExp(`href="${first.assets.styles}"`, "u"));
  assert.match(index, new RegExp(`src="${first.assets.app}"`, "u"));
  assert.doesNotMatch(index, /(?:href|src)="\/assets\/(?:styles\.css|app\.mjs)"/u);

  const expectedImports = {
    app: new Set([first.assets.demo_reels, first.assets.user_activity, first.assets.prompt_routing, first.assets.photo_viewer_images, first.assets.photo_viewer_preload, first.assets.auto_generation_progress, first.assets.auto_generation_sync, first.assets.generation_submissions, first.assets.thumbnails, first.assets.gallery_dom, first.assets.user_settings, first.assets.lora_stack, first.assets.lora_manager, first.assets.admin_loras, first.assets.api, first.assets.lib, first.assets.render, first.assets.gallery_hover, first.assets.gallery_groups, first.assets.gallery_checkpoints, first.assets.gallery_order, first.assets.gallery_selection, first.assets.comfyui_push, first.assets.checkpoint_tags, first.assets.prompt_rerun, first.assets.prompt_rerun_progress, first.assets.expectation_check, first.assets.gallery_view, first.assets.generation_countdown]),
    // A reel is an ordinary collection wearing the gallery's cards, so what is left of the reel's
    // own module draws them with the gallery's card controls.
    // The reel's LoRA dialog reuses the library's own trigger-word bound rather than inventing a
    // second one, so it leans on the module that owns that limit.
    demo_reels: new Set([first.assets.icons, first.assets.lib, first.assets.admin_loras, first.assets.render]),
    user_activity: new Set(),
    // Choosing a prompt source reconciles the outgoing draft with the incoming one,
    // so the prompt-source rules now lean on the shared interface-migration helpers.
    prompt_routing: new Set([first.assets.lib]),
    image_cleanup: new Set(),
    photo_viewer_images: new Set([first.assets.image_cleanup]),
    photo_viewer_preload: new Set(),
    thumbnails: new Set([first.assets.api, first.assets.image_cleanup]),
    gallery_dom: new Set(),
    generation_submissions: new Set([first.assets.api]),
    // The selection toolbar hides the tools a Demo Reel forbids, and that rule is the reel's to
    // state rather than the toolbar's to guess at.
    gallery_selection: new Set([first.assets.api, first.assets.comfyui_push, first.assets.icons, first.assets.lib, first.assets.gallery_view, first.assets.gallery_checkpoints, first.assets.demo_reels]),
    // Sending one image into ComfyUI's input folder talks to exactly one endpoint, so
    // the control needs nothing beyond the request helper.
    comfyui_push: new Set([first.assets.api]),
    prompt_rerun_progress: new Set([first.assets.lib]),
    expectation_check: new Set([first.assets.lib]),
    prompt_rerun: new Set([first.assets.lib, first.assets.render, first.assets.lora_stack]),
    gallery_view: new Set([first.assets.lib]),
    gallery_hover: new Set(),
    gallery_groups: new Set([first.assets.api, first.assets.lib, first.assets.gallery_view]),
    // By Checkpoint sections ask the same two questions the prompt groups ask of their own
    // grouping: how much of this section exists, and which cards belong to it.
    gallery_checkpoints: new Set([first.assets.api, first.assets.lib, first.assets.gallery_view]),
    // The viewer's walk is the gallery's painted order, so it reads the same two section builders
    // and the shared acceptance-order sort rather than keeping an order of its own.
    gallery_order: new Set([first.assets.lib, first.assets.gallery_groups, first.assets.gallery_checkpoints]),
    api: new Set([first.assets.server_clock]),
    server_clock: new Set(),
    user_settings: new Set(),
    auto_generation_sync: new Set([first.assets.user_settings]),
    auto_generation_progress: new Set([first.assets.user_settings]),
    generation_countdown: new Set([first.assets.render]),
    lib: new Set([first.assets.lora_stack]),
    // The sidebar tile carries the shared copy glyph, so the LoRA summary now draws
    // on the icon module the manager gallery and render already use.
    lora_stack: new Set([first.assets.icons]),
    // Opening a reel means leaving this dialog for a page, so the unsaved selections are handed
    // to the feature that asked for the detour.
    lora_manager: new Set([first.assets.lora_stack, first.assets.lora_gallery, first.assets.lib, first.assets.demo_reels]),
    lora_gallery: new Set([first.assets.icons, first.assets.lora_stack, first.assets.lib, first.assets.admin_loras]),
    icons: new Set(),
    admin_loras: new Set(),
    render: new Set([first.assets.prompt_routing, first.assets.lib, first.assets.lora_stack, first.assets.server_clock, first.assets.gallery_groups, first.assets.gallery_checkpoints, first.assets.gallery_view, first.assets.expectation_check, first.assets.icons, first.assets.checkpoint_tags]),
    // The tag vocabulary is read, written, and narrowed through one module; the
    // request helper is all the network it needs.
    checkpoint_tags: new Set([first.assets.api]),
  };
  for (const name of ["demo_reels", "user_activity", "prompt_routing", "image_cleanup", "photo_viewer_images", "photo_viewer_preload", "auto_generation_progress", "auto_generation_sync", "gallery_dom", "thumbnails", "generation_submissions", "app", "api", "lib", "render", "gallery_hover", "gallery_groups", "gallery_checkpoints", "gallery_order", "gallery_view", "gallery_selection", "comfyui_push", "checkpoint_tags", "prompt_rerun", "prompt_rerun_progress", "expectation_check", "server_clock", "generation_countdown", "lora_stack", "lora_manager", "lora_gallery", "admin_loras", "user_settings", "icons"]) {
    const source = await readFile(
      join(dist, first.assets[name].replace(/^\//u, "")),
      "utf8",
    );
    const resolvedImports = new Set(
      [...source.matchAll(/from\s+"(\.\/[^"?]+\.mjs)"/gu)].map(
        ([, specifier]) =>
          new URL(specifier, `https://frontend.invalid${first.assets[name]}`).pathname,
      ),
    );
    assert.deepEqual(resolvedImports, expectedImports[name]);
  }

  const styles = await readFile(
    join(dist, first.assets.styles.replace(/^\//u, "")),
    "utf8",
  );
  assert.match(styles, new RegExp(first.assets.font, "u"));
  assert.doesNotMatch(styles, /\/assets\/syncopate-latin\.woff2/u);
  await assert.rejects(access(join(dist, "assets", "app.mjs")), { code: "ENOENT" });

  buildFrontend();
  const second = await buildManifest();
  assert.equal(second.asset_version, first.asset_version);
  assert.deepEqual(second.assets, first.assets);
});

test("production asset version changes with JavaScript or stylesheet content", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cif-frontend-build-"));
  try {
    await mkdir(join(temporaryRoot, "scripts"));
    await cp(join(root, "scripts", "build.mjs"), join(temporaryRoot, "scripts", "build.mjs"));
    await cp(join(root, "index.html"), join(temporaryRoot, "index.html"));
    await cp(join(root, "src"), join(temporaryRoot, "src"), { recursive: true });
    const build = async () => {
      execFileSync(process.execPath, ["scripts/build.mjs"], {
        cwd: temporaryRoot,
        stdio: "pipe",
      });
      return JSON.parse(
        await readFile(join(temporaryRoot, "dist", "build.json"), "utf8"),
      );
    };

    const original = await build();
    await appendFile(join(temporaryRoot, "src", "render.mjs"), "\n// changed release\n");
    const javascriptChanged = await build();
    assert.notEqual(javascriptChanged.asset_version, original.asset_version);
    assert.notEqual(javascriptChanged.assets.app, original.assets.app);

    await appendFile(join(temporaryRoot, "src", "styles.css"), "\n/* changed release */\n");
    const stylesheetChanged = await build();
    assert.notEqual(stylesheetChanged.asset_version, javascriptChanged.asset_version);
    assert.notEqual(stylesheetChanged.assets.styles, javascriptChanged.assets.styles);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
