import { describe, expect, it } from "vitest";
import { DEFAULT_STYLE, type PathShape, type Subpath } from "../doc/document";
import {
  appendNode,
  closeSubpath,
  deletePathNodes,
  insertNode,
  moveHandle,
  movePathNodes,
  reversePath,
  reverseSubpath,
  setNodeType,
  subdividePath,
} from "../doc/path-edit";
import { cubicPoint, flattenSubpath, segmentCubic } from "../geom/bezier";
import { IDENTITY } from "../geom/mat";
import { deepFreeze } from "./helpers";

const path = (...subpaths: Subpath[]): PathShape =>
  deepFreeze({
    kind: "path",
    id: "p",
    transform: IDENTITY,
    style: DEFAULT_STYLE,
    subpaths,
  });
const corner = (x: number, y: number): Subpath["nodes"][number] => ({
  p: { x, y },
  in: null,
  out: null,
  type: "corner",
});
/** A quarter-ish curve from (0,0) to (10,0) bulging upward. */
const curved = (): Subpath => ({
  closed: false,
  nodes: [
    { p: { x: 0, y: 0 }, in: null, out: { x: 0, y: 10 }, type: "smooth" },
    { p: { x: 10, y: 0 }, in: { x: 10, y: 10 }, out: null, type: "smooth" },
  ],
});

describe("movePathNodes", () => {
  it("moves the point and its handles together", () => {
    const p = path(curved());
    const out = movePathNodes(p, [{ sub: 0, i: 0 }], 5, -2);
    const n = out.subpaths[0].nodes[0];
    expect(n.p).toEqual({ x: 5, y: -2 });
    expect(n.out).toEqual({ x: 5, y: 8 });
    expect(out.subpaths[0].nodes[1]).toBe(p.subpaths[0].nodes[1]);
  });

  it("ignores duplicates and unknown refs, and is a no-op for zero", () => {
    const p = path(curved());
    const twice = movePathNodes(
      p,
      [
        { sub: 0, i: 0 },
        { sub: 0, i: 0 },
      ],
      1,
      0,
    );
    expect(twice.subpaths[0].nodes[0].p).toEqual({ x: 1, y: 0 });
    expect(movePathNodes(p, [{ sub: 9, i: 0 }], 1, 1)).toBe(p);
    expect(movePathNodes(p, [{ sub: 0, i: 9 }], 1, 1)).toBe(p);
    expect(movePathNodes(p, [{ sub: 0, i: 0 }], 0, 0)).toBe(p);
  });
});

describe("moveHandle", () => {
  const node = (type: "corner" | "smooth" | "symmetric") =>
    path({
      closed: false,
      nodes: [
        corner(-10, 0),
        { p: { x: 0, y: 0 }, in: { x: -4, y: 0 }, out: { x: 2, y: 0 }, type },
        corner(10, 0),
      ],
    });

  it("mirrors exactly for a symmetric node", () => {
    const out = moveHandle(node("symmetric"), { sub: 0, i: 1 }, "out", { x: 0, y: 3 }, false);
    const n = out.subpaths[0].nodes[1];
    expect(n.out).toEqual({ x: 0, y: 3 });
    expect(n.in!.x).toBeCloseTo(0, 9);
    expect(n.in!.y).toBeCloseTo(-3, 9);
  });

  it("keeps the other handle's length for a smooth node", () => {
    const out = moveHandle(node("smooth"), { sub: 0, i: 1 }, "out", { x: 0, y: 3 }, false);
    const n = out.subpaths[0].nodes[1];
    expect(n.in!.x).toBeCloseTo(0, 9);
    expect(n.in!.y).toBeCloseTo(-4, 9);
  });

  it("leaves the other handle alone for a corner node", () => {
    const out = moveHandle(node("corner"), { sub: 0, i: 1 }, "out", { x: 0, y: 3 }, false);
    expect(out.subpaths[0].nodes[1].in).toEqual({ x: -4, y: 0 });
  });

  it("breaks symmetry with Alt, turning the node into a corner", () => {
    const out = moveHandle(node("symmetric"), { sub: 0, i: 1 }, "out", { x: 0, y: 3 }, true);
    const n = out.subpaths[0].nodes[1];
    expect(n.type).toBe("corner");
    expect(n.in).toEqual({ x: -4, y: 0 });
  });

  it("drops a handle dragged onto its own node", () => {
    const out = moveHandle(node("smooth"), { sub: 0, i: 1 }, "out", { x: 0, y: 0 }, false);
    expect(out.subpaths[0].nodes[1].out).toBeNull();
    const p = node("smooth");
    expect(moveHandle(p, { sub: 0, i: 1 }, "out", { x: 2, y: 0 }, false)).toBe(p);
    expect(moveHandle(p, { sub: 9, i: 0 }, "out", { x: 1, y: 1 }, false)).toBe(p);
  });
});

describe("insertNode", () => {
  it("splits a curve without moving the outline", () => {
    const p = path(curved());
    const before = segmentCubic(p.subpaths[0].nodes[0], p.subpaths[0].nodes[1])!;
    const r = insertNode(p, 0, 0, 0.5);
    expect(r.ref).toEqual({ sub: 0, i: 1 });
    const nodes = r.path.subpaths[0].nodes;
    expect(nodes).toHaveLength(3);
    expect(nodes[1].type).toBe("smooth");
    const first = segmentCubic(nodes[0], nodes[1])!;
    const second = segmentCubic(nodes[1], nodes[2])!;
    for (const u of [0, 0.5, 1]) {
      const whole = cubicPoint(before, u / 2);
      const half = cubicPoint(first, u);
      expect(half.x).toBeCloseTo(whole.x, 9);
      expect(half.y).toBeCloseTo(whole.y, 9);
      const late = cubicPoint(before, 0.5 + u / 2);
      const secondHalf = cubicPoint(second, u);
      expect(secondHalf.x).toBeCloseTo(late.x, 9);
      expect(secondHalf.y).toBeCloseTo(late.y, 9);
    }
  });

  it("splits a straight segment into a corner node", () => {
    const p = path({ closed: false, nodes: [corner(0, 0), corner(10, 0)] });
    const r = insertNode(p, 0, 0, 0.25);
    const n = r.path.subpaths[0].nodes[1];
    expect(n.p).toEqual({ x: 2.5, y: 0 });
    expect(n.type).toBe("corner");
    expect(n.in).toBeNull();
    expect(n.out).toBeNull();
  });

  it("demotes a symmetric neighbour whose handles the split made unequal, so a later drag cannot jump", () => {
    const sym = (x: number, d: number): Subpath["nodes"][number] => ({
      p: { x, y: 0 },
      in: { x: x - d, y: d },
      out: { x: x + d, y: -d },
      type: "symmetric",
    });
    const p = path({ closed: false, nodes: [sym(0, 10), sym(100, 10), sym(200, 10)] });
    const r = insertNode(p, 0, 0, 0.25);
    const [head, , tail, untouched] = r.path.subpaths[0].nodes;
    expect(head.type).toBe("smooth");
    expect(tail.type).toBe("smooth");
    expect(untouched.type).toBe("symmetric");
    // Lengthen the head's untouched `in` along its own line: its `out` — the split segment's
    // handle — must stay where the split put it, not jump to the new length.
    const moved = moveHandle(r.path, { sub: 0, i: 0 }, "in", { x: -20, y: 20 }, false);
    expect(moved.subpaths[0].nodes[0].out!.x).toBeCloseTo(head.out!.x, 9);
    expect(moved.subpaths[0].nodes[0].out!.y).toBeCloseTo(head.out!.y, 9);
  });

  it("keeps a symmetric neighbour symmetric when the split leaves its handles mirrored", () => {
    // Its out-handle is null; the split leaves it null, so nothing about it changed.
    const p = path({
      closed: false,
      nodes: [corner(0, 0), { p: { x: 10, y: 0 }, in: null, out: null, type: "symmetric" }],
    });
    const r = insertNode(p, 0, 0, 0.5);
    expect(r.path.subpaths[0].nodes[2].type).toBe("symmetric");
  });

  it("splits a closed subpath's last segment", () => {
    const p = path({ closed: true, nodes: [corner(0, 0), corner(10, 0), corner(10, 10)] });
    const r = insertNode(p, 0, 2, 0.5);
    expect(r.ref).toEqual({ sub: 0, i: 3 });
    expect(r.path.subpaths[0].nodes[3].p).toEqual({ x: 5, y: 5 });
    expect(r.path.subpaths[0].closed).toBe(true);
    const same = insertNode(p, 9, 0, 0.5);
    expect(same.path).toBe(p);
  });
});

describe("deletePathNodes", () => {
  it("removes nodes, subpaths and finally the whole path", () => {
    const p = path({ closed: false, nodes: [corner(0, 0), corner(5, 0), corner(10, 0)] });
    const one = deletePathNodes(p, [{ sub: 0, i: 1 }])!;
    expect(one.subpaths[0].nodes.map((n) => n.p.x)).toEqual([0, 10]);
    expect(
      deletePathNodes(p, [
        { sub: 0, i: 0 },
        { sub: 0, i: 1 },
      ]),
    ).toBeNull();
    expect(deletePathNodes(p, [{ sub: 0, i: 9 }])).toBe(p);

    const two = path(
      { closed: false, nodes: [corner(0, 0), corner(10, 0)] },
      { closed: false, nodes: [corner(0, 5), corner(10, 5), corner(20, 5)] },
    );
    const gone = deletePathNodes(two, [{ sub: 0, i: 0 }])!;
    expect(gone.subpaths).toHaveLength(1);
    expect(gone.subpaths[0].nodes).toHaveLength(3);
  });
});

describe("setNodeType", () => {
  const bent = (type: "corner" | "smooth" | "symmetric") =>
    path({
      closed: false,
      nodes: [
        corner(-10, 0),
        { p: { x: 0, y: 0 }, in: { x: -4, y: 0 }, out: { x: 0, y: 2 }, type },
        corner(10, 0),
      ],
    });

  it("aligns the handles for smooth and equalises them for symmetric", () => {
    const smooth = setNodeType(bent("corner"), [{ sub: 0, i: 1 }], "smooth");
    const s = smooth.subpaths[0].nodes[1];
    expect(s.type).toBe("smooth");
    expect(s.in).toEqual({ x: -4, y: 0 });
    expect(s.out!.x).toBeCloseTo(2, 9);
    expect(s.out!.y).toBeCloseTo(0, 9);

    const sym = setNodeType(bent("corner"), [{ sub: 0, i: 1 }], "symmetric");
    const y = sym.subpaths[0].nodes[1];
    expect(y.in!.x).toBeCloseTo(-3, 9);
    expect(y.out!.x).toBeCloseTo(3, 9);
  });

  const near = (v: { x: number; y: number } | null, x: number, y: number) => {
    expect(v).not.toBeNull();
    expect(v!.x).toBeCloseTo(x, 9);
    expect(v!.y).toBeCloseTo(y, 9);
  };

  it("grows handles on a handle-less node, parallel to its neighbours, a third of each chord", () => {
    const p = path({ closed: false, nodes: [corner(-30, 0), corner(0, 40), corner(30, 0)] });
    const n = setNodeType(p, [{ sub: 0, i: 1 }], "smooth").subpaths[0].nodes[1];
    expect(n.type).toBe("smooth");
    near(n.in, -50 / 3, 40);
    near(n.out, 50 / 3, 40);
  });

  it("gives a handle-less symmetric node equal handles, the mean of the two thirds", () => {
    const p = path({ closed: false, nodes: [corner(-30, 0), corner(0, 0), corner(60, 0)] });
    const smooth = setNodeType(p, [{ sub: 0, i: 1 }], "smooth").subpaths[0].nodes[1];
    near(smooth.in, -10, 0);
    near(smooth.out, 20, 0);
    const sym = setNodeType(p, [{ sub: 0, i: 1 }], "symmetric").subpaths[0].nodes[1];
    near(sym.in, -15, 0);
    near(sym.out, 15, 0);
  });

  it("mirrors a lone handle: a third of the chord for smooth, the same length for symmetric", () => {
    const p = path({
      closed: false,
      nodes: [
        corner(-30, 0),
        { p: { x: 0, y: 0 }, in: { x: -4, y: 3 }, out: null, type: "corner" },
        corner(60, 0),
      ],
    });
    const smooth = setNodeType(p, [{ sub: 0, i: 1 }], "smooth").subpaths[0].nodes[1];
    near(smooth.in, -4, 3);
    near(smooth.out, 16, -12); // 20 along (0.8, -0.6)
    const sym = setNodeType(p, [{ sub: 0, i: 1 }], "symmetric").subpaths[0].nodes[1];
    near(sym.in, -4, 3);
    near(sym.out, 4, -3);
  });

  it("gives an open end only the handle on its neighbour's side", () => {
    const p = path({ closed: false, nodes: [corner(0, 0), corner(30, 0)] });
    const first = setNodeType(p, [{ sub: 0, i: 0 }], "smooth").subpaths[0].nodes[0];
    expect(first.in).toBeNull();
    near(first.out, 10, 0);
    const last = setNodeType(p, [{ sub: 0, i: 1 }], "symmetric").subpaths[0].nodes[1];
    near(last.in, 20, 0);
    expect(last.out).toBeNull();
  });

  it("wraps round a closed subpath for the first node's neighbour", () => {
    const p = path({ closed: true, nodes: [corner(0, 0), corner(30, 30), corner(-30, 30)] });
    const n = setNodeType(p, [{ sub: 0, i: 0 }], "smooth").subpaths[0].nodes[0];
    const third = Math.hypot(30, 30) / 3;
    near(n.in, -third, 0);
    near(n.out, third, 0);
  });

  it("only changes the type when the neighbours give no direction", () => {
    const p = path({ closed: true, nodes: [corner(0, 0), corner(10, 0)] });
    const n = setNodeType(p, [{ sub: 0, i: 0 }], "smooth").subpaths[0].nodes[0];
    expect(n.type).toBe("smooth");
    expect(n.in).toBeNull();
    expect(n.out).toBeNull();
  });

  it("retracts both handles for corner, so the node turns sharp at once", () => {
    for (const type of ["smooth", "symmetric", "corner"] as const) {
      const n = setNodeType(bent(type), [{ sub: 0, i: 1 }], "corner").subpaths[0].nodes[1];
      expect(n).toEqual({ p: { x: 0, y: 0 }, in: null, out: null, type: "corner" });
    }
  });

  it("returns the same path when nothing changes", () => {
    const p = path({ closed: false, nodes: [corner(-30, 0), corner(0, 40), corner(30, 0)] });
    expect(setNodeType(p, [{ sub: 0, i: 1 }], "corner")).toBe(p);
    const once = setNodeType(p, [{ sub: 0, i: 1 }], "smooth");
    expect(setNodeType(once, [{ sub: 0, i: 1 }], "smooth")).toBe(once);
    const sym = setNodeType(p, [{ sub: 0, i: 1 }], "symmetric");
    expect(setNodeType(sym, [{ sub: 0, i: 1 }], "symmetric")).toBe(sym);
  });
});

describe("appendNode", () => {
  it("adds a node to the end of an open subpath", () => {
    const p = path({ closed: false, nodes: [corner(0, 0), corner(10, 0)] });
    const out = appendNode(p, 0, corner(20, 0));
    expect(out.subpaths[0].nodes.map((n) => n.p.x)).toEqual([0, 10, 20]);
    expect(out.subpaths[0].nodes[0]).toBe(p.subpaths[0].nodes[0]);
  });

  it("refuses a closed subpath and an unknown index", () => {
    const closed = path({ closed: true, nodes: [corner(0, 0), corner(10, 0)] });
    expect(appendNode(closed, 0, corner(20, 0))).toBe(closed);
    const p = path({ closed: false, nodes: [corner(0, 0), corner(10, 0)] });
    expect(appendNode(p, 9, corner(20, 0))).toBe(p);
  });
});

describe("reverseSubpath", () => {
  it("reverses the order and swaps the handles", () => {
    const p = path({
      closed: false,
      nodes: [
        { p: { x: 0, y: 0 }, in: null, out: { x: 0, y: 10 }, type: "smooth" },
        { p: { x: 10, y: 0 }, in: { x: 10, y: 10 }, out: null, type: "smooth" },
      ],
    });
    const out = reverseSubpath(p, 0);
    const nodes = out.subpaths[0].nodes;
    expect(nodes.map((n) => n.p.x)).toEqual([10, 0]);
    expect(nodes[0].out).toEqual({ x: 10, y: 10 });
    expect(nodes[0].in).toBeNull();
    expect(nodes[1].in).toEqual({ x: 0, y: 10 });
    expect(nodes[1].out).toBeNull();
  });

  it("draws the same shape, and is its own inverse", () => {
    const p = path(curved());
    const once = reverseSubpath(p, 0);
    const twice = reverseSubpath(once, 0);
    expect(twice.subpaths[0]).toEqual(p.subpaths[0]);
    const before = flattenSubpath(p.subpaths[0]);
    const after = flattenSubpath(once.subpaths[0]).reverse();
    expect(after).toHaveLength(before.length);
    after.forEach((q, i) => {
      expect(q.x).toBeCloseTo(before[i].x, 9);
      expect(q.y).toBeCloseTo(before[i].y, 9);
    });
  });

  it("leaves a one-node subpath and an unknown index alone", () => {
    const one = path({ closed: false, nodes: [corner(0, 0)] });
    expect(reverseSubpath(one, 0)).toBe(one);
    const p = path(curved());
    expect(reverseSubpath(p, 9)).toBe(p);
  });
});

describe("closeSubpath", () => {
  it("closes an open subpath without repeating its first node", () => {
    const p = path({ closed: false, nodes: [corner(0, 0), corner(10, 0), corner(10, 10)] });
    const out = closeSubpath(p, 0);
    expect(out.subpaths[0].closed).toBe(true);
    expect(out.subpaths[0].nodes).toHaveLength(3);
    expect(closeSubpath(out, 0)).toBe(out);
    const short = path({ closed: false, nodes: [corner(0, 0)] });
    expect(closeSubpath(short, 0)).toBe(short);
    expect(closeSubpath(p, 9)).toBe(p);
  });

  /** Review L16 (2026-10-17): an end already sitting on the start was kept, and the reload merged
   *  it away — a node lost (invariant 30). */
  it("merges an end node that sits on the first one, keeping its incoming handle", () => {
    const end = { ...corner(0, 1e-7), in: { x: -5, y: 5 } };
    const p = path({ closed: false, nodes: [corner(0, 0), corner(10, 0), corner(10, 10), end] });
    const sp = closeSubpath(p, 0).subpaths[0];
    expect(sp.closed).toBe(true);
    expect(sp.nodes).toHaveLength(3);
    expect(sp.nodes[0].in).toEqual({ x: -5, y: 5 });
    expect(sp.nodes[0].p).toEqual({ x: 0, y: 0 });
    const two = path({ closed: false, nodes: [corner(0, 0), corner(0, 0)] });
    expect(closeSubpath(two, 0)).toBe(two);
  });
});

const style = DEFAULT_STYLE;
const mk = (subpaths: Subpath[]): PathShape => ({
  kind: "path",
  id: "p1",
  transform: [1, 0, 0, 1, 0, 0],
  style,
  subpaths,
});

/** A cubic quarter-ish arc, so handles are non-null and asymmetric. */
const curvedSub: Subpath = {
  closed: false,
  nodes: [
    { p: { x: 0, y: 0 }, in: null, out: { x: 10, y: 0 }, type: "corner" },
    { p: { x: 30, y: 30 }, in: { x: 30, y: 10 }, out: null, type: "corner" },
  ],
};

const square: Subpath = {
  closed: true,
  nodes: [
    { p: { x: 0, y: 0 }, in: null, out: null, type: "corner" },
    { p: { x: 10, y: 0 }, in: null, out: null, type: "corner" },
    { p: { x: 10, y: 10 }, in: null, out: null, type: "corner" },
    { p: { x: 0, y: 10 }, in: null, out: null, type: "corner" },
  ],
};

describe("subdividePath", () => {
  it("gains one node per segment: an open subpath of n nodes comes back with 2n - 1", () => {
    const out = subdividePath(mk([curvedSub]));
    expect(out.subpaths[0].nodes).toHaveLength(3);
  });

  it("gains one node per segment: a closed subpath of n nodes comes back with 2n", () => {
    const out = subdividePath(mk([square]));
    expect(out.subpaths[0].nodes).toHaveLength(8);
    expect(out.subpaths[0].closed).toBe(true);
  });

  it("does not move the curve: the midpoint of the original is the inserted node", () => {
    const out = subdividePath(mk([curvedSub]));
    // B(0.5) of [(0,0) (10,0) (30,10) (30,30)] = (P0 + 3P1 + 3P2 + P3) / 8
    const mid = out.subpaths[0].nodes[1].p;
    expect(mid.x).toBeCloseTo(18.75, 10);
    expect(mid.y).toBeCloseTo(7.5, 10);
  });

  it("inserts a symmetric node, because a midpoint split mirrors its handles", () => {
    const out = subdividePath(mk([curvedSub]));
    const n = out.subpaths[0].nodes[1];
    expect(n.type).toBe("symmetric");
    expect(n.in!.x + n.out!.x).toBeCloseTo(2 * n.p.x, 10);
    expect(n.in!.y + n.out!.y).toBeCloseTo(2 * n.p.y, 10);
  });

  it("keeps a straight segment straight, with a handle-free midpoint", () => {
    const out = subdividePath(mk([square]));
    const n = out.subpaths[0].nodes[1];
    expect(n.p).toEqual({ x: 5, y: 0 });
    expect(n.in).toBeNull();
    expect(n.out).toBeNull();
    expect(n.type).toBe("corner");
  });

  it("keeps each existing node's declared type, because handles halve without turning", () => {
    const sp: Subpath = {
      closed: false,
      nodes: [
        { p: { x: 0, y: 0 }, in: null, out: { x: 10, y: 0 }, type: "smooth" },
        { p: { x: 30, y: 30 }, in: { x: 30, y: 10 }, out: null, type: "symmetric" },
      ],
    };
    const out = subdividePath(mk([sp]));
    expect(out.subpaths[0].nodes[0].type).toBe("smooth");
    expect(out.subpaths[0].nodes[2].type).toBe("symmetric");
  });

  it("subdivides the wrap segment of a closed subpath", () => {
    const out = subdividePath(mk([square]));
    // The last node is the midpoint of the wrap segment (0,10) -> (0,0).
    expect(out.subpaths[0].nodes[7].p).toEqual({ x: 0, y: 5 });
  });

  it("drops a title's text, because the geometry is hand-edited from now on", () => {
    const titled: PathShape = { ...mk([curvedSub]), text: { seed: 1 } as never };
    expect(subdividePath(titled).text).toBeUndefined();
  });

  it("never comes back with a handle equal to its own anchor, for a one-sided segment", () => {
    // corner -> symmetric -> corner, exactly what the pen produces from a click followed by a
    // click-drag: the two outer segments are one-sided (one endpoint has a handle, the other
    // doesn't), which is what makes segmentCubic fill the missing handle with the anchor itself.
    const sp: Subpath = {
      closed: false,
      nodes: [
        { p: { x: 0, y: 0 }, in: null, out: null, type: "corner" },
        { p: { x: 30, y: 20 }, in: { x: 20, y: 0 }, out: { x: 40, y: 40 }, type: "symmetric" },
        { p: { x: 60, y: 0 }, in: null, out: null, type: "corner" },
      ],
    };
    const out = subdividePath(mk([sp])).subpaths[0].nodes;
    for (const n of out) {
      if (n.in) expect(n.in).not.toEqual(n.p);
      if (n.out) expect(n.out).not.toEqual(n.p);
    }
  });
});

describe("reversePath", () => {
  it("visits the points in the opposite order with handles swapped", () => {
    const out = reversePath(mk([curvedSub]));
    const n = out.subpaths[0].nodes;
    expect(n[0].p).toEqual({ x: 30, y: 30 });
    expect(n[0].out).toEqual({ x: 30, y: 10 });
    expect(n[1].in).toEqual({ x: 10, y: 0 });
  });

  it("is the identity when applied twice", () => {
    const start = mk([curvedSub, square]);
    const out = reversePath(reversePath(start));
    expect(out.subpaths).toEqual(start.subpaths);
  });

  it("reverses every subpath, not just the first", () => {
    const out = reversePath(mk([curvedSub, square]));
    expect(out.subpaths[1].nodes[0].p).toEqual({ x: 0, y: 10 });
  });
});
