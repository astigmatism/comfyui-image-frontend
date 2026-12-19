import { promptRuntimeError } from "./prompt-routing.mjs";
import { icon } from "./icons.mjs";
import { promptGroupsMarkup } from "./gallery-groups.mjs";
import { checkpointGroupsMarkup } from "./gallery-checkpoints.mjs";
import {
  ALL_CHECKPOINTS,
  matchesSidebarTag,
  sidebarEntries,
  tagAccent,
  tagsForIdentity,
} from "./checkpoint-tags.mjs";
import { checkpointRankFilterMarkup, classicGalleryHeaderMarkup, favoritesFilterPresentation, favoritesMode, galleryLayoutMarkup, reviewFilterPresentation, RANK_FILTER_CONTROLS_VISIBLE } from "./gallery-view.mjs";
import { loraStackMarkup } from "./lora-stack.mjs";
import { checkIsActive, expectationCheckBusy, expectationPanelPresentation, expectationPipeline, expectationStatusMarkup, expectationsMarkup } from "./expectation-check.mjs";
import {
  CHECKPOINT_TIER_DEFINITIONS,
  checkpointRank,
  DEFAULT_OPEN_CONTROL_SECTION_KINDS,
  MAX_COLLECTION_DEPTH,
  MAX_GENERATION_QUANTITY,
  MIN_GENERATION_QUANTITY,
  controlPresentation,
  collectionAncestors,
  collectionDepth,
  collectionDepthMessage,
  collectionTreeRows,
  creativeDirectionWarningText,
  escapeHtml,
  formatLocalDate,
  interfaceInputs,
  isAdvancedInput,
  normalizeCheckpointTierLayout,
  normalizeSourceModelSelections,
  orderWorkflowsByCapability,
  positivePromptInput,
  resolutionConstraints,
  resolutionGridConstraints,
  resolutionPresetChoiceMarkup,
  resolutionSummary,
  seedAllowsRandom,
  seedFormValue,
  sortGenerationsNewestFirst,
  sortInterfaceInputs,
  sourceModelParameterVariants,
  sourceModelSelectors,
  statusLabel,
  workflowCapability,
  workflowPipelineSummary,
  workflowShortName,
} from "./lib.mjs";

import { serverClockOffset } from "./server-clock.mjs";

const MAX_GENERATION_ETA_ANCHORS = 256;
const generationEtaAnchors = new Map();
const OVERDUE_ETA_TEXT = "Taking longer than expected";

export function clearGenerationEtaAnchors(generationId) {
  if (generationId) generationEtaAnchors.delete(generationId);
  else generationEtaAnchors.clear();
}

export function loginMarkup(appTitle) {
  return `
    <main class="auth-page">
      <section class="auth-card" aria-labelledby="login-heading">
        <div class="brand-mark" aria-hidden="true"></div>
        <h1 id="login-heading">${escapeHtml(appTitle)}</h1>
        <p class="muted">Sign in with your local appliance account.</p>
        <form id="login-form" novalidate>
          <label class="field"><span>Username</span><input name="username" autocomplete="username" required /></label>
          <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required /></label>
          <div id="auth-error" class="form-error" role="alert"></div>
          <button class="button primary full" type="submit">Sign in</button>
        </form>
      </section>
    </main>`;
}

export function passwordChangeMarkup(appTitle, forced = false) {
  return `
    <main class="auth-page">
      <section class="auth-card" aria-labelledby="password-heading">
        <h1 id="password-heading">${forced ? "Choose a new password" : "Change password"}</h1>
        <p class="muted">${forced ? `The temporary password for ${escapeHtml(appTitle)} must be replaced before continuing.` : "Use a long, unique local password."}</p>
        <form id="password-form" novalidate>
          ${forced ? "" : '<label class="field"><span>Current password</span><input name="current_password" type="password" autocomplete="current-password" required /></label>'}
          <label class="field"><span>New password</span><input name="new_password" type="password" minlength="8" autocomplete="new-password" required /></label>
          <label class="field"><span>Confirm new password</span><input name="confirm_password" type="password" minlength="8" autocomplete="new-password" required /></label>
          <div id="auth-error" class="form-error" role="alert"></div>
          <div class="button-row">
            ${forced ? "" : '<button type="button" class="button secondary" data-action="cancel-password">Cancel</button>'}
            <button class="button primary" type="submit">Save password</button>
          </div>
        </form>
      </section>
    </main>`;
}

export function shellMarkup(state) {
  const admin = state.session.user.role === "admin";
  const mode = favoritesMode(state);
  const presentation = favoritesFilterPresentation(mode);
  const reviewPresentation = reviewFilterPresentation(Boolean(state.reviewFilter), state.collections.filter((item) => item?.for_review).length);
  return `
    <div class="app-shell ${state.panelOpen ? "panel-open" : ""}">
      <header class="topbar">
        <div class="topbar-left">
          <button class="icon-button panel-toggle" data-action="toggle-panel" aria-label="Open generation controls" aria-expanded="${state.panelOpen}">☰</button>
          <div class="app-title">${escapeHtml(state.session.app_title)}</div>
        </div>
        <div class="topbar-right">
          <div id="collection-bar-host" class="collection-bar-host">${renderCollectionBar(state.collections, state.currentCollectionId, {
            collectionsStatus: state.collectionsStatus,
            reelsIndex: Boolean(state.reelsIndex),
            reel: state.reel || null,
            homeRoute: state.personalRoute || null,
          })}</div>
          <div id="gallery-selection-toolbar" class="gallery-selection-toolbar" role="group" aria-label="Selection actions" hidden></div>
          <div class="topbar-spacer"></div>
          <div class="gallery-filter-controls" role="group" aria-label="Gallery filters">
          <button type="button" class="button low favorites-launch-button" data-action="toggle-favorites-filter" aria-label="Favorites" title="${presentation.title}" aria-pressed="${presentation.pressed}" data-favorites-mode="${mode}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21s-7.2-4.4-9.5-8.7C.7 8.8 2.2 4.5 6.1 3.4c2.2-.6 4.5.2 5.9 2 1.4-1.8 3.7-2.6 5.9-2 3.9 1.1 5.4 5.4 3.6 8.9C19.2 16.6 12 21 12 21Z" /><path class="favorites-slash-backing" d="M4.5 20.5 20 4.2" /><path class="favorites-slash" d="M4.5 20.5 20 4.2" /></svg><span class="favorites-launch-label">${presentation.label}</span></button>
          <button type="button" class="button low review-filter-button" data-action="toggle-review-filter" aria-label="For review" title="${reviewPresentation.title}" aria-pressed="${reviewPresentation.pressed}"${state.reel || state.reelsIndex ? " hidden" : ""}>${icon("review")}<span class="review-filter-label">${reviewPresentation.label}</span></button>
          ${RANK_FILTER_CONTROLS_VISIBLE ? checkpointRankFilterMarkup(state) : ""}
          </div>
          ${galleryLayoutMarkup(state.galleryLayout)}
          <label class="scale-control">
            <span>Gallery scale</span>
            <input id="gallery-scale" type="range" min="0" max="100" step="1" value="${state.galleryScale}" aria-label="Gallery scale" aria-valuetext="${state.galleryScale}%" />
          </label>
          <div id="generation-activity-host" class="generation-activity-host" aria-live="off" aria-atomic="true">${generationActivityMarkup(state)}</div>
          ${/* Built before the reel index has been read, so it starts hidden and is revealed by
             the read rather than rebuilt. */ ""}
          <button type="button" class="button low demo-reels-launch-button" data-action="open-reels" title="Images the appliance made for each LoRA, shared with every account"${state.reels?.length ? "" : " hidden"}>Demo Reels</button>
          <details class="account-menu">
            <summary aria-label="Account menu">${escapeHtml(state.session.user.username)}</summary>
            <div class="menu-popover" role="menu">
              <button role="menuitem" data-action="change-password">Change password</button>
              ${admin ? '<button role="menuitem" data-action="open-lora-library">LoRA library</button><button role="menuitem" data-action="open-admin">Administration</button>' : ""}
              <button role="menuitem" data-action="logout">Sign out</button>
            </div>
          </details>
        </div>
      </header>
      <aside class="control-panel" aria-label="Generation controls">
        <div id="generation-panel"></div>
      </aside>
      <button class="panel-scrim" data-action="close-panel" aria-label="Close generation controls"></button>
      <main class="gallery-viewport" id="gallery-viewport">
        <div id="service-banner"></div>
        <div id="prompt-rerun-progress-host" hidden></div>
        <div id="demo-reel-status" class="demo-reel-status" hidden></div>
        <div id="gallery" class="gallery-grid" aria-live="polite"></div>
        <div id="gallery-sentinel" class="gallery-sentinel"><button class="button secondary" data-action="load-more">Load more</button></div>
      </main>
      <dialog id="detail-dialog" class="detail-dialog"></dialog>
      <dialog id="photo-viewer" class="photo-viewer" aria-label="Image viewer"><div class="photo-viewer-host"></div></dialog>
      <dialog id="admin-dialog" class="admin-dialog"></dialog>
      <dialog id="prompt-editor-dialog" class="prompt-editor-dialog" aria-label="Focused prompt editor"></dialog>
      <dialog id="lora-manager-dialog" class="lm-dialog" aria-labelledby="lora-manager-title"></dialog>
      <dialog id="source-picker-dialog" class="source-picker-dialog" aria-label="Generation source"></dialog>
      <dialog id="collection-dialog" class="collection-dialog"></dialog>
      <dialog id="collection-delete-dialog" class="collection-delete-dialog"></dialog>
      <dialog id="move-dialog" class="move-dialog"></dialog>
      <dialog id="gallery-transfer-dialog" class="move-dialog gallery-bulk-dialog gallery-transfer-dialog" aria-label="Move or copy selection"></dialog>
      <dialog id="gallery-delete-dialog" class="collection-delete-dialog gallery-bulk-dialog gallery-delete-dialog" aria-label="Delete selection"></dialog>
      <dialog id="gallery-rerun-dialog" class="move-dialog gallery-bulk-dialog gallery-rerun-dialog" aria-label="Prompt Re-run"></dialog>
      <dialog id="expectation-check-dialog" class="expectation-check-dialog" aria-labelledby="expectation-check-title"></dialog>
      <div id="toast-region" class="toast-region" aria-live="polite" aria-atomic="true"></div>
    </div>`;
}

export function generationPanelMarkup(state, profile, contract) {
  const clientErrors = state.fieldErrors || {};
  const sources = state.sources || state.workflows || [];
  const activeKey = state.activeSourceKey || state.activeProfileId;
  const values = state.parameters || state.controls || {};
  const declaredInputs = sortInterfaceInputs(interfaceInputs(contract));
  const modelSource = contract
    ? { ...(profile || {}), interface: contract }
    : profile;
  const modelSelectors = sourceModelSelectors(modelSource);
  const promotedModelInputIds = new Set(
    modelSelectors
      .filter((selector) =>
        declaredInputs.some(
          (input) => input.id === selector.parameter_id && input.type === "choice",
        ),
      )
      .map((selector) => selector.parameter_id),
  );
  const inputs = declaredInputs.filter((input) => !promotedModelInputIds.has(input.id));
  const basic = inputs.filter((item) => !isAdvancedInput(item) || item.type === "lora_stack");
  const advanced = inputs.filter((item) => isAdvancedInput(item) && item.type !== "lora_stack");
  const advancedHasError = advanced.some((item) => clientErrors[item.id]);
  const disabled = generationSubmissionDisabled(state, profile, contract, clientErrors);
  const presets = contract?.presets || [];
  const sourceSelectorDisabled =
    !sources.length || (state.submitting && !state.autoGenerate);
  const advancedMarkup = advanced.length
    ? controlSectionMarkup({
        key: "advanced",
        title: "Advanced",
        content: `<div class="advanced-controls">${groupedControlsMarkup(advanced, values, contract, clientErrors, { omitGroupHeadings: true })}</div>`,
        open: advancedHasError || controlSectionIsOpen(state.controlSectionOpen, "advanced", false),
        className: "advanced-group",
      })
    : "";
  return `
    <div class="panel-layout">
      <div class="panel-fixed">
        <div class="generation-actions">
          <div class="generate-row">
            <button id="generate-button" class="button primary" data-action="generate" aria-live="polite" aria-atomic="true" aria-busy="${generationButtonPresentation(state).busy}" ${disabled ? "disabled" : ""}>${generationButtonContentMarkup(generationButtonPresentation(state))}</button>
            <div class="generation-quantity" role="group" aria-label="Generation quantity">
              <input id="generation-quantity" class="quantity-value" type="text" inputmode="numeric" autocomplete="off" value="${state.generationQuantity ?? MIN_GENERATION_QUANTITY}" aria-label="Generation quantity" aria-live="polite" ${state.submitting ? "disabled" : ""} />
              <div class="quantity-spinner">
                <button type="button" class="quantity-arrow" data-action="increment-generation-quantity" aria-label="Increase generation quantity" ${state.submitting || (state.generationQuantity ?? MIN_GENERATION_QUANTITY) >= MAX_GENERATION_QUANTITY ? "disabled" : ""}>▲</button>
                <button type="button" class="quantity-arrow" data-action="decrement-generation-quantity" aria-label="Decrease generation quantity" ${state.submitting || (state.generationQuantity ?? MIN_GENERATION_QUANTITY) <= MIN_GENERATION_QUANTITY ? "disabled" : ""}>▼</button>
              </div>
            </div>
          </div>
          <p id="worker-pool-status" class="worker-pool-status" role="status" aria-live="polite" aria-atomic="true" title="${escapeHtml(imageWorkerPoolTooltip(state))}">${imageWorkerPoolMarkup(state)}</p>
          <p id="prompt-pipeline-flow" class="prompt-pipeline-flow" role="status" aria-live="polite" aria-atomic="true">${promptPipelineMarkup(state)}</p>
          ${controlSectionMarkup({ key: "auto-generation", title: "Auto-generation",
            open: controlSectionIsOpen(state.controlSectionOpen, "auto-generation", false),
            className: "auto-generation-section",
            actions: featureSwitchMarkup("auto-generate", "Auto-generate", state.pendingAutoEnabled ?? state.autoGenerate, state.automationLoaded === false || state.automationBusy),
            content: `<div id="server-controls">${serverControlsMarkup(state)}</div>`,
          })}
          <div id="automation-status-host">${automationStatusMarkup(state)}</div>

        </div>
        ${sourcePickerMarkup(state, sources, activeKey, sourceSelectorDisabled)}
        ${presets.length ? presetMarkup(presets, state.selectedPreset) : ""}
        ${sourceStateMarkup(state, profile)}
        ${state.formError ? `<div class="form-error summary" role="alert">${escapeHtml(state.formError)}</div>` : ""}
      </div>
      <div class="panel-scroll" id="panel-scroll">
        ${collapsibleControlsMarkup(basic, values, contract, clientErrors, state.controlSectionOpen, state.recentResolutions, state, advancedMarkup)}
        ${controlEmptyStateMarkup(state, profile, contract)}
      </div>
      <div id="shared-settings-status-host" class="panel-footer">${sharedSettingsStatusMarkup(state)}</div>
    </div>`;
}

export function generationSubmissionDisabled(state, profile, contract, clientErrors = {}) {
  return Boolean(
    state.autoGenerate || state.automation?.enabled || state.automationLoaded === false || state.pendingAutoEnabled !== undefined || state.automationBusy || state.autoSettingsSaving || state.pendingSubmission || state.promptGenerationBusy || state.sharedSettingsStatus === "loading" || expectationCheckBusy(state) || generationRequestBlocked(state, profile, contract, clientErrors),
  );
}

export function promptGenerationButtonPresentation(state) {
  const busy = Boolean(state.promptGenerationBusy);
  if (!busy) return { label: "Generate prompt", busy: false };
  const promptPending = ["/api/prompt-generations", "/api/generation-preparations"].includes(state.pendingSubmission?.path);
  const label = (promptPending && state.submissionRecoveryPending) || state.promptJobsUnavailable
    ? "Reconnecting…"
    : state.promptGenerationRequest ? "Submitting…"
      : state.promptGenerationPhase === "queued" ? "Waiting for ComfyUI…"
        : state.promptGenerationPhase === "refining" ? "Refining prompt…" : "Generating prompt…";
  return { label, busy };
}

export function generationButtonPresentation(state) {
  if (state.autoGenerate || state.automation?.enabled) return { label: "Auto Generating", busy: true };
  if (state.submissionRecoveryPending && state.pendingSubmission?.path !== "/api/prompt-generations") {
    return { label: "Reconnecting…", busy: true };
  }
  // A server-owned expectation check holds Generate until it finishes.
  if (expectationCheckBusy(state)) return { label: "Verifying…", busy: true };
  if (state.promptPreparationBusy) return promptGenerationButtonPresentation(state);
  if (state.submitting && !state.promptGenerationRequest) {
    const count = Number(state.selectedGenerationTargetCount) || 1;
    return { label: count > 1 ? `Queueing ${count}…` : "Queueing…", busy: true };
  }
  return { label: "Generate", busy: false };
}

export function generationButtonContentMarkup({ label, busy }) {
  return `${busy ? '<span class="activity-spinner button-spinner" aria-hidden="true"></span>' : ""}${escapeHtml(label)}`;
}

export function generationRequestBlocked(state, profile, contract, clientErrors = {}) {
  const services = state.services || [];
  const comfy = services.find((item) => item.service === "comfyui");
  const usesInstanceCatalog = state.comfyuiInstancesStatus !== undefined;
  // Generation needs a configured image pool rather than one specific runtime.
  // An offline pool still accepts work: validated cached publications queue
  // until a worker recovers, exactly as a single offline instance did.
  const imageWorkers = usesInstanceCatalog ? imagePoolWorkers(state) : [];
  const serviceStateBlocksGeneration = usesInstanceCatalog
    ? state.comfyuiInstancesStatus !== "ready" ||
      !imageWorkers.length ||
      Boolean(state.comfyuiInstanceError)
    : state.servicesStatus === undefined
      ? comfy?.available === false
      : state.servicesStatus !== "ready" || comfy?.available !== true;
  const sourceCatalogBlocksGeneration =
    state.sourceCatalogStatus !== undefined && state.sourceCatalogStatus !== "ready";
  const activeKey = state.activeSourceKey || state.activeProfileId;
  return Boolean(
    state.submitting ||
      state.imageUploadsPending > 0 ||
      sourceCatalogBlocksGeneration ||
      !activeKey ||
      !profile ||
      !contract ||
      state.sourceDetailLoading ||
      state.sourceDetailError ||
      profile.available === false ||
      (state.promptGeneration?.enabled && Boolean(promptRuntimeError(state))) ||
      serviceStateBlocksGeneration ||
      Object.keys(clientErrors).length > 0,
  );
}

function sourceKey(source) {
  return source?.source_key || source?.profile_id || "";
}

function sourceDisplayName(source) {
  if (!source) return "";
  const suffix = source.available === false ? " — Unavailable" : source.cached ? " — Cached" : "";
  return `${source.display_name}${suffix}`;
}

function sourceSelectorLabel(state, sources) {
  if (state.sourceCatalogStatus === "loading" && !sources.length) return "Discovering published sources…";
  if (state.sourceCatalogStatus === "error" && !sources.length) return "Source discovery unavailable";
  return sources.length ? "Select a source" : "No published sources";
}

export function sourcePickerMarkup(
  state,
  sources,
  activeKey,
  disabled,
  { idPrefix = "" } = {},
) {
  const activeSource = sources.find((item) => sourceKey(item) === activeKey) || null;
  const activeName = activeSource ? sourceDisplayName(activeSource) : sourceSelectorLabel(state, sources);
  const selectedTargetCount = Number(state.selectedGenerationTargetCount) || (activeKey ? 1 : 0);
  const architecture = activeSource
    ? sourceMetadataPresentation(activeSource).architecture
    : "";
  const selectionCopy = [
    architecture && architecture !== "—" ? architecture : "",
    selectedTargetCount > 1
      ? `${selectedTargetCount} checkpoints selected`
      : "",
  ].filter(Boolean).join(" · ");
  return `
    <div class="field compact source-picker-field">
      <span id="${idPrefix}generation-source-label">Generation source</span>
      <div class="source-picker">
        <button id="${idPrefix}workflow-source" class="source-picker-trigger" type="button" data-action="open-generation-source-dialog" data-source-key="${escapeHtml(activeKey || "")}" aria-haspopup="dialog" aria-controls="source-picker-dialog" aria-labelledby="${idPrefix}generation-source-label ${idPrefix}generation-source-value" ${disabled ? "disabled" : ""}>
          <span class="source-picker-current"><span class="source-picker-name"><strong id="${idPrefix}generation-source-value">${escapeHtml(activeName)}</strong></span>${selectionCopy ? `<small>${escapeHtml(selectionCopy)}</small>` : ""}</span>
          <svg class="source-picker-launch-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5.5h12M4 10h12M4 14.5h12" /><circle cx="7" cy="5.5" r="1.5" /><circle cx="13" cy="10" r="1.5" /><circle cx="9" cy="14.5" r="1.5" /></svg>
        </button>
      </div>
    </div>`;
}

export function sourcePickerDialogMarkup(
  sources,
  {
    sourceKey: requestedSourceKey,
    primaryKey,
    modelSelectionsBySource = {},
    checkpointTiers = {},
    searchQuery = "",
    notice = "",
    checkpointTags = { revision: 0, tags: [] },
    sidebarTag = ALL_CHECKPOINTS,
    tagPopoverValue = null,
  } = {},
) {
  const availableSources = (Array.isArray(sources) ? sources : []).filter(
    (source) => source.available !== false,
  );
  const activeKey = requestedSourceKey || primaryKey || sourceKey(availableSources[0]);
  const activeSource =
    availableSources.find((source) => sourceKey(source) === activeKey) ||
    availableSources[0] ||
    null;
  const activeSourceKey = sourceKey(activeSource);
  const selector = sourceModelSelectors(activeSource)[0] || null;
  const rawSelections = selector
    ? modelSelectionsBySource?.[activeSourceKey]?.[selector.parameter_id]
    : null;
  const selectedValues = new Set(
    Array.isArray(rawSelections)
      ? rawSelections
      : selector
        ? normalizeSourceModelSelections(
            activeSource,
            modelSelectionsBySource?.[activeSourceKey] || {},
          )[selector.parameter_id] || []
        : [],
  );
  const choices = selector?.choices || [];
  const selectedCount = choices.filter((choice) => selectedValues.has(choice.value)).length;
  const totalCount = choices.length;
  const layout = normalizeCheckpointTierLayout(
    selector,
    checkpointTiers,
  );
  const choiceByValue = new Map(choices.map((choice) => [choice.value, choice]));
  const query = String(searchQuery || "").trim().toLocaleLowerCase();
  const rankedSources = orderWorkflowsByCapability(availableSources);
  // The tag sidebar appears only once the household vocabulary is non-empty; until
  // then the picker is exactly the shipped single-pane tier board.
  const sidebarVisible = Boolean(selector) && (checkpointTags?.tags ?? []).length > 0;
  const tierMarkup = selector
    ? CHECKPOINT_TIER_DEFINITIONS.map((tier) =>
        checkpointTierMarkup({
          tier,
          values: layout[tier.id] || [],
          choiceByValue,
          selectedValues,
          sourceKey: activeSourceKey,
          parameterId: selector.parameter_id,
          query,
          checkpointTags,
          sidebarTag: sidebarVisible ? sidebarTag : ALL_CHECKPOINTS,
          tagPopoverValue,
        }),
      ).join("")
    : '<div class="checkpoint-picker-empty">This workflow has no checkpoint choices.</div>';
  const boardMarkup = `<div class="checkpoint-tier-board" data-checkpoint-tier-board>${tierMarkup}</div>`;
  const bodyMarkup = sidebarVisible
    ? `<div class="checkpoint-tag-layout">${checkpointTagSidebarMarkup(choices, checkpointTags, sidebarTag)}${boardMarkup}</div>`
    : boardMarkup;
  const applyDisabled = !activeSource || (Boolean(selector) && selectedCount === 0);
  const hint = sidebarVisible
    ? "Pick a tag to see only its checkpoints. Dragging still ranks models within tiers."
    : "Drag checkpoints between tiers. New checkpoints start at C.";
  const summary = selector
    ? `${selectedCount} checkpoint${selectedCount === 1 ? "" : "s"} selected · ${selectedCount} generation${selectedCount === 1 ? "" : "s"} will be queued`
    : "This workflow will queue one generation.";
  return `<form class="dialog-frame source-picker-dialog-frame" method="dialog">
    <header class="dialog-header source-picker-dialog-header">
      <div><h2 id="source-picker-title">Generation source</h2><p>Choose one workflow, then select the checkpoints to run.</p></div>
      <button type="button" class="icon-button source-picker-dialog-close" data-action="cancel-generation-source-dialog" aria-label="Cancel source selection" title="Cancel source selection"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
    </header>
    <div class="source-picker-dialog-content">
      <div class="source-workflow-field">
        <span class="source-workflow-label" id="source-workflow-label">Workflow</span>
        <div class="source-workflow-row" role="radiogroup" aria-labelledby="source-workflow-label">${sourceWorkflowRowMarkup(rankedSources, activeSourceKey)}</div>
      </div>
      <div class="checkpoint-picker-heading">
        <div><span><h3>Checkpoints</h3><small data-source-selection-count>${escapeHtml(`${selectedCount} of ${totalCount} selected`)}</small></span><p>${escapeHtml(hint)}</p>${/* A selection handed to the picker says what it did and what the
           workflow could not offer. It sits with the counts it describes, and is a status rather
           than an alert: the draft is editable and still cancellable. */ ""}${notice ? `<p class="source-picker-notice" role="status">${escapeHtml(notice)}</p>` : ""}</div>
        <div class="checkpoint-picker-tools">
          <label class="checkpoint-search"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4" /></svg><input type="search" data-checkpoint-search placeholder="Search checkpoints" value="${escapeHtml(searchQuery)}" aria-label="Search checkpoints" /></label>
          <button type="button" class="button low" data-action="select-all-checkpoints" ${!totalCount || selectedCount === totalCount ? "disabled" : ""}>Select all</button>
          <button type="button" class="button low" data-action="clear-all-checkpoints" ${!selectedCount ? "disabled" : ""}>Clear all</button>
        </div>
      </div>
      ${bodyMarkup}
    </div>
    <footer class="dialog-actions">
      <p class="source-picker-summary">${escapeHtml(summary)}</p>
      <button type="button" class="button secondary" data-action="cancel-generation-source-dialog">Cancel</button>
      <button type="button" class="button primary" data-action="apply-generation-source-dialog" ${applyDisabled ? "disabled" : ""}>Apply</button>
    </footer>
  </form>`;
}

function checkpointTierMarkup({
  tier,
  values,
  choiceByValue,
  selectedValues,
  sourceKey: activeSourceKey,
  parameterId,
  query,
  checkpointTags = { revision: 0, tags: [] },
  sidebarTag = ALL_CHECKPOINTS,
  tagPopoverValue = null,
}) {
  const choices = values.map((value) => choiceByValue.get(value)).filter(Boolean);
  const visibleChoices = choices.filter((choice) => {
    if (query && !`${choice.label} ${choice.value}`.toLocaleLowerCase().includes(query)) return false;
    return matchesSidebarTag(choice, checkpointTags, sidebarTag);
  });
  const selectedCount = choices.filter((choice) => selectedValues.has(choice.value)).length;
  const allSelected = choices.length > 0 && selectedCount === choices.length;
  const indeterminate = selectedCount > 0 && selectedCount < choices.length;
  const selectionAction = allSelected ? "Clear" : "Select";
  const cards = visibleChoices
    .map((choice) =>
      checkpointCardMarkup({
        choice,
        selected: selectedValues.has(choice.value),
        sourceKey: activeSourceKey,
        parameterId,
        tierId: tier.id,
        reorderDisabled: Boolean(query),
        checkpointTags,
        tagPopoverOpen: tagPopoverValue === choice.value,
      }),
    )
    .join("");
  const emptyCopy = choices.length
    ? "No matching checkpoints"
    : "Drop checkpoints here";
  return `<section class="checkpoint-tier checkpoint-tier-${escapeHtml(tier.id)}" data-checkpoint-tier="${escapeHtml(tier.id)}" data-checkpoint-source-key="${escapeHtml(activeSourceKey)}" data-checkpoint-parameter-id="${escapeHtml(parameterId)}" aria-label="${escapeHtml(tier.label)} tier">
    <div class="checkpoint-tier-rail">
      <strong><span>${escapeHtml(tier.label)}</span></strong>
      <label class="checkpoint-tier-toggle" title="${escapeHtml(`${selectionAction} every checkpoint in ${tier.label}`)}">
        <input type="checkbox" data-checkpoint-tier-toggle data-checkpoint-tier-id="${escapeHtml(tier.id)}" aria-label="${escapeHtml(`${selectionAction} every checkpoint in ${tier.label}`)}" ${allSelected ? "checked" : ""} ${indeterminate ? 'data-indeterminate="true"' : ""} ${choices.length ? "" : "disabled"} />
        <span aria-hidden="true"></span><small>${selectedCount}/${choices.length}</small>
      </label>
    </div>
    <div class="checkpoint-tier-grid" role="list">${cards || `<p class="checkpoint-tier-empty">${escapeHtml(emptyCopy)}</p>`}</div>
  </section>`;
}

function checkpointCardMarkup({
  choice,
  selected,
  sourceKey: activeSourceKey,
  parameterId,
  tierId,
  reorderDisabled,
  checkpointTags = { revision: 0, tags: [] },
  tagPopoverOpen = false,
}) {
  const presentation = checkpointChoicePresentation(choice);
  const dragTitle = reorderDisabled
    ? "Clear search to reorder checkpoints"
    : `Move ${choice.label}: drag, or use Alt+Up/Down to change tier and Alt+Left/Right to reorder`;
  // Only a choice with a shared checkpoint identity can carry tags; the same rule
  // the tiers use, so an unresolved choice stays exactly as shipped.
  const taggable = typeof choice.checkpoint_id === "string" && /^cp1_[0-9a-f]{64}$/.test(choice.checkpoint_id);
  const tags = taggable ? tagsForIdentity(checkpointTags, choice.checkpoint_id) : [];
  const tagRow = taggable
    ? `<div class="checkpoint-card-tags">${tags
        .map(
          (tag) =>
            `<button type="button" class="checkpoint-tag-chip" style="--tag-accent: ${tagAccent(tag)}" data-action="edit-tags" data-checkpoint-value="${escapeHtml(choice.value)}" title="Edit the tags of ${escapeHtml(choice.label)}">${escapeHtml(tag)}</button>`,
        )
        .join("")}<button type="button" class="checkpoint-tag-add" data-action="edit-tags" data-checkpoint-value="${escapeHtml(choice.value)}" aria-label="Edit the tags of ${escapeHtml(choice.label)}" title="Edit tags">+</button></div>`
    : "";
  const popover = taggable && tagPopoverOpen ? checkpointTagEditorMarkup(choice, checkpointTags) : "";
  return `<article class="checkpoint-card${selected ? " is-selected" : ""}" data-checkpoint-card data-checkpoint-value="${escapeHtml(choice.value)}" role="listitem">
    <button type="button" class="checkpoint-drag-handle" data-checkpoint-drag-handle aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight" data-checkpoint-source-key="${escapeHtml(activeSourceKey)}" data-checkpoint-parameter-id="${escapeHtml(parameterId)}" data-checkpoint-tier-id="${escapeHtml(tierId)}" data-checkpoint-value="${escapeHtml(choice.value)}" draggable="${reorderDisabled ? "false" : "true"}" aria-label="${escapeHtml(dragTitle)}" title="${escapeHtml(dragTitle)}" ${reorderDisabled ? "disabled" : ""}><span aria-hidden="true"></span></button>
    <div class="checkpoint-card-main">
      <label class="checkpoint-choice-body"><input type="checkbox" data-source-model-choice data-source-model-source-key="${escapeHtml(activeSourceKey)}" data-source-model-parameter-id="${escapeHtml(parameterId)}" data-source-model-value="${escapeHtml(choice.value)}" aria-label="${escapeHtml(choice.label)}" ${selected ? "checked" : ""} /><span aria-hidden="true"></span><strong title="${escapeHtml(choice.label)}">${escapeHtml(presentation.label)}</strong>${presentation.badge ? `<small>${escapeHtml(presentation.badge)}</small>` : ""}</label>
      ${tagRow}
      ${popover}
    </div>
  </article>`;
}

// The household tag navigator: every entry with its count over the displayed
// choices. Selecting one narrows the tier board; All checkpoints restores it.
function checkpointTagSidebarMarkup(choices, checkpointTags, selection) {
  const entries = sidebarEntries(choices, checkpointTags);
  return `<nav class="checkpoint-tag-sidebar" aria-label="Checkpoint tags">${entries
    .map(
      (entry) => `<button type="button" class="checkpoint-tag-sidebar-item" style="--tag-accent: ${entry.accent}" data-action="sidebar-tag" data-tag="${escapeHtml(entry.key)}" aria-current="${String(selection === entry.key)}">
      <span class="checkpoint-tag-sidebar-name">${entry.dot ? `<span class="checkpoint-tag-section-dot" aria-hidden="true"></span>` : ""}${escapeHtml(entry.label)}</span><small>${entry.count}</small>
    </button>`,
    )
    .join("")}</nav>`;
}

// The tag editor: the household vocabulary as a checklist over this checkpoint,
// plus the field that creates a tag. Unchecking removes; the hint says both.
function checkpointTagEditorMarkup(choice, checkpointTags) {
  const assigned = new Set(tagsForIdentity(checkpointTags, choice.checkpoint_id));
  const options = (checkpointTags.tags ?? [])
    .map(
      (tag) => `<li>
      <label class="checkpoint-tag-option" style="--tag-accent: ${tagAccent(tag.name)}">
        <input type="checkbox" data-action="toggle-tag" data-checkpoint-value="${escapeHtml(choice.value)}" data-tag="${escapeHtml(tag.name)}" ${assigned.has(tag.name) ? "checked" : ""} />
        <span aria-hidden="true"></span><em aria-hidden="true"></em>${escapeHtml(tag.name)}
      </label>
    </li>`,
    )
    .join("");
  return `<div class="checkpoint-tag-popover" role="dialog" aria-label="Tags for ${escapeHtml(choice.label)}">
    <header><strong>Tags</strong><small title="${escapeHtml(choice.label)}">${escapeHtml(choice.label)}</small>
      <button type="button" class="icon-button" data-action="close-tag-popover" aria-label="Close the tag editor" title="Close"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" /></svg></button></header>
    <ul class="checkpoint-tag-options">${options || '<li class="checkpoint-tag-none">No tags yet — create the first one below.</li>'}</ul>
    <div class="checkpoint-tag-new" data-action="create-tag" data-checkpoint-value="${escapeHtml(choice.value)}">
      <input name="tag" maxlength="24" placeholder="New tag…" aria-label="Name of a new tag" autocomplete="off" />
      <button type="button" class="button low" data-action="create-tag-submit">Add</button>
    </div>
    <p class="checkpoint-tag-hint">Uncheck a tag to remove it. Tags are shared across the household and follow this model into every workflow.</p>
  </div>`;
}

function checkpointChoicePresentation(choice) {
  const label = String(choice?.label || choice?.value || "").trim();
  const parenthetical = label.match(/\s*\(([^()]*)\)\s*$/u);
  if (!parenthetical) return { label, badge: "" };
  const precision = parenthetical[1].match(/\b(?:BF16|FP16|FP8|NVFP4|INT8|MXFP8)\b/iu)?.[0];
  if (!precision) return { label, badge: "" };
  return {
    label: label.slice(0, parenthetical.index).trim(),
    badge: precision.toUpperCase(),
  };
}

// One button per published workflow, ordered most advanced first by
// orderWorkflowsByCapability(). The button carries the published full name as
// its tooltip and accessible name, so the shortened label never hides which
// workflow it selects.
function sourceWorkflowRowMarkup(sources, activeSourceKey) {
  if (!sources.length) {
    return '<p class="source-workflow-empty">No published workflow is available.</p>';
  }
  return sources
    .map((source) => {
      const key = sourceKey(source);
      const capability = workflowCapability(source);
      const summary = workflowPipelineSummary(source);
      const active = key === activeSourceKey;
      return `<button type="button" role="radio" class="source-workflow-option" data-source-workflow-choice
          data-source-workflow-key="${escapeHtml(key)}" data-action="select-generation-source-workflow"
          aria-checked="${active}" tabindex="${active ? "0" : "-1"}" title="${escapeHtml(source.display_name)}"
          aria-label="${escapeHtml(`${capability.label}: ${source.display_name}`)}">
          <span class="source-workflow-option-tier">${escapeHtml(capability.label)}</span>
          <strong class="source-workflow-option-name">${escapeHtml(workflowShortName(source, sources))}</strong>
          ${summary ? `<small class="source-workflow-option-meta">${escapeHtml(summary)}</small>` : ""}
        </button>`;
    })
    .join("");
}

function sourceMetadataPresentation(source) {
  const baseModel = source?.generation_source?.base_model || {};
  return {
    architecture: metadataLabel(baseModel.architecture_label || baseModel.architecture),
  };
}

function metadataLabel(value, fallback = "—") {
  const text = String(value ?? "").trim();
  if (!text) return fallback;
  return text
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .replace(/\b\w/gu, (character) => character.toUpperCase());
}

function warningText(warning) {
  if (typeof warning === "string") return warning;
  if (warning?.message && warning?.code) return `${warning.code}: ${warning.message}`;
  return warning?.message || warning?.code || JSON.stringify(warning);
}

function sourceStateMarkup(state, source) {
  const notices = [];
  const usesInstanceCatalog = state.comfyuiInstancesStatus !== undefined;
  if (!usesInstanceCatalog && state.servicesStatus === "loading") {
    notices.push(
      '<div class="source-notice" role="status">Checking generation service availability…</div>',
    );
  }
  if (!usesInstanceCatalog && state.servicesStatus === "error") {
    notices.push(
      `<div class="source-notice warning" role="status">${escapeHtml(state.servicesMessage || "Service status is temporarily unavailable; generation remains paused.")}</div>`,
    );
  }
  if (state.sourceCatalogStatus === "loading") {
    notices.push(
      `<div class="source-notice" role="status">${source ? "Refreshing published generation sources…" : "Discovering published generation sources…"}</div>`,
    );
  }
  if (state.sourceCatalogStatus === "error") {
    notices.push(
      `<div class="source-notice warning" role="status">${escapeHtml(state.sourceCatalogMessage || "Source discovery is temporarily unavailable.")}</div>`,
    );
  }
  if (state.sourceDetailLoading) {
    notices.push('<div class="source-notice" role="status">Loading the selected source interface…</div>');
  }
  if (state.sourceDetailError) {
    notices.push(`<div class="source-notice error" role="alert">${escapeHtml(state.sourceDetailError)}</div>`);
  }
  if (state.sourceCatalogStatus === "error" || state.sourceDetailError) {
    notices.push(
      '<div class="source-notice"><button type="button" class="button secondary low" data-action="retry-generation-sources">Retry generation sources</button></div>',
    );
  }
  if (source?.available === false) {
    notices.push(
      `<div class="source-notice error" role="status">${escapeHtml(source.message || "This source is unavailable and cannot generate images.")}</div>`,
    );
  }
  if (source?.cached) {
    notices.push(
      '<div class="source-notice" role="status">Using the last fully validated cached source descriptor.</div>',
    );
  }
  const warnings = Array.isArray(source?.warnings) ? source.warnings.filter(Boolean) : [];
  if (warnings.length) {
    notices.push(
      `<div class="source-notice warning" role="status"><strong>Source warning${warnings.length === 1 ? "" : "s"}</strong><ul>${warnings.map((warning) => `<li>${escapeHtml(warningText(warning))}</li>`).join("")}</ul></div>`,
    );
  }
  return notices.join("");
}

function controlEmptyStateMarkup(state, source, contract) {
  if (contract) return "";
  if (state.sourceCatalogStatus === "loading" || state.sourceDetailLoading) {
    return '<p class="empty-copy">Published controls are loading.</p>';
  }
  if (!source && !(state.sources || state.workflows || []).length) {
    return '<p class="empty-copy">No published generation sources are available.</p>';
  }
  return '<p class="empty-copy">Choose an available generation source to load its controls.</p>';
}

function collapsibleControlsMarkup(inputs, values, contract, errors, openState = {}, recentResolutions = [], state = {}, advancedMarkup = "") {
  const resolutionPair = pairedResolutionInputs(inputs, values, contract);
  const firstResolutionInput = resolutionPair
    ? inputs.find((input) => input === resolutionPair.width || input === resolutionPair.height)
    : null;
  const sections = [];
  for (const input of inputs) {
    if (resolutionPair && (input === resolutionPair.width || input === resolutionPair.height)) {
      if (input !== firstResolutionInput) continue;
      sections.push({
        key: "resolution",
        kind: "resolution",
        title: "Resolution",
        controls: [resolutionPair.width, resolutionPair.height],
        resolutionPair,
      });
      continue;
    }
    const descriptor = controlSectionDescriptor(input);
    const previous = sections.at(-1);
    // The Optional section is one section per panel: every optional control the
    // workflow declares joins it, in declaration order, wherever it sits in the
    // panel — a refinement never lands in a second section of its own.
    const optional =
      descriptor.key === OPTIONAL_SECTION.key
        ? sections.find((section) => section.key === OPTIONAL_SECTION.key)
        : null;
    if (optional) {
      optional.controls.push(input);
    } else if (previous && previous.key === descriptor.key && !previous.resolutionPair) {
      previous.controls.push(input);
    } else {
      sections.push({ ...descriptor, controls: [input] });
    }
  }
  const promptSectionIndex = sections.reduce(
    (index, section, offset) => (section.kind === "prompt" ? offset : index),
    -1,
  );
  if (promptSectionIndex !== -1) {
    sections.splice(promptSectionIndex + 1, 0, {
      key: "creative-direction",
      kind: "creative-direction",
      title: "Creative Direction",
      controls: [],
    });
  }
  const sectionOrder = (section) => {
    if (section.kind === "lora") return 0;
    if (section.kind === "seed") return 1;
    if (section.kind === "resolution") return 2;
    if (section.kind === "prompt") return 4;
    if (section.kind === "creative-direction") return 5;
    return 3;
  };
  sections.sort((first, second) => sectionOrder(first) - sectionOrder(second));
  if (advancedMarkup) {
    const promptIndex = sections.findIndex((section) => section.kind === "prompt");
    sections.splice(promptIndex === -1 ? sections.length : promptIndex, 0, { markup: advancedMarkup });
  }
  return sections
    .map((section) => {
      if (section.markup) return section.markup;
      const first = section.controls[0];
      const content =
        section.kind === "creative-direction"
          ? promptAssistantMarkup(state, values, contract)
          : section.resolutionPair
            ? pairedResolutionMarkup(
                section.resolutionPair.width,
                section.resolutionPair.height,
                values,
                contract,
                errors,
                { hideLegend: true, recentResolutions },
              )
            : section.controls
                .map((input) =>
                  controlMarkup(input, values, contract, errors, {
                    hideLabel:
                      section.kind === "prompt" ||
                      section.kind === "seed" ||
                      input.type === "image" ||
                      input.type === "resolution" ||
                      input.type === "lora_stack",
                    hideSeedSwitch: section.kind === "seed" && input === first,
                    recentResolutions,
                    loraImages: state.loraImages?.[input.id] || {},
                  }),
                )
                .join("");
      const sectionHasError = section.controls.some((input) => errors[input.id]);
      return (section.kind === "prompt" ? promptGenerationMarkup(state) : "") + controlSectionMarkup({
        key: section.key,
        title: section.title,
        required: section.controls.some((input) => input.required),
        content: content + (section.kind === "prompt" && state.latestGeneratedPrompt ? `<div class="prompt-draft-result"><small>A newer generated prompt is available. Your draft is preserved.</small><button type="button" class="button low" data-action="use-latest-prompt">Use latest prompt</button></div>` : ""),
        status: controlSectionStatus(section, values),
        // Random seeds need no input. Fixed seeds, prompts, and resolution
        // open by default; validation errors also reveal their controls.
        open:
          sectionHasError ||
          controlSectionIsOpen(
            openState,
            section.key,
            section.kind === "seed"
              ? seedFormValue(first, values[first.id]).mode !== "random"
              : section.kind === "lora" || DEFAULT_OPEN_CONTROL_SECTION_KINDS.has(section.kind),
          ),
        className: `control-section-${section.kind}`,
        actions:
          section.kind === "prompt"
            ? promptSectionActionsMarkup(first, values, contract)
            : section.kind === "lora"
              ? `<div class="prompt-field-actions control-section-actions"><button type="button" class="icon-button prompt-editor-launch" data-lora-open data-lora-control-id="${escapeHtml(first.id)}" aria-label="Open LoRA manager" title="Open LoRA manager"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 4H4v5M15 4h5v5M20 15v5h-5M4 15v5h5" /></svg></button></div>`
            : section.kind === "seed"
              ? `<div class="control-section-actions feature-section-switch">${seedSwitchMarkup(first, values[first.id], !controlPresentation(first, values, contract?.capability_states || {}).enabled, true)}</div>`
              : section.kind === "creative-direction" ? featureSwitchMarkup("auto-generate-creative-direction", "Use Creative Direction", state.autoGenerateCreativeDirection) : "",
      });
    })
    .join("");
}

// Section for the extras a workflow declares on top of its core controls — the
// upscale switch and the refinements that hang off it. Membership comes from the
// controls the active workflow declares: a workflow that declares no such control
// renders no Optional section, so nothing occupies that space in the panel.
const OPTIONAL_SECTION = { key: "optional", kind: "optional", title: "Optional" };

function isOptionalControl(input, label) {
  return /upscal/i.test(`${input.id} ${label} ${input.semantic_role || ""}`);
}

function controlSectionDescriptor(input) {
  const label = input.id === "prompt.text" && !input.semantic_role ? "Prompt" : input.label || input.id;
  if (input.type === "lora_stack") return { key: `lora-${sectionSlug(input.id)}`, kind: "lora", title: input.label || "LoRAs" };
  if (input.semantic_role === "positive_prompt" || input.id === "prompt.text") {
    return { key: "prompt", kind: "prompt", title: "Prompt" };
  }
  if (input.type === "seed" || input.semantic_role === "seed") {
    return { key: "seed", kind: "seed", title: "Seed Randomizer" };
  }
  if (input.type === "resolution") {
    return { key: "resolution", kind: "resolution", title: "Resolution" };
  }
  if (isOptionalControl(input, label)) {
    return { key: OPTIONAL_SECTION.key, kind: OPTIONAL_SECTION.kind, title: OPTIONAL_SECTION.title };
  }
  const group = String(input.group || "").trim();
  const title = group && group.toLowerCase() !== "basic" ? group : label;
  const identity = group && group.toLowerCase() !== "basic" ? group : input.id;
  return {
    key: `group-${sectionSlug(identity)}`,
    kind: "group",
    title,
  };
}

function sectionSlug(value) {
  return String(value || "controls")
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "") || "controls";
}

function controlSectionIsOpen(openState, key, defaultOpen) {
  return Object.prototype.hasOwnProperty.call(openState || {}, key)
    ? Boolean(openState[key])
    : defaultOpen;
}

// Section keys whose controls carry validation errors. Sections open while an
// error is visible; callers record these keys in the open-state map so the
// section stays open after the error is resolved instead of collapsing.
export function controlSectionKeysWithErrors(contract, errors = {}) {
  if (!contract || !Object.keys(errors).length) return [];
  const keys = new Set();
  for (const input of interfaceInputs(contract)) {
    if (errors[input.id]) keys.add(controlSectionDescriptor(input).key);
  }
  return [...keys];
}

function controlSectionStatus(section, values) {
  if (section.kind === "lora") {
    const active = (values[section.controls[0]?.id] || []).filter((entry) => entry.strength !== 0).length;
    return `${active} active`;
  }
  if (section.kind === "resolution") {
    const value = section.resolutionPair
      ? {
          width: values[section.resolutionPair.width.id],
          height: values[section.resolutionPair.height.id],
        }
      : values[section.controls[0]?.id] || {};
    const summary = resolutionSummary(value?.width, value?.height);
    return `${summary.width} × ${summary.height}`;
  }
  if (section.kind === "seed") {
    const control = section.controls[0];
    return seedFormValue(control, values[control.id]).mode === "random" ? "" : "Fixed";
  }
  return "";
}

export function imagePoolWorkers(state) {
  const instances = state.comfyuiInstances || [];
  const members = instances.filter((item) => item.in_image_pool);
  // A server that predates the pool reports only its assigned image instance.
  return members.length
    ? members
    : instances.filter((item) => item.id === state.defaultComfyuiInstanceId);
}

export function imageWorkerPoolState(state) {
  const pool = state.generationActivity?.worker_pool || state.comfyuiImagePool || null;
  const total = Number(pool?.worker_count) || 0;
  // A single-worker deployment has nothing to report and stays visually unchanged.
  if (total < 2) return null;
  const available = Math.max(0, Math.min(total, Number(pool.available_count) || 0));
  const idle = Math.max(0, Math.min(available, Number(pool.idle_count) || 0));
  return {
    total,
    available,
    idle,
    offline: total - available,
    queued: Math.max(0, Number(pool.unassigned_queued_count) || 0),
  };
}

export function imageWorkerPoolLabel(state) {
  const pool = imageWorkerPoolState(state);
  if (!pool) return "";
  const summary = pool.available === 0
    ? `No image worker available${pool.queued ? ` — ${pool.queued} waiting` : ""}`
    : pool.idle === 0
      ? `All ${pool.available} workers busy — new images queue`
      : pool.idle === pool.total
        ? `${pool.idle} workers idle`
        : `${pool.idle} of ${pool.total} workers idle`;
  return pool.offline ? `${summary} · ${pool.offline} offline` : summary;
}

export function imageWorkerPoolTooltip(state) {
  const pool = imageWorkerPoolState(state);
  if (!pool) return "";
  return [
    `${pool.idle} of ${pool.total} image workers are free for the next image.`,
    ...(state.comfyuiInstances || [])
      .filter((item) => item.in_image_pool)
      .map((item) => `${item.label}: ${item.available ? (item.busy ? "busy" : "idle") : "offline"}`),
  ].join("\n");
}

export function imageWorkerPoolMarkup(state) {
  return escapeHtml(imageWorkerPoolLabel(state));
}

function pipelineStageMarkup(id, label, active, extra = "") {
  return `<span data-pipeline-stage="${id}" class="pipeline-stage${extra}${active ? " is-active" : ""}" role="group" aria-label="${escapeHtml(label)}${active ? " (active)" : ""}">${escapeHtml(label)}</span>`;
}

export function promptPipelineMarkup(state) {
  const verified = expectationPipeline(state);
  if (verified) return verified.stages.map(([id, label, extra]) => pipelineStageMarkup(id, label, verified.active === id, extra)).join(" → ");
  const stages = [];
  // During automation the captured configuration describes the work in progress.
  const snapshot = state.autoGenerate ? state.automation?.snapshot : null;
  const promptGeneration = snapshot ? Boolean(snapshot.prompt_generation) : state.promptGeneration?.enabled;
  const assistant = snapshot ? snapshot.assistant : state.autoGenerateCreativeDirection ? state.promptAssistant : null;
  if (promptGeneration) stages.push(["prompt_generation", "Prompt generation"]);
  if (assistant) stages.push(["creative_direction", assistant.mode === "create" && !promptGeneration ? "Create" : "Refine"]);
  if (!stages.length) stages.push(["current_prompt", "Current prompt"]);
  stages.push(["image", "Image"]);
  const active = state.autoGenerate && !state.automationUnavailable &&
    !["blocked", "paused", "retrying", "completed", "off"].includes(state.autoGenerateStatus)
    ? state.automation?.progress?.active_stages || [] : [];
  return `${state.autoGenerate ? "Repeat · " : ""}${stages.map(([id, label]) =>
    `<span data-pipeline-stage="${id}" class="pipeline-stage${active.includes(id) ? " is-active" : ""}" role="group" aria-label="${label}${active.includes(id) ? " (active)" : ""}">${label}</span>`).join(" → ")}`;
}

function featureSwitchMarkup(id, label, enabled, disabled = false) {
  return `<div class="control-section-actions feature-section-switch"><label class="switch"><input id="${id}" type="checkbox" role="switch" aria-label="${label}" ${enabled ? "checked" : ""} ${disabled ? "disabled" : ""} /><span aria-hidden="true"></span><em>${enabled ? "On" : "Off"}</em></label></div>`;
}

function promptGenerationMarkup(state) {
  const selection = state.promptGeneration || {};
  const source = state.promptGeneratorSource;
  const saved = selection.sources?.[selection.active_source];
  const values = saved?.values || {};
  const sources = state.promptGeneratorSources || [];
  const runtimeError = promptRuntimeError(state);
  const missing = selection.active_source && !sources.some((item) => item.source_key === selection.active_source);
  const inputs = sortInterfaceInputs(interfaceInputs(source?.interface)).map((input) =>
    controlMarkup(input, values, source.interface, {})
      .replaceAll("data-control-id=", "data-prompt-generator-id=")
      .replaceAll("data-control-block=", "data-prompt-generator-block=")
      .replaceAll("data-control-group=", "data-prompt-generator-group=")
      .replaceAll('aria-label="Random seed"', 'aria-label="Random prompt seed"')
      .replaceAll("data-seed-mode=", "data-prompt-generator-seed-mode=")
      .replaceAll('id="control-', 'id="prompt-generator-control-')
      .replaceAll('for="control-', 'for="prompt-generator-control-'),
  ).join("");
  const content = `<div class="prompt-generation-body">
    <label class="field"><span>Prompt source</span><select id="prompt-generation-source" ${state.promptGenerationBusy ? "disabled" : ""}>
      ${missing ? `<option value="${escapeHtml(selection.active_source)}" selected disabled>Saved source unavailable</option>` : ""}
      ${sources.map((item) => `<option value="${escapeHtml(item.source_key)}" ${item.source_key === selection.active_source ? "selected" : ""} ${item.available === false ? "disabled" : ""}>${escapeHtml(item.display_name)}</option>`).join("")}
    </select></label>
    ${runtimeError ? `<p class="form-error" role="status">${escapeHtml(runtimeError)}</p>` : ""}
    <div class="prompt-generation-inputs">${inputs}</div>
    <button type="button" class="button secondary" data-action="generate-prompt" aria-live="polite" aria-atomic="true" aria-busy="${promptGenerationButtonPresentation(state).busy}" ${!source || runtimeError || state.submitting || state.promptGenerationBusy || state.pendingSubmission ? "disabled" : ""}>${generationButtonContentMarkup(promptGenerationButtonPresentation(state))}</button>
    ${state.promptGenerationError || state.promptGenerationReadError ? `<p class="form-error" role="alert">${escapeHtml(state.promptGenerationError || state.promptGenerationReadError)}</p>` : ""}
    ${state.promptGeneratorLoadError ? `<button type="button" class="button low" data-action="reload-prompt-generators">Retry prompt sources</button>` : ""}
  </div>`;
  return controlSectionMarkup({ key: "prompt-generation", title: "Prompt Generation", content,
    titleHelp: "The topmost enabled LoRA that publishes a trigger word fills Subject name; a LoRA without one is stylistic and never does. You can also edit it directly. Changing the prompt source keeps Subject name with the rest of your draft. Each batch shares one generated prompt, manual or automatic.",
    open: controlSectionIsOpen(state.controlSectionOpen, "prompt-generation", false),
    actions: featureSwitchMarkup("prompt-generation-enabled", "Use Prompt Generation", selection.enabled),
    className: "control-section-prompt-generation" });
}

export function controlSectionMarkup({
  key,
  title,
  content,
  open,
  required = false,
  status = "",
  actions = "",
  className = "",
  titleHelp = "",
  idPrefix = "",
}) {
  const slug = sectionSlug(key);
  const triggerId = `${idPrefix}control-section-${slug}-trigger`;
  const bodyId = `${idPrefix}control-section-${slug}-body`;
  return `<section class="control-section ${className} ${open ? "is-expanded" : ""}" data-control-section="${escapeHtml(key)}">
    <div class="control-section-header">
      <button type="button" class="control-section-trigger" id="${triggerId}" data-action="toggle-control-section" aria-controls="${bodyId}" aria-expanded="${open}">
        <span class="control-section-title"${titleHelp ? ` title="${escapeHtml(titleHelp)}"` : ""}>${escapeHtml(title)}${required ? '<b class="required-mark" aria-hidden="true">*</b>' : ""}</span>
        <svg class="control-section-indicator" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12h14"/><path class="control-section-indicator-vertical" d="M12 5v14"/></svg>
      </button>
      ${status ? `<span class="control-section-status" data-control-section-status="${escapeHtml(key)}">${escapeHtml(status)}</span>` : ""}
      ${actions}
    </div>
    <div class="control-section-body" id="${bodyId}" aria-labelledby="${triggerId}" aria-hidden="${!open}" ${open ? "" : "inert"}>
      <div class="control-section-clip"><div class="control-section-content">${content}</div></div>
    </div>
  </section>`;
}

function promptSectionActionsMarkup(control, values, contract) {
  if (!control) return "";
  const presentation = controlPresentation(control, values, contract?.capability_states || {});
  const disabled = !presentation.enabled;
  const id = `control-${control.id.replaceAll(/[^A-Za-z0-9_-]/g, "-")}`;
  const label = control.id === "prompt.text" && !control.semantic_role ? "Prompt" : control.label || control.id;
  return `<div class="prompt-field-actions control-section-actions">${speechButtonMarkup(id, label, disabled)}${pasteClipboardButtonMarkup(control.id, disabled)}<button type="button" class="icon-button prompt-editor-launch" data-action="open-prompt-editor" data-prompt-control-id="${escapeHtml(control.id)}" aria-label="Open focused prompt editor" title="Open focused prompt editor" ${disabled ? "disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 4H4v5M15 4h5v5M20 15v5h-5M4 15v5h5" /></svg></button></div>`;
}

function groupedControlsMarkup(inputs, values, contract, errors, options = {}) {
  const resolutionPair = pairedResolutionInputs(inputs, values, contract);
  const firstResolutionInput = resolutionPair
    ? inputs.find((input) => input === resolutionPair.width || input === resolutionPair.height)
    : null;
  let currentGroup = null;
  let markup = "";
  for (const input of inputs) {
    if (resolutionPair && (input === resolutionPair.width || input === resolutionPair.height)) {
      if (input !== firstResolutionInput) continue;
    }
    const group = String(input.group || "");
    if (group !== currentGroup) {
      if (currentGroup !== null) markup += "</section>";
      const groupHeading =
        !options.omitGroupHeadings && group && group.trim().toLowerCase() !== "basic"
          ? `<h3 class="control-group-heading">${escapeHtml(group)}</h3>`
          : "";
      markup += `<section class="control-group" data-interface-group="${escapeHtml(group)}">${groupHeading}`;
      currentGroup = group;
    }
    markup +=
      resolutionPair && input === firstResolutionInput
        ? pairedResolutionMarkup(resolutionPair.width, resolutionPair.height, values, contract, errors)
        : controlMarkup(input, values, contract, errors);
  }
  if (currentGroup !== null) markup += "</section>";
  return markup;
}

function pairedResolutionInputs(inputs, values, contract) {
  const visible = inputs.filter((input) => controlPresentation(input, values, contract?.capability_states || {}).visible);
  const widths = visible.filter((input) => input.type === "integer" && input.semantic_role === "width");
  const heights = visible.filter((input) => input.type === "integer" && input.semantic_role === "height");
  return widths.length === 1 && heights.length === 1 ? { width: widths[0], height: heights[0] } : null;
}

function presetMarkup(presets, selected) {
  return `<label class="field compact"><span>Preset</span><select id="preset-select"><option value="">Workflow defaults</option>${presets
    .map(
      (preset) =>
        `<option value="${escapeHtml(preset.id)}" ${selected === preset.id ? "selected" : ""}>${escapeHtml(preset.label)}</option>`,
    )
    .join("")}</select></label>`;
}

export function controlMarkup(control, values, contract, errors = {}, options = {}) {
  const presentation = controlPresentation(
    control,
    values,
    contract?.capability_states || {},
  );
  if (!presentation.visible) return "";
  const id = `${options.idPrefix || ""}control-${control.id.replaceAll(/[^A-Za-z0-9_-]/g, "-")}`;
  const value = values[control.id];
  const disabled = Boolean(options.disabled) || !presentation.enabled;
  const required = presentation.required;
  const error = errors[control.id];
  const label = control.id === "prompt.text" && !control.semantic_role ? "Prompt" : control.label || control.id;
  const isPrompt = control.semantic_role === "positive_prompt" || control.id === "prompt.text";
  const errorId = error || options.liveErrors ? `${id}-error` : null;
  const describedBy = errorId || "";
  const shared = `data-control-id="${escapeHtml(control.id)}" ${disabled ? "disabled" : ""} ${required ? 'required aria-required="true"' : ""} ${error ? 'aria-invalid="true"' : ""} ${describedBy ? `aria-describedby="${describedBy}"` : ""}`;
  const common = `id="${id}" ${shared}${options.hideLabel && isPrompt ? ` aria-label="${escapeHtml(label)}"` : ""}`;
  const labelContent = `${escapeHtml(label)}${required ? '<b class="required-mark" aria-hidden="true">*</b>' : ""}`;
  let input = "";
  let field = "";
  switch (control.type) {
    case "lora_stack":
      input = loraStackMarkup(control, value, options.loraImages || {}, { editable: true, disabled });
      field = options.hideLabel ? input : `<fieldset class="field semantic-fieldset"><legend>${labelContent}</legend>${input}</fieldset>`;
      break;
    case "multiline_string":
      input = `<textarea ${common} rows="${escapeHtml(control.ui?.rows || (control.id === "prompt.text" ? 10 : 3))}">${escapeHtml(value ?? "")}</textarea>`;
      break;
    case "string":
      input =
        control.semantic_role === "positive_prompt"
          ? `<textarea ${common} rows="${escapeHtml(control.ui?.rows || 10)}">${escapeHtml(value ?? "")}</textarea>`
          : `<input ${common} type="text" value="${escapeHtml(value ?? "")}" />`;
      break;
    case "integer":
      input = `<input ${common} type="number" value="${escapeHtml(value ?? "")}" min="${escapeHtml(controlConstraint(control, "minimum") ?? "")}" max="${escapeHtml(controlConstraint(control, "maximum") ?? "")}" step="${escapeHtml(controlConstraint(control, "step") ?? (control.type === "integer" ? 1 : "any"))}" />`;
      break;
    case "number": {
      const minimum = controlConstraint(control, "minimum");
      const maximum = controlConstraint(control, "maximum");
      const step = controlConstraint(control, "step") ?? "any";
      const exact = `<input ${common} data-number-entry type="number" value="${escapeHtml(value ?? "")}" min="${escapeHtml(minimum ?? "")}" max="${escapeHtml(maximum ?? "")}" step="${escapeHtml(step)}" aria-label="${escapeHtml(label)}" />`;
      if (
        minimum !== undefined &&
        minimum !== null &&
        minimum !== "" &&
        maximum !== undefined &&
        maximum !== null &&
        maximum !== "" &&
        Number.isFinite(Number(minimum)) &&
        Number.isFinite(Number(maximum)) &&
        Number(maximum) > Number(minimum)
      ) {
        input = `<div class="number-control"><input id="${id}-slider" ${shared} data-number-slider type="range" value="${escapeHtml(value ?? minimum)}" min="${escapeHtml(minimum)}" max="${escapeHtml(maximum)}" step="${escapeHtml(step)}" aria-label="${escapeHtml(label)} slider" />${exact}</div>`;
        field = `<fieldset class="field semantic-fieldset" ${describedBy ? `aria-describedby="${describedBy}"` : ""}><legend>${labelContent}</legend>${input}</fieldset>`;
      } else {
        input = exact;
      }
      break;
    }
    case "seed":
      input = seedMarkup(control, value, common, disabled, options.hideSeedSwitch);
      field = `<fieldset class="field semantic-fieldset" ${describedBy ? `aria-describedby="${describedBy}"` : ""}><legend${options.hideLabel ? ' class="visually-hidden"' : ""}>${labelContent}</legend>${input}</fieldset>`;
      break;
    case "boolean":
      input = `<label class="switch"><input ${common} aria-labelledby="${id}-label" type="checkbox" ${value ? "checked" : ""} /><span aria-hidden="true"></span><em>${value ? "On" : "Off"}</em></label>`;
      field = `<div class="field"><span id="${id}-label">${labelContent}</span>${input}</div>`;
      break;
    case "enum":
    case "asset_selector":
      input = `<select ${common}>${optionValues(control)
        .map(
          (option) =>
            `<option value="${escapeHtml(option.value)}" ${option.value === value ? "selected" : ""}>${escapeHtml(option.label)}</option>`,
        )
        .join("")}</select>`;
      break;
    case "choice": {
      const options = optionValues(control);
      const selected = options.some((option) => option.value === value) ? value : control.default;
      input = `<select ${common}>${options
        .map(
          (option) =>
            `<option value="${escapeHtml(option.value)}" ${option.value === selected ? "selected" : ""}>${escapeHtml(option.label)}</option>`,
        )
        .join("")}</select>`;
      break;
    }
    case "image_upload":
    case "mask_upload":
      input = uploadMarkup(control, value, common);
      field = `<div class="field"><label for="${id}">${labelContent}</label>${input}</div>`;
      break;
    case "image":
      input = imageInputMarkup(control, value, common, id, disabled);
      field = `<fieldset class="field semantic-fieldset" ${describedBy ? `aria-describedby="${describedBy}"` : ""}><legend${options.hideLabel ? ' class="visually-hidden"' : ""}>${labelContent}</legend>${input}</fieldset>`;
      break;
    case "resolution":
      input = resolutionMarkup(control, value, disabled, required, error, describedBy, id, {
        recentResolutions: options.recentResolutions,
      });
      field = `<fieldset class="field semantic-fieldset" ${describedBy ? `aria-describedby="${describedBy}"` : ""}><legend${options.hideLabel ? ' class="visually-hidden"' : ""}>${labelContent}</legend>${input}</fieldset>`;
      break;
    case "array":
    case "output_role_set":
      input = `<textarea ${common} rows="3" data-json-control="true">${escapeHtml(JSON.stringify(value ?? []))}</textarea>`;
      break;
    case "object":
      input = `<textarea ${common} rows="4" data-json-control="true">${escapeHtml(JSON.stringify(value ?? {}, null, 2))}</textarea>`;
      break;
    default:
      input = `<p class="control-unavailable">Unsupported semantic control.</p>`;
      field = `<div class="field"><span>${labelContent}</span>${input}</div>`;
  }
  if (!field) {
    field = isPrompt
      ? options.hideLabel
        ? `<div class="field prompt-field prompt-field-section-content">${input}</div>`
        : `<div class="field prompt-field"><div class="prompt-field-heading"><label for="${id}">${labelContent}</label><div class="prompt-field-actions">${speechButtonMarkup(id, label, disabled)}${pasteClipboardButtonMarkup(control.id, disabled)}<button type="button" class="icon-button prompt-editor-launch" data-action="open-prompt-editor" data-prompt-control-id="${escapeHtml(control.id)}" aria-label="Open focused prompt editor" title="Open focused prompt editor" ${disabled ? "disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 4H4v5M15 4h5v5M20 15v5h-5M4 15v5h5" /></svg></button></div></div>${input}</div>`
      : `<label class="field" for="${id}"><span>${labelContent}</span>${input}</label>`;
  }
  return `<div class="control-block ${disabled ? "is-disabled" : ""}" data-control-block="${escapeHtml(control.id)}" data-control-group="${escapeHtml(control.group || "")}">
    ${field}
    ${errorId ? `<p class="field-error" id="${errorId}" data-control-error="${escapeHtml(control.id)}" role="alert">${escapeHtml(error || "")}</p>` : ""}
  </div>`;
}

function controlConstraint(control, name) {
  return control?.[name] ?? control?.constraints?.[name];
}

function seedSwitchMarkup(control, value, disabled, inHeader = false) {
  const random = seedFormValue(control, value).mode === "random";
  const switchDisabled = disabled || !seedAllowsRandom(control);
  return `<label class="switch">
      <input type="checkbox" data-seed-mode="${escapeHtml(control.id)}" aria-label="Random seed" ${random ? "checked" : ""} ${switchDisabled ? "disabled" : ""} />
      <span aria-hidden="true"></span>
      <em>${inHeader ? (random ? "On" : "Off") : (random ? "Random" : "Fixed")}</em>
    </label>`;
}

function seedMarkup(control, value, common, disabled, hideSwitch = false) {
  const seed = seedFormValue(control, value);
  const random = seed.mode === "random";
  return `<div class="seed-control">
    ${hideSwitch ? "" : seedSwitchMarkup(control, value, disabled)}
    <input ${common} type="text" inputmode="numeric" pattern="-?[0-9]*" value="${escapeHtml(seed.value)}" ${random ? "disabled" : ""} data-minimum="${escapeHtml(controlConstraint(control, "minimum") ?? "")}" data-maximum="${escapeHtml(controlConstraint(control, "maximum") ?? "")}" aria-label="${escapeHtml(control.label)} value" />
  </div>`;
}

function uploadMarkup(control, value, common) {
  const kind = control.type === "mask_upload" ? "masks" : "images";
  return `<div class="upload-control">
    <input ${common} type="file" accept="image/*" data-upload-kind="${kind}" />
    ${value ? `<div class="upload-chip"><img src="/api/uploads/${escapeHtml(value)}/content" alt="Selected ${escapeHtml(control.label)}" /><span>Uploaded asset selected</span><button type="button" class="button low" data-clear-upload="${escapeHtml(control.id)}">Remove</button></div>` : ""}
  </div>`;
}

function imageInputMarkup(control, value, common, id, disabled) {
  const selection = value && typeof value === "object" ? value : value ? { asset_id: value } : null;
  const assetId = selection?.asset_id || "";
  const previewUrl =
    selection?.preview_url ||
    (assetId ? `/api/uploads/${encodeURIComponent(assetId)}/content` : "");
  const accept = Array.isArray(control.media?.accepted_mime_types)
    ? control.media.accepted_mime_types.join(",")
    : "image/png,image/jpeg,image/webp";
  const dimensions =
    selection?.width && selection?.height
      ? `${selection.width} × ${selection.height}`
      : "Ready to generate";
  const selected = assetId
    ? `<div class="image-input-selection"><img src="${escapeHtml(previewUrl)}" alt="Selected ${escapeHtml(control.label || control.id)}" /><div class="image-input-details"><strong>${escapeHtml(selection.name || "Image selected")}</strong><span>${escapeHtml(dimensions)}</span></div></div>`
    : `<div class="image-input-empty"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M5 15v4h14v-4" /></svg><strong>Drop an image here</strong><span>From your computer or the gallery</span></div>`;
  return `<div class="image-input-dropzone ${assetId ? "has-selection" : ""}" data-image-drop-control="${escapeHtml(control.id)}" data-max-bytes="${escapeHtml(control.media?.max_bytes || "")}" data-max-width="${escapeHtml(control.media?.max_width || "")}" data-max-height="${escapeHtml(control.media?.max_height || "")}" data-accepted-mime-types="${escapeHtml(accept)}" ${disabled ? 'aria-disabled="true"' : ""}>
    ${selected}
    <div class="image-input-actions ${assetId ? "" : "is-single"}">
      <label class="button secondary image-input-browse" for="${id}">Browse<input ${common} class="visually-hidden" type="file" accept="${escapeHtml(accept)}" data-upload-kind="reference-images" data-image-input="true" /></label>
      ${assetId ? `<button type="button" class="button low image-input-remove" data-clear-upload="${escapeHtml(control.id)}" ${disabled ? "disabled" : ""}>Remove</button>` : ""}
    </div>
  </div>`;
}

export function recentResolutionsMarkup(recents, currentValue) {
  const entries = (Array.isArray(recents) ? recents : []).filter(
    (entry) =>
      Number.isFinite(Number(entry?.width)) &&
      Number.isFinite(Number(entry?.height)) &&
      Number(entry.width) > 0 &&
      Number(entry.height) > 0,
  );
  if (!entries.length) return "";
  const badges = entries
    .map((entry) => {
      const width = Number(entry.width);
      const height = Number(entry.height);
      const ratio = resolutionSummary(width, height).aspectRatio;
      const isCurrent =
        Number.isFinite(Number(currentValue?.width)) &&
        Number(currentValue.width) === width &&
        Number.isFinite(Number(currentValue?.height)) &&
        Number(currentValue.height) === height;
      return `<span class="resolution-recent-badge${isCurrent ? " is-current" : ""}" data-resolution-recent-value="${width}x${height}">
      <button type="button" class="resolution-recent-apply" data-action="apply-resolution-recent" data-resolution-recent-value="${width}x${height}" aria-label="Use recent resolution ${width} by ${height} pixels">
        ${width} × ${height}<i class="resolution-recent-ratio">${escapeHtml(ratio)}</i>
      </button>
      <button type="button" class="resolution-recent-remove" data-action="remove-resolution-recent" aria-label="Remove ${width} by ${height} from recent resolutions">✕</button>
    </span>`;
    })
    .join("\n    ");
  return `<div class="resolution-recent" data-resolution-recent>\n    ${badges}\n  </div>`;
}

function resolutionMarkup(control, value, disabled, required, error, describedBy, id, options = {}) {
  const base = `data-control-id="${escapeHtml(control.id)}" ${disabled ? "disabled" : ""} ${required ? 'required aria-required="true"' : ""} ${error ? 'aria-invalid="true"' : ""} ${describedBy ? `aria-describedby="${describedBy}"` : ""}`;
  const limits = resolutionConstraints(control);
  const grid = resolutionGridConstraints(control);
  const canvas = resolutionCanvasMarkup({ controlId: control.id, value, grid, disabled });
  return `<div class="resolution-editor">
    ${recentResolutionsMarkup(options.recentResolutions, value)}
    <div class="resolution-preview">${canvas}</div>
    <div class="resolution-control">
      <label for="${id}-width"><span>Width</span><input id="${id}-width" ${base} data-resolution-part="width" type="number" value="${value?.width ?? ""}" min="${limits.minimumWidth ?? ""}" max="${limits.maximumWidth ?? ""}" step="${limits.widthStep}" /></label>
      <label for="${id}-height"><span>Height</span><input id="${id}-height" ${base} data-resolution-part="height" type="number" value="${value?.height ?? ""}" min="${limits.minimumHeight ?? ""}" max="${limits.maximumHeight ?? ""}" step="${limits.heightStep}" /></label>
    </div>
    <div class="resolution-preset">${resolutionPresetChoiceMarkup(value)}</div>
    ${resolutionSummaryMarkup(value)}
  </div>`;
}

export function pairedResolutionMarkup(widthControl, heightControl, values, contract, errors, options = {}) {
  const capabilityStates = contract?.capability_states || {};
  const widthPresentation = controlPresentation(widthControl, values, capabilityStates);
  const heightPresentation = controlPresentation(heightControl, values, capabilityStates);
  const disabled = Boolean(options.disabled) || !widthPresentation.enabled || !heightPresentation.enabled;
  if (options.disabled) { widthPresentation.enabled = false; heightPresentation.enabled = false; }
  const required = widthPresentation.required || heightPresentation.required;
  const widthError = errors[widthControl.id];
  const heightError = errors[heightControl.id];
  const widthId = `${options.idPrefix || ""}control-${widthControl.id.replaceAll(/[^A-Za-z0-9_-]/g, "-")}`;
  const heightId = `${options.idPrefix || ""}control-${heightControl.id.replaceAll(/[^A-Za-z0-9_-]/g, "-")}`;
  const widthErrorId = widthError || options.liveErrors ? `${widthId}-error` : null;
  const heightErrorId = heightError || options.liveErrors ? `${heightId}-error` : null;
  const describedBy = [widthErrorId, heightErrorId].filter(Boolean).join(" ");
  const grid = resolutionGridConstraints({
    constraints: {
      maximum_width: controlConstraint(widthControl, "maximum"),
      maximum_height: controlConstraint(heightControl, "maximum"),
    },
  });
  const value = { width: values[widthControl.id], height: values[heightControl.id] };
  const canvas = resolutionCanvasMarkup({
    widthId: widthControl.id,
    heightId: heightControl.id,
    value,
    grid,
    disabled,
  });
  const widthInput = pairedResolutionInputMarkup(
    widthControl,
    "width",
    value.width,
    widthPresentation,
    widthError,
    widthErrorId,
    widthId,
  );
  const heightInput = pairedResolutionInputMarkup(
    heightControl,
    "height",
    value.height,
    heightPresentation,
    heightError,
    heightErrorId,
    heightId,
  );
  return `<div class="control-block ${disabled ? "is-disabled" : ""}" data-resolution-pair-block="${escapeHtml(`${widthControl.id}:${heightControl.id}`)}" data-control-group="${escapeHtml(widthControl.group || heightControl.group || "")}">
    <fieldset class="field semantic-fieldset" ${options.disabled ? "disabled" : ""} ${describedBy ? `aria-describedby="${describedBy}"` : ""}>
      <legend${options.hideLegend ? ' class="visually-hidden"' : ""}>Resolution${required ? '<b class="required-mark" aria-hidden="true">*</b>' : ""}</legend>
      <div class="resolution-editor">
        ${recentResolutionsMarkup(options.recentResolutions, value)}
        <div class="resolution-preview">${canvas}</div>
        <div class="resolution-control">
          ${widthInput}
          ${heightInput}
        </div>
        <div class="resolution-preset">${resolutionPresetChoiceMarkup(value)}</div>
        ${resolutionSummaryMarkup(value)}
      </div>
    </fieldset>
  </div>`;
}

function pairedResolutionInputMarkup(
  control,
  axis,
  value,
  presentation,
  error,
  errorId,
  id,
) {
  const describedBy = errorId || "";
  const required = presentation.required;
  const label = control.label || (axis === "width" ? "Width" : "Height");
  return `<div class="resolution-axis-field" data-control-block="${escapeHtml(control.id)}">
    <label for="${id}"><span>${escapeHtml(label)}</span><input id="${id}" data-control-id="${escapeHtml(control.id)}" data-resolution-axis="${axis}" type="number" value="${escapeHtml(value ?? "")}" min="${escapeHtml(controlConstraint(control, "minimum") ?? "")}" max="${escapeHtml(controlConstraint(control, "maximum") ?? "")}" step="${escapeHtml(controlConstraint(control, "step") ?? 1)}" ${presentation.enabled ? "" : "disabled"} ${required ? 'required aria-required="true"' : ""} ${error ? 'aria-invalid="true"' : ""} ${describedBy ? `aria-describedby="${describedBy}"` : ""} /></label>
    ${errorId ? `<p class="field-error" id="${errorId}" data-control-error="${escapeHtml(control.id)}" role="alert">${escapeHtml(error || "")}</p>` : ""}
  </div>`;
}

function resolutionCanvasMarkup({ controlId = null, widthId = null, heightId = null, value, grid, disabled }) {
  const summary = resolutionSummary(value?.width, value?.height);
  const positionX = resolutionPosition(summary.width, grid.minimumWidth, grid.maximumWidth);
  const positionY = resolutionPosition(summary.height, grid.minimumHeight, grid.maximumHeight);
  const gridStepX = (grid.widthStep / (grid.maximumWidth - grid.minimumWidth)) * 100;
  const gridStepY = (grid.heightStep / (grid.maximumHeight - grid.minimumHeight)) * 100;
  const disabledAttribute = disabled ? "disabled" : "";
  const identity = controlId
    ? `data-control-id="${escapeHtml(controlId)}"`
    : `data-resolution-width-id="${escapeHtml(widthId)}" data-resolution-height-id="${escapeHtml(heightId)}"`;
  return `<div class="resolution-canvas" data-resolution-grid ${identity} data-resolution-disabled="${disabled}" data-resolution-min-width="${grid.minimumWidth}" data-resolution-max-width="${grid.maximumWidth}" data-resolution-min-height="${grid.minimumHeight}" data-resolution-max-height="${grid.maximumHeight}" data-resolution-width-step="${grid.widthStep}" data-resolution-height-step="${grid.heightStep}" style="--resolution-x: ${positionX}%; --resolution-y: ${positionY}%; --resolution-x-mid: ${positionX / 2}%; --resolution-y-mid: ${positionY / 2}%; --resolution-grid-step-x: ${gridStepX}%; --resolution-grid-step-y: ${gridStepY}%; --resolution-canvas-aspect: ${grid.maximumWidth - grid.minimumWidth} / ${grid.maximumHeight - grid.minimumHeight};" aria-label="Resolution grid from ${grid.minimumWidth} by ${grid.minimumHeight} to ${grid.maximumWidth} by ${grid.maximumHeight}">
      <div class="resolution-selection" aria-hidden="true"></div>
      <button type="button" class="resolution-handle resolution-handle-both" data-resolution-handle="both" ${disabledAttribute} aria-label="Adjust width and height. ${summary.width} by ${summary.height} pixels. Use the arrow keys."></button>
      <button type="button" class="resolution-handle resolution-handle-width" data-resolution-handle="width" ${disabledAttribute} aria-label="Adjust width. ${summary.width} pixels. Use the left and right arrow keys."></button>
      <button type="button" class="resolution-handle resolution-handle-height" data-resolution-handle="height" ${disabledAttribute} aria-label="Adjust height. ${summary.height} pixels. Use the up and down arrow keys."></button>
    </div>`;
}

function resolutionSummaryMarkup(value) {
  const summary = resolutionSummary(value?.width, value?.height);
  return `<p class="resolution-summary" data-resolution-summary aria-live="polite">${summary.text}</p>`;
}

function resolutionPosition(value, minimum, maximum) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || maximum <= minimum) return 0;
  return Math.max(0, Math.min(100, ((numeric - minimum) / (maximum - minimum)) * 100));
}

function optionValues(control) {
  if (control.type === "choice") {
    return (control.choices || []).map((item) => ({
      value: item.value,
      label: item.label,
    }));
  }
  const values = control.options?.resolved_values || control.options?.values || [];
  return values.map((item) =>
    typeof item === "object" ? { value: item.value, label: item.label || item.value } : { value: item, label: item },
  );
}

export const PROMPT_INSTRUCTIONS_HINTS = {
  refine: "Your prompt is added after these instructions, then the Creative Direction.",
  create: "Your Creative Direction is added after these instructions.",
};

function promptInstructionsMarkup(id, assistant = {}) {
  const mode = assistant.mode === "create" ? "create" : "refine";
  const instructions = assistant.instructionOverrides?.[mode] ??
    assistant.defaultInstructions?.[mode] ?? "";
  const ready = typeof assistant.defaultInstructions?.[mode] === "string";
  return `<details class="prompt-preprocessor">
    <summary id="${id}-summary"><span id="${id}-label" data-instructions-mode-hint title="${escapeHtml(PROMPT_INSTRUCTIONS_HINTS[mode])}">Prompt pre-processor</span><svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="m7 4 6 6-6 6" /></svg></summary>
    <div class="prompt-preprocessor-content">
      <p class="prompt-preprocessor-context" data-instructions-mode-label>${mode === "create" ? "Instructions for a new prompt" : "Instructions for refining your prompt"}</p>
      <textarea id="${id}" data-prompt-instructions data-instructions-mode="${mode}" rows="8" maxlength="8000" required aria-labelledby="${id}-label" placeholder="Loading default instructions…" ${ready ? "" : "disabled"}>${escapeHtml(instructions)}</textarea>
      <div class="prompt-preprocessor-tools"><button type="button" class="button low" data-action="reset-prompt-instructions" ${ready ? "" : "disabled"}><svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M3.5 8a6.5 6.5 0 1 1 .7 6M3.5 3.5V8H8" /></svg>Reset to default</button></div>
    </div>
  </details>`;
}

function promptAssistantMarkup(state = {}, values = {}, contract = null) {
  const expectations = expectationPanelPresentation(state);
  const promptInput = positivePromptInput(contract) || interfaceInputs(contract).find((input) => input.id === "prompt.text");
  const check = state.expectationCheck;
  const composeDisabled = checkIsActive(check) || state.expectationCheckStarting;
  return `<section class="prompt-assistant" id="prompt-assistant" aria-label="Creative Direction">
    <div class="assistant-body">
      ${promptInstructionsMarkup("prompt-assistant-instructions")}
      ${promptAssistantModelMarkup("prompt-assistant-model", state.promptAssistant)}
      ${speechTextareaMarkup("creative-direction", "Creative Direction", "", 3)}
      ${creativeDirectionWarningMarkup("creative-direction", "")}
      <div class="prompt-assistant-mode-options" role="radiogroup" aria-label="Creative Direction action"><label><input type="radio" name="assistant-mode" value="refine" checked /> Refine Current Prompt</label><label><input type="radio" name="assistant-mode" value="create" ${state.promptGeneration?.enabled ? "disabled" : ""} /> New Prompt from Creative Direction</label></div>
      ${thinkingModeMarkup("prompt-assistant-thinking-mode", state.promptAssistant)}
      ${expectationsMarkup(state)}
      ${promptAssistantModelNoticeMarkup(state.promptAssistant)}
      <button type="button" class="button secondary" data-action="compose-prompt" ${composeDisabled ? "disabled" : ""}>${escapeHtml(expectations.composeLabel)}</button>
      ${expectationStatusMarkup(check, { dismissed: Boolean(check?.id) && state.expectationStatusDismissedId === check.id, currentPrompt: promptInput ? values?.[promptInput.id] ?? null : null })}
      <p id="prompt-assistant-notice" class="prompt-assistant-notice" role="status" hidden></p>
      <p id="prompt-assistant-error" class="prompt-assistant-error" role="alert" hidden></p>
    </div>
  </section>`;
}

// The LLM Router chooses the model per request. When nothing published is attested for NSFW the
// assistant answers on a fallback; the backend words that as the attestation gap it is (§4), and
// this shows it verbatim where the user composes.
export function promptAssistantModelNotice(assistant = {}) {
  const router = assistant?.router;
  if (!router || typeof router !== "object") return "";
  if (router.state === "waiting" || router.fallback || router.vision_fallback) return String(router.notice || "");
  return "";
}

export function promptAssistantModelNoticeMarkup(assistant = {}) {
  const notice = promptAssistantModelNotice(assistant);
  return `<p class="prompt-assistant-model-notice" data-prompt-assistant-model role="status" ${notice ? "" : "hidden"}>${escapeHtml(notice)}</p>`;
}

function assistantModelName(service) {
  return String(service)
    .replace(/[-_]+/gu, " ")
    .trim()
    .replace(/\b\p{L}/gu, (character) => character.toUpperCase());
}

function assistantModelHint(entry) {
  const hints = [entry?.vision ? "Reads images" : "Text only"];
  // The router's `nsfw` is an attestation of abliteration, not a forecast of behaviour, so the
  // hint says what has been attested rather than what the model is expected to do.
  if (entry?.nsfw === true) hints.push("Attested for NSFW directions");
  else if (entry?.nsfw === false) hints.push("Not attested for NSFW");
  if (typeof entry?.context_window === "number" && entry.context_window > 0) {
    hints.push(`${Math.round(entry.context_window / 1024)}K context`);
  }
  return hints.join(" · ");
}

function assistantModelOptionMarkup(value, text, selected, hint, disabled = false) {
  return `<option value="${escapeHtml(value)}"${disabled ? " disabled" : ""}${
    selected ? " selected" : ""
  }${hint ? ` title="${escapeHtml(hint)}"` : ""}>${escapeHtml(text)}</option>`;
}

// Which model Creative Direction asks the LLM Router to answer with. Automatic is this
// application's own capability choice and what every account uses until it picks otherwise; the
// rest of the list is the catalog the router is publishing right now, in the router's own order.
// The router replaces its catalog when a model appears or goes away, so this list follows it
// without a reload — and a saved choice the router stopped publishing stays listed and disabled
// rather than looking like the model changed by itself.
// A catalog entry answers to its own service ID and to the aliases the router publishes with it:
// the router carries a service ID across configuration changes, so an account that named one of
// those names is being served by that entry and the list must say so.
function assistantModelEntry(models, value) {
  if (!value) return undefined;
  return models.find(
    (entry) =>
      entry?.service === value || (Array.isArray(entry?.aliases) ? entry.aliases : []).includes(value),
  );
}

// The list value a stored choice selects: the service the router publishes for it today, or the
// stored choice itself while no entry answers to it.
export function assistantModelChoice(assistant = {}, value = assistant.pinnedModel) {
  const models = Array.isArray(assistant.models) ? assistant.models : [];
  const chosen = typeof value === "string" ? value.trim() : "";
  if (!chosen || chosen === "auto") return "";
  const entry = assistantModelEntry(models, chosen);
  return entry && typeof entry.service === "string" ? entry.service : chosen;
}

export function promptAssistantModelOptionsMarkup(assistant = {}) {
  const models = Array.isArray(assistant.models) ? assistant.models : [];
  const aliases = (entry) => (Array.isArray(entry?.aliases) ? entry.aliases : []);
  const label = (entry) => String(entry?.label || entry?.service || "");
  const stored =
    typeof assistant.pinnedModel === "string" ? assistant.pinnedModel.trim() : "";
  const chosen = assistantModelChoice(assistant);
  const router = assistant.router && typeof assistant.router === "object" ? assistant.router : {};
  const named = (value) => (typeof value === "string" && value ? value : "");
  // What "Automatic" means is the model this application would choose by itself, which is not the
  // service being served while the account's own choice is honoured.
  const automatic = named(router.automatic_service) || named(router.service);
  const automaticEntry = assistantModelEntry(models, automatic);
  const options = [
    assistantModelOptionMarkup(
      "",
      automatic
        ? `Automatic — ${label(automaticEntry) || assistantModelName(automatic)} (recommended)`
        : "Automatic (recommended)",
      !chosen,
      "The model this application chooses for each request",
    ),
  ];
  const published = new Set();
  for (const entry of models) {
    const service = typeof entry?.service === "string" ? entry.service : "";
    if (!service || published.has(service)) continue;
    published.add(service);
    const unavailable = entry?.available === false;
    options.push(
      assistantModelOptionMarkup(
        service,
        `${label(entry) || assistantModelName(service)}${unavailable ? " (unavailable)" : ""}`,
        chosen === service,
        unavailable ? "Not available on the LLM Router right now" : assistantModelHint(entry),
        unavailable,
      ),
    );
  }
  if (stored && !published.has(chosen)) {
    options.push(
      assistantModelOptionMarkup(
        stored,
        `${assistantModelName(stored)} (not in the current catalog)`,
        true,
        "The LLM Router is not publishing this model right now; it answers again when it returns.",
        true,
      ),
    );
  }
  return options.join("");
}

export function promptAssistantModelMarkup(id, assistant = {}) {
  // No catalog yet means nothing to offer besides Automatic: the router has not told this
  // application what it publishes. The list appears with the first catalog the subscriber sees.
  const published = Array.isArray(assistant.models) && assistant.models.length > 0;
  // `.field` is how this control panel states a choice: the label above the control and the
  // control as wide as the column, whatever the option text it carries.
  return `<label class="field"><span>Model</span><select id="${id}" data-prompt-assistant-model-select${
    published ? "" : " disabled"
  }>${promptAssistantModelOptionsMarkup(assistant)}</select></label>`;
}

function thinkingModeMarkup(id, assistant = {}) {
  return `<label class="prompt-assistant-thinking-option"><input id="${id}" type="checkbox" ${assistant.think !== false ? "checked" : ""} /> Thinking mode</label>`;
}

export function promptEditorMarkup(controlId, label, value, promptAssistant = {}) {
  const text = String(value ?? "");
  const words = text.trim() ? text.trim().split(/\s+/u).length : 0;
  const assistantMode = promptAssistant.mode === "create" ? "create" : "refine";
  const creativeDirection = String(promptAssistant.creativeDirection ?? "");
  const assistantAvailable = promptAssistant.available !== false;
  return `<form class="dialog-frame prompt-editor-frame" method="dialog">
    <header class="dialog-header prompt-editor-header">
      <div><h2 id="prompt-editor-title">Focused prompt editor</h2><p>Review and refine ${escapeHtml(label || "your prompt")} in a dedicated workspace.</p></div>
      <button type="button" class="icon-button prompt-editor-close" data-action="cancel-prompt-editor" aria-label="Cancel prompt editing" title="Cancel prompt editing"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
    </header>
    <div class="prompt-editor-content">
      <div class="prompt-editor-toolbar">
        <div class="prompt-editor-stats" aria-label="Draft statistics"><span data-prompt-word-count>${words.toLocaleString()} ${words === 1 ? "word" : "words"}</span><span aria-hidden="true">·</span><span data-prompt-character-count>${text.length.toLocaleString()} ${text.length === 1 ? "character" : "characters"}</span></div>
        <div class="prompt-editor-tools">
          ${speechButtonMarkup("prompt-editor-textarea", "Prompt editor")}
          <button type="button" class="button low" data-action="paste-prompt-editor-text" title="Replace with clipboard contents">Paste</button>
          <button type="button" class="button low" data-action="select-prompt-editor-text">Select all</button>
          <button type="button" class="button low" data-action="clear-prompt-editor-text">Clear</button>
        </div>
      </div>
      <textarea id="prompt-editor-textarea" data-prompt-editor-input data-prompt-control-id="${escapeHtml(controlId)}" aria-label="Prompt editor" spellcheck="true" autocapitalize="sentences">${escapeHtml(text)}</textarea>
      <section class="prompt-editor-assistant" aria-label="Creative Direction">
        <div class="prompt-editor-assistant-controls">
          ${promptInstructionsMarkup("prompt-editor-instructions", promptAssistant)}
          ${promptAssistantModelMarkup("prompt-editor-model", promptAssistant)}
          ${speechTextareaMarkup("prompt-editor-creative-direction", "Creative Direction", creativeDirection, 3)}
          ${creativeDirectionWarningMarkup("prompt-editor-creative-direction", creativeDirection)}
          <div class="prompt-editor-assistant-action-row">
            <div class="prompt-editor-assistant-options"><div class="prompt-editor-assistant-mode-options" role="radiogroup" aria-label="Creative Direction action"><label><input type="radio" name="prompt-editor-assistant-mode" value="refine" ${assistantMode === "refine" ? "checked" : ""} /> Refine Current Prompt</label><label><input type="radio" name="prompt-editor-assistant-mode" value="create" ${promptAssistant.promptGenerationEnabled ? "disabled " : ""}${assistantMode === "create" ? "checked" : ""} /> New Prompt from Creative Direction</label></div></div>
          </div>
          ${thinkingModeMarkup("prompt-editor-thinking-mode", promptAssistant)}
          ${promptAssistantModelNoticeMarkup(promptAssistant)}
          <div class="prompt-editor-compose-actions"><button type="button" class="button secondary" data-action="compose-prompt-editor" ${assistantAvailable && !promptAssistant.composeDisabled ? "" : "disabled"}>${escapeHtml(promptAssistant.composeLabel || "Apply Creative Direction")}</button></div>
          <p id="prompt-editor-assistant-error" class="prompt-assistant-error" role="alert" hidden></p>
          <p id="prompt-editor-assistant-notice" class="prompt-assistant-notice" role="status" hidden></p>
        </div>
      </section>
      <p class="prompt-editor-hint"><kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd> applies the draft.</p>
    </div>
    <footer class="dialog-actions">
      <button type="button" class="button secondary" data-action="cancel-prompt-editor">Cancel</button>
      <button type="button" class="button primary" data-action="apply-prompt-editor">Apply</button>
    </footer>
  </form>`;
}

export function creativeDirectionWarningMarkup(id, value) {
  const warning = creativeDirectionWarningText(value);
  return `<p class="field-warning" data-creative-direction-warning="${escapeHtml(id)}" role="status" ${warning ? "" : "hidden"}>${escapeHtml(warning)}</p>`;
}

function speechTextareaMarkup(id, label, value, rows) {
  return `<div class="field speech-field"><div class="speech-field-heading"><label for="${escapeHtml(id)}">${escapeHtml(label)}</label>${speechButtonMarkup(id, label)}</div><textarea id="${escapeHtml(id)}" rows="${escapeHtml(rows)}">${escapeHtml(value)}</textarea></div>`;
}

function speechButtonMarkup(targetId, label, controlDisabled = false) {
  return `<button type="button" class="icon-button speech-button" data-action="toggle-speech-recording" data-speech-target="${escapeHtml(targetId)}" data-speech-label="${escapeHtml(label)}" data-speech-control-disabled="${controlDisabled}" aria-label="Start voice input for ${escapeHtml(label)}" aria-pressed="false" title="Start voice input for ${escapeHtml(label)}" ${controlDisabled ? "disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 10.5a6.5 6.5 0 0 0 13 0M12 17v4M8.5 21h7" /></svg></button>`;
}

function pasteClipboardButtonMarkup(controlId, controlDisabled = false) {
  return `<button type="button" class="icon-button paste-clipboard-button" data-action="paste-prompt-text" data-prompt-control-id="${escapeHtml(controlId)}" aria-label="Replace prompt with clipboard contents" title="Replace prompt with clipboard contents" ${controlDisabled ? "disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1Z" /><path d="M16 5h1a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h1" /><path d="M12 10.5v5M9.8 13.3 12 15.5l2.2-2.2" /></svg></button>`;
}

export function galleryMarkup(
  generations,
  {
    status = "ready",
    message = null,
    collections = [],
    currentCollectionId = null,
    favoritesMode: mode = "all",
    excludedCheckpointRanks = [],
    promptGroups = null,
    checkpointGroups = null,
    galleryLayout = "grouped",
    ordered = false,
    hideThumbnails = false,
    checkpointTiers = {},
    actionsMarkup = cardActionsMarkup,
    checkpointCaption = "reveal",
    emptyMarkup = null,
    flatCollections = false,
    reviewMode = false,
    // A reel's own matrix: one entry per prompt slot in the settings' order, each carrying the gaps
    // that slot still owes. Only an ordered wall has one: a personal folder's missing pictures are
    // not knowable from a folder.
    reelSlots = null,
  } = {},
) {
  // A Demo Reel is an ordinary collection wearing the gallery's own cards. What the reel adds is the
  // action row those cards carry and a caption strip that names each picture's checkpoint without a
  // hover, because inside a prompt slot the checkpoints are the only difference between neighbors.
  const cardMarkup = (generation) => galleryCardMarkup(generation, { hideThumbnail: hideThumbnails, checkpointTiers, actionsMarkup, checkpointCaption });
  // The review list arrives as the owner's marked folders from anywhere in the tree, so it skips
  // the parent match the ordinary folder grid applies; every other view shows one folder's
  // direct children and nothing else.
  const tiles = (flatCollections
    ? collections
    : collections.filter((collection) => (collection.parent_id ?? null) === currentCollectionId)
  )
    .map((collection) => collectionTileMarkup(collection))
    .join("");
  const classic = galleryLayout === "classic";
  const tileGrid = `${classic ? classicGalleryHeaderMarkup() : ""}${tiles ? `<div class="collection-grid">${tiles}</div>` : ""}`;
  // An `ordered` wall - a Demo Reel's - arrives in the order the reel decides in and keeps it;
  // every other view is re-sorted newest-first.
  const flatCards = () => (ordered ? generations : sortGenerationsNewestFirst(generations)).map(cardMarkup).join("");
  // Three layouts of one card set: By Prompt's prompt sections, By Checkpoint's sections by the
  // model that made each card, and By Sequence's one plain grid. All three keep the same
  // newest-first card order inside them, except a reel's ordered wall, which keeps the order it is
  // given and heads its sections with the prompt slots it is made of.
  const cards = classic ? (ordered && promptGroups ? promptGroupsMarkup(generations, cardMarkup, { ...promptGroups, ordered, reelSlots, placeholderMarkup: (gap) => reelPlaceholderCardMarkup(gap, { checkpointTiers }) })
    : `<div class="classic-gallery-grid">${flatCards()}</div>`)
    : checkpointGroups ? checkpointGroupsMarkup(generations, cardMarkup, checkpointGroups)
    : promptGroups ? promptGroupsMarkup(generations, cardMarkup, promptGroups) : flatCards();
  if (status === "loading") {
    return `${tileGrid}<section class="gallery-status" role="status"><h2>Loading gallery…</h2><p>Retained history will appear here.</p></section>${cards}`;
  }
  if (status === "error") {
    return `${tileGrid}<section class="gallery-status gallery-error" role="alert"><h2>Gallery temporarily unavailable</h2><p>${escapeHtml(message || "Retained history could not be loaded.")}</p><button type="button" class="button secondary" data-action="retry-gallery">Retry gallery</button></section>${cards}`;
  }
  if (!generations.length && !tiles) {
    // A view that says what its own emptiness means - a reel that is off, or merely waiting for
    // an idle period - says it instead of the folder's "move cards in".
    if (emptyMarkup) return `${tileGrid}${emptyMarkup}`;
    if (reviewMode) {
      return `${tileGrid}<section class="empty-gallery"><h2>No collections marked for review</h2><p>Mark a collection for review from its folder actions, then come back here to work through it.</p></section>`;
    }
    if (excludedCheckpointRanks.length === CHECKPOINT_TIER_DEFINITIONS.length) {
      return `${tileGrid}<section class="empty-gallery"><h2>All model ranks are hidden</h2><p>Turn on a rank above to show its images.</p><button type="button" class="button secondary" data-action="show-all-checkpoint-ranks">Show all ranks</button></section>`;
    }
    if (excludedCheckpointRanks.length || mode !== "all") {
      return `${tileGrid}<section class="empty-gallery"><h2>No images match these filters</h2><p>Turn on more ranks or change the Favorites filter.</p></section>`;
    }
    if (currentCollectionId) {
      return `${tileGrid}<section class="empty-gallery empty-collection"><h2>This collection is empty</h2><p>Generate images here, or move cards in.</p></section>`;
    }
    return `${tileGrid}<section class="empty-gallery"><h2>No generations yet</h2><p>Choose a source, set a prompt, and queue the first image.</p></section>`;
  }
  return `${tileGrid}${cards}`;
}

const FOLDER_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 6.5h6l2 2H21v9.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /><path d="M3 9h18" /></svg>`;

// The caption strip is the reorder handle: it stays inside the open button so a plain click
// still opens the folder, carries no data-action of its own, and explains the gesture on the
// blank space beside a short name, where no child element owns the tooltip.
const COLLECTION_REORDER_HINT =
  "Drag to reorder this folder, or hold Alt with the Left and Right arrow keys.";

export function collectionCountMarkup(collection) {
  const count = Math.max(0, Number(collection?.generation_count) || 0);
  const remaining = Math.max(0, Number(collection?.remaining_count) || 0);
  const label = `${count} ${count === 1 ? "generation" : "generations"}${remaining ? `; ${remaining} remaining including nested folders` : ""}`;
  return `<span class="collection-count${remaining ? " is-generating" : ""}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><span>${count}</span>${remaining ? `<span class="collection-remaining"><span class="activity-spinner" aria-hidden="true"></span>${remaining} remaining</span>` : ""}</span>`;
}

export function formatCountdown(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return "Estimating…";
  if (seconds <= 0) return "Overdue";
  const total = Math.ceil(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const rest = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

export function generationActivityInfo(state, now = Date.now()) {
  const activity = state.generationActivity;
  if (!(activity?.remaining_count > 0)) return null;
  const remaining = (eta) => {
    if (!eta) return null;
    const end = Date.parse(eta.completion_at);
    const snapshot = Date.parse(activity.snapshot_at);
    const received = state.generationActivityReceivedAt;
    const offset = Number.isFinite(received) && Number.isFinite(snapshot) ? received - snapshot : 0;
    return Number.isFinite(end) ? (end + offset - now) / 1000 : null;
  };
  const currentSeconds = remaining(activity.current_eta);
  const overdue = currentSeconds !== null && currentSeconds <= 0;
  const stale = state.generationActivityUnavailable;
  const current = stale ? "Estimating…" : activity.running_count > 0
    ? formatCountdown(currentSeconds) : "Waiting";
  const all = formatCountdown(stale || overdue ? null : remaining(activity.queue_eta));
  const currentLabel = activity.running_count > 1 ? "Next" : "Current";
  const basisNames = { batch: "recent comparable images in this batch", historical_exact: "matching previous generations", historical_nearby: "similar previous generations", queue: "the accepted queue" };
  const explain = (name, eta) => eta ? `${name}: based on ${basisNames[eta.basis] || "verified execution history"} (${eta.sample_count || 1} samples; ${eta.confidence || "low"} confidence).` : `${name}: waiting for reliable timing evidence.`;
  let description = `${activity.remaining_count} generations remaining. ${explain(currentLabel, activity.current_eta)} ${explain("All", activity.queue_eta)}`;
  if (overdue) description += " Taking longer than expected.";
  if (stale) description += " Updates temporarily unavailable. Reconnecting…";
  const numeric = (value) => /^\d/.test(value);
  return { currentLabel, current, all, currentDisplay: numeric(current) ? `~${current}` : current,
    allDisplay: numeric(all) ? `~${all}` : all, description };
}

export function generationActivityTitle(state, now = Date.now(), base = "ImageGen") {
  const info = generationActivityInfo(state, now);
  if (!info) return base;
  return `${info.current} ${info.currentLabel === "Next" ? "next" : "now"} · ${info.all} all · ${base}`;
}

export function generationActivityMarkup(state, now = Date.now()) {
  const info = generationActivityInfo(state, now);
  if (!info) return "";
  return `<div class="generation-activity activity-pair" tabindex="0" title="${escapeHtml(info.description)}" aria-label="Generation time estimates" aria-live="off">
    <span class="activity-current"><span data-activity-current-label>${info.currentLabel}</span> <strong data-activity-current>${escapeHtml(info.currentDisplay)}</strong></span>
    <span class="activity-divider" aria-hidden="true">|</span>
    <span class="activity-all">All <strong data-activity-all>${escapeHtml(info.allDisplay)}</strong></span>
    <span class="activity-tooltip" aria-hidden="true">${escapeHtml(info.description)}</span>
  </div>`;
}

export function collectionTileMarkup(collection) {
  const previews = Array.isArray(collection?.previews)
    ? collection.previews.slice(0, 4)
    : [];
  const count = Math.max(0, Number(collection?.generation_count) || 0);
  const name = String(collection?.name || "");
  const previewsOn = collection?.previews_enabled !== false;
  const forReview = Boolean(collection?.for_review);
  const reviewLabel = `${forReview ? "Unmark" : "Mark"} collection ${name} for review`;
  const showGrid = Boolean(previewsOn && previews.length);
  const preview = showGrid
    ? `<div class="collection-preview-grid">${Array.from({ length: 4 }, (_, index) => {
        const item = previews[index];
        return item
          ? `<span class="collection-preview-cell"><img data-thumbnail-state="pending" data-thumbnail-src="${escapeHtml(item.thumbnail_url)}" alt="" /></span>`
          : `<span class="collection-preview-cell collection-preview-empty">${index === previews.length ? FOLDER_ICON : ""}</span>`;
      }).join("")}</div>`
    : `<div class="collection-folder-glyph">${FOLDER_ICON}</div>`;
  const id = escapeHtml(collection?.id || "");
  // The review badge sits above the preview and the hover scrim, so a marked folder reads
  // as marked at a glance — with the review filter on or off. The favorite ring is kept
  // for favorites alone; the two marks never share a visual.
  const reviewBadge = forReview
    ? `<span class="collection-review-badge" title="Marked for review">${icon("review")}</span>`
    : "";
  return `<div class="collection-tile${collection.is_favorite ? " is-favorited" : ""}${forReview ? " is-for-review" : ""}" data-gallery-card="collection" data-collection-id="${id}">
    ${reviewBadge}
    <button type="button" class="collection-tile-open" data-action="open-collection" data-collection-id="${id}" aria-label="Open collection ${escapeHtml(name)}, ${count} ${count === 1 ? "generation" : "generations"}" aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight">
      <span class="collection-tile-preview">${preview}</span>
      <span class="collection-caption" data-collection-drag-handle data-collection-id="${id}" draggable="true" title="${COLLECTION_REORDER_HINT}"><span class="collection-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>${collectionCountMarkup(collection)}</span>
    </button>
    <div class="collection-tile-overlay">
      <div class="card-hover-scrim" aria-hidden="true"></div>
      <div class="collection-tile-actions card-hover-reveal" role="group" aria-label="Collection actions">
        <button type="button" class="collection-previews-button" data-action="toggle-collection-previews" data-collection-id="${id}" role="switch" aria-label="Previews for ${escapeHtml(name)}" title="Toggle previews" aria-checked="${Boolean(previewsOn)}">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="4.5" y="4.5" width="15" height="15" rx="3" /><path d="M10.5 16V8h1.7a2.3 2.3 0 0 1 0 4.6h-1.7" /></svg>
        </button>
        ${favoriteButtonMarkup(collection, "", "collection")}
        <button type="button" class="collection-review-button" data-action="toggle-collection-review" data-collection-id="${id}" aria-label="${escapeHtml(reviewLabel)}" aria-pressed="${forReview}" title="${escapeHtml(reviewLabel)}">${icon("review")}</button>
        <button type="button" class="rename-collection-button" data-action="rename-collection" data-collection-id="${id}" aria-label="Rename collection ${escapeHtml(name)}" title="Rename collection">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /><path d="m15 5 4 4" /></svg>
        </button>
        ${cardSelectButtonMarkup(collection, "collection")}
        <button type="button" class="delete-collection-button" data-action="delete-collection" data-collection-id="${id}" aria-label="Delete collection ${escapeHtml(name)}" title="Delete collection">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" /></svg>
        </button>
      </div>
    </div>
  </div>`;
}

export function renderCollectionBar(
  collections,
  currentCollectionId,
  { collectionsStatus = "ready", reelsIndex = false, reel = null, homeRoute = null, reviewFilter = false } = {},
) {
  // Home is the personal view the viewer came from. A Demo Reel is another account's collection,
  // so the folders it sits in belong to nobody looking at it, and the trail has to start from
  // where the viewer was rather than from where the collection is.
  const homeHref = homeRoute ? `#/c/${encodeURIComponent(homeRoute)}` : "#/";
  const homeCrumb = reel || reelsIndex
    ? `<a href="${homeHref}" data-action="open-collection" data-collection-id="${escapeHtml(homeRoute || "")}">Home</a>`
    : currentCollectionId
      ? '<a href="#/" data-action="open-collection" data-collection-id="">Home</a>'
      : '<span aria-current="location">Home</span>';
  const ancestors = reel || reelsIndex ? [] : collectionAncestors(collections, currentCollectionId);
  // The review list is a view in its own right: while it is on screen the gallery shows the
  // owner's marked folders wherever they sit in the tree, so the trail says so rather than
  // naming the folder the viewer happened to be in when they turned the list on.
  const crumbs = reviewFilter && !reel && !reelsIndex
    ? [
        '<a href="#/" data-action="open-collection" data-collection-id="">Home</a>',
        '<span aria-current="location">For review</span>',
      ]
    : [
        homeCrumb,
        ...ancestors.map((collection, index) =>
          index === ancestors.length - 1
            ? `<span aria-current="location">${escapeHtml(collection.name)}</span>`
            : `<a href="#/c/${encodeURIComponent(collection.id)}" data-action="open-collection" data-collection-id="${escapeHtml(collection.id)}">${escapeHtml(collection.name)}</a>`,
        ),
      ];
  if (reelsIndex) crumbs.push('<span aria-current="location">Demo Reels</span>');
  else if (reel) crumbs.push(
    '<a href="#/reels" data-action="open-reels">Demo Reels</a>',
    `<span aria-current="location">${escapeHtml(reel.label || "Demo Reel")}</span>`,
  );
  const loading = collectionsStatus === "loading";
  const atDepthCap = Boolean(
    currentCollectionId &&
    collectionDepth(collections, currentCollectionId) >= MAX_COLLECTION_DEPTH,
  );
  const newCollectionTitle = atDepthCap
    ? escapeHtml(collectionDepthMessage())
    : "Create a collection here";
  // A reel is not a place a viewer can put things: making a folder here, or a folder inside it,
  // would ask the appliance's account for room it never offered.
  const shared = Boolean(reel || reelsIndex);
  return `<nav id="collection-bar" class="collection-bar" aria-label="Collections">
    <div class="collection-crumbs">${crumbs.join('<span class="collection-crumb-separator" aria-hidden="true">/</span>')}</div>
    <div class="collection-toolbar-actions">
      ${shared ? "" : `<button type="button" class="button low new-collection-launch-button" data-action="new-collection" ${loading || atDepthCap ? "disabled" : ""} title="${newCollectionTitle}"><span class="new-collection-plus" aria-hidden="true">+</span><span class="new-collection-label">New collection</span></button>`}
    </div>
  </nav>`;
}

export function collectionDialogMarkup({ mode = "create", collection = null } = {}) {
  const rename = mode === "rename";
  const value = rename ? String(collection?.name || "") : "";
  return `<form id="collection-form" class="dialog-frame collection-dialog-frame" data-collection-mode="${rename ? "rename" : "create"}" ${collection?.id ? `data-collection-id="${escapeHtml(collection.id)}"` : ""}>
    <header class="dialog-header"><div><h2>${rename ? "Rename collection" : "New collection"}</h2><p>${rename ? "Choose a new name for this collection." : "Create a collection in the current location."}</p></div><button type="button" class="icon-button" data-action="cancel-collection-dialog" aria-label="Cancel">×</button></header>
    <div class="collection-dialog-content"><label class="field"><span>Name</span><input name="name" maxlength="100" value="${escapeHtml(value)}" autocomplete="off" required aria-describedby="collection-name-help collection-name-error" /></label><p id="collection-name-help" class="help-text">1–100 characters. Duplicate names are allowed.</p><p id="collection-name-error" class="field-error" role="alert"></p></div>
    <footer class="dialog-actions"><button type="button" class="button secondary" data-action="cancel-collection-dialog">Cancel</button><button type="submit" class="button primary" ${value.trim() ? "" : "disabled"}>${rename ? "Save" : "Create collection"}</button></footer>
  </form>`;
}

export function collectionDeleteDialogMarkup(collection, subtree) {
  const items = Array.isArray(subtree) ? subtree : [];
  const generations = items.reduce(
    (sum, item) => sum + Math.max(0, Number(item.generation_count) || 0),
    0,
  );
  const descendantCollections = Math.max(0, items.length - 1);
  return `<form id="collection-delete-form" class="dialog-frame collection-delete-frame" data-collection-id="${escapeHtml(collection?.id || "")}">
    <header class="dialog-header"><div><h2>Delete collection?</h2><p>This action permanently removes its contents.</p></div><button type="button" class="icon-button" data-action="cancel-collection-delete" aria-label="Cancel">×</button></header>
    <div class="collection-dialog-content"><p>Delete <strong>‘${escapeHtml(collection?.name || "")}’</strong> and everything inside?</p><p>This permanently deletes <strong>${generations}</strong> ${generations === 1 ? "generation" : "generations"} across <strong>${descendantCollections}</strong> descendant ${descendantCollections === 1 ? "collection" : "collections"}. This cannot be undone.</p></div>
    <footer class="dialog-actions"><button type="button" class="button secondary" data-action="cancel-collection-delete">Cancel</button><button type="submit" class="button destructive">Delete everything</button></footer>
  </form>`;
}

export function moveDialogMarkup(generation, collections) {
  const selectedId = generation?.collection_id ?? null;
  const rows = collectionTreeRows(collections);
  const options = [
    `<label class="move-option"><input type="radio" name="collection_id" value="" ${selectedId === null ? "checked" : ""} /><span>Home <small>Unfiled</small></span></label>`,
    ...rows.map(({ collection, depth }) =>
      `<label class="move-option" style="--collection-depth: ${depth}"><input type="radio" name="collection_id" value="${escapeHtml(collection.id)}" ${collection.id === selectedId ? "checked" : ""} /><span>${escapeHtml(collection.name)}</span></label>`,
    ),
  ].join("");
  return `<form id="move-generation-form" class="dialog-frame move-dialog-frame" data-generation-id="${escapeHtml(generation?.id || "")}">
    <header class="dialog-header"><div><h2>Move to collection</h2><p>Choose where this generation appears.</p></div><button type="button" class="icon-button" data-action="cancel-move-generation" aria-label="Cancel">×</button></header>
    <div class="move-dialog-content" role="radiogroup" aria-label="Collection destination">${options}</div>
    <footer class="dialog-actions"><button type="button" class="button secondary" data-action="cancel-move-generation">Cancel</button><button type="submit" class="button primary">Move</button></footer>
  </form>`;
}

const THUMBNAIL_HIDDEN_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 3l18 18" /><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-3 3.9M6.6 6.6A16.6 16.6 0 0 0 2.5 12S6 19 12 19a9.6 9.6 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>`;

// A folder whose previews are switched off also hides the thumbnails of the image
// cards inside it; the image is then only shown in the full-screen photo viewer.
export function collectionThumbnailsHidden(collections, collectionId) {
  if (!collectionId || !Array.isArray(collections)) return false;
  return collections.find((collection) => collection?.id === collectionId)?.previews_enabled === false;
}

// A Demo Reel's wall says what it is missing by drawing the gaps. An entry with no image is a card
// with no picture: the same frame, in the position its image will take, captioned with the
// checkpoint that will make it and ranked the way a finished card is.
//
// It is not a card a person can act on. There is no image to open, favourite, copy, or delete, so
// it carries no action row and no selection control, and it is announced as what it is rather than
// as an empty button.
export function reelPlaceholderCardMarkup(gap, { checkpointTiers = {} } = {}) {
  const grade = gap.checkpointId ? checkpointRank(gap.checkpointId, checkpointTiers) : "";
  const rank = grade ? checkpointRankMarkup(grade) : "";
  const reason = gap.blocked
    ? "The appliance could not make this image yet."
    : "No image yet.";
  return `<article class="gallery-card reel-placeholder-card" data-gallery-card="reel-placeholder" data-reel-checkpoint="${escapeHtml(gap.checkpointId)}" aria-label="${escapeHtml(`${gap.checkpointLabel}: ${reason}`)}">
    <div class="card-media-frame">
      <div class="reel-placeholder-body" aria-hidden="true">${icon("reel")}<span>No image yet</span></div>
    </div>
    <div class="card-caption-strip">${rank}<span class="checkpoint-name">${escapeHtml(gap.checkpointLabel)}</span></div>
  </article>`;
}

export function galleryCardMarkup(generation, { hideThumbnail = false, checkpointTiers = {}, actionsMarkup = cardActionsMarkup, checkpointCaption = "reveal" } = {}) {
  const artifact = generation.display_artifact;
  const hasImage = artifact?.kind === "image";
  const thumbnailHidden = Boolean(hasImage && hideThumbnail);
  const sourceName = generationSourceName(generation);
  const runtimeName = generationComfyuiInstanceName(generation);
  const generationName = runtimeName ? `${sourceName}, ${runtimeName}` : sourceName;
  const stateClass = String(generation.status || "unknown").replaceAll("_", "-");
  const media = thumbnailHidden
    ? `<span class="card-thumbnail-hidden" aria-hidden="true">${THUMBNAIL_HIDDEN_ICON}<span>Preview hidden</span></span>`
    : hasImage
    ? `<img data-thumbnail-state="pending" data-thumbnail-src="${escapeHtml(artifact.thumbnail_url || artifact.content_url)}" alt="${escapeHtml(`${generationName}, ${statusLabel(generation.status)}`)}" draggable="true" data-gallery-artifact-id="${escapeHtml(artifact.id)}" />`
    : statusPlaceholderMarkup(generation);
  const progress = generationProgressMarkup(generation);
  const statusOverlay = generation.status === "succeeded" || progress ? "" : `<div class="media-status">${escapeHtml(statusLabel(generation.status))}</div>`;
  const finalCount = Number(generation.final_artifact_count) || 0;
  const imageCount = generation.image_count ?? (finalCount > 0 ? finalCount : generation.artifact_count ?? 0);
  const count = imageCount > 1 ? `<div class="batch-count${generation.status === "succeeded" ? " card-hover-reveal" : ""}" aria-label="${imageCount} images">${imageCount}</div>` : "";
  const checkpointName = generationCheckpointLabel(generation);
  const checkpointRankChip = generation.checkpoint_id ? checkpointRankMarkup(checkpointRank(generation.checkpoint_id, checkpointTiers)) : "";
  // A reel's wall is ordered prompt-slot first and checkpoint rank second, so inside a slot the
  // checkpoints are the only difference between neighboring images. A reel's card therefore captions
  // itself in a slim strip under the picture rather than hiding the name behind a hover: the strip
  // sits outside the media frame, so the hover scrim and the action row never cover it, and the
  // picture keeps the whole frame. A card with no checkpoint label draws neither.
  const checkpointCaptionStrip =
    checkpointCaption === "strip" && checkpointName
      ? `<div class="card-caption-strip">${checkpointRankChip}<span class="checkpoint-name">${escapeHtml(checkpointName)}</span></div>`
      : "";
  const checkpoint =
    checkpointCaption !== "strip" && checkpointName
      ? `<span class="card-checkpoint card-hover-reveal" title="${escapeHtml(checkpointName)}">${checkpointRankChip}<span class="checkpoint-name">${escapeHtml(checkpointName)}</span></span>`
      : "";
  const width = positiveNumber(generation.expected_width) || positiveNumber(artifact?.width);
  const height = positiveNumber(generation.expected_height) || positiveNumber(artifact?.height);
  const aspectStyle = width && height ? ` style="--gallery-media-aspect: ${width} / ${height}"` : "";
  const cancel = generation.cancel_allowed
    ? `<button type="button" class="button card-cancel-button" data-action="cancel-generation" data-generation-id="${escapeHtml(generation.id)}">Cancel</button>`
    : "";
  return `<article class="gallery-card${generation.is_favorite ? " is-favorited" : ""}${thumbnailHidden ? " thumbnail-hidden" : ""} status-${stateClass}" data-gallery-card="generation" data-generation-id="${escapeHtml(generation.id)}">
    <div class="card-media-frame"${aspectStyle}>
      ${hasImage ? `<button type="button" class="card-media" data-action="open-photo" data-generation-id="${escapeHtml(generation.id)}" aria-label="View ${escapeHtml(generationName)} image">${media}</button>` : `<div class="card-media" aria-label="${escapeHtml(`${generationName}, ${statusLabel(generation.status)}`)}">${media}</div>`}
      <div class="card-hover-scrim" aria-hidden="true"></div>
      ${checkpoint}${count}
      <div class="card-bottom-overlay">
        <div class="generation-progress-slot" data-generation-progress-slot>${progress}</div>
        ${actionsMarkup(generation)}
        ${statusOverlay}
      </div>
      ${cancel}
    </div>
    ${checkpointCaptionStrip}
  </article>`;
}

export function generationProgressMarkup(generation, { now = Date.now() } = {}) {
  const eta = activeGenerationEta(generation, now) || (generation.status === "running" ? { text: "Estimating…", accessibleText: "estimating remaining time", completionTimestamp: null } : null);
  const progress = activeGenerationProgress(generation);
  if (!progress) return "";
  const label = String(progress.label || "Processing");
  const runtimeName = generationComfyuiInstanceName(generation);
  const copy = generationProgressCopyMarkup(label, eta, runtimeName);
  const determinate = progress.kind === "node";
  if (!determinate) {
    return `<div class="generation-progress generation-progress-indeterminate">
      ${copy}
      <div class="progress-bar progress-bar-indeterminate" role="progressbar" aria-label="${escapeHtml(`${label} progress`)}">
        <span class="progress-bar-fill" aria-hidden="true"></span>
      </div>
    </div>`;
  }
  const value = finiteProgressNumber(progress.value);
  const maximum = finiteProgressNumber(progress.maximum);
  const fraction = Math.max(0, Math.min(1, Number(progress.fraction) || 0));
  if (value === null || maximum === null || maximum <= 0) {
    return generationProgressMarkup(
      {
        ...generation,
        progress: { ...progress, kind: "indeterminate", value: null, maximum: null, fraction: null },
      },
      { now },
    );
  }
  const displayValue = Math.max(0, Math.min(maximum, value));
  const valueLabel = formatProgressNumber(displayValue);
  const maximumLabel = formatProgressNumber(maximum);
  const valueText = `${valueLabel} of ${maximumLabel} for ${label}${runtimeName ? ` on ${runtimeName}` : ""}`;
  const accessibleValueText = eta ? `${valueText}, ${eta.accessibleText}` : valueText;
  return `<div class="generation-progress generation-progress-determinate">
    ${copy}
    <div class="progress-bar progress-bar-determinate" role="progressbar" aria-label="${escapeHtml(`${label} progress`)}" aria-valuemin="0" aria-valuemax="${escapeHtml(maximum)}" aria-valuenow="${escapeHtml(displayValue)}" aria-valuetext="${escapeHtml(accessibleValueText)}" data-progress-valuetext-base="${escapeHtml(valueText)}" style="--progress-value: ${escapeHtml((fraction * 100).toFixed(2))}%">
      <span class="progress-bar-fill" aria-hidden="true"></span>
    </div>
  </div>`;
}

function generationProgressCopyMarkup(label, eta, runtimeName) {
  const completion = eta && eta.completionTimestamp !== null
    ? ` data-generation-eta-completion="${escapeHtml(eta.completionTimestamp)}"`
    : "";
  const etaMarkup = eta
    ? `<span class="generation-progress-eta" data-generation-eta${completion}>${escapeHtml(eta.text)}</span>`
    : "";
  const runtimeMarkup = runtimeName
    ? `<span class="generation-progress-runtime">${escapeHtml(runtimeName)}</span>`
    : "";
  return `<div class="generation-progress-copy"><strong class="generation-progress-label">${escapeHtml(label)}</strong><span class="generation-progress-context">${runtimeMarkup}${etaMarkup}</span></div>`;
}

export function activeGenerationEta(generation, now) {
  if (!generation || !["dispatching", "running"].includes(generation.status)) {
    if (generation?.id) clearGenerationEtaAnchors(generation.id);
    return null;
  }
  const eta = generation.progress?.eta;
  if (!eta || typeof eta !== "object" || Array.isArray(eta)) return null;
  const serverCompletionTimestamp = etaCompletionTimestamp(eta.completion_at);
  const reportedRemainingSeconds = nonnegativeFiniteNumber(eta.remaining_seconds);
  const reportedOrAbsoluteRemainingSeconds =
    reportedRemainingSeconds ??
    (serverCompletionTimestamp === null ? null : (serverCompletionTimestamp - now) / 1000);
  if (reportedOrAbsoluteRemainingSeconds === null) return null;
  const completionTimestamp = anchoredEtaCompletionTimestamp(
    generation,
    eta,
    serverCompletionTimestamp,
    reportedRemainingSeconds,
    now,
  );
  const remainingSeconds =
    completionTimestamp !== null
      ? (completionTimestamp - now) / 1000
      : reportedOrAbsoluteRemainingSeconds;
  const text = formatGenerationEta(remainingSeconds);
  if (!text) return null;
  return {
    text,
    accessibleText: generationEtaAccessibleText(text),
    completionTimestamp,
  };
}

function anchoredEtaCompletionTimestamp(
  generation,
  eta,
  serverCompletionTimestamp,
  reportedRemainingSeconds,
  now,
) {
  if (serverCompletionTimestamp === null) return null;
  if (reportedRemainingSeconds === null) return serverCompletionTimestamp;

  const generationId = typeof generation.id === "string" ? generation.id.trim() : "";
  const etaUpdatedAt = typeof eta.updated_at === "string" ? eta.updated_at.trim() : "";
  const etaUpdatedTimestamp = etaCompletionTimestamp(etaUpdatedAt);
  if (!generationId || !etaUpdatedAt || etaUpdatedTimestamp === null) {
    return now + reportedRemainingSeconds * 1_000;
  }

  const cached = generationEtaAnchors.get(generationId);
  if (cached && etaUpdatedTimestamp <= cached.etaUpdatedTimestamp) {
    generationEtaAnchors.delete(generationId);
    generationEtaAnchors.set(generationId, cached);
    return cached.completionTimestamp;
  }

  // Hold the clock mapping fixed for this attempt. Receiving a delayed snapshot
  // can change our knowledge of the deadline, but cannot change clock skew.
  const clockOffset = cached?.clockOffset ?? serverClockOffset() ?? (now - etaUpdatedTimestamp);
  const completionTimestamp = serverCompletionTimestamp + clockOffset;
  generationEtaAnchors.delete(generationId);
  generationEtaAnchors.set(generationId, {
    etaUpdatedAt,
    etaUpdatedTimestamp,
    completionTimestamp,
    clockOffset,
  });
  while (generationEtaAnchors.size > MAX_GENERATION_ETA_ANCHORS) {
    generationEtaAnchors.delete(generationEtaAnchors.keys().next().value);
  }
  return completionTimestamp;
}

function etaCompletionTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function nonnegativeFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function generationEtaAccessibleText(text) {
  return text.replace(/^About/, "about");
}

function activeGenerationProgress(generation) {
  if (!generation || !["dispatching", "running", "cancel_requested"].includes(generation.status)) return null;
  if (generation.status === "cancel_requested") {
    return { kind: "indeterminate", label: "Stopping generation" };
  }
  const progress = generation.progress;
  if (progress && ["node", "indeterminate"].includes(progress.kind)) return progress;
  if (generation.status === "dispatching") return { kind: "indeterminate", label: "Starting generation" };
  return {
    kind: "indeterminate",
    label: generation.current_stage_label || "Processing",
  };
}

function finiteProgressNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatProgressNumber(value) {
  return Number.isInteger(value) ? String(value) : Number(value).toFixed(1).replace(/\.0$/, "");
}

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function generationSourceName(generation) {
  return (
    generation?.generation_source?.display_name ||
    generation?.workflow_display_name ||
    generation?.generation_source?.source_key ||
    "Published source"
  );
}

function generationComfyuiInstanceName(generation) {
  return (
    String(
      generation?.comfyui_instance_label ||
        generation?.comfyui_instance_id ||
        "",
    ).trim() || null
  );
}

function generationCheckpointLabel(generation) {
  const label = String(generation?.checkpoint_label || "").trim();
  return label || null;
}

function statusPlaceholderMarkup(generation) {
  let label = generation.current_stage_label || statusLabel(generation.status);
  if (generation.status.startsWith("cancelled_")) label = "Cancelled generation";
  else if (generation.status.startsWith("failed_")) label = "Generation failed";
  else if (generation.status === "interrupted") label = "Generation interrupted";
  const queueCopy = generation.status === "queued" ? "<span>Waiting for a fair queue slot</span>" : "";
  const runtimeName = generationComfyuiInstanceName(generation);
  const runtimeCopy = runtimeName
    ? `<span class="status-runtime">${escapeHtml(runtimeName)}</span>`
    : "";
  return `<div class="status-placeholder"><div class="status-symbol" aria-hidden="true"></div><strong>${escapeHtml(label)}</strong>${runtimeCopy}${queueCopy}</div>`;
}

export function cardSelectButtonMarkup(item, kind = "generation") {
  return `<button type="button" class="card-select-button" data-action="select-gallery-card" data-${kind}-id="${escapeHtml(item.id)}" role="checkbox" aria-checked="false" aria-label="Select ${kind === "collection" ? `collection ${escapeHtml(item.name)}` : "image card"}" title="Select card"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="3" width="18" height="18" rx="3" /><path class="selection-checkmark" d="m7 12 3 3 7-7" /></svg></button>`;
}

// The four controls every image card carries. Extracted so the Demo Reel's cards
// cannot drift from the gallery's: one definition, two action rows.
export function galleryCardControlsMarkup(generation) {
  const artifact = generation.display_artifact;
  const recallTitle = generation.recall_warning
    || generation.recall_unavailable_reason
    || "Load this request into the generation panel";
  return `<button type="button" class="card-details-button" data-action="open-detail" data-generation-id="${escapeHtml(generation.id)}" aria-label="Generation details" title="Open generation details"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7h.01" /></svg></button>${downloadButtonMarkup(artifact)}${favoriteButtonMarkup(generation)}<button type="button" class="recall-button" data-action="recall" data-generation-id="${escapeHtml(generation.id)}" ${generation.recall_available ? "" : "disabled"} aria-label="Recall settings" title="${escapeHtml(recallTitle)}">
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4-1v5l3 2" /></svg>
  </button>`;
}

export function cardActionsMarkup(generation) {
  return `<div class="card-actions card-hover-reveal" role="group" aria-label="Generation actions">${galleryCardControlsMarkup(generation)}${cardSelectButtonMarkup(generation)}${deleteGenerationButtonMarkup(generation)}</div>`;
}

export function deleteGenerationButtonMarkup(generation, extraClasses = "") {
  const deletePending = Boolean(generation.delete_pending);
  return `<button type="button" class="delete-generation-button${extraClasses ? ` ${extraClasses}` : ""}" data-action="delete-generation" data-generation-id="${escapeHtml(generation.id)}"${deletePending ? " disabled" : ""} aria-label="${deletePending ? "Deletion pending" : "Delete generation"}" title="${deletePending ? "Cancellation and deletion are being reconciled" : "Permanently delete this generation"}">
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" /></svg>
  </button>`;
}

export function downloadButtonMarkup(artifact, extraClasses = "") {
  const icon = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3v12m-5-5 5 5 5-5M5 20h14" /></svg>`;
  return artifact?.kind === "image"
    ? `<a class="download-button${extraClasses ? ` ${extraClasses}` : ""}" href="${escapeHtml(artifact.content_url)}" download aria-label="Download current image" title="Download current image">${icon}</a>`
    : `<button type="button" class="download-button${extraClasses ? ` ${extraClasses}` : ""}" disabled aria-label="Download unavailable" title="No image is available to download">${icon}</button>`;
}

// A copy of this image in the ComfyUI input folder, for workflows that start from a
// picture: the full-screen viewer's single-image control. Many images at once go with
// the selection toolbar's own tool in gallery-selection.mjs, which draws this same glyph.
// The server chooses which image service and reports the name ComfyUI wrote, so neither
// control carries a destination of its own. See comfyui-push.mjs.
export function pushToComfyUIControlMarkup(artifact, extraClasses = "") {
  const glyph = icon("push");
  const classes = `push-comfyui-button${extraClasses ? ` ${extraClasses}` : ""}`;
  return artifact?.kind === "image"
    ? `<button type="button" class="${classes}" data-action="push-comfyui" data-artifact-id="${escapeHtml(artifact.id)}" aria-label="Send to ComfyUI" title="Copy this image into the ComfyUI input folder">${glyph}</button>`
    : `<button type="button" class="${classes}" disabled aria-label="Send to ComfyUI unavailable" title="No image is available to send">${glyph}</button>`;
}

export function formatGenerationDuration(value) {
  if (value === null || value === undefined) return null;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const roundedSeconds = Math.round(seconds);
  const minutes = Math.floor(roundedSeconds / 60);
  const remainingSeconds = roundedSeconds % 60;
  return minutes ? `${minutes}m ${remainingSeconds}s` : `${remainingSeconds}s`;
}

export function formatGenerationEta(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 0) return OVERDUE_ETA_TEXT;
  return `About ${formatGenerationDuration(Math.ceil(value))} left`;
}

export function formatNextInCountdown(remainingSeconds) {
  if (typeof remainingSeconds !== "number" || !Number.isFinite(remainingSeconds)) return "Next in…";
  if (remainingSeconds <= 0) return OVERDUE_ETA_TEXT;
  return `Next in ${formatGenerationDuration(Math.ceil(remainingSeconds))}`;
}

export function checkpointRankMarkup(grade) {
  const tier = CHECKPOINT_TIER_DEFINITIONS.find((tier) => tier.id === grade) || CHECKPOINT_TIER_DEFINITIONS[2];
  return `<span class="checkpoint-rank checkpoint-tier-${tier.id}" aria-label="Tier ${tier.label}"><span>${tier.label}</span></span>`;
}

function photoCheckpointMarkup(generation, ranks, change) {
  const name = generationCheckpointLabel(generation);
  if (!name) return "";
  const identity = generation.checkpoint_id;
  const grade = checkpointRank(identity, ranks);
  const index = CHECKPOINT_TIER_DEFINITIONS.findIndex((tier) => tier.id === grade);
  const busy = change?.status === "saving";
  const notice = change?.identity === identity ? change : null;
  const arrows = identity ? `<span class="checkpoint-rank-actions" role="group" aria-label="Checkpoint rank">${[-1, 1].map((step) => {
    const next = CHECKPOINT_TIER_DEFINITIONS[index + step]?.id;
    const label = next ? `${step < 0 ? "Raise" : "Lower"} checkpoint from ${grade} to ${next}` : `Already at ${step < 0 ? "highest" : "lowest"} rank ${grade}`;
    return `<button type="button" class="checkpoint-rank-arrow" data-action="rank-checkpoint" data-checkpoint-id="${escapeHtml(identity)}" data-rank-step="${step}" aria-label="${label}" title="${label}" ${!next || busy ? "disabled" : ""}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="${step < 0 ? "m5 9 5-5 5 5M10 4v12" : "m5 11 5 5 5-5M10 4v12"}" /></svg></button>`;
  }).join("")}</span>` : "";
  const feedback = notice ? notice.status === "error"
    ? `${escapeHtml(`${notice.from} → ${notice.to} wasn’t saved. Still ${grade}.`)} <button type="button" data-action="retry-checkpoint-rank" data-checkpoint-id="${escapeHtml(identity)}" title="${escapeHtml(notice.message || "Retry saving rank")}">Retry</button>`
    : escapeHtml(`${notice.from} → ${notice.to} · ${notice.status === "saving" ? "Saving…" : "Saved"}`) : "";
  return `<div class="photo-viewer-checkpoint-block"><div class="photo-viewer-checkpoint checkpoint-tier-${grade}" title="${escapeHtml(name)}">${identity ? checkpointRankMarkup(grade) : ""}<span class="checkpoint-name">${escapeHtml(name)}</span>${arrows}</div><div class="checkpoint-rank-feedback" role="${notice?.status === "error" ? "alert" : "status"}" ${notice?.status === "error" ? 'data-rank-error="true"' : ""}>${feedback}</div></div>`;
}

export function photoViewerMarkup(
  generation,
  navigation = {},
  requestedViewMode = "fill",
  requestedPlaybackMode = "hold",
  { activity = "", loading = false, loadError = null, checkpointTiers = {}, checkpointRankChange = null } = {},
) {
  const artifact = generation?.display_artifact;
  const sourceName = generationSourceName(generation);
  const runtimeName = generationComfyuiInstanceName(generation);
  const checkpointLabel = photoCheckpointMarkup(generation, checkpointTiers, checkpointRankChange);
  const hasImage = artifact?.kind === "image";
  const viewMode = ["actual", "fit"].includes(requestedViewMode) ? requestedViewMode : "fill";
  const playbackMode = requestedPlaybackMode === "slideshow" ? "slideshow" : "hold";
  const active = ["queued", "dispatching", "running", "cancel_requested"].includes(generation?.status);
  const status = generation?.progress?.label || generation?.current_stage_label || statusLabel(generation?.status);
  const media = hasImage
    ? `<img src="${escapeHtml(artifact.content_url)}" alt="${escapeHtml(`${sourceName}${runtimeName ? `, ${runtimeName}` : ""}, ${statusLabel(generation.status)}`)}" draggable="false" />`
    : `<div class="photo-viewer-placeholder"><strong>No image is available.</strong></div>`;
  return `<div class="photo-viewer-frame" data-photo-generation-id="${escapeHtml(generation?.id || "")}">
    <div class="photo-viewer-media" data-photo-view-mode="${viewMode}">${media}</div>
    <div class="photo-viewer-load-status" role="status" ${loading || loadError ? "" : "hidden"}>${loadError ? `${escapeHtml(loadError)} <button type="button" class="button secondary" data-action="retry-photo">Retry</button>` : "Loading image…"}</div>
    <div class="photo-viewer-generation-dock">
      <div class="photo-viewer-activity-host" aria-live="off" aria-atomic="true">${activity}</div>
    </div>
    <div class="photo-viewer-toolbar">
      ${checkpointLabel}
      ${downloadButtonMarkup(artifact, "photo-viewer-download photo-viewer-control")}
      ${pushToComfyUIControlMarkup(artifact, "photo-viewer-push photo-viewer-control")}
      ${favoriteButtonMarkup(generation, "photo-viewer-favorite photo-viewer-control")}
      ${deleteGenerationButtonMarkup(generation, "photo-viewer-delete photo-viewer-control")}
      <div class="photo-viewer-toggle photo-viewer-slideshow photo-viewer-control" data-photo-toggle-state="${playbackMode}" role="group" aria-label="Playback mode">
        <button type="button" class="photo-viewer-toggle-label" data-action="set-photo-playback" data-photo-playback-mode="hold" aria-pressed="${playbackMode === "hold"}">Hold</button>
        <button type="button" class="photo-viewer-toggle-switch app-switch-track" data-action="toggle-photo-slideshow" role="switch" aria-label="Slideshow mode" aria-checked="${playbackMode === "slideshow"}"><span class="photo-viewer-toggle-thumb app-switch-thumb" aria-hidden="true"></span></button>
        <button type="button" class="photo-viewer-toggle-label" data-action="set-photo-playback" data-photo-playback-mode="slideshow" aria-pressed="${playbackMode === "slideshow"}">Slideshow</button>
      </div>
      <div class="photo-viewer-view-controls" role="group" aria-label="Image sizing">
        <button type="button" class="photo-viewer-one-to-one photo-viewer-control" data-action="set-photo-view" data-photo-view-mode="actual" aria-pressed="${viewMode === "actual"}" title="Show one image pixel per screen pixel">1:1</button>
        <div class="photo-viewer-toggle photo-viewer-mode photo-viewer-control" data-photo-toggle-state="${viewMode}">
          <button type="button" class="photo-viewer-toggle-label" data-action="set-photo-view" data-photo-view-mode="fit" aria-pressed="${viewMode === "fit"}">Fit</button>
          <button type="button" class="photo-viewer-toggle-switch app-switch-track" data-action="toggle-photo-view" role="switch" aria-label="Fill image" aria-checked="${viewMode === "fill"}"><span class="photo-viewer-toggle-thumb app-switch-thumb" aria-hidden="true"></span></button>
          <button type="button" class="photo-viewer-toggle-label" data-action="set-photo-view" data-photo-view-mode="fill" aria-pressed="${viewMode === "fill"}">Fill</button>
        </div>
      </div>
    </div>
    <button type="button" class="photo-viewer-fullscreen photo-viewer-control" data-action="toggle-photo-fullscreen" aria-pressed="false">Full screen</button>
    <button type="button" class="photo-viewer-close photo-viewer-control" data-action="close-photo" aria-label="Close image viewer">×</button>
    ${navigation.hasNewer ? '<button type="button" class="photo-viewer-nav photo-viewer-newer photo-viewer-control" data-action="navigate-photo" data-direction="newer" aria-label="View newer generation">‹</button>' : ""}
    ${navigation.hasOlder ? '<button type="button" class="photo-viewer-nav photo-viewer-older photo-viewer-control" data-action="navigate-photo" data-direction="older" aria-label="View older generation">›</button>' : ""}
    ${active ? `<div class="photo-viewer-status" role="status">${escapeHtml(status)}${runtimeName ? ` · ${escapeHtml(runtimeName)}` : ""}</div>` : ""}
    <div class="photo-viewer-next-in" role="timer" hidden></div>
  </div>`;
}

export function favoriteButtonMarkup(generation, extraClasses = "", itemType = "generation") {
  const active = Boolean(generation.is_favorite);
  const label = active ? "Remove from Favorites" : "Add to Favorites";
  return `<button type="button" class="favorite-button${extraClasses ? ` ${extraClasses}` : ""}" data-action="${itemType === "collection" ? "toggle-collection-favorite" : "toggle-favorite"}" data-${itemType}-id="${escapeHtml(generation.id)}" aria-label="${label}" aria-pressed="${active}" title="${label}">
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21s-7.2-4.4-9.5-8.7C.7 8.8 2.2 4.5 6.1 3.4c2.2-.6 4.5.2 5.9 2 1.4-1.8 3.7-2.6 5.9-2 3.9 1.1 5.4 5.4 3.6 8.9C19.2 16.6 12 21 12 21Z" /></svg>
  </button>`;
}

export function detailMarkup(detail, { canDelete = true } = {}) {
  const artifacts = detail.artifacts || [];
  const imageGroups = detailImageGroups(detail, artifacts);
  const imageCount = Object.values(imageGroups).reduce((count, images) => count + images.length, 0);
  const source = detail.generation_source || {};
  const revision = source.revision || source;
  const legacyWorkflow = detail.workflow || {};
  const effective = detail.effective_parameters || detail.effective_controls || {};
  const warnings = messageValues(detail.warnings);
  const errors = [...messageValues(detail.errors), ...(detail.error_message ? [detail.error_message] : [])];
  const sourceName = generationSourceName(detail);
  const runtimeName = generationComfyuiInstanceName(detail);
  const duration = formatGenerationDuration(detail.generation_duration_seconds);
  return `<form method="dialog" class="dialog-frame">
    <header class="dialog-header"><div><h2>${escapeHtml(sourceName)}</h2><p>${escapeHtml(statusLabel(detail.status))}${runtimeName ? ` · ${escapeHtml(runtimeName)}` : ""}${duration ? ` · Generation time: ${escapeHtml(duration)}` : ""}</p></div><button class="icon-button" value="close" aria-label="Close details">×</button></header>
    <div class="detail-content">
      ${generationInputsMarkup(detail)}
      ${messageAlertMarkup("warning", warnings, "Generation warnings")}
      ${messageAlertMarkup("error", errors, "Generation errors")}
      <div class="result-image-groups" aria-label="Generation images">${imageCount ? [
        detailImageGroupMarkup("Primary result", "The workflow-authored final output.", imageGroups.final),
        detailImageGroupMarkup("Prototypes and earlier passes", "Useful preview stages retained by the workflow.", imageGroups.preview),
        detailImageGroupMarkup("Comparisons and alternates", "Authored comparison stages and alternate treatments.", imageGroups.comparison),
        detailImageGroupMarkup("Auxiliary images", "Other images intentionally published by the workflow.", imageGroups.auxiliary),
        detailImageGroupMarkup("Additional images", "Native ComfyUI images outside the authored publisher hierarchy.", imageGroups.additional),
      ].join("") : '<section class="artifact-viewer"><div class="status-placeholder"><strong>No image artifact was retained.</strong></div></section>'}</div>
      ${resultDetailsMarkup("Declared output metadata", detail.declared_outputs, "No declared outputs were returned.")}
      ${resultSectionMarkup("Additional outputs", detail.unmapped_outputs, "No additional native outputs were returned.")}
      ${hasResult(detail.warnings) || hasResult(detail.errors) ? `<details class="provenance"><summary>Warning and error details</summary><pre class="result-json">${escapeHtml(prettyJson({ warnings: detail.warnings || [], errors: detail.errors || [] }))}</pre></details>` : ""}
      <section class="timeline"><h3>Artifact timeline</h3>${artifacts.length ? `<ol>${artifacts.map((artifact) => `<li><span class="timeline-dot state-${escapeHtml(artifact.state)}"></span><div><strong>${escapeHtml(artifact.role || artifact.output_id || "Output")}</strong><small>${escapeHtml(artifact.state || "available")} · sequence ${artifact.sequence ?? "—"}${Number.isInteger(artifact.batch_index) ? ` · batch ${artifact.batch_index + 1}` : ""}</small></div></li>`).join("")}</ol>` : '<p class="muted">No application-owned artifact timeline was recorded.</p>'}</section>
      <details class="provenance"><summary>Technical provenance</summary><dl>
        <dt>Source key</dt><dd><code>${escapeHtml(source.source_key || source.source_id || legacyWorkflow.workflow_id || "—")}</code></dd>
        <dt>Execution runtime</dt><dd>${escapeHtml(runtimeName || "—")}</dd>
        <dt>Publication instance</dt><dd>${escapeHtml(source.instance_id || "—")}</dd>
        <dt>Publication</dt><dd><code>${escapeHtml(revision.publication_id || legacyWorkflow.workflow_version || "—")}</code></dd>
        <dt>Workflow hash</dt><dd><code>${escapeHtml(revision.workflow_sha256 || legacyWorkflow.ui_graph_sha256 || "—")}</code></dd>
        <dt>API hash</dt><dd><code>${escapeHtml(revision.api_sha256 || legacyWorkflow.api_graph_sha256 || "—")}</code></dd>
        <dt>Manifest hash</dt><dd><code>${escapeHtml(revision.manifest_sha256 || legacyWorkflow.contract_sha256 || "—")}</code></dd>
        <dt>ComfyUI prompt ID</dt><dd><code>${escapeHtml(detail.prompt_id || "Not assigned")}</code></dd>
        ${hasResult(detail.comfyui_status) ? `<dt>ComfyUI status</dt><dd><pre class="result-json">${escapeHtml(prettyJson(detail.comfyui_status))}</pre></dd>` : ""}
        <dt>Effective parameters</dt><dd><pre class="result-json">${escapeHtml(prettyJson(effective))}</pre></dd>
        ${detail.resolved_seeds ? `<dt>Resolved seeds</dt><dd><pre class="result-json">${escapeHtml(prettyJson(detail.resolved_seeds))}</pre></dd>` : ""}
        ${detail.final_prompt ? `<dt>Final submitted prompt</dt><dd class="provenance-prompt">${escapeHtml(detail.final_prompt)}</dd>` : ""}
      </dl></details>
      <details class="provenance raw-history"><summary>Raw ComfyUI history</summary><pre class="result-json">${escapeHtml(prettyJson(detail.raw_history || {}))}</pre></details>
    </div>
    <footer class="dialog-actions">
      ${detail.cancel_allowed ? `<button type="button" class="button secondary" data-action="cancel-generation" data-generation-id="${escapeHtml(detail.id)}">Cancel generation</button>` : ""}
      ${canDelete ? `<button type="button" class="button destructive" data-action="delete-generation" data-generation-id="${escapeHtml(detail.id)}" ${detail.delete_pending ? "disabled" : ""}>${detail.delete_pending ? "Deletion pending…" : "Delete permanently"}</button>` : ""}
      <button class="button primary" value="close">Close</button>
    </footer>
  </form>`;
}

function generationInputsMarkup(detail) {
  const effective = detail.effective_parameters || detail.effective_controls || {};
  const definitions = Array.isArray(detail.input_definitions) ? detail.input_definitions : [];
  const known = new Set(definitions.map((input) => String(input.id)));
  const inputs = [
    ...definitions,
    ...Object.keys(effective)
      .filter((id) => !known.has(id))
      .map((id) => ({ id, label: humanizeInputId(id) })),
  ];
  const promptInput = inputs.find(
    (input) => input.semantic_role === "positive_prompt" || input.id === "prompt.text" || input.id === "prompt",
  );
  const prompt = detail.final_prompt || (promptInput ? effective[promptInput.id] : "");
  const widthInput = inputs.find((input) => input.semantic_role === "width");
  const heightInput = inputs.find((input) => input.semantic_role === "height");
  const resolutionInput = inputs.find((input) => input.type === "resolution");
  const omitted = new Set([promptInput?.id, widthInput?.id, heightInput?.id, resolutionInput?.id].filter(Boolean));
  const facts = [];
  const resolution = resolutionDisplayValue(effective, widthInput, heightInput, resolutionInput);
  if (resolution) facts.push({ label: "Resolution", value: resolution });
  for (const input of inputs) {
    if (omitted.has(input.id) || !Object.hasOwn(effective, input.id)) continue;
    const value = detail.resolved_seeds?.[input.id] ?? effective[input.id];
    facts.push({ label: input.label || humanizeInputId(input.id), value: inputDisplayValue(input, value) });
  }
  const promptMarkup = prompt
    ? `<div class="generation-prompt"><span>Prompt</span><p>${escapeHtml(prompt)}</p></div>`
    : `<div class="generation-prompt empty"><span>Prompt</span><p>No prompt was retained.</p></div>`;
  const factsMarkup = facts.length
    ? `<dl class="generation-input-grid">${facts.map((fact) => `<div><dt>${escapeHtml(fact.label)}</dt><dd>${escapeHtml(fact.value)}</dd></div>`).join("")}</dl>`
    : '<p class="muted generation-input-empty">No additional submitted inputs were retained.</p>';
  return `<section class="generation-inputs" aria-labelledby="generation-inputs-heading">
    <h3 id="generation-inputs-heading">Generation inputs</h3>
    ${promptMarkup}
    ${factsMarkup}
  </section>`;
}

function resolutionDisplayValue(effective, widthInput, heightInput, resolutionInput) {
  if (widthInput && heightInput && effective[widthInput.id] != null && effective[heightInput.id] != null) {
    return `${effective[widthInput.id]} × ${effective[heightInput.id]}`;
  }
  const value = resolutionInput ? effective[resolutionInput.id] : null;
  if (value && typeof value === "object" && value.width != null && value.height != null) {
    return `${value.width} × ${value.height}`;
  }
  return "";
}

function inputDisplayValue(input, value) {
  if (input.type === "lora_stack" && Array.isArray(value)) {
    return value.map((entry, index) => `${index + 1}. ${input.items?.find((item) => item.id === entry.id)?.label || entry.id}: ${entry.strength}${entry.strength === 0 ? " (skipped)" : ""}`).join(" → ");
  }
  if (input.type === "choice" && Array.isArray(input.choices)) {
    const choice = input.choices.find((item) => (item?.value ?? item) === value);
    if (choice && typeof choice === "object") return choice.label || choice.value;
  }
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (value == null || value === "") return "Not set";
  if (typeof value === "object") return prettyJson(value);
  return String(value);
}

function humanizeInputId(value) {
  const words = String(value || "Input").replaceAll(/[._-]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function messageValues(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.flatMap(messageValues);
  if (typeof value === "string") return [value];
  if (typeof value === "object" && value.message) {
    return [value.code ? `${value.code}: ${value.message}` : String(value.message)];
  }
  if (typeof value === "object") {
    return Object.entries(value).map(([key, item]) => `${key}: ${warningText(item)}`);
  }
  return [String(value)];
}

function messageAlertMarkup(kind, messages, heading) {
  const unique = [...new Set(messages.filter(Boolean))];
  if (!unique.length) return "";
  return `<div class="inline-alert ${kind} result-messages" role="${kind === "error" ? "alert" : "status"}"><strong>${escapeHtml(heading)}</strong><ul>${unique.map((message) => `<li>${escapeHtml(message)}</li>`).join("")}</ul></div>`;
}

function hasResult(value) {
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value && typeof value === "object" && Object.keys(value).length);
}

function resultSectionMarkup(heading, value, emptyMessage) {
  return `<section class="result-section"><h3>${escapeHtml(heading)}</h3>${hasResult(value) ? `<pre class="result-json">${escapeHtml(prettyJson(value))}</pre>` : `<p class="muted">${escapeHtml(emptyMessage)}</p>`}</section>`;
}

function resultDetailsMarkup(heading, value, emptyMessage) {
  return `<details class="provenance result-details"><summary>${escapeHtml(heading)}</summary>${hasResult(value) ? `<pre class="result-json">${escapeHtml(prettyJson(value))}</pre>` : `<p class="muted">${escapeHtml(emptyMessage)}</p>`}</details>`;
}

function prettyJson(value) {
  try {
    return JSON.stringify(value, null, 2) ?? "{}";
  } catch {
    return String(value ?? "{}");
  }
}

function detailImageGroups(detail, artifacts) {
  const groups = { final: [], preview: [], comparison: [], auxiliary: [], additional: [] };
  const declared = declaredOutputList(detail.declared_outputs);
  const artifactImages = artifacts.filter((item) => item.kind === "image" && item.content_url);
  const usedArtifactIds = new Set();
  const usedFallbackKeys = new Set();

  for (const output of declared) {
    const outputId = String(output.id || output.output_id || "");
    const role = ["final", "preview", "comparison", "auxiliary"].includes(output.role)
      ? output.role
      : "auxiliary";
    const candidates = [];
    collectOutputImages(output.artifacts, output.label || outputId || role, candidates);
    for (const artifact of artifactImages) {
      if (String(artifact.output_id || "") === outputId) candidates.push(artifact);
    }
    for (const image of uniqueLogicalImages(candidates)) {
      rememberLogicalImage(image, usedArtifactIds, usedFallbackKeys);
      groups[role].push({
        ...image,
        output_id: image.output_id || outputId,
        role,
        label: output.label || outputId || roleLabel(role),
        description: output.description || "",
      });
    }
  }

  for (const artifact of artifactImages) {
    if (logicalImageWasUsed(artifact, usedArtifactIds, usedFallbackKeys)) continue;
    groups.additional.push({ ...artifact, label: artifact.output_id || "Native output" });
    rememberLogicalImage(artifact, usedArtifactIds, usedFallbackKeys);
  }
  const nativeImages = [];
  collectOutputImages(detail.unmapped_outputs, "Native output", nativeImages);
  for (const image of uniqueLogicalImages(nativeImages)) {
    if (logicalImageWasUsed(image, usedArtifactIds, usedFallbackKeys)) continue;
    groups.additional.push(image);
    rememberLogicalImage(image, usedArtifactIds, usedFallbackKeys);
  }
  return groups;
}

function declaredOutputList(value) {
  if (Array.isArray(value)) return value.filter((item) => item && typeof item === "object");
  if (!value || typeof value !== "object") return [];
  return Object.entries(value)
    .filter(([, item]) => item && typeof item === "object")
    .map(([id, item]) => ({ id, ...item }));
}

function uniqueLogicalImages(images) {
  const seen = new Set();
  return images.filter((image) => {
    if (!image?.content_url) return false;
    const key = logicalImageKey(image);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function logicalImageKey(image) {
  if (image.id) return `id:${image.id}`;
  return [image.output_id || "", image.batch_index ?? "", image.content_url || ""].join(":");
}

function rememberLogicalImage(image, ids, fallbackKeys) {
  if (image.id) ids.add(String(image.id));
  else fallbackKeys.add(logicalImageKey(image));
}

function logicalImageWasUsed(image, ids, fallbackKeys) {
  return image.id ? ids.has(String(image.id)) : fallbackKeys.has(logicalImageKey(image));
}

function collectOutputImages(value, label, images) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectOutputImages(item, `${label} ${index + 1}`, images));
    return;
  }
  if (!value || typeof value !== "object") return;
  const contentUrl = value.content_url || value.asset_url;
  if (typeof contentUrl === "string" && contentUrl.startsWith("/")) {
    images.push({
      ...value,
      content_url: contentUrl,
      role: value.role || value.output_id || label,
      state: value.state || "available",
    });
  }
  for (const [key, item] of Object.entries(value)) {
    if (["content_url", "asset_url", "thumbnail_url"].includes(key)) continue;
    collectOutputImages(item, value.output_id || value.role || key || label, images);
  }
}

function detailImageGroupMarkup(heading, description, images) {
  if (!images.length) return "";
  return `<section class="result-image-group"><header><h3>${escapeHtml(heading)}</h3><p>${escapeHtml(description)}</p></header><div class="artifact-viewer">${images.map(detailImageMarkup).join("")}</div></section>`;
}

function detailImageMarkup(image) {
  const label = image.label || image.output_id || roleLabel(image.role) || "Generated image";
  const state = image.state || "available";
  const batch = Number.isInteger(image.batch_index) ? ` · batch ${image.batch_index + 1}` : "";
  const description = image.description ? `<span>${escapeHtml(image.description)}</span>` : "";
  return `<figure><a class="artifact-image-link" href="${escapeHtml(image.content_url)}" target="_blank" rel="noopener"><img src="${escapeHtml(image.content_url)}" alt="${escapeHtml(`${label}, ${state}`)}" /></a><figcaption><span><strong>${escapeHtml(label)}</strong> · ${escapeHtml(state)}${batch}</span>${description}<a class="artifact-download" href="${escapeHtml(image.content_url)}" download>Download image</a></figcaption></figure>`;
}

function roleLabel(role) {
  return {
    final: "Final",
    preview: "Prototype",
    comparison: "Comparison",
    auxiliary: "Auxiliary",
    unmapped: "Native output",
  }[role] || "Generated image";
}

export function serviceBannerMarkup(
  services,
  status = "ready",
  message = null,
  comfyuiInstances = null,
) {
  if (comfyuiInstances) {
    const instances = Array.isArray(comfyuiInstances.instances)
      ? comfyuiInstances.instances
      : [];
    if (comfyuiInstances.status === "loading") {
      return '<div class="service-banner" role="status"><strong>Checking ComfyUI runtimes.</strong><span>Gallery history remains available while runtime status loads.</span></div>';
    }
    if (comfyuiInstances.status === "error") {
      return `<div class="service-banner" role="status"><strong>Runtime status unavailable.</strong><span>${escapeHtml(comfyuiInstances.message || "Generation remains paused; history is still available.")}</span></div>`;
    }
    const workers = instances.filter((item) => item.in_image_pool);
    const pool = workers.length
      ? workers
      : instances.filter((item) => item.id === comfyuiInstances.selectedInstanceId);
    if (!pool.length) {
      return '<div class="service-banner" role="status"><strong>Image service is not configured.</strong><span>Check the server environment; history remains available.</span></div>';
    }
    const availableWorkers = pool.filter((item) => item.available !== false);
    // A partially degraded pool still generates, so it stays banner-free.
    if (!availableWorkers.length) {
      const first = pool[0];
      const heading = pool.length > 1
        ? "Image workers unavailable."
        : `${first.label || first.id} unavailable.`;
      return `<div class="service-banner" role="status"><strong>${escapeHtml(heading)}</strong><span>${escapeHtml(first.message || "Image jobs wait for a worker to recover; prompt generation and history remain available.")}</span></div>`;
    }
    return "";
  }
  if (status === "loading") {
    return '<div class="service-banner" role="status"><strong>Checking generation service.</strong><span>Gallery history remains available while generation status loads.</span></div>';
  }
  if (status === "error") {
    return `<div class="service-banner" role="status"><strong>Service status unavailable.</strong><span>${escapeHtml(message || "Generation remains paused; history is still available.")}</span></div>`;
  }
  const comfy = services.find((item) => item.service === "comfyui");
  if (!comfy || comfy.available) return "";
  return `<div class="service-banner" role="status"><strong>ComfyUI unavailable.</strong><span>${escapeHtml(comfy.message || "Generation is paused; history remains available.")}</span></div>`;
}


export function serverControlsMarkup(state) {
  return `<div class="auto-generation-server-settings">
    <div class="auto-limit-row"><label for="auto-generate-limit" title="Blank for unlimited.">Stop after</label>
      <input id="auto-generate-limit" type="number" min="1" max="1000000" step="1" placeholder="Unlimited" aria-label="Images queued limit" value="${state.maxAutoGenerations ?? ""}" ${state.automationBusy ? "disabled" : ""} />
      <span>images queued</span></div>
  </div>`;
}

function waitingAge(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return "a moment";
  if (value < 90) return `${Math.round(value)} s`;
  if (value < 5400) return `${Math.round(value / 60)} min`;
  return `${Math.round(value / 3600)} h`;
}

export function automationStatusMarkup(state) {
  const auto = state.automation;
  const syncStatus = state.autoSettingsStatus;
  // The toggle stays on while the server is blocked or retrying, so say why nothing is running.
  const blocked = auto?.status === "blocked";
  const reason = auto?.enabled && auto.message && (blocked || auto.status === "retrying")
    ? `<p class="automation-status-message${blocked ? " is-blocked" : ""}" role="${blocked ? "alert" : "status"}">${escapeHtml(auto.message)}</p>` : "";
  // "Waiting" with no error looks exactly like "about to start". When the server says what the
  // loop is waiting on, and for how long, say that too — including when the answer is hours.
  const waiting = auto?.enabled && auto.waiting_reason
    ? `<p class="automation-status-message" role="status">Waiting on ${auto.waiting_reason === "preparation_active" ? "a prompt" : "an image"} that started ${escapeHtml(waitingAge(auto.waiting_age_seconds))} ago.</p>` : "";
  const retry = auto?.status === "blocked" && auto.error_code !== "collection_deleted"
    ? '<button class="button low" data-action="retry-auto-generate">Retry Auto-generate</button>' : "";
  const error = ["error", "conflict"].includes(syncStatus) && state.autoSettingsMessage
    ? `<div class="auto-settings-status" role="alert">${escapeHtml(state.autoSettingsMessage)}<button class="button low" data-action="retry-auto-settings">Retry changes</button></div>` : "";
  return reason + waiting + retry + error;
}

export function sharedSettingsStatusMarkup(state) {
  const settingsStatus = state.sharedSettingsStatus;
  return `<div class="shared-settings-status" role="status">
      ${settingsStatus === "loading" ? "Loading shared settings…" : settingsStatus === "saving" ? "Saving settings…" : settingsStatus === "saved" ? "Settings saved across devices" : ""}
      ${settingsStatus === "error" ? `${escapeHtml(state.sharedSettingsMessage || "Settings could not be saved.")} <button class="button low" data-action="settings-retry">Retry settings</button>` : ""}
      ${settingsStatus === "conflict" ? `Settings changed on another device. Your edits are preserved. <button class="button low" data-action="settings-use-saved">Use saved version</button><button class="button low" data-action="settings-keep-local">Keep my edit</button>` : ""}
    </div>`;
}
