<script lang="ts">
  import { MAX_ARTBOARD } from "../doc/document";
  import { sizeRefusal } from "../doc/doc-resize";
  import { createNewDocument } from "../persist/project-io";
  import { app, hasUnsavedWork } from "../state/appState.svelte";
  import { DEFAULT_NAME } from "../state/doc-name";
  import Modal from "./Modal.svelte";

  const PRESETS = [
    { label: "1920 × 1080", w: 1920, h: 1080 },
    { label: "1080 × 1080", w: 1080, h: 1080 },
    { label: "A4 (96 dpi)", w: 794, h: 1123 },
    { label: "800 × 600", w: 800, h: 600 },
    { label: "512 × 512", w: 512, h: 512 },
  ];

  let name = $state(DEFAULT_NAME);
  let w = $state<number | null>(1920);
  let h = $state<number | null>(1080);
  // The same rule Document settings applies: under 0.01 px a side reopens as 300×150 (review L18).
  const refusal = $derived(sizeRefusal(w, h));

  function close() {
    app.dialog = null;
  }

  function create() {
    if (refusal || w === null || h === null) return;
    close();
    createNewDocument(w, h, name);
  }
</script>

<Modal title="New document" onclose={close}>
  <label class="mb-3 flex flex-col gap-1">
    <span class="section-title">Name</span>
    <span class="flex items-center gap-1 text-xs">
      <input
        class="field min-w-0 flex-1"
        type="text"
        bind:value={name}
        spellcheck="false"
        autocomplete="off"
        title="Document name — used for the saved and exported file names"
      />
      <span class="text-muted">.svg</span>
    </span>
  </label>
  <div class="flex flex-wrap gap-1">
    {#each PRESETS as p (p.label)}
      <button
        class={["btn", p.w === w && p.h === h && "ui-on"]}
        aria-pressed={p.w === w && p.h === h}
        onclick={() => {
          w = p.w;
          h = p.h;
        }}>{p.label}</button
      >
    {/each}
  </div>
  <div class="mt-3 flex flex-col gap-1">
    <span class="section-title">Size</span>
    <div class="flex items-center gap-3 text-xs">
      <label class="flex items-center gap-1">
        W <input
          class="field w-24"
          type="number"
          min="0.01"
          step="any"
          max={MAX_ARTBOARD}
          bind:value={w}
        />
      </label>
      <label class="flex items-center gap-1">
        H <input
          class="field w-24"
          type="number"
          min="0.01"
          step="any"
          max={MAX_ARTBOARD}
          bind:value={h}
        />
      </label>
      <span class="text-muted">px</span>
    </div>
    <span class="min-h-4 text-xs text-muted" role="status">{refusal ?? ""}</span>
  </div>
  {#if hasUnsavedWork()}
    <p class="mt-3 text-xs text-warn">
      The current document has unsaved changes. They will be lost.
    </p>
  {/if}
  {#snippet actions()}
    <button class="btn" onclick={close}>Cancel</button>
    <button class="btn btn-primary" disabled={!!refusal} onclick={create}>Create</button>
  {/snippet}
</Modal>
