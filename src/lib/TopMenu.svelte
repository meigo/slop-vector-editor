<script lang="ts">
  import { tick, type Snippet } from "svelte";

  let {
    label,
    active = $bindable(),
    children,
  }: {
    label: string;
    active: string | null;
    children: Snippet;
  } = $props();

  let trigger: HTMLButtonElement;
  let menu = $state<HTMLDivElement>();
  const open = $derived(active === label);

  function close() {
    active = null;
    trigger.focus({ preventScroll: true });
  }

  async function show(last = false) {
    active = label;
    await tick();
    if (!open || !menu) return;
    const items = menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    items[last ? items.length - 1 : 0]?.focus({ preventScroll: true });
  }

  function navigate(e: KeyboardEvent) {
    if (
      e.defaultPrevented ||
      !open ||
      !menu ||
      e.isComposing ||
      e.keyCode === 229 ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey
    )
      return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const buttons = Array.from(
        trigger
          .closest("header")!
          .querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]'),
      );
      const step = e.key === "ArrowRight" ? 1 : -1;
      e.preventDefault();
      buttons[(buttons.indexOf(trigger) + step + buttons.length) % buttons.length].click();
      return;
    }
    if (e.key === "Tab") {
      close();
      return;
    }
    if (!["Escape", "ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    if (e.key === "Escape") return close();
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    const index = items.findIndex((item) => item === document.activeElement);
    const step = e.key === "ArrowDown" ? 1 : -1;
    let next = (index + step + items.length) % items.length;
    if (e.key === "Home") next = 0;
    if (e.key === "End" || (index < 0 && e.key === "ArrowUp")) next = items.length - 1;
    items[next]?.focus();
  }
</script>

<svelte:window onkeydowncapture={navigate} />

<div class="relative shrink-0">
  <button
    bind:this={trigger}
    class={[
      "inline-flex h-8 shrink-0 items-center gap-1 rounded px-1 text-sm whitespace-nowrap hover:bg-raised min-[900px]:px-2",
      open && "ui-on",
    ]}
    aria-haspopup="menu"
    aria-expanded={open}
    onkeydown={(e) => {
      if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        void show(e.key === "ArrowUp");
      }
    }}
    onclick={(e) => {
      if (open) close();
      else if (e.detail === 0) void show();
      else active = label;
    }}>{label}<span aria-hidden="true" class="text-[10px] opacity-70">▾</span></button
  >
  {#if open}
    <button
      class="fixed inset-0 z-40 cursor-default"
      aria-label="Close menu"
      tabindex="-1"
      onclick={close}
    ></button>
    <div
      bind:this={menu}
      onclickcapture={(e) => {
        const item = e.target instanceof Element && e.target.closest('[role="menuitem"]');
        if (item && item.getAttribute("aria-disabled") !== "true")
          trigger.focus({ preventScroll: true });
      }}
      class="absolute top-full left-0 z-50 mt-1 max-h-[calc(100dvh-3rem)] w-56 overflow-y-auto rounded border border-line bg-panel py-1 shadow-lg"
      role="menu"
      aria-label={label}
    >
      {@render children()}
    </div>
  {/if}
</div>
