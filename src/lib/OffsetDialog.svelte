<script lang="ts">
  import Modal from "./Modal.svelte";
  import {
    app,
    commitDoc,
    setSelection,
    setNodeSel,
    trackDocument,
  } from "../state/appState.svelte";
  import { offsetSelection, type OffsetResult } from "../doc/outline-edit";
  import type { Corner } from "../geom/outline";
  import { findNode } from "../doc/tree";
  import { toPath, transformSubpaths } from "../geom/shapes";
  import { multiply } from "../geom/mat";
  import { subpathsToD } from "../svg/pathdata";
  import { selectionBounds } from "../tools/frame";
  import { unionBox } from "../geom/box";
  import type { Doc } from "../doc/document";
  const current = trackDocument();
  let distance = $state<number | undefined>(10);
  let corner = $state<Corner>("round");
  let copy = $state(true);
  let error = $state("");
  let preview = $state.raw<OffsetResult | null>(null);
  const corners = ["round", "miter", "square"] as const;
  function outline(doc: Doc, ids: readonly string[]) {
    return ids
      .map((id) => {
        const f = findNode(doc, id);
        if (!f || f.node.kind === "group") return "";
        const path = f.node.kind === "path" ? f.node : toPath(f.node);
        return subpathsToD(transformSubpaths(path.subpaths, multiply(f.parent, path.transform)));
      })
      .join(" ");
  }
  const original = $derived(outline(app.doc, app.selection));
  const box = $derived(
    unionBox(
      selectionBounds(app.doc, app.selection),
      preview && selectionBounds(preview.doc, preview.ids),
    ),
  );
  const pad = $derived(box ? Math.max(box.w, box.h) * 0.1 : 0);
  $effect(() => {
    const doc = app.doc,
      ids = app.selection,
      d = distance,
      join = corner,
      duplicate = copy;
    preview = null;
    error = "";
    let live = true;
    const timer = setTimeout(() => {
      void offsetSelection(doc, ids, d ?? NaN, join, duplicate).then(
        (out) => {
          if (live) preview = out;
        },
        (err) => {
          if (live)
            error =
              err instanceof RangeError ? err.message : "Could not build the offset. Try again.";
        },
      );
    }, 90);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  });
  function close() {
    app.dialog = null;
  }
  function apply() {
    if (!preview || !current()) return;
    commitDoc(preview.doc);
    setSelection(preview.ids);
    setNodeSel([]);
    close();
  }
</script>

<Modal title="Offset path" onclose={close}>
  <div class="mb-3 flex h-36 items-center justify-center rounded border border-line bg-raised">
    {#if box && pad > 0}
      <svg
        viewBox="{box.x - pad} {box.y - pad} {box.w + 2 * pad} {box.h + 2 * pad}"
        class="size-full"
        aria-label="Offset preview"
      >
        {#if preview}
          <path
            d={outline(preview.doc, preview.ids)}
            class="fill-accent/15 stroke-accent"
            vector-effect="non-scaling-stroke"
            stroke-width="2"
          />
        {/if}
        <path
          d={original}
          fill="none"
          stroke="currentColor"
          stroke-dasharray="4 3"
          vector-effect="non-scaling-stroke"
        />
      </svg>
    {/if}
  </div>
  <label class="flex items-center justify-between gap-2 text-xs"
    >Distance (px)
    <input
      class="field w-28"
      type="number"
      step="any"
      bind:value={distance}
      onkeydown={(e) => {
        if (e.key === "Enter" && !e.isComposing) apply();
      }}
    />
  </label>
  <p class="mt-1 text-xs text-muted">
    Positive expands. Negative insets. Dashed lines show the original.
  </p>
  <div class="my-3 flex gap-1">
    {#each corners as option (option)}
      <button
        class={["btn flex-1 capitalize", corner === option && "ui-on"]}
        aria-pressed={corner === option}
        onclick={() => (corner = option)}>{option}</button
      >
    {/each}
  </div>
  <label class="flex items-center gap-2 text-xs"
    ><input type="checkbox" bind:checked={copy} />Keep original</label
  >
  <p class="mt-2 min-h-8 text-xs text-muted" role="status">
    {error ||
      (!preview
        ? "Building preview…"
        : copy
          ? "The new path will be selected."
          : "Replaces the selection with editable paths.")}
  </p>
  {#snippet actions()}
    <button class="btn" onclick={close}>Cancel</button>
    <button class="btn btn-primary" disabled={!preview} onclick={apply}>Apply</button>
  {/snippet}
</Modal>
