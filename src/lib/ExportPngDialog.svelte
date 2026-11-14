<script lang="ts">
  import { app, exportPng } from "../state/appState.svelte";
  import { exportBox, exportRefusal, sizeLabel, type ExportRegion } from "../state/export-plan";
  import Modal from "./Modal.svelte";
  import ToggleButton from "./ToggleButton.svelte";

  let region = $state<ExportRegion>("artboard");
  let scale = $state<number | null>(1);
  // Exporting the artboard is "give me this document", where the background belongs; exporting a
  // selection is "give me this object", where it almost never does (spec M12 §6). These are
  // defaults, not a standing rule: once the user has touched the toggle themselves, a region
  // change no longer overrides their choice.
  let transparent = $state(false);
  let transparentTouched = $state(false);
  let busy = $state(false);

  const hasSelection = $derived(app.selection.length > 0);
  const box = $derived(exportBox(app.doc, region, app.selection));
  const refusal = $derived(exportRefusal(box, scale ?? Number.NaN));
  const label = $derived(sizeLabel(box, scale ?? Number.NaN));

  function pickRegion(next: ExportRegion) {
    region = next;
    if (!transparentTouched) transparent = next === "selection";
  }

  function setTransparent(on: boolean) {
    transparent = on;
    transparentTouched = true;
  }

  // Cancel (or Escape) while a render runs discards it: the dialog closes at once and the render's
  // result is dropped. Plain, not $state: nothing renders from it.
  let cancelled = false;
  $effect(() => () => {
    cancelled = true;
  });

  function close() {
    cancelled = true;
    if (app.dialog === "export") app.dialog = null;
  }

  async function run() {
    if (refusal || scale === null || busy) return;
    busy = true;
    try {
      await exportPng(region, scale, transparent, { live: () => !cancelled });
      // Only this dialog, and only while it is still open: after a Cancel another dialog — or a
      // new Export dialog — may be the open one now.
      if (!cancelled) close();
    } finally {
      busy = false;
    }
  }
</script>

<Modal title="Export PNG" onclose={close}>
  <div class="flex flex-col gap-1">
    <span class="section-title">Region</span>
    <select
      class="field"
      value={region}
      title="What the PNG covers"
      onchange={(e) => pickRegion(e.currentTarget.value as ExportRegion)}
    >
      <option value="artboard">Artboard</option>
      <option value="selection" disabled={!hasSelection}>
        {hasSelection ? "Selection" : "Selection — nothing selected"}
      </option>
    </select>
  </div>

  <div class="mt-3 flex flex-col gap-1">
    <span class="section-title">Size</span>
    <div class="flex items-center gap-3 text-xs">
      <label class="flex items-center gap-1">
        Scale
        <input class="field w-20" type="number" min="0.01" step="0.5" bind:value={scale} />
      </label>
      <span class="text-muted">×</span>
      <span class="text-muted">→ {label}</span>
    </div>
  </div>

  <div class="mt-3 flex flex-col gap-1">
    <span class="section-title">Background</span>
    <ToggleButton
      label="Transparent"
      ariaLabel="Transparent background"
      value={transparent}
      onchange={setTransparent}
    />
  </div>

  <!-- Always there, so a refusal appearing as Scale is typed moves nothing (invariant 23). -->
  <p class="mt-3 min-h-4 text-xs text-danger" role="status">{refusal ?? ""}</p>

  {#snippet actions()}
    <button class="btn" onclick={close}>Cancel</button>
    <button class="btn btn-primary" disabled={refusal !== null || busy} onclick={run}>
      {busy ? "Exporting…" : "Export"}
    </button>
  {/snippet}
</Modal>
