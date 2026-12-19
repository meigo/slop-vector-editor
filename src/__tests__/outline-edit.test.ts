import { expect, it } from "vitest";
import {
  createDoc,
  DEFAULT_STYLE,
  type Node,
  type PathShape,
  type RectShape,
} from "../doc/document";
import { expandStrokes, offsetSelection } from "../doc/outline-edit";
import { nodeBounds } from "../geom/bounds";
import { hitTest } from "../geom/hit";
import { IDENTITY, scale } from "../geom/mat";
import { parseSvg } from "../svg/parse";
import { serializeDoc } from "../svg/serialize";
import { findNode } from "../doc/tree";
import { selectionBounds } from "../tools/frame";
import { app, replaceDocument, setSelection, strokeToPath, undo } from "../state/appState.svelte";

const rect: RectShape = {
  kind: "rect",
  id: "a",
  x: 0,
  y: 0,
  w: 100,
  h: 60,
  rx: 0,
  transform: IDENTITY,
  style: { ...DEFAULT_STYLE, fill: null, strokeWidth: 10 },
};
function drawing(...children: Node[]) {
  const d = createDoc(400, 400);
  return { ...d, nextId: 10, layers: [{ ...d.layers[0], children }] };
}
const line: PathShape = {
  kind: "path",
  id: "a",
  style: rect.style,
  transform: IDENTITY,
  subpaths: [
    {
      closed: false,
      nodes: [0, 100].map((x) => ({ p: { x, y: 0 }, in: null, out: null, type: "corner" })),
    },
  ],
};

it.each(["square", "butt", "round"] as const)(
  "outlines an open stroke with %s caps",
  async (cap) => {
    const doc = await expandStrokes(drawing({ ...line, style: { ...line.style, cap } }), ["a"]);
    const path = findNode(doc, "a")!.node as PathShape;
    expect(path.style.fill).toEqual(line.style.stroke);
    expect(path.style.stroke).toBeNull();
    expect(path.subpaths.every((sp) => sp.closed)).toBe(true);
    expect(nodeBounds(path, IDENTITY)).toEqual({
      x: cap === "butt" ? 0 : -5,
      y: -5,
      w: cap === "butt" ? 100 : 110,
      h: 10,
    });
    expect(!!hitTest(doc, { x: -4, y: -4 }, 0)).toBe(cap === "square");
  },
);

it.each(["miter", "round", "bevel"] as const)("keeps a hollow ring with %s joins", async (join) => {
  const doc = await expandStrokes(drawing({ ...rect, style: { ...rect.style, join } }), ["a"]);
  const reopened = parseSvg(serializeDoc(doc));
  expect(reopened.dropped).toEqual([]);
  expect(hitTest(reopened.doc, { x: 50, y: 30 }, 0)).toBeNull();
  expect(hitTest(reopened.doc, { x: 50, y: 3 }, 0)).not.toBeNull();
  expect(!!hitTest(doc, { x: -4, y: -4 }, 0)).toBe(join === "miter");
  expect(!!hitTest(doc, { x: -3, y: -3 }, 0)).toBe(join !== "bevel");
});
it("keeps a live fill under a transformed outline with object opacity applied once", async () => {
  const original = drawing({
    ...rect,
    transform: scale(2),
    style: { ...DEFAULT_STYLE, opacity: 0.4 },
  });
  replaceDocument(original, "Stroke.svg", null, true);
  setSelection(["a"]);
  await strokeToPath();
  const g = findNode(app.doc, "a")!.node;
  expect(g.kind).toBe("group");
  if (g.kind !== "group") throw new Error();
  expect(g.opacity).toBe(0.4);
  expect(g.children.map((c) => c.kind)).toEqual(["rect", "path"]);
  expect(g.children.map((c) => c.kind !== "group" && c.style.opacity)).toEqual([1, 1]);
  expect(g.transform).toEqual(scale(2));
  expect(parseSvg(serializeDoc(app.doc)).dropped).toEqual([]);
  undo();
  expect(app.doc).toBe(original);
});
it("offsets by document pixels inside a scaled group and preserves the source", async () => {
  const original = drawing({
    kind: "group",
    id: "g",
    transform: scale(2),
    opacity: 1,
    children: [rect],
  });
  const out = await offsetSelection(original, ["a"], 10, "miter", true);
  expect(out.ids).toEqual(["n10"]);
  expect(findNode(out.doc, "a")?.node).toBe(rect);
  expect(findNode(out.doc, "n10")?.index).toBe(0);
  expect(selectionBounds(out.doc, out.ids)).toEqual({ x: -10, y: -10, w: 220, h: 140 });
  expect(parseSvg(serializeDoc(out.doc)).dropped).toEqual([]);
});
it("insets in place or refuses a collapsed result without touching the source", async () => {
  const original = drawing(rect);
  const out = await offsetSelection(original, ["a"], -10, "round", false);
  expect(out.ids).toEqual(["a"]);
  expect(selectionBounds(out.doc, out.ids)).toEqual({ x: 10, y: 10, w: 80, h: 40 });
  await expect(offsetSelection(original, ["a"], -40, "square", true)).rejects.toThrow(/no area/);
  await expect(offsetSelection(drawing(line), ["a"], 10, "round", true)).rejects.toThrow(/closed/);
  expect(findNode(original, "a")?.node).toBe(rect);
});
it("offsets holes in the opposite direction from the outer contour", async () => {
  const ring = await expandStrokes(drawing(rect), ["a"]);
  const out = await offsetSelection(ring, ["a"], 2, "miter", false);
  expect(hitTest(out.doc, { x: 50, y: 6 }, 0)).not.toBeNull();
  expect(hitTest(out.doc, { x: 50, y: 8 }, 0)).toBeNull();
});

it("outlines an ellipse as two continuous contours", async () => {
  const original = drawing({
    kind: "ellipse",
    id: "a",
    transform: IDENTITY,
    style: rect.style,
    cx: 100,
    cy: 100,
    rx: 75,
    ry: 45,
  });
  const doc = await expandStrokes(original, ["a"]);
  const path = findNode(doc, "a")!.node as PathShape;
  expect(path.subpaths).toHaveLength(2);
  expect(hitTest(doc, { x: 100, y: 100 }, 0)).toBeNull();
  expect(hitTest(doc, { x: 175, y: 100 }, 0)).not.toBeNull();
});
