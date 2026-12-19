<script lang="ts">
  import { onMount, type Snippet } from "svelte";

  let {
    title,
    onclose,
    children,
    actions,
  }: { title: string; onclose: () => void; children: Snippet; actions: Snippet } = $props();

  let dialog: HTMLDialogElement;
  onMount(() => {
    const previous = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      // WebKit can detach the dialog before close() restores its opener.
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        document.activeElement === document.body
      )
        previous.focus({ preventScroll: true });
    };
  });

  // Keep Tab inside the dialog even at the browser chrome boundary.
  function onkeydown(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key !== "Tab") return;
    const items = Array.from(
      dialog.querySelectorAll<HTMLElement>("button,input,textarea,select,a[href],[tabindex]"),
    ).filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
    const first = items[0],
      last = items.at(-1);
    if (!first || !last) return;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
</script>

<dialog
  bind:this={dialog}
  aria-label={title}
  class="m-auto max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-sm overflow-y-auto rounded-lg border border-line bg-panel p-4 text-inherit shadow-xl backdrop:bg-black/50"
  oncancel={(e) => {
    e.preventDefault();
    onclose();
  }}
  {onkeydown}
>
  <h2 class="mb-3 text-sm font-semibold">{title}</h2>
  {@render children()}
  <div class="mt-4 flex justify-end gap-2">
    {@render actions()}
  </div>
</dialog>
