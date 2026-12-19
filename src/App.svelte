<script lang="ts">
  import { onMount } from "svelte";
  import type { Vec } from "./geom/vec";
  import Canvas from "./lib/Canvas.svelte";
  import ConfirmDialog from "./lib/ConfirmDialog.svelte";
  import ContextMenu from "./lib/ContextMenu.svelte";
  import DocumentSettingsDialog from "./lib/DocumentSettingsDialog.svelte";
  import ExportPngDialog from "./lib/ExportPngDialog.svelte";
  import GoogleFontsDialog from "./lib/GoogleFontsDialog.svelte";
  import ModifierDock from "./lib/ModifierDock.svelte";
  import NewDocumentDialog from "./lib/NewDocumentDialog.svelte";
  import OffsetDialog from "./lib/OffsetDialog.svelte";
  import Notices from "./lib/Notices.svelte";
  import ShareReadyDialog from "./lib/ShareReadyDialog.svelte";
  import Sidebar from "./lib/Sidebar.svelte";
  import StatusBar from "./lib/StatusBar.svelte";
  import ToolStrip from "./lib/ToolStrip.svelte";
  import TopBar from "./lib/TopBar.svelte";
  import { hintFrom } from "./lib/hover-hint";
  import { flushAutosave, scheduleAutosave } from "./persist/autosave";
  import { errorMessage } from "./persist/errors";
  import { autosaveRecord, restoreAutosave } from "./persist/project-io";
  import { watchOtherTabs } from "./persist/tab-presence";
  import {
    app,
    copySelection,
    cutSelection,
    notify,
    pasteText,
    restoreGoogleFonts,
  } from "./state/appState.svelte";
  import { shownSidebarWidth } from "./lib/panel-layout";
  import { runCommand, runEditAction } from "./state/commands";
  import { commandForKey, editActionForKey, fieldPassesKey, type FieldScope } from "./state/keys";

  let cursor = $state<Vec | null>(null);

  // Notices and the narrow-screen dock are fixed to the viewport, so they cannot see the sidebar's
  // width the way an in-flow sibling can. 12px is the gap the old 252px inset left beside a 240px
  // column.
  let viewportPx = $state(window.innerWidth);
  /** A touch screen gets a wider default sidebar (`shownSidebarWidth`). */
  const coarse = matchMedia("(any-pointer: coarse)").matches;
  $effect(() => {
    const onResize = () => (viewportPx = window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  });
  $effect(() => {
    // The width the sidebar shows: the pref clamped to this viewport, as `Sidebar` clamps it.
    const px = shownSidebarWidth(app.prefs.sidebarPx, viewportPx, coarse);
    document.documentElement.style.setProperty("--sidebar-inset", `${px + 12}px`);
  });

  // Autosave starts only after the restore attempt, so the empty startup document never
  // overwrites the saved one. It stays off entirely when storage is unavailable, so we don't
  // schedule a write that would just fail a few seconds later.
  let autosaveEnabled = $state(false);

  onMount(() => {
    void restoreAutosave().then((ok) => (autosaveEnabled = ok));
    // The cached Google families back into the font menu (spec M20 §5). Silent on failure.
    void restoreGoogleFonts();
    return watchOtherTabs(() =>
      notify(
        "error",
        "This editor is also open in another tab. Both tabs share one autosave — keep editing in one tab only.",
      ),
    );
  });

  $effect(() => {
    if (!autosaveEnabled) return;
    void app.session; // any edit, undo, save or document replace
    void app.fileName;
    scheduleAutosave(autosaveRecord, (err) =>
      notify("error", `Autosave failed: ${errorMessage(err)}`),
    );
  });

  // A pending 3 s debounce would otherwise be lost if the tab is closed or backgrounded (e.g.
  // switching apps on iPad) before it fires.
  $effect(() => {
    if (!autosaveEnabled) return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushAutosave();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", flushAutosave);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flushAutosave);
    };
  });

  // The PAGE must never scroll. iOS can still shift it to reveal a focused field above the
  // on-screen keyboard — the on-canvas text field (spec M22 §6), the panel's fields, the dialogs —
  // and does not always shift it back, leaving the app pushed up with a blank band below. Snap it
  // back when focus leaves a field, when the visual viewport resizes (the keyboard opening or
  // closing), and on the page's own `scroll`: Chrome for iPad scrolls a moment AFTER the first two.
  // A no-op wherever the page is already at 0 (always on desktop); element scrollers never fire
  // `scroll` on window. As slop-animator and slop-paint keep it (../CLAUDE.md): this undoes the
  // real page scroll, NOT Chrome for iPad's leftover shift after the keyboard, which lives in
  // Chrome's native view out of the page's reach — there Safari, or the Home Screen app, is the way.
  $effect(() => {
    const resetPageScroll = () => {
      const el = document.scrollingElement;
      if (window.scrollX !== 0 || window.scrollY !== 0 || (el && el.scrollTop !== 0)) {
        window.scrollTo(0, 0);
        if (el) el.scrollTop = 0;
      }
    };
    const onFocusOut = () => requestAnimationFrame(resetPageScroll);
    document.addEventListener("focusout", onFocusOut);
    window.visualViewport?.addEventListener("resize", resetPageScroll);
    window.addEventListener("scroll", resetPageScroll, { passive: true });
    return () => {
      document.removeEventListener("focusout", onFocusOut);
      window.visualViewport?.removeEventListener("resize", resetPageScroll);
      window.removeEventListener("scroll", resetPageScroll);
    };
  });

  /** A press on another control commits the focused text field FIRST (review 2026-11-14). A field
   *  commits on blur, and on iPad a tap on a button does not blur it: the button acted and the
   *  value landed afterwards, on top of it (after an Undo, wiping redo). Only a press on something
   *  that acts counts — a layer row too: it selects, and the value must not land on the new pick.
   *  A press that scrolls a panel, or a scrollbar, leaves the field being typed in. The canvas
   *  blurs on its own press (`Canvas.svelte`), and its text-edit field is skipped. */
  const ACTING_CONTROL =
    'button, a[href], select, input, textarea, [role="button"], [role="menuitem"], [role="option"], [role="tab"], [data-row-id]';
  $effect(() => {
    const onpress = (e: PointerEvent) => {
      const field = document.activeElement;
      if (!isTextField(field) || !(field instanceof HTMLElement)) return;
      if (field.classList.contains("text-edit-field")) return;
      const t = e.target;
      if (!(t instanceof Element) || field.contains(t)) return;
      if (t.closest(ACTING_CONTROL)) field.blur();
    };
    window.addEventListener("pointerdown", onpress, true);
    return () => window.removeEventListener("pointerdown", onpress, true);
  });

  function isEditable(t: EventTarget | null): boolean {
    return (
      t instanceof HTMLElement &&
      (t.isContentEditable ||
        t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT")
    );
  }

  /** Input types that aren't text entry — a focused checkbox etc. must not block clipboard
   *  keyboard shortcuts from acting on the shape selection. Used only by `clipboardIgnored`. */
  const NON_TEXT_INPUT_TYPES = new Set([
    "checkbox",
    "radio",
    "color",
    "range",
    "button",
    "submit",
    "reset",
    "file",
  ]);

  function isTextField(t: EventTarget | null): boolean {
    return (
      t instanceof HTMLElement &&
      (t.isContentEditable ||
        (t.tagName === "INPUT" && !NON_TEXT_INPUT_TYPES.has((t as HTMLInputElement).type)) ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT")
    );
  }

  /** Where a key press starts, for `fieldPassesKey` (review M20/M21): a text field, a non-text
   *  control (slider, swatch, checkbox, select), or neither. */
  function fieldScope(t: EventTarget | null): FieldScope | null {
    if (isTextField(t)) return t instanceof HTMLSelectElement ? "control" : "text";
    return isEditable(t) ? "control" : null;
  }

  function onkeydown(e: KeyboardEvent) {
    // Already handled by the element (the sidebar grip's arrows, the canvas text field's ⌘S): the
    // app must not act on it a second time (review M22).
    if (e.defaultPrevented) return;
    // Modals and menus own the keyboard (they handle Escape themselves).
    if (app.dialog || app.confirm || app.shareReady || app.contextMenu) return;
    if (e.target instanceof Element && e.target.closest('[role="menu"]')) return;
    // Keep native keyboard activation for focused buttons, including menu items.
    if (e.target instanceof HTMLButtonElement && (e.key === " " || e.key === "Enter")) return;
    const scope = fieldScope(e.target);
    if (scope && !fieldPassesKey(scope, e)) return;
    if (e.key === " ") {
      e.preventDefault();
      app.spaceHeld = true;
      return;
    }
    const cmd = commandForKey(e);
    if (cmd) {
      e.preventDefault();
      runCommand(cmd);
      return;
    }
    const action = editActionForKey(e);
    // Only a consumed action is cancelled: Enter with no tool to finish must still activate the
    // focused button, which is a default action of keydown.
    if (action && runEditAction(action)) e.preventDefault();
  }

  function onkeyup(e: KeyboardEvent) {
    if (e.key === " ") app.spaceHeld = false;
  }

  function onpointerover(e: PointerEvent) {
    app.hoverHint = hintFrom(e.target as Element | null, e.pointerType);
  }

  /** Only a mouse leaving the window clears the hint. A direct pointer (touch, and pen on iPad)
   *  gets a `pointerout` with a null `relatedTarget` the instant it lifts — the pointer has ceased
   *  to exist — so clearing on that would erase the press hint a moment after it was set. A touch
   *  or pen hint therefore stands until the next press replaces it (spec M5 §5, invariant 24),
   *  including after a hovering Pencil is lifted off the glass. */
  function onpointerout(e: PointerEvent) {
    if (e.pointerType === "mouse" && !e.relatedTarget) app.hoverHint = null;
  }

  /** A device with no hover gets its hints from a press instead (spec M5 §5). A mouse clears the
   *  hint on press as before — hover will set it again. */
  function onpointerdown(e: PointerEvent) {
    app.hoverHint =
      e.pointerType === "mouse" ? null : hintFrom(e.target as Element | null, e.pointerType);
  }

  /** Text fields and dialogs keep the browser's own clipboard behaviour. */
  function clipboardIgnored(e: Event): boolean {
    return (
      app.dialog !== null ||
      app.confirm !== null ||
      app.shareReady !== null ||
      isTextField(e.target)
    );
  }

  function writeClipboard(e: ClipboardEvent, action: () => string | null) {
    if (clipboardIgnored(e) || !e.clipboardData || app.selection.length === 0) return;
    const text = action();
    if (text === null) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", text);
    e.clipboardData.setData("image/svg+xml", text);
  }

  function onpaste(e: ClipboardEvent) {
    if (clipboardIgnored(e) || !e.clipboardData) return;
    const text = e.clipboardData.getData("image/svg+xml") || e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    pasteText(text);
  }

  // WebKit (Safari, iPad) only enables Edit ▸ Copy/Cut/Paste — and so only fires
  // copy/cut/paste for ⌘C/⌘X/⌘V — when there's a text selection, an editable focus, or a
  // beforecopy/beforecut/beforepaste handler that calls preventDefault(). Harmless elsewhere.
  // Not in lib.dom.d.ts, so <svelte:window> can't type these; register by hand.
  $effect(() => {
    const onBeforeCopyOrCut = (e: Event) => {
      if (!clipboardIgnored(e) && app.selection.length > 0) e.preventDefault();
    };
    const onBeforePaste = (e: Event) => {
      if (!clipboardIgnored(e)) e.preventDefault();
    };
    window.addEventListener("beforecopy", onBeforeCopyOrCut);
    window.addEventListener("beforecut", onBeforeCopyOrCut);
    window.addEventListener("beforepaste", onBeforePaste);
    return () => {
      window.removeEventListener("beforecopy", onBeforeCopyOrCut);
      window.removeEventListener("beforecut", onBeforeCopyOrCut);
      window.removeEventListener("beforepaste", onBeforePaste);
    };
  });

  /** Only the canvas imports a dropped file (`Canvas.svelte`); dropped anywhere else — a panel,
   *  the top bar, a dialog's overlay — the browser's default opened it in place of the app. */
  function stopFileDrop(e: DragEvent) {
    if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  }
</script>

<svelte:window
  {onkeydown}
  {onkeyup}
  onblur={() => (app.spaceHeld = false)}
  oncopy={(e) => writeClipboard(e, copySelection)}
  oncut={(e) => writeClipboard(e, cutSelection)}
  {onpaste}
  {onpointerover}
  {onpointerout}
  {onpointerdown}
  ondragover={stopFileDrop}
  ondrop={stopFileDrop}
/>

<div class="flex h-full flex-col">
  <TopBar />
  <div class="flex min-h-0 flex-1">
    <ToolStrip />
    <main class="relative min-w-0 flex-1">
      <Canvas oncursor={(p) => (cursor = p)} />
      <ModifierDock />
      {#if app.propertiesOpen}
        <div class="absolute inset-y-0 right-0 z-20 flex shadow-xl min-[900px]:hidden">
          <Sidebar />
        </div>
      {/if}
    </main>
    <div class="hidden min-[900px]:flex">
      <Sidebar />
    </div>
  </div>
  <StatusBar {cursor} />
</div>

<ContextMenu />

<Notices />

{#if app.dialog === "new"}
  <NewDocumentDialog />
{:else if app.dialog === "settings"}
  <DocumentSettingsDialog />
{:else if app.dialog === "offset"}
  <OffsetDialog />
{:else if app.dialog === "export"}
  <ExportPngDialog />
{:else if app.dialog === "googleFonts"}
  <GoogleFontsDialog />
{/if}

{#if app.confirm}
  <ConfirmDialog request={app.confirm} />
{/if}

{#if app.shareReady}
  <ShareReadyDialog request={app.shareReady} />
{/if}
