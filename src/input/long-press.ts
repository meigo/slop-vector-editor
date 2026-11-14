/** Long press: a still finger or Pencil held for `LONG_PRESS_MS` opens the context menu on touch
 *  (2026-09-30). The right-click route stays mouse-only (invariant 16) — iPadOS can raise its own
 *  `contextmenu` at awkward moments — so touch and Pencil get this detector of their own. It only
 *  times and measures; `Canvas.svelte` decides when to start it and what firing does. Timers are
 *  the global ones, so tests drive it with fake timers. */

import type { ToolId } from "../tools/types";

type Pt = { x: number; y: number };

/** The tools that have a canvas context menu — the only ones a long press is for (review H1,
 *  2026-09-30). Armed with any other tool, a still Pencil cancelled the stroke before finding no
 *  menu, and the ink was lost. The store's `openContextMenu` asks the same question. */
export function opensContextMenu(tool: ToolId): boolean {
  return tool === "select" || tool === "node";
}

export const LONG_PRESS_MS = 500;
/** How far a held finger may drift and still be "still" (screen px, either axis): the touch reach
 *  of a handle, so a press on a handle that trembles is still a long press. */
export const LONG_PRESS_SLOP = 10;

export type LongPress = {
  /** `dragPx`: the tool's own drag threshold (`MIN_DRAG_PX`) when the press is also a tool press.
   *  A move that far — measured as `movedEnough` measures it — is where the tool starts a drag, so
   *  the press stops being a long press there instead of at the slop (review 2026-11): otherwise a
   *  slow drag held for the hold time was rolled back and a menu opened. */
  start(id: number, at: Pt, dragPx?: number): void;
  move(id: number, at: Pt): void;
  end(id: number): void;
  cancel(): void;
};

export function createLongPress(onFire: (at: Pt) => void): LongPress {
  let pending: {
    id: number;
    at: Pt;
    dragPx: number | undefined;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  const cancel = () => {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  };

  return {
    start(id, at, dragPx) {
      cancel();
      const timer = setTimeout(() => {
        pending = null;
        onFire(at);
      }, LONG_PRESS_MS);
      pending = { id, at, dragPx, timer };
    },
    move(id, at) {
      if (!pending || pending.id !== id) return;
      const dx = at.x - pending.at.x;
      const dy = at.y - pending.at.y;
      if (
        Math.abs(dx) > LONG_PRESS_SLOP ||
        Math.abs(dy) > LONG_PRESS_SLOP ||
        (pending.dragPx !== undefined && Math.hypot(dx, dy) >= pending.dragPx)
      ) {
        cancel();
      }
    },
    end(id) {
      if (pending?.id === id) cancel();
    },
    cancel,
  };
}
