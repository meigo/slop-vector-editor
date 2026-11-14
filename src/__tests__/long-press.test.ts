import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLongPress, LONG_PRESS_MS, LONG_PRESS_SLOP } from "../input/long-press";
import { MIN_DRAG_PX } from "../tools/tool";

describe("long press (touch and Pencil context menu)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const fired: { x: number; y: number }[] = [];
    const lp = createLongPress((at) => fired.push(at));
    return { lp, fired };
  };

  it("fires after the hold time at the press point", () => {
    const { lp, fired } = setup();
    lp.start(1, { x: 10, y: 20 });
    vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(fired).toEqual([{ x: 10, y: 20 }]);
  });

  it("tolerates a trembling finger, but not a move past the slop", () => {
    const { lp, fired } = setup();
    lp.start(1, { x: 0, y: 0 });
    lp.move(1, { x: LONG_PRESS_SLOP, y: 0 });
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(fired).toHaveLength(1);
    lp.start(2, { x: 0, y: 0 });
    lp.move(2, { x: 0, y: LONG_PRESS_SLOP + 1 });
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(fired).toHaveLength(1);
  });

  it("is cancelled by lifting, by cancel, and ignores other pointers' moves", () => {
    const { lp, fired } = setup();
    lp.start(1, { x: 0, y: 0 });
    lp.end(1);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    lp.start(2, { x: 0, y: 0 });
    lp.cancel();
    vi.advanceTimersByTime(LONG_PRESS_MS);
    lp.start(3, { x: 0, y: 0 });
    lp.move(4, { x: 500, y: 500 });
    lp.end(4);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(fired).toEqual([{ x: 0, y: 0 }]);
  });

  /** Review 2026-11: a tool press becomes a drag at `MIN_DRAG_PX`, well inside the slop, and a
   *  slow 3-10 px drag held for the hold time was rolled back into a menu. Given the tool's drag
   *  threshold, the press stops counting as still the moment the tool would start dragging. */
  it("with a drag threshold, a move that would start the tool's drag cancels it", () => {
    const { lp, fired } = setup();
    lp.start(1, { x: 0, y: 0 }, MIN_DRAG_PX);
    lp.move(1, { x: MIN_DRAG_PX * 0.6, y: MIN_DRAG_PX * 0.6 }); // under 2 px: still
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(fired).toHaveLength(1);
    lp.start(2, { x: 0, y: 0 }, MIN_DRAG_PX);
    lp.move(2, { x: MIN_DRAG_PX * 0.8, y: MIN_DRAG_PX * 0.8 }); // past 2 px on the diagonal
    lp.move(2, { x: 0, y: 0 }); // coming back does not re-arm it
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(fired).toHaveLength(1);
  });

  it("a new press replaces a pending one", () => {
    const { lp, fired } = setup();
    lp.start(1, { x: 0, y: 0 });
    vi.advanceTimersByTime(LONG_PRESS_MS / 2);
    lp.start(2, { x: 5, y: 5 });
    vi.advanceTimersByTime(LONG_PRESS_MS / 2);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(LONG_PRESS_MS / 2);
    expect(fired).toEqual([{ x: 5, y: 5 }]);
  });
});

/** Review H1 (2026-09-30): the long press used to arm with every tool and cancel the running
 *  stroke before finding the tool had no menu — half a second of stillness lost the ink. */
describe("which tools a long press is for", () => {
  it("only the tools with a context menu", async () => {
    const { opensContextMenu } = await import("../input/long-press");
    expect(opensContextMenu("select")).toBe(true);
    expect(opensContextMenu("node")).toBe(true);
    for (const t of [
      "brush",
      "pen",
      "rect",
      "ellipse",
      "line",
      "polygon",
      "gradient",
      "warp",
      "text",
      "hand",
    ] as const) {
      expect(opensContextMenu(t)).toBe(false);
    }
  });
});
