import { describe, expect, it } from "vitest";
import {
  createDoc,
  DEFAULT_STYLE,
  type Doc,
  type PathNode,
  type PathShape,
  type Subpath,
} from "../doc/document";
import { simplifyShapes, TOL_FRACTION } from "../doc/simplify-edit";
import { findNode } from "../doc/tree";
import { nodeBounds } from "../geom/bounds";
import { flattenSubpath } from "../geom/bezier";
import { simplifyOf } from "../geom/simplify";
import { IDENTITY } from "../geom/mat";
import { dist, type Vec } from "../geom/vec";

const IDENT: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];

/** Shortest distance from `p` to the segment `a`–`b`. */
function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  if (len2 === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2));
  return dist(p, { x: a.x + t * abx, y: a.y + t * aby });
}

/** The largest, over every point of `sample`, of its distance to the polyline `ref` — not to
 *  `ref`'s nearest vertex, which for a coarse original would overstate the true deviation. */
function maxDeviation(sample: readonly Vec[], ref: readonly Vec[]): number {
  let max = 0;
  for (const p of sample) {
    let nearest = Infinity;
    for (let i = 1; i < ref.length; i++)
      nearest = Math.min(nearest, distToSegment(p, ref[i - 1], ref[i]));
    max = Math.max(max, nearest);
  }
  return max;
}

/** A noisy polyline: many corner nodes tracing a sine, the shape a trace or a flatten leaves. */
function noisy(n: number): Subpath {
  const nodes: PathNode[] = [];
  for (let i = 0; i <= n; i++) {
    nodes.push({
      p: { x: i * 2, y: 20 * Math.sin(i / 4) + (i % 2 ? 0.6 : -0.6) },
      in: null,
      out: null,
      type: "corner" as const,
    });
  }
  return { closed: false, nodes };
}

/** The same subpath, uniformly scaled about the origin — a plain drawing made bigger, with no
 *  change of shape. */
function scaleSubpath(sp: Subpath, k: number): Subpath {
  const s = (v: { x: number; y: number }) => ({ x: v.x * k, y: v.y * k });
  return {
    closed: sp.closed,
    nodes: sp.nodes.map((n) => ({
      p: s(n.p),
      in: n.in ? s(n.in) : null,
      out: n.out ? s(n.out) : null,
      type: n.type,
    })),
  };
}

const path = (id: string, subpaths: Subpath[], extra: Partial<PathShape> = {}): PathShape => ({
  kind: "path",
  id,
  transform: IDENT,
  style: DEFAULT_STYLE,
  subpaths,
  ...extra,
});

function docWith(shapes: PathShape[]): Doc {
  const base = createDoc(200, 200);
  return { ...base, layers: [{ ...base.layers[0], children: shapes }] };
}

describe("simplifyOf", () => {
  it("drops nodes from a noisy path", async () => {
    const out = await simplifyOf([noisy(40)], 0.8);
    expect(out[0].nodes.length).toBeLessThan(41);
    expect(out[0].nodes.length).toBeGreaterThan(2);
  });

  it("keeps every sampled point within the tolerance of the original", async () => {
    const before = noisy(40);
    // The same diagonal-relative bound `simplifyShapes` uses (spec M11 §6): the real per-point
    // bound is `diag * TOL_FRACTION`, and the value passed to paper is that bound *squared*, since
    // paper's own tolerance is a squared distance. Calling `simplifyOf` this way — the same way
    // `simplifyShapes` does — is what makes the assertion below a check of the real promise rather
    // than of an arbitrary number.
    const box = nodeBounds(path("t", [before]), IDENTITY)!;
    const bound = Math.hypot(box.w, box.h) * TOL_FRACTION;
    const [after] = await simplifyOf([before], bound ** 2);
    // `before`'s nodes are all plain corners with no handles, so flattening it costs nothing: the
    // polyline IS its own nodes. The fitted curve is sampled far more finely (scale 8) than the
    // default, so a bulge between its own nodes is not missed.
    const original = flattenSubpath(before);
    const fitted = flattenSubpath(after, 8);
    expect(maxDeviation(fitted, original)).toBeLessThanOrEqual(bound);
  });

  it("keeps a closed subpath closed", async () => {
    const closed = { ...noisy(20), closed: true };
    const [after] = await simplifyOf([closed], 0.8);
    expect(after.closed).toBe(true);
  });
});

/** Review 2026-11-14: Paper's fitter reads only anchor points, so a path's handles (and the straight
 *  edges between far-apart anchors) were invisible to it. Each case runs the real command and
 *  measures the result against the drawn outline, both ways round, at the command's own bound. */
describe("simplifyShapes keeps the drawn outline", () => {
  const node = (
    x: number,
    y: number,
    inH: Vec | null = null,
    outH: Vec | null = null,
  ): PathNode => ({
    p: { x, y },
    in: inH,
    out: outH,
    type: inH && outH ? "smooth" : "corner",
  });

  const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
  const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });

  async function check(sp: Subpath): Promise<{ before: Subpath; after: Subpath }> {
    const p = path("a", [sp]);
    const box = nodeBounds(p, IDENTITY)!;
    const bound = Math.hypot(box.w, box.h) * TOL_FRACTION;
    const out = await simplifyShapes(docWith([p]), ["a"]);
    const after = out.kind === "ok" ? (findNode(out.doc, "a")!.node as PathShape).subpaths[0] : sp;
    const a = flattenSubpath(sp, 8);
    const b = flattenSubpath(after, 8);
    expect(maxDeviation(b, a)).toBeLessThanOrEqual(bound);
    expect(maxDeviation(a, b)).toBeLessThanOrEqual(bound);
    return { before: sp, after };
  }

  it("a closed rectangle with one extra mid-edge node loses that node, not its corners", async () => {
    const rect: Subpath = {
      closed: true,
      nodes: [node(0, 0), node(100, 0), node(200, 0), node(200, 100), node(0, 100)],
    };
    const { after } = await check(rect);
    expect(after.closed).toBe(true);
    expect(after.nodes).toHaveLength(4);
  });

  it("an open wave of collinear anchors with bulging handles keeps its bulges", async () => {
    const nodes: PathNode[] = [];
    for (let i = 0; i <= 4; i++) {
      const x = i * 50;
      const s = i % 2 ? -1 : 1;
      nodes.push({
        p: { x, y: 0 },
        in: i > 0 ? { x: x - 20, y: -s * 30 } : null,
        out: i < 4 ? { x: x + 20, y: s * 30 } : null,
        type: i > 0 && i < 4 ? "smooth" : "corner",
      });
    }
    await check({ closed: false, nodes });
  });

  it("a smooth curve drawn with too many nodes still simplifies", async () => {
    // A quarter circle split into eight curved segments: the fit needs far fewer.
    const nodes: PathNode[] = [];
    const n = 8;
    const k = (4 / 3) * Math.tan(Math.PI / 2 / n / 4);
    for (let i = 0; i <= n; i++) {
      const a = ((Math.PI / 2) * i) / n;
      const p = { x: 100 * Math.cos(a), y: 100 * Math.sin(a) };
      const t = { x: -Math.sin(a) * 100 * k, y: Math.cos(a) * 100 * k };
      nodes.push({
        p,
        in: i > 0 ? { x: p.x - t.x, y: p.y - t.y } : null,
        out: i < n ? { x: p.x + t.x, y: p.y + t.y } : null,
        type: i > 0 && i < n ? "smooth" : "corner",
      });
    }
    const { after } = await check({ closed: false, nodes });
    expect(after.nodes.length).toBeLessThan(n + 1);
  });

  it("a closed curve with no corner, and one with a single corner, stay closed and in place", async () => {
    // A circle in twelve arcs, then the same with one node pulled out into a point.
    const n = 12;
    const k = (4 / 3) * Math.tan((2 * Math.PI) / n / 4);
    const nodes: PathNode[] = [];
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      const p = { x: 100 * Math.cos(a), y: 100 * Math.sin(a) };
      const t = { x: -Math.sin(a) * 100 * k, y: Math.cos(a) * 100 * k };
      nodes.push({ p, in: sub(p, t), out: add(p, t), type: "smooth" });
    }
    const round = await check({ closed: true, nodes });
    expect(round.after.closed).toBe(true);
    const drop = nodes.slice();
    drop[0] = { p: { x: 160, y: 0 }, in: null, out: null, type: "corner" };
    const tear = await check({ closed: true, nodes: drop });
    expect(tear.after.closed).toBe(true);
    expect(tear.after.nodes.some((m) => m.p.x === 160 && m.p.y === 0)).toBe(true);
  });
});

describe("simplifyShapes", () => {
  it("reports the node count before and after", async () => {
    const doc = docWith([path("a", [noisy(40)])]);
    const out = await simplifyShapes(doc, ["a"]);
    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    expect(out.before).toBe(41);
    expect(out.after).toBeLessThan(41);
  });

  it("drops a title's text, because the outlines stop matching the string", async () => {
    const doc = docWith([path("a", [noisy(40)], { text: { seed: 1 } as never })]);
    const out = await simplifyShapes(doc, ["a"]);
    if (out.kind !== "ok") throw new Error("expected ok");
    expect((findNode(out.doc, "a")!.node as PathShape).text).toBeUndefined();
  });

  it("refuses when no path is selected", async () => {
    const doc = docWith([]);
    const out = await simplifyShapes(doc, []);
    expect(out.kind).toBe("refused");
  });

  it("keeps the squared tolerance, so the fixture simplifies identically at ×1 and ×1000", async () => {
    // Spec (M11) §6, amended 2026-09-21: paper's own tolerance bounds a *squared* distance, so
    // passing `diag * TOL_FRACTION` directly (without squaring) makes deviation grow with `√diag`
    // instead of `diag` — not scale-invariant at all. This is the test that would have caught that:
    // it fails if the `** 2` in `simplifyShapes` is removed (measured — see the fix report).
    const shape = noisy(30);
    const natural = docWith([path("a", [shape])]);
    const huge = docWith([path("a", [scaleSubpath(shape, 1000)])]);
    const naturalOut = await simplifyShapes(natural, ["a"]);
    const hugeOut = await simplifyShapes(huge, ["a"]);
    if (naturalOut.kind !== "ok" || hugeOut.kind !== "ok") throw new Error("expected ok");
    expect(hugeOut.after).toBe(naturalOut.after);
  });

  it("measures its tolerance in the path's own space, not scaled by its transform", async () => {
    // The geometry handed to paper (`p.subpaths`) is always in the path's own, untransformed
    // space, so the tolerance must be measured there too. A path carrying a non-identity
    // transform (here scale ×10) must simplify identically to the same subpath with an identity
    // transform — this is the case `scaleSubpath` above cannot reach, since it bakes the scale
    // into the coordinates instead of leaving it in the transform.
    const shape = noisy(30);
    const identity = docWith([path("a", [shape])]);
    const scaledTransform = docWith([path("a", [shape], { transform: [10, 0, 0, 10, 0, 0] })]);
    const identityOut = await simplifyShapes(identity, ["a"]);
    const scaledOut = await simplifyShapes(scaledTransform, ["a"]);
    if (identityOut.kind !== "ok" || scaledOut.kind !== "ok") throw new Error("expected ok");
    expect(scaledOut.after).toBe(identityOut.after);
  });

  it("reports nothing to simplify for a two-node straight segment", async () => {
    // A two-node straight segment has nothing to remove.
    const flat: Subpath = {
      closed: false,
      nodes: [
        { p: { x: 0, y: 0 }, in: null, out: null, type: "corner" },
        { p: { x: 10, y: 0 }, in: null, out: null, type: "corner" },
      ],
    };
    const doc = docWith([path("a", [flat])]);
    const out = await simplifyShapes(doc, ["a"]);
    expect(out.kind).toBe("none");
  });
});
