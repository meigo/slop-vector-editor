<script lang="ts">
  import { untrack } from "svelte";
  import type { Vec } from "../geom/vec";
  import { createFingerTap } from "../input/finger-tap";
  import { createLongPress, opensContextMenu } from "../input/long-press";
  import { fingerPicks, isFingerTap } from "../input/finger-pick";
  import { errorMessage } from "../persist/errors";
  import { routePointerDown } from "../input/route";
  import {
    app,
    dockMods,
    fitArtboard,
    importSvgText,
    notify,
    openContextMenu,
    registerGestureCancel,
    setOverlay,
    setPrefs,
    setView,
    setViewportSize,
    undo,
    redo,
  } from "../state/appState.svelte";
  import {
    docToScreen,
    panBy,
    pinch,
    rotateAt,
    screenToDoc,
    snappedRotation,
    viewAngle,
    viewMatrix,
    wheelView,
    zoomAt,
  } from "../state/viewport";
  import { storeContext } from "../tools/context";
  import { TOOLS } from "../tools/registry";
  import { titleAt } from "../tools/text-tool";
  import type { Tool, ToolEvent } from "../tools/tool";
  import NodeView from "./NodeView.svelte";
  import Overlay from "./Overlay.svelte";
  import TextEditField from "./TextEditField.svelte";

  let { oncursor }: { oncursor: (p: Vec | null) => void } = $props();

  type Gesture =
    | { kind: "tool"; pointerId: number; tool: Tool }
    | { kind: "pan"; pointerId: number }
    | { kind: "pinch" };

  let host: HTMLDivElement;
  let width = $state(0);
  let height = $state(0);
  let gesture = $state.raw<Gesture | null>(null);
  /** Once a Pencil has touched the canvas, fingers only navigate (spec §5). */
  /** Remembered per device (`prefs.pencilSeen`), so the finger rule holds after a reload too. */
  const pencilSeen = $derived(app.prefs.pencilSeen);
  /** `?debug` in the address bar (2026-09-30): a panel listing the last pointer events as the canvas
   *  saw them — type, id, what routing decided, the pointers already down — for device bugs that
   *  synthetic events cannot reproduce (a Pencil over a resting finger in Chrome on iPad). */
  const debugPointers = new URLSearchParams(location.search).has("debug");
  let pointerLog = $state<string[]>([]);
  function logPointer(line: string) {
    if (!debugPointers) return;
    const t = (performance.now() / 1000).toFixed(2);
    pointerLog = [`${t} ${line}`, ...pointerLog].slice(0, 14);
  }
  /** Two-finger tap = undo, three = redo (`input/finger-tap.ts`). Fed every pointer before routing,
   *  which can return early ("ignore", "menu") before the tracking below; a second or third finger
   *  is routed to "pinch" and joins the pinch. */
  const fingerTap = createFingerTap();
  /** A still finger or Pencil held on the canvas opens the context menu (touch has no right-click;
   *  the right-click route stays mouse-only, invariant 16). Firing cancels the tool action the press
   *  began — a pending select or drag is rolled back — and swallows the click the lift then makes,
   *  which would otherwise land on the menu item that opened under the finger. */
  let swallowClickUntil = 0;
  /** "Fingers select" (`input/finger-pick.ts`): a finger pan that may turn out to be a tap, kept
   *  with the view it started from and the press, so the tap can be handed to the tool as a click
   *  as if the finger had never panned. */
  let fingerPick: {
    id: number;
    x: number;
    y: number;
    t: number;
    view: typeof app.view;
    down: PointerEvent;
  } | null = null;
  /** The view when the first of the current touches landed. A two- or three-finger tap allows
   *  15 px of travel, which the pinch has already applied as zoom, pan and twist; the tap puts the
   *  view back to this before undoing (slop-paint review, 2026-11-13). */
  const touchesDown = new Set<number>();
  let tapView: typeof app.view | null = null;
  function liftTouch(id: number) {
    touchesDown.delete(id);
    if (touchesDown.size === 0) tapView = null;
  }
  const longPress = createLongPress((client) => {
    // Checked again at firing: the tool may have changed during the hold, and cancelling a stroke
    // with no menu to open would only lose it (review H1).
    if (!opensContextMenu(app.toolId)) return;
    const r = host.getBoundingClientRect();
    const at = screenToDoc(app.view, { x: client.x - r.left, y: client.y - r.top });
    if (gesture?.kind === "tool") {
      gesture.tool.cancel(storeContext);
      registerGestureCancel(null);
    }
    gesture = null;
    // A finger in "Fingers select" mode: the lift is not a tap as well.
    fingerPick = null;
    if (openContextMenu(at, client, app.lastPointerType)) {
      swallowClickUntil = performance.now() + 1000;
    }
  });
  /** Active pointers in canvas-local px. A plain Map: nothing renders from it. */
  const pointers = new Map<number, Vec>();
  /** Each active pointer's `pointerType`, alongside `pointers`. */
  const pointerTypes = new Map<number, string>();
  /** When the last canvas pointer lifted (`performance.now()`), for `pressing`. */
  let lastPointerEnd = -Infinity;

  /** A canvas press is running or ended a moment ago — the text field's blur asks, so a press on
   *  the canvas does not end on-canvas text editing by moving focus to nothing. The tail covers a
   *  touch, whose compatibility mouse events (and the focus change with them) follow the lift. */
  function pressing(): boolean {
    return pointers.size > 0 || performance.now() - lastPointerEnd < 500;
  }

  const ready = $derived(width > 0 && height > 0);
  const view = $derived(app.view);
  const artboard = $derived(app.doc.artboard);

  /** How strongly art outside the artboard is muted. The ground is near-black, so the scrim is
   *  invisible over empty canvas and shows only where artwork crosses the boundary — which is
   *  exactly when it is wanted. */
  const SCRIM_OPACITY = 0.6;

  /** Everything outside the artboard, as one path with the artboard punched out of it.
   *
   *  Art outside the artboard is dimmed rather than hidden: it stays visible, selectable and
   *  draggable, but the root's `viewBox` clips it out of both the saved SVG and the PNG, and
   *  nothing else on screen says so. This is canvas chrome — it never reaches `svg/attrs.ts`,
   *  the serializer or an export, so invariant 3's single-renderer rule is untouched.
   *
   *  Drawn in **screen** space, outside the artwork group, because the artboard's on-screen outline
   *  is four corners this component maps through `docToScreen` (a quadrilateral once the view is
   *  turned, spec M24 §6.1). In document space the outer rectangle would have to
   *  cover the viewport at `MIN_ZOOM` — a 100 000-unit span before any margin — and that magic
   *  number would quietly stop working the day the zoom range widened.
   *
   *  `evenodd` makes the inner rectangle a hole whichever way each is wound, so there is no
   *  direction bookkeeping; an artboard entirely off-screen or larger than the viewport needs no
   *  special case, because the hole simply falls outside or covers everything. */
  const scrimPath = $derived.by(() => {
    const outer = `M0 0H${width}V${height}H0Z`;
    const [p0, p1, p2, p3] = [
      { x: 0, y: 0 },
      { x: artboard.w, y: 0 },
      { x: artboard.w, y: artboard.h },
      { x: 0, y: artboard.h },
    ].map((c) => docToScreen(view, c));
    const hole = `M${p0.x} ${p0.y}L${p1.x} ${p1.y}L${p2.x} ${p2.y}L${p3.x} ${p3.y}Z`;
    return `${outer} ${hole}`;
  });
  const cursor = $derived(
    gesture?.kind === "pan"
      ? "grabbing"
      : app.spaceHeld || app.toolId === "hand"
        ? "grab"
        : (app.hoverCursor ?? TOOLS[app.toolId].cursor),
  );

  $effect(() => {
    setViewportSize(width, height);
  });

  // Fit when the canvas first gets a size and whenever a document is replaced.
  $effect(() => {
    void app.fitNonce;
    if (ready) untrack(() => fitArtboard(false));
  });

  // Switching tools mid-gesture cancels the running gesture — except a brush stroke, which the
  // canvas keeps driving so it lands at pen-up (invariant 48, review M1): a tool key pressed with
  // the other hand must not throw the ink away. Any other drag rolls back as before.
  $effect(() => {
    void app.toolId;
    untrack(() => {
      if (gesture?.kind === "tool" && gesture.tool.id !== "brush") {
        gesture.tool.cancel(storeContext);
        gesture = null;
        registerGestureCancel(null);
      }
    });
  });

  /** True while a pen or mouse gesture is running: a finger arriving now is a palm (spec M5 §2). */
  function penGestureActive(): boolean {
    if (!gesture || gesture.kind === "pinch") return false;
    const t = pointerTypes.get(gesture.pointerId);
    return t === "pen" || t === "mouse";
  }

  function local(e: { clientX: number; clientY: number }): Vec {
    const r = host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function toolEvent(e: PointerEvent): ToolEvent {
    const screen = local(e);
    const dock = dockMods();
    const coalesced = e.type === "pointermove" ? e.getCoalescedEvents?.() : undefined;
    return {
      doc: screenToDoc(app.view, screen),
      screen,
      pointerType: e.pointerType,
      time: e.timeStamp,
      pressure: e.pressure,
      samples:
        coalesced && coalesced.length > 0
          ? coalesced.map((c) => {
              const s = local(c);
              return {
                doc: screenToDoc(app.view, s),
                screen: s,
                pressure: c.pressure,
                time: c.timeStamp,
              };
            })
          : undefined,
      mods: {
        shift: e.shiftKey || dock.shift,
        alt: e.altKey || dock.alt,
        shiftLatched: !e.shiftKey && dock.shift,
      },
    };
  }

  function onpointerdown(e: PointerEvent) {
    app.contextMenu = null;
    if (e.pointerType === "touch") {
      if (touchesDown.size === 0) tapView = app.view;
      touchesDown.add(e.pointerId);
      fingerTap.down(e.pointerId, { x: e.clientX, y: e.clientY }, e.timeStamp);
      // A finger landing while a Pencil or mouse is down is a palm, never a tap.
      for (const t of pointerTypes.values()) if (t !== "touch") fingerTap.spoil();
    } else {
      fingerTap.spoil();
    }
    if (e.pointerType === "pen" && !app.prefs.pencilSeen)
      setPrefs({ ...app.prefs, pencilSeen: true });
    let activeTouches = 0;
    for (const t of pointerTypes.values()) if (t === "touch") activeTouches++;
    const route = routePointerDown({
      pointerType: e.pointerType,
      button: e.button,
      activePointers: pointers.size,
      activeTouches,
      spaceHeld: app.spaceHeld,
      tool: app.toolId,
      pencilSeen,
      penActive: penGestureActive(),
    });
    logPointer(
      `down ${e.pointerType}#${e.pointerId} → ${route} (down: ${[...pointerTypes.entries()].map(([id, t]) => `${t}#${id}`).join(",") || "none"}; gesture ${gesture?.kind ?? "none"}; tool ${app.toolId})`,
    );
    if (route === "ignore") return;
    // Only routed pointers set the handle size (a stray palm must not); right-click counts as mouse.
    app.lastPointerType = e.pointerType;
    if (route === "menu") return;
    // A Pencil that took over from fingers: their pan or pinch stops here. Both only moved the
    // view, so there is nothing to roll back, and the fingers stay down but do nothing until they
    // lift (`gesture` no longer names them). The test is on the tracked pointers, not on
    // `gesture`: a gesture can already be null while fingers are still down (a tool drag cancelled
    // from the store, e.g. by tapping Undo mid-drag), and those fingers must be forgotten too. The
    // new pointer is not tracked yet at this line, and routing only lets a pointer through with
    // others already down via the Pencil takeover, so this states the takeover condition directly.
    if (pointers.size > 0 && route !== "pinch") {
      if (gesture?.kind === "tool") {
        gesture.tool.cancel(storeContext);
        registerGestureCancel(null);
      }
      gesture = null;
      // Forget the pointers that were superseded. They are still physically down, but they must
      // stop counting toward activeTouches — otherwise a finger arriving after the Pencil lifts
      // re-anchors a pinch on their last-known position, which froze when the gesture ended.
      // `endPointer` ignores an untracked pointer, so their eventual pointerup is harmless.
      pointers.clear();
      pointerTypes.clear();
    }
    // No native text selection or drag; keep keyboard shortcuts working after a click here.
    e.preventDefault();
    // Except the on-canvas text field while editing (spec M22 §1): a press inside the title moves
    // the caret, and blurring the field would end the session. It is the only focusable thing in
    // the host.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !(app.textEdit && host.contains(active))) active.blur();
    try {
      host.setPointerCapture(e.pointerId);
    } catch {
      // The pointer is no longer active (e.g. a synthetic event); tracking still works.
    }
    pointers.set(e.pointerId, local(e));
    pointerTypes.set(e.pointerId, e.pointerType);
    if (route === "pinch") {
      longPress.cancel();
      fingerPick = null;
      if (gesture?.kind === "tool") {
        gesture.tool.cancel(storeContext);
        registerGestureCancel(null);
      }
      gesture = { kind: "pinch" };
      return;
    }
    if (route === "pan") {
      gesture = { kind: "pan", pointerId: e.pointerId };
      // Only the pan a Pencil-seen finger gets: a Space-held or Hand-tool pan is a pan by choice.
      fingerPick =
        e.pointerType === "touch" &&
        pencilSeen &&
        app.prefs.fingerSelect &&
        !app.spaceHeld &&
        fingerPicks(app.toolId)
          ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, view: app.view, down: e }
          : null;
      if (fingerPick && opensContextMenu(app.toolId)) {
        longPress.start(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      return;
    }
    const tool = TOOLS[app.toolId];
    if (e.pointerType !== "mouse" && pointers.size === 1 && opensContextMenu(app.toolId)) {
      longPress.start(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    gesture = { kind: "tool", pointerId: e.pointerId, tool };
    tool.down(storeContext, toolEvent(e));
    registerGestureCancel(() => {
      if (gesture?.kind === "tool") {
        gesture.tool.cancel(storeContext);
        gesture = null;
      }
    }, tool.id);
  }

  const movedLogged = new Set<number>();
  function onpointermove(e: PointerEvent) {
    if (debugPointers && e.buttons !== 0 && !movedLogged.has(e.pointerId)) {
      movedLogged.add(e.pointerId);
      logPointer(`move ${e.pointerType}#${e.pointerId} (gesture ${gesture?.kind ?? "none"})`);
    }
    if (e.pointerType === "touch") fingerTap.move(e.pointerId, { x: e.clientX, y: e.clientY });
    longPress.move(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = local(e);
    oncursor(screenToDoc(app.view, p));
    if (!gesture) TOOLS[app.toolId].hover?.(storeContext, toolEvent(e));
    // A tracked pointer keeps its position current even when no gesture owns it. Otherwise a
    // finger whose gesture was cancelled from the store freezes at its last coordinate, and the
    // next finger to land anchors a pinch on that stale point, jumping the view.
    const prev = pointers.get(e.pointerId);
    if (prev !== undefined) pointers.set(e.pointerId, p);
    if (!prev || !gesture) return;
    if (gesture.kind === "pinch") {
      // Pinch with the first two pointers; any further finger is ignored.
      const [idA, idB] = [...pointers.keys()];
      if (idB !== undefined && (e.pointerId === idA || e.pointerId === idB)) {
        const other = pointers.get(e.pointerId === idA ? idB : idA)!;
        setView(pinch(app.view, prev, other, p, other));
      }
    } else if (gesture.pointerId === e.pointerId) {
      if (gesture.kind === "pan") setView(panBy(app.view, p.x - prev.x, p.y - prev.y));
      else gesture.tool.move(storeContext, toolEvent(e));
    }
  }

  /** A finger tap in "Fingers select" mode, delivered to the tool as a click. The Text tool only
   *  gets one that lands on a title or ends an edit: a tap on empty canvas would place a title, and
   *  a finger never creates. */
  function deliverFingerTap(pick: NonNullable<typeof fingerPick>, e: PointerEvent) {
    // Undo the few pixels the tap panned, so the click lands where the finger touched.
    if (app.view !== pick.view) setView(pick.view);
    const tool = TOOLS[app.toolId];
    const down = toolEvent(pick.down);
    // A finger never creates: with the Text tool it only enters a title — by the tool's own rule,
    // which also counts a press inside the selected title's box (review L23).
    if (app.toolId === "text" && !app.textEdit && titleAt(storeContext, down) === null) return;
    tool.down(storeContext, down);
    tool.up(storeContext, toolEvent(e));
  }

  function endPointer(e: PointerEvent, cancelled: boolean) {
    logPointer(`${cancelled ? "cancel" : "up"} ${e.pointerType}#${e.pointerId} (${e.type})`);
    longPress.end(e.pointerId);
    const pick = fingerPick?.id === e.pointerId ? fingerPick : null;
    if (pick) fingerPick = null;
    if (!pointers.has(e.pointerId)) return;
    const g = gesture;
    if (g && g.kind !== "pinch" && g.pointerId === e.pointerId) {
      if (g.kind === "tool") {
        if (cancelled) g.tool.cancel(storeContext);
        else g.tool.up(storeContext, toolEvent(e));
        registerGestureCancel(null);
      }
      gesture = null;
    }
    // Spec M24 §6.4: a twist ends with a snap to the page's axes when this lift takes the pinch
    // from two fingers to one (a cancel, or the last finger's lift, does not snap).
    if (g?.kind === "pinch" && !cancelled && pointers.size === 2) {
      const a = viewAngle(app.view);
      const delta = snappedRotation(a) - a;
      if (delta !== 0) setView(rotateAt(app.view, { x: width / 2, y: height / 2 }, delta));
    }
    pointers.delete(e.pointerId);
    pointerTypes.delete(e.pointerId);
    if (pointers.size === 0) gesture = null;
    lastPointerEnd = performance.now();
    // Only a lone finger that stayed a tap: a second finger (a pinch) cleared `fingerPick` below.
    if (
      pick &&
      !cancelled &&
      pointers.size === 0 &&
      isFingerTap(pick, { x: e.clientX, y: e.clientY, t: e.timeStamp })
    ) {
      deliverFingerTap(pick, e);
    }
  }

  /** A file dropped on the canvas is imported like File ▸ Import SVG… (2026-09-30). Without these,
   *  the browser's default opened the dropped file in place of the app. */
  const isSvgFile = (f: File) => f.type === "image/svg+xml" || /\.svg$/i.test(f.name);

  function ondragover(e: DragEvent) {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }

  async function ondrop(e: DragEvent) {
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    e.preventDefault();
    const svgs = files.filter(isSvgFile);
    if (svgs.length === 0) {
      notify("info", "Only SVG files can be dropped here.");
      return;
    }
    // One unreadable file is reported and skipped; the others still import (review L7).
    for (const f of svgs) {
      let text: string;
      try {
        text = await f.text();
      } catch (err) {
        notify("error", `${f.name} could not be read: ${errorMessage(err)}`);
        continue;
      }
      importSvgText(text);
    }
  }

  function oncontextmenu(e: MouseEvent) {
    e.preventDefault();
    if (app.lastPointerType !== "mouse") return;
    openContextMenu(screenToDoc(app.view, local(e)), { x: e.clientX, y: e.clientY }, "mouse");
  }

  // The click a long press's lift makes (see `longPress`): swallowed once, in the capture phase,
  // before it can reach the menu item that opened under the finger.
  $effect(() => {
    const onClick = (e: MouseEvent) => {
      if (performance.now() > swallowClickUntil) return;
      swallowClickUntil = 0;
      e.preventDefault();
      e.stopPropagation();
    };
    // A new press means the lift's click, if the browser made one, has already come and gone: a
    // deliberate tap on a menu item must not be the one swallowed.
    const onDown = () => {
      swallowClickUntil = 0;
    };
    window.addEventListener("click", onClick, { capture: true });
    window.addEventListener("pointerdown", onDown, { capture: true });
    return () => {
      window.removeEventListener("click", onClick, { capture: true });
      window.removeEventListener("pointerdown", onDown, { capture: true });
    };
  });

  $effect(() => {
    // Non-passive so preventDefault stops page scroll / browser zoom.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setView(wheelView(app.view, e, local(e)));
    };
    // Safari desktop reports trackpad pinch as proprietary gesture events, not ctrl+wheel.
    // On iPad the same events accompany touch pinches, which the pointer path already handles.
    let lastScale = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      lastScale = 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      if (pointers.size > 0) return;
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      setView(zoomAt(app.view, local(g), g.scale / lastScale));
      lastScale = g.scale;
    };
    // While editing text, a click must not move focus off the text field (spec M22 §1):
    // pointerdown's preventDefault does not stop the focus change, mousedown's does. Where a
    // cancelled pointerdown suppresses the mousedown, the field's blur handler takes the focus back.
    // Added by hand: a mouse handler on this non-interactive element is an a11y warning in markup.
    const onMouseDown = (e: MouseEvent) => {
      if (app.textEdit) e.preventDefault();
    };
    host.addEventListener("mousedown", onMouseDown);
    host.addEventListener("wheel", onWheel, { passive: false });
    host.addEventListener("gesturestart", onGestureStart);
    host.addEventListener("gesturechange", onGestureChange);
    return () => {
      host.removeEventListener("mousedown", onMouseDown);
      host.removeEventListener("wheel", onWheel);
      host.removeEventListener("gesturestart", onGestureStart);
      host.removeEventListener("gesturechange", onGestureChange);
    };
  });
</script>

<div
  bind:this={host}
  bind:clientWidth={width}
  bind:clientHeight={height}
  class="relative size-full overflow-hidden bg-ground select-none"
  style="touch-action: none; cursor: {cursor}"
  role="application"
  aria-label="Drawing canvas"
  {ondragover}
  {ondrop}
  {onpointerdown}
  {onpointermove}
  onpointerup={(e) => {
    const taps = e.pointerType === "touch" ? fingerTap.up(e.pointerId, e.timeStamp) : null;
    const view = tapView;
    if (e.pointerType === "touch") liftTouch(e.pointerId);
    endPointer(e, false);
    // The few pixels the tap's fingers travelled moved the view; a tap is not a pinch.
    if (taps !== null && view && app.view !== view) setView(view);
    // After the gesture bookkeeping: a pinch the second finger started has already cancelled the
    // first finger's tool action, so undo acts on the document as it was before the tap.
    if (taps === 2) undo();
    else if (taps === 3) redo();
  }}
  onpointercancel={(e) => {
    fingerTap.cancel(e.pointerId);
    if (e.pointerType === "touch") liftTouch(e.pointerId);
    endPointer(e, true);
  }}
  onlostpointercapture={(e) => {
    if (e.target !== host) return;
    fingerTap.cancel(e.pointerId);
    if (e.pointerType === "touch") liftTouch(e.pointerId);
    endPointer(e, true);
  }}
  {oncontextmenu}
  onpointerleave={() => {
    if (pointers.size === 0) oncursor(null);
    // The brush's size cursor follows hover; take it away when the pointer leaves (spec M21 §5).
    if (pointers.size === 0 && app.overlay?.kind === "brush")
      setOverlay({ ...app.overlay, cursor: null });
  }}
>
  <svg class="absolute inset-0" {width} {height}>
    <defs>
      <pattern id="sv-checker" width="16" height="16" patternUnits="userSpaceOnUse">
        <rect width="16" height="16" fill="#ffffff" />
        <rect width="8" height="8" fill="#d4d4d8" />
        <rect x="8" y="8" width="8" height="8" fill="#d4d4d8" />
      </pattern>
    </defs>
    <g transform="matrix({viewMatrix(view).join(' ')})">
      <rect x="0" y="0" width={artboard.w} height={artboard.h} fill="url(#sv-checker)" />
      {#if artboard.background}
        <rect
          x="0"
          y="0"
          width={artboard.w}
          height={artboard.h}
          fill={artboard.background.color}
          fill-opacity={artboard.background.opacity}
        />
      {/if}
      {#each app.doc.layers as layer (layer.id)}
        {#if layer.visible}
          <g>
            {#each layer.children as node (node.id)}
              <NodeView {node} />
            {/each}
          </g>
        {/if}
      {/each}
      <rect
        x="0"
        y="0"
        width={artboard.w}
        height={artboard.h}
        fill="none"
        stroke="#000000"
        stroke-opacity="0.35"
        vector-effect="non-scaling-stroke"
        pointer-events="none"
      />
    </g>
    <path
      d={scrimPath}
      fill-rule="evenodd"
      fill="var(--color-ground)"
      fill-opacity={SCRIM_OPACITY}
      pointer-events="none"
    />
    <Overlay />
  </svg>
  <TextEditField {width} {height} {pressing} />
  {#if debugPointers}
    <div
      class="pointer-events-none absolute top-2 left-2 z-20 max-w-[92%] rounded bg-black/80 p-2 font-mono text-[10px] leading-tight text-white"
    >
      {#each pointerLog as line, i (i)}<div>{line}</div>{/each}
      {#if pointerLog.length === 0}<div>pointer log — press on the canvas</div>{/if}
    </div>
  {/if}
</div>
