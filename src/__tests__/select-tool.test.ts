import { describe, expect, it } from "vitest";
import { createDoc, DEFAULT_STYLE, type Doc, type Node, type RectShape } from "../doc/document";
import { findNode } from "../doc/tree";
import { applyMat, IDENTITY, translate } from "../geom/mat";
import { DEFAULT_PREFS } from "../persist/preferences";
import { screenToDoc } from "../state/viewport";
import { selectionFrame } from "../tools/frame";
import { handlePositions } from "../tools/gizmo";
import { createSelectTool } from "../tools/select";
import type { Tool } from "../tools/tool";
import { ev, fakeContext } from "./fake-context";

const rect = (id: string, x: number): Node => ({
  kind: "rect",
  id,
  transform: IDENTITY,
  style: { ...DEFAULT_STYLE, stroke: null },
  x,
  y: 0,
  w: 40,
  h: 40,
  rx: 0,
});

/** a: x 0–40, b: x 60–100, both y 0–40. */
function twoRects(): Doc {
  const d = createDoc(200, 200);
  return {
    ...d,
    nextId: 10,
    layers: [{ ...d.layers[0], children: [rect("a", 0), rect("b", 60)] }],
  };
}

type Ctx = ReturnType<typeof fakeContext>["ctx"];
const tap = (t: Tool, ctx: Ctx, x: number, y: number, mods = {}) => {
  t.down(ctx, ev(x, y, mods));
  t.up(ctx, ev(x, y, mods));
};
const drag = (t: Tool, ctx: Ctx, from: [number, number], to: [number, number], mods = {}) => {
  t.down(ctx, ev(from[0], from[1], mods));
  t.move(ctx, ev(to[0], to[1], mods));
  t.up(ctx, ev(to[0], to[1], mods));
};
const node = (d: Doc, id: string) => d.layers[0].children.find((n) => n.id === id)!;
const origin = (d: Doc, id: string) => applyMat(node(d, id).transform, { x: 0, y: 0 });

describe("select tool: selection", () => {
  it("selects on tap, adds and toggles with Shift, clears on empty space", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    expect(state.selection).toEqual(["a"]);
    tap(t, ctx, 80, 20, { shift: true });
    expect(state.selection).toEqual(["a", "b"]);
    tap(t, ctx, 20, 20, { shift: true });
    expect(state.selection).toEqual(["b"]);
    tap(t, ctx, 20, 20);
    expect(state.selection).toEqual(["a"]);
    tap(t, ctx, 150, 150, { shift: true });
    expect(state.selection).toEqual(["a"]);
    tap(t, ctx, 150, 150);
    expect(state.selection).toEqual([]);
    expect(state.session.history.past).toHaveLength(0);
  });

  it("a latched Shift adds like the key but never blocks deselecting", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    const latched = { shift: true, shiftLatched: true };
    tap(t, ctx, 20, 20, latched);
    tap(t, ctx, 80, 20, latched);
    expect(state.selection).toEqual(["a", "b"]);
    tap(t, ctx, 20, 20, latched);
    expect(state.selection).toEqual(["b"]);
    tap(t, ctx, 20, 20, latched);
    expect(state.selection).toEqual(["b", "a"]);
    // A *held* key means the user is mid-gesture, so a miss must not wipe their work.
    tap(t, ctx, 150, 150, { shift: true });
    expect(state.selection).toEqual(["b", "a"]);
    // A latch is a mode left on — and with no keyboard there is no letting go, so a tap on empty
    // canvas has to clear, or the selection could never be cleared at all.
    tap(t, ctx, 150, 150, latched);
    expect(state.selection).toEqual([]);
  });

  it("a latched Shift still adds a marquee to the selection", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    drag(t, ctx, [60, -10], [120, 50], { shift: true, shiftLatched: true });
    expect(state.selection).toEqual(["a", "b"]);
  });

  it("a plain tap on a member narrows a multi-selection to it", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    tap(t, ctx, 80, 20, { shift: true });
    expect(state.selection).toEqual(["a", "b"]);
    tap(t, ctx, 20, 20);
    expect(state.selection).toEqual(["a"]);
  });

  it("a marquee on a turned view selects by the screen rectangle", () => {
    const { ctx, state } = fakeContext(twoRects());
    state.view = { x: 0, y: 0, zoom: 1, rotation: Math.PI / 4 };
    const at = (x: number, y: number) => ({ ...ev(x, y), doc: screenToDoc(state.view, { x, y }) });
    const t = createSelectTool();
    // at 45° a's screen bounds are x -28…28, y 0…56; b's reach x 14…70, y 42…98
    t.down(ctx, at(-30, -5));
    t.move(ctx, at(30, 60));
    expect(state.selection).toEqual(["a"]);
    t.up(ctx, at(30, 60));
  });

  it("marquee-selects nodes fully inside and adds with Shift", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    t.down(ctx, ev(-10, -10));
    t.move(ctx, ev(50, 50));
    expect(state.overlay).toEqual({
      kind: "marquee",
      quad: [
        { x: -10, y: -10 },
        { x: 50, y: -10 },
        { x: 50, y: 50 },
        { x: -10, y: 50 },
      ],
    });
    expect(state.selection).toEqual(["a"]);
    t.up(ctx, ev(50, 50));
    expect(state.overlay).toBeNull();
    drag(t, ctx, [50, -10], [110, 50], { shift: true });
    expect(state.selection).toEqual(["a", "b"]);
    drag(t, ctx, [50, -10], [110, 50]);
    expect(state.selection).toEqual(["b"]);
  });
});

describe("select tool: transforms", () => {
  it("moves the hit node as one undo step", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    drag(t, ctx, [20, 20], [30, 40]);
    expect(state.selection).toEqual(["a"]);
    expect(origin(state.session.doc, "a")).toEqual({ x: 10, y: 20 });
    expect(node(state.session.doc, "b").transform).toEqual(IDENTITY);
    expect(state.session.history.past).toHaveLength(1);
  });

  it("records nothing for a drag that ends where it started", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    t.down(ctx, ev(20, 20));
    t.move(ctx, ev(30, 40));
    t.move(ctx, ev(20, 20));
    t.up(ctx, ev(20, 20));
    expect(state.session.history.past).toHaveLength(0);
    expect(node(state.session.doc, "a").transform).toEqual(IDENTITY);
  });

  it("constrains moves to 45° steps with Shift", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    drag(t, ctx, [20, 20], [30, 22], { shift: true });
    const p = origin(state.session.doc, "a");
    expect(p.x).toBeCloseTo(10);
    expect(p.y).toBeCloseTo(0);
    expect(state.selection).toEqual(["a"]);
  });

  it("a mostly-vertical Shift-drag leaves x exactly 0, not a float residue", () => {
    const { ctx, state } = fakeContext(twoRects(), { ...DEFAULT_PREFS, snap: false });
    const t = createSelectTool();
    drag(t, ctx, [20, 20], [22, 50], { shift: true });
    expect(origin(state.session.doc, "a").x).toBe(0);
  });

  it("duplicates with Alt and moves the copy", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    drag(t, ctx, [20, 20], [20, 50], { alt: true });
    expect(state.session.doc.layers[0].children.map((n) => n.id)).toEqual(["a", "n10", "b"]);
    expect(state.selection).toEqual(["n10"]);
    expect(node(state.session.doc, "a").transform).toEqual(IDENTITY);
    expect(origin(state.session.doc, "n10")).toEqual({ x: 0, y: 30 });
    expect(state.session.history.past).toHaveLength(1);
  });

  it("resizes with a corner handle, baking into the rect", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    // A corner keeps the proportions (2026-09-30): (45, 55) projects on the diagonal at 1.25.
    drag(t, ctx, [40, 40], [45, 55]);
    expect(node(state.session.doc, "a")).toMatchObject({ x: 0, y: 0, w: 50, h: 50 });
    expect(node(state.session.doc, "a").transform).toEqual(IDENTITY);
    expect(state.selection).toEqual(["a"]);
    expect(state.session.history.past).toHaveLength(1);
  });

  it("rotates with the knob about the frame centre, snapping with Shift", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    drag(t, ctx, [20, -24], [64, 20.5], { shift: true });
    const p = origin(state.session.doc, "a");
    expect(p.x).toBeCloseTo(40);
    expect(p.y).toBeCloseTo(0);
    expect((node(state.session.doc, "a") as RectShape).w).toBe(40);
    expect(state.session.history.past).toHaveLength(1);
  });

  it("dragging a member of a multi-selection moves the whole selection", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    tap(t, ctx, 80, 20, { shift: true });
    drag(t, ctx, [20, 20], [30, 20]);
    expect(origin(state.session.doc, "a")).toEqual({ x: 10, y: 0 });
    expect(origin(state.session.doc, "b")).toEqual({ x: 10, y: 0 });
    expect(state.selection).toEqual(["a", "b"]);
  });

  it("a new pointer-down cancels an active drag", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    t.down(ctx, ev(20, 20));
    t.move(ctx, ev(60, 60));
    t.down(ctx, ev(150, 150));
    expect(state.session.gestureBase).toBeNull();
    expect(node(state.session.doc, "a").transform).toEqual(IDENTITY);
  });

  it("cancel restores the document and the previous selection", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 80, 20);
    t.down(ctx, ev(20, 20));
    t.move(ctx, ev(60, 60));
    expect(state.selection).toEqual(["a"]);
    t.cancel(ctx);
    expect(state.selection).toEqual(["b"]);
    expect(node(state.session.doc, "a").transform).toEqual(IDENTITY);
    expect(state.session.history.past).toHaveLength(0);
    expect(state.session.gestureBase).toBeNull();
    t.down(ctx, ev(150, 150));
    t.move(ctx, ev(170, 170));
    expect(state.overlay).not.toBeNull();
    t.cancel(ctx);
    expect(state.overlay).toBeNull();
    expect(state.selection).toEqual(["b"]);
  });

  it("keeps the grab offset when a handle is pressed off-centre", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    t.down(ctx, ev(37, 37));
    t.move(ctx, ev(46, 46));
    t.up(ctx, ev(46, 46));
    // 49, not 46: the 3px grab offset carried the corner, not the finger.
    expect(node(state.session.doc, "a")).toMatchObject({ x: 0, y: 0, w: 49, h: 49 });
    expect(state.session.history.past).toHaveLength(1);
  });

  it("a tap on a handle changes nothing", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    tap(t, ctx, 40, 40);
    expect(node(state.session.doc, "a")).toMatchObject({ x: 0, y: 0, w: 40, h: 40 });
    expect(state.session.history.past).toHaveLength(0);
    expect(state.selection).toEqual(["a"]);
  });

  it("cancel during a resize restores the rect", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    t.down(ctx, ev(40, 40));
    t.move(ctx, ev(60, 60));
    expect(node(state.session.doc, "a")).toMatchObject({ w: 60, h: 60 });
    t.cancel(ctx);
    expect(node(state.session.doc, "a")).toMatchObject({ x: 0, y: 0, w: 40, h: 40 });
    expect(state.session.history.past).toHaveLength(0);
    expect(state.session.gestureBase).toBeNull();
  });

  it("drags a horizontal line by its middle instead of hitting a handle", () => {
    const d = createDoc(200, 200);
    const line: Node = {
      kind: "path",
      id: "l",
      transform: IDENTITY,
      style: DEFAULT_STYLE,
      subpaths: [
        {
          closed: false,
          nodes: [
            { p: { x: 0, y: 50 }, in: null, out: null, type: "corner" },
            { p: { x: 100, y: 50 }, in: null, out: null, type: "corner" },
          ],
        },
      ],
    };
    const { ctx, state } = fakeContext({
      ...d,
      layers: [{ ...d.layers[0], children: [line] }],
    });
    const t = createSelectTool();
    tap(t, ctx, 50, 50);
    expect(state.selection).toEqual(["l"]);
    drag(t, ctx, [50, 50], [50, 80]);
    expect(node(state.session.doc, "l").transform).toEqual(translate(0, 30));
    expect(state.session.history.past).toHaveLength(1);
  });

  it("resizes from the true corner when the handle has been pushed outside the object", () => {
    // A 4×4 rect: both axes are under MIN_SPAN (3 reaches = 18px for a mouse), so the handles are
    // padded out — `se` sits at (11, 11) while the true corner is at (4, 4). `grab` is the true
    // handle point minus the press point, and that offset is what carries the drag back to the
    // corner: padding the box inside select.ts's `grab` would zero it and snap the corner to the
    // finger, so this test fails if anyone "simplifies" it that way (CLAUDE.md invariant 14).
    const d = createDoc(200, 200);
    const { ctx, state } = fakeContext({
      ...d,
      nextId: 10,
      layers: [{ ...d.layers[0], children: [{ ...(rect("s", 0) as RectShape), w: 4, h: 4 }] }],
    });
    const t = createSelectTool();
    tap(t, ctx, 2, 2);
    expect(state.selection).toEqual(["s"]);
    const se = handlePositions(selectionFrame(state.session.doc, ["s"])!, state.view, 8).se;
    expect(se).toEqual({ x: 11, y: 11 });
    drag(t, ctx, [se.x, se.y], [se.x + 10, se.y + 10]);
    expect(node(state.session.doc, "s")).toMatchObject({ x: 0, y: 0, w: 14, h: 14 });
  });
});

describe("select tool: snapping", () => {
  // twoRects(): a at x 0–40, b at x 60–100, both y 0–40; artboard 200 × 200.
  it("snaps a moved selection to other objects and shows guides", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    t.down(ctx, ev(20, 20));
    t.move(ctx, ev(37, 20));
    expect(state.overlay).toEqual({ kind: "guides", xs: [60], ys: [0] });
    t.up(ctx, ev(37, 20));
    expect(origin(state.session.doc, "a")).toEqual({ x: 20, y: 0 });
    expect(state.overlay).toBeNull();
    expect(state.session.history.past).toHaveLength(1);
  });

  it("does not snap when Snap is off", () => {
    const { ctx, state } = fakeContext(twoRects(), { ...DEFAULT_PREFS, snap: false });
    drag(createSelectTool(), ctx, [20, 20], [37, 20]);
    expect(origin(state.session.doc, "a")).toEqual({ x: 17, y: 0 });
  });

  it("snaps only along a Shift-constrained axis", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    t.down(ctx, ev(20, 20, { shift: true }));
    t.move(ctx, ev(37, 22, { shift: true }));
    expect(state.overlay).toEqual({ kind: "guides", xs: [60], ys: [] });
    t.up(ctx, ev(37, 22, { shift: true }));
    const p = origin(state.session.doc, "a");
    expect(p.x).toBeCloseTo(20);
    expect(p.y).toBeCloseTo(0);
  });

  it("snaps a resize handle", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    // The uniform corner lands at 58.5 and snaps along its diagonal until x is on the other
    // rect's edge at 60 — the guide the user sees is where the corner ends up (review M14).
    drag(t, ctx, [40, 40], [57, 60]);
    expect(node(state.session.doc, "a")).toMatchObject({ x: 0, y: 0, w: 60, h: 60 });
    expect(state.overlay).toBeNull();
  });

  it("cancel during a snapped move clears the guides overlay and restores the doc", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    t.down(ctx, ev(20, 20));
    t.move(ctx, ev(37, 20));
    expect(state.overlay).toEqual({ kind: "guides", xs: [60], ys: [0] });
    t.cancel(ctx);
    expect(state.overlay).toBeNull();
    expect(node(state.session.doc, "a").transform).toEqual(IDENTITY);
    expect(state.session.history.past).toHaveLength(0);
  });

  it("an Alt-drag that ends where it started leaves nothing behind", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    t.down(ctx, ev(20, 20, { alt: true }));
    t.move(ctx, ev(20, 60, { alt: true }));
    expect(state.session.doc.layers[0].children).toHaveLength(3);
    t.move(ctx, ev(20, 20, { alt: true }));
    t.up(ctx, ev(20, 20, { alt: true }));
    expect(state.session.doc.layers[0].children.map((n) => n.id)).toEqual(["a", "b"]);
    expect(state.session.history.past).toHaveLength(0);
    expect(state.selection).toEqual(["a"]);
    expect(state.overlay).toBeNull();
  });

  // Confirmed (node one-liner reproducing the snapBox arithmetic): with a rect at fractional
  // x 215.115, pressing at 216 and ending the drag at 218.4 makes the copy's right edge snap onto
  // the original's, and dx0 (2.4000000000000057) plus the snap delta (-2.3999999999999773) is
  // 2.842170943040401e-14, not exactly 0 — the old `=== 0` check misses this residue.
  it("an Alt-drag back to a fractional-origin start is caught despite float residue", () => {
    const d = createDoc(400, 100);
    const a: RectShape = {
      kind: "rect",
      id: "a",
      transform: IDENTITY,
      style: { ...DEFAULT_STYLE, stroke: null },
      x: 215.115,
      y: 0,
      w: 40,
      h: 40,
      rx: 0,
    };
    const doc: Doc = { ...d, nextId: 10, layers: [{ ...d.layers[0], children: [a] }] };
    const { ctx, state } = fakeContext(doc);
    const t = createSelectTool();
    t.down(ctx, ev(216, 20, { alt: true }));
    t.move(ctx, ev(216, 60, { alt: true }));
    expect(state.session.doc.layers[0].children).toHaveLength(2);
    t.move(ctx, ev(218.4, 20, { alt: true }));
    t.up(ctx, ev(218.4, 20, { alt: true }));
    expect(state.session.doc.layers[0].children.map((n) => n.id)).toEqual(["a"]);
    expect(state.session.history.past).toHaveLength(0);
    expect(state.selection).toEqual(["a"]);
    expect(state.overlay).toBeNull();
  });

  it("does not snap a child to its own group's bounding box", () => {
    // child at x 60–100, y 0–40, well clear of the 300×300 artboard's own snap targets
    // (0/150/300), so the only thing it could snap to is its enclosing group's bounds.
    const g: Node = {
      kind: "group",
      id: "g",
      transform: IDENTITY,
      opacity: 1,
      children: [rect("child", 60)],
    };
    const d = createDoc(300, 300);
    const doc: Doc = { ...d, nextId: 10, layers: [{ ...d.layers[0], children: [g] }] };
    const { ctx, state } = fakeContext(doc);
    state.enteredGroupId = "g";
    const t = createSelectTool();
    tap(t, ctx, 80, 20);
    expect(state.selection).toEqual(["child"]);
    drag(t, ctx, [80, 20], [84, 20]);
    expect(findNode(state.session.doc, "child")!.node.transform).toEqual(translate(4, 0));
  });
});

describe("entering a group", () => {
  /** g holds a (x 0–40) and b (x 60–100); z sits apart at x 120–160. */
  function groupDoc(): Doc {
    const d = createDoc(300, 200);
    return {
      ...d,
      layers: [
        {
          ...d.layers[0],
          children: [
            {
              kind: "group",
              id: "g",
              transform: IDENTITY,
              opacity: 1,
              children: [rect("a", 0), rect("b", 60)],
            } as Node,
            rect("z", 120),
          ],
        },
      ],
    };
  }

  it("enters on a double click and selects the child under the pointer", () => {
    const { ctx, state } = fakeContext(groupDoc());
    const tool: Tool = createSelectTool();
    tool.down(ctx, ev(10, 10, {}, "mouse", 0));
    tool.up(ctx, ev(10, 10, {}, "mouse", 0));
    expect(state.selection).toEqual(["g"]);
    expect(state.enteredGroupId).toBeNull();
    tool.down(ctx, ev(10, 10, {}, "mouse", 100));
    tool.up(ctx, ev(10, 10, {}, "mouse", 100));
    expect(state.enteredGroupId).toBe("g");
    expect(state.selection).toEqual(["a"]);
  });

  it("leaves the group when a click lands outside it", () => {
    const { ctx, state } = fakeContext(groupDoc());
    const tool: Tool = createSelectTool();
    state.enteredGroupId = "g";
    state.selection = ["a"];
    tool.down(ctx, ev(130, 10, {}, "mouse", 0));
    tool.up(ctx, ev(130, 10, {}, "mouse", 0));
    expect(state.enteredGroupId).toBeNull();
    expect(state.selection).toEqual(["z"]);
  });

  /** Review M3 (2026-09-30): the first finger of a pinch reached the tool as a press outside the
   *  group; the pinch cancelled it, but the group stayed left. */
  it("a cancelled press puts the entered group back, with the selection", () => {
    const { ctx, state } = fakeContext(groupDoc());
    const tool: Tool = createSelectTool();
    state.enteredGroupId = "g";
    state.selection = ["a"];
    tool.down(ctx, ev(130, 10, {}, "touch", 0));
    expect(state.enteredGroupId).toBeNull();
    tool.cancel(ctx);
    expect(state.enteredGroupId).toBe("g");
    expect(state.selection).toEqual(["a"]);
  });

  it("stays inside when a click lands on another child", () => {
    const { ctx, state } = fakeContext(groupDoc());
    const tool: Tool = createSelectTool();
    state.enteredGroupId = "g";
    state.selection = ["a"];
    tool.down(ctx, ev(70, 10, {}, "mouse", 0));
    tool.up(ctx, ev(70, 10, {}, "mouse", 0));
    expect(state.enteredGroupId).toBe("g");
    expect(state.selection).toEqual(["b"]);
  });

  it("leaves the group when a click lands on empty canvas", () => {
    const { ctx, state } = fakeContext(groupDoc());
    const tool: Tool = createSelectTool();
    state.enteredGroupId = "g";
    state.selection = ["a"];
    tool.down(ctx, ev(250, 10, {}, "mouse", 0));
    tool.up(ctx, ev(250, 10, {}, "mouse", 0));
    expect(state.enteredGroupId).toBeNull();
    expect(state.selection).toEqual([]);
  });

  it("a click followed within the window by a drag on the same object still drags", () => {
    const { ctx, state } = fakeContext(groupDoc());
    const tool: Tool = createSelectTool();
    tool.down(ctx, ev(10, 10, {}, "mouse", 0));
    tool.up(ctx, ev(10, 10, {}, "mouse", 0));
    expect(state.selection).toEqual(["g"]);
    tool.down(ctx, ev(10, 10, {}, "mouse", 100));
    tool.move(ctx, ev(60, 60, {}, "mouse", 150));
    tool.up(ctx, ev(60, 60, {}, "mouse", 150));
    expect(state.enteredGroupId).toBeNull();
    expect(state.selection).toEqual(["g"]);
    expect(node(state.session.doc, "g").transform).toEqual(translate(50, 50));
  });
});

/** Review 2026-11: a press counted as a second tap skipped "select what was hit", so a drag from
 *  it moved the selection without the object under the pointer. */
describe("select tool: a drag from a second tap", () => {
  const line = (id: string, x: number): Node => ({
    kind: "path",
    id,
    transform: IDENTITY,
    style: DEFAULT_STYLE,
    subpaths: [
      {
        closed: false,
        nodes: [
          { p: { x, y: 50 }, in: null, out: null, type: "corner" },
          { p: { x: x + 40, y: 50 }, in: null, out: null, type: "corner" },
        ],
      },
    ],
  });

  it("moves the object under the pointer, as a first press would", () => {
    const d = createDoc(200, 200);
    const { ctx, state } = fakeContext({
      ...d,
      layers: [{ ...d.layers[0], children: [line("a", 0), line("b", 100)] }],
    });
    const tool: Tool = createSelectTool();
    state.selection = ["a", "b"];
    // Shift-click A: toggled off on the lift.
    tool.down(ctx, ev(20, 50, { shift: true }, "mouse", 0));
    tool.up(ctx, ev(20, 50, { shift: true }, "mouse", 0));
    expect(state.selection).toEqual(["b"]);
    // Within the double-tap window, press A again and drag.
    tool.down(ctx, ev(20, 50, {}, "mouse", 100));
    tool.move(ctx, ev(20, 80, {}, "mouse", 150));
    tool.up(ctx, ev(20, 80, {}, "mouse", 150));
    expect(state.selection).toEqual(["a"]);
    expect(node(state.session.doc, "a").transform).toEqual(translate(0, 30));
    expect(node(state.session.doc, "b").transform).toEqual(IDENTITY);
    expect(state.toolId).toBe("select");
  });
});

describe("select tool: node-tool handoff", () => {
  it("a double-click on a path switches to the node tool with that path as the target", () => {
    const d = createDoc(200, 200);
    const path: Node = {
      kind: "path",
      id: "p",
      transform: IDENTITY,
      style: DEFAULT_STYLE,
      subpaths: [
        {
          closed: false,
          nodes: [
            { p: { x: 0, y: 50 }, in: null, out: null, type: "corner" },
            { p: { x: 100, y: 50 }, in: null, out: null, type: "corner" },
          ],
        },
      ],
    };
    const { ctx, state } = fakeContext({ ...d, layers: [{ ...d.layers[0], children: [path] }] });
    const tool: Tool = createSelectTool();
    tool.down(ctx, ev(50, 50, {}, "mouse", 0));
    tool.up(ctx, ev(50, 50, {}, "mouse", 0));
    expect(state.selection).toEqual(["p"]);
    expect(state.toolId).toBe("select");
    tool.down(ctx, ev(50, 50, {}, "mouse", 100));
    tool.up(ctx, ev(50, 50, {}, "mouse", 100));
    expect(state.toolId).toBe("node");
    expect(state.nodeTarget).toBe("p");
    expect(state.selection).toEqual(["p"]);
  });

  const lineShape = (text?: string): Node => ({
    kind: "path",
    id: "p",
    transform: IDENTITY,
    style: DEFAULT_STYLE,
    subpaths: [
      {
        closed: false,
        nodes: [
          { p: { x: 0, y: 50 }, in: null, out: null, type: "corner" },
          { p: { x: 100, y: 50 }, in: null, out: null, type: "corner" },
        ],
      },
    ],
    ...(text === undefined
      ? {}
      : {
          text: {
            text,
            font: "anton",
            size: 50,
            letterSpacing: 0,
            lineHeight: 1.2,
            align: "left" as const,
            seed: 1,
            amounts: { rotate: 0, scale: 0, offset: 0, skew: 0 },
            overrides: {},
          },
        }),
  });

  it("a double-click on a title enters text editing and switches to the Text tool", () => {
    const d = createDoc(200, 200);
    const { ctx, state } = fakeContext({
      ...d,
      layers: [{ ...d.layers[0], children: [lineShape("Tallinn")] }],
    });
    const order: string[] = [];
    const setTool = ctx.setTool;
    ctx.setTool = (id) => {
      order.push(`tool:${id}`);
      setTool(id);
    };
    const begin = ctx.beginTextEdit;
    ctx.beginTextEdit = (id, at) => {
      order.push(`begin:${id}`);
      begin(id, at);
    };
    const tool: Tool = createSelectTool();
    tool.down(ctx, ev(50, 50, {}, "mouse", 0));
    tool.up(ctx, ev(50, 50, {}, "mouse", 0));
    tool.down(ctx, ev(50, 50, {}, "mouse", 100));
    expect(state.textEdits).toEqual([]);
    tool.up(ctx, ev(50, 50, {}, "mouse", 100));
    expect(order).toEqual(["tool:text", "begin:p"]);
    expect(state.toolId).toBe("text");
    expect(state.textEdits).toEqual([{ op: "begin", id: "p", at: { x: 50, y: 50 } }]);
    expect(state.nodeTarget).toBeNull();
  });

  it("a double-click on a plain path still goes to the node tool", () => {
    const d = createDoc(200, 200);
    const { ctx, state } = fakeContext({
      ...d,
      layers: [{ ...d.layers[0], children: [lineShape()] }],
    });
    const tool: Tool = createSelectTool();
    tool.down(ctx, ev(50, 50, {}, "mouse", 0));
    tool.up(ctx, ev(50, 50, {}, "mouse", 0));
    tool.down(ctx, ev(50, 50, {}, "mouse", 100));
    tool.up(ctx, ev(50, 50, {}, "mouse", 100));
    expect(state.toolId).toBe("node");
    expect(state.textEdits).toEqual([]);
  });
});

describe("select tool: a corner with Shift stretches", () => {
  it("resizes freely with Shift held (2026-09-30: the default keeps proportions)", () => {
    const { ctx, state } = fakeContext(twoRects());
    const t = createSelectTool();
    tap(t, ctx, 20, 20);
    drag(t, ctx, [40, 40], [50, 60], { shift: true });
    expect(node(state.session.doc, "a")).toMatchObject({ x: 0, y: 0, w: 50, h: 60 });
  });
});
