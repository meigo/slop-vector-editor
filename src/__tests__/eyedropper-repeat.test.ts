import { it, expect, vi } from "vitest";
import { createDoc, DEFAULT_STYLE, type RectShape, type Paint } from "../doc/document";
import { IDENTITY, translate } from "../geom/mat";
import { eyedropper, paintAt, sampleDocument } from "../tools/eyedropper";
import { createSelectTool } from "../tools/select";
import { ev, fakeContext } from "./fake-context";
import {
  app,
  applyGeometry,
  beginUiGesture,
  endUiGesture,
  replaceDocument,
  setSelection,
  repeatLastTransform,
  undo,
} from "../state/appState.svelte";
import { selectionBounds } from "../tools/frame";
import { editActionForKey } from "../state/keys";
import { DEFAULT_PREFS } from "../persist/preferences";
import { repeatOn } from "../tools/repeat";

const red: Paint = { color: "#ff0000", opacity: 1 },
  blue: Paint = { color: "#0000ff", opacity: 1 };
const base = createDoc(400, 400);
const rect: RectShape = {
  kind: "rect",
  id: "a",
  transform: IDENTITY,
  x: 0,
  y: 0,
  w: 100,
  h: 80,
  rx: 0,
  style: { ...DEFAULT_STYLE, fill: red, stroke: blue, strokeWidth: 8 },
};
const d = { ...base, layers: [{ ...base.layers[0], children: [rect] }] };
it("samples actual stroke and fill colours and respects locked, hidden and transformed objects", () => {
  const doc = {
    ...base,
    layers: [
      {
        ...base.layers[0],
        locked: true,
        children: [
          {
            kind: "group" as const,
            id: "g",
            opacity: 1,
            transform: translate(20, 50),
            children: [rect, { ...rect, id: "b", hidden: true as const, style: DEFAULT_STYLE }],
          },
        ],
      },
    ],
  };
  expect(sampleDocument(doc, { x: 23, y: 80 })).toEqual(blue);
  expect(sampleDocument(doc, { x: 50, y: 80 })).toEqual(red);
  expect(sampleDocument(doc, { x: 5, y: 5 })).toEqual(base.artboard.background);
  expect(sampleDocument(doc, { x: -5, y: 5 })).toBeNull();
});
it("samples gradient stops and elliptical radii", () => {
  expect(
    paintAt(
      {
        kind: "linear",
        from: { x: 0, y: 0 },
        to: { x: 100, y: 0 },
        start: red,
        end: blue,
        mid: 0.25,
        midPaint: blue,
      },
      { x: 25, y: 10 },
    ),
  ).toEqual(blue);
  expect(
    paintAt(
      {
        kind: "radial",
        center: { x: 0, y: 0 },
        a: { x: 0, y: 40 },
        b: { x: 20, y: 0 },
        start: red,
        end: blue,
      },
      { x: 10, y: 0 },
    ).color,
  ).toBe("#800080");
});
it("uses Shift to apply a sampled colour to stroke", () => {
  const { ctx } = fakeContext(d);
  ctx.samplePaint = vi.fn();
  eyedropper.up(ctx, ev(20, 40));
  eyedropper.up(ctx, ev(20, 40, { shift: true }));
  expect(ctx.samplePaint).toHaveBeenNthCalledWith(1, red, "fill");
  expect(ctx.samplePaint).toHaveBeenNthCalledWith(2, red, "stroke");
});
it("repeats an Alt drag as successive copies and ignores cancelled drags", () => {
  const { ctx } = fakeContext(d, { ...DEFAULT_PREFS, snap: false });
  const t = createSelectTool();
  const record = vi.fn();
  ctx.rememberTransform = record;
  t.down(ctx, ev(50, 40, { alt: true }));
  t.move(ctx, ev(70, 50, { alt: true }));
  t.up(ctx, ev(80, 60, { alt: true }));
  expect(record).toHaveBeenCalledWith({ kind: "move", dx: 30, dy: 20, copy: true });
  const next = repeatOn(ctx.doc(), ctx.selection(), record.mock.calls[0][0]);
  expect(selectionBounds(next.doc, next.ids)?.x).toBe(60);
  expect(next.doc.layers[0].children).toHaveLength(3);
  t.down(ctx, ev(80, 60));
  t.move(ctx, ev(95, 65));
  t.cancel(ctx);
  expect(record).toHaveBeenCalledTimes(1);
});
it("repeats a panel resize proportionally in an independent undo step and resets on New", () => {
  replaceDocument(d, "A.svg", null, true);
  setSelection(["a"]);
  applyGeometry("w", 150);
  repeatLastTransform();
  expect(selectionBounds(app.doc, ["a"])?.w).toBe(225);
  undo();
  expect(selectionBounds(app.doc, ["a"])?.w).toBe(150);
  replaceDocument(d, "B.svg", null, true);
  expect(app.lastTransform).toBeNull();
});
it("retains duplicate and adds shortcuts for repeat and eyedropper", () => {
  const key = { metaKey: false, ctrlKey: false, shiftKey: false, key: "i" };
  expect(editActionForKey(key)).toEqual({ kind: "tool", tool: "eyedropper" });
  expect(editActionForKey({ ...key, key: "d", ctrlKey: true, shiftKey: true })).toEqual({
    kind: "repeat",
  });
});

it("repeats a full geometry scrub rather than its final pixel", () => {
  replaceDocument(d, "A.svg", null, true);
  setSelection(["a"]);
  beginUiGesture();
  applyGeometry("x", 14);
  applyGeometry("x", 15);
  endUiGesture();
  repeatLastTransform();
  expect(selectionBounds(app.doc, ["a"])?.x).toBe(30);
});
it("previews the sampled paint but makes no change on cancellation", () => {
  const { ctx, state } = fakeContext(d);
  ctx.samplePaint = vi.fn();
  eyedropper.down(ctx, ev(20, 40));
  expect(state.overlay).toMatchObject({ kind: "sample", paint: red });
  eyedropper.cancel(ctx);
  expect(state.overlay).toBeNull();
  expect(ctx.samplePaint).not.toHaveBeenCalled();
});
