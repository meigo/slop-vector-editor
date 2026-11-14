import type { PathNode, Subpath } from "../doc/document";
import { cubicPoint, segmentCubic } from "./bezier";
import { fromPaperItem, loadPaper, paperPaths, toPaperItem, type Paper } from "./paper";
import type { Vec } from "./vec";

/** Spec (M11) §6. Paper's own `simplify` is Schneider's curve fitter, so there is no fitting code
 *  of ours here — only what it is fed, and the conversion, which `geom/paper.ts` already owns.
 *
 *  **The fitter reads anchor points only** — it never looks at a segment's handles, and it measures
 *  its error only at the points it is given. Fed a path's own nodes, a curved path came back
 *  reshaped (a wave of collinear anchors with bulging handles fitted to a flat line) and a long
 *  straight edge was free to bow between its two ends (review, 2026-11-14). So each subpath is fed
 *  as the outline it draws: a polyline sampled at most `√tolerance` apart — the distance the result
 *  may drift — along every segment, straight or curved.
 *
 *  **Sharp corners are kept as nodes** (`CORNER_TURN`): the fitter makes every join smooth, so a
 *  corner fitted through would come back rounded or, within the tolerance, as a cluster of short
 *  segments. The outline between two corners is fitted on its own, open, and the corners keep
 *  their exact positions.
 *
 *  `tolerance` is paper's own, a squared distance (see `TOL_FRACTION` in `doc/simplify-edit.ts`). */
export async function simplifyOf(
  subpaths: readonly Subpath[],
  tolerance: number,
): Promise<Subpath[]> {
  const P = await loadPaper();
  const step = Math.sqrt(tolerance);
  return subpaths.flatMap((sp) => {
    const out = simplifySubpath(P, sp, step);
    return out.nodes.length >= 2 ? [out] : [];
  });
}

/** A node whose outline turns by more than this is a corner the fit keeps (radians). A noisy trace
 *  zigzags by up to ~60° node to node and is what Simplify is for, so the bar sits above that; a
 *  rectangle's 90° is well over it. */
const CORNER_TURN = (75 * Math.PI) / 180;

/** The sample spacing the fit runs at, whatever the drawing's size (see `fitPolyline`). */
const FIT_STEP = 10; // measured: noisy(80) 81 → 22 nodes at 10, → 35 at 1

/** Most points one segment is sampled into — the bound `flattenCubic` uses too. */
const MAX_SAMPLES = 256;

const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
const len = (v: Vec): number => Math.hypot(v.x, v.y);

/** The angle between the outline's direction arriving at `n` and leaving it. Zero-length
 *  directions (a handle on its anchor, a repeated point) don't count as a turn. */
function turnAt(prev: PathNode, n: PathNode, next: PathNode): number {
  const pick = (cands: (Vec | null)[], from: Vec, sign: 1 | -1): Vec | null => {
    for (const c of cands) {
      if (!c) continue;
      const d = sign === 1 ? sub(n.p, c) : sub(c, from);
      if (len(d) > 1e-12) return d;
    }
    return null;
  };
  const a = pick([n.in, prev.out, prev.p], n.p, 1);
  const b = pick([n.out, next.in, next.p], n.p, -1);
  if (!a || !b) return 0;
  const cos = (a.x * b.x + a.y * b.y) / (len(a) * len(b));
  return Math.acos(Math.max(-1, Math.min(1, cos)));
}

/** The points along the segment `a`→`b`, `b` included and `a` not, at most `step` apart. */
function sampleSegment(a: PathNode, b: PathNode, step: number, out: Vec[]): void {
  const c = segmentCubic(a, b);
  const reach = c
    ? len(sub(c[1], c[0])) + len(sub(c[2], c[1])) + len(sub(c[3], c[2]))
    : len(sub(b.p, a.p));
  const n = Math.min(MAX_SAMPLES, Math.max(1, Math.ceil(reach / step)));
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    out.push(
      c ? cubicPoint(c, t) : { x: a.p.x + (b.p.x - a.p.x) * t, y: a.p.y + (b.p.y - a.p.y) * t },
    );
  }
}

/** Paper's fit of a polyline, run where samples are `FIT_STEP` apart.
 *
 *  **Paper's fitter is not scale-invariant**: it tries reparameterising a fit only while the error
 *  is under `max(tolerance, tolerance²)`, which switches rule as the squared tolerance passes 1 — a
 *  drawing a tenth the size simplified to different nodes (noisy(80): 35 nodes at ×1, 22 at ×10 and
 *  ×1000). So the points are moved to their first one and scaled so the step is `FIT_STEP`, fitted
 *  there with the tolerance that step stands for, and mapped back. `closed` lets paper fit the
 *  wrap smoothly too. */
function fitPolyline(P: Paper, pts: Vec[], closed: boolean, step: number): PathNode[] {
  const o = pts[0];
  const f = FIT_STEP / step;
  const there = (v: Vec): Vec => ({ x: (v.x - o.x) * f, y: (v.y - o.y) * f });
  const back = (v: Vec): Vec => ({ x: v.x / f + o.x, y: v.y / f + o.y });
  const item = toPaperItem(P, [
    {
      closed,
      nodes: pts.map((p) => ({ p: there(p), in: null, out: null, type: "corner" as const })),
    },
  ]);
  for (const p of paperPaths(item)) p.simplify(FIT_STEP ** 2);
  return (fromPaperItem(item)[0]?.nodes ?? []).map((n) => ({
    p: back(n.p),
    in: n.in && back(n.in),
    out: n.out && back(n.out),
    type: n.type,
  }));
}

/** The subpath refitted, or `sp` itself when the fit cannot stand for it (fewer than two nodes) —
 *  Simplify must never delete a subpath. */
function simplifySubpath(P: Paper, sp: Subpath, step: number): Subpath {
  const nodes = sp.nodes;
  const count = nodes.length;
  if (count < 2) return sp;
  const segments = sp.closed ? count : count - 1;
  const at = (i: number) => nodes[((i % count) + count) % count];

  // Where the outline is split: an open subpath's two ends, and every sharp corner.
  const breaks: number[] = [];
  for (let i = 0; i < count; i++) {
    const end = !sp.closed && (i === 0 || i === count - 1);
    if (end || turnAt(at(i - 1), at(i), at(i + 1)) > CORNER_TURN) breaks.push(i);
  }

  if (breaks.length === 0) {
    // A closed subpath with no corner: one closed fit, the wrap included.
    const pts: Vec[] = [nodes[0].p];
    for (let s = 0; s < segments; s++) sampleSegment(at(s), at(s + 1), step, pts);
    pts.pop(); // the wrap's last sample is node 0 again; a closed path names it once
    const fitted = fitPolyline(P, pts, true, step);
    return fitted.length >= 2 ? { closed: true, nodes: fitted } : sp;
  }

  // Each run from one break to the next is fitted open; its ends are the breaks themselves.
  const out: PathNode[] = [];
  const runs = sp.closed ? breaks.length : breaks.length - 1;
  for (let r = 0; r < runs; r++) {
    const from = breaks[r];
    const to = r + 1 < breaks.length ? breaks[r + 1] : breaks[0] + count;
    const pts: Vec[] = [at(from).p];
    for (let s = from; s < to; s++) sampleSegment(at(s), at(s + 1), step, pts);
    let fitted = fitPolyline(P, pts, false, step);
    if (fitted.length < 2) {
      // A run of zero length: keep its two ends as they are.
      fitted = [
        { ...at(from), in: null, out: null },
        { ...at(to), in: null, out: null },
      ];
    }
    // Pin the run's ends to the corners exactly (the fitter keeps them, up to float noise).
    fitted[0] = { ...fitted[0], p: at(from).p };
    fitted[fitted.length - 1] = { ...fitted[fitted.length - 1], p: at(to).p };
    if (out.length === 0) out.push(...fitted);
    else {
      // The corner ends one run and starts the next: one node with each run's handle.
      const last = out[out.length - 1];
      out[out.length - 1] = { p: last.p, in: last.in, out: fitted[0].out, type: "corner" };
      out.push(...fitted.slice(1));
    }
  }
  if (sp.closed) {
    // The last run ended back at the first corner.
    const last = out.pop()!;
    out[0] = { p: out[0].p, in: last.in, out: out[0].out, type: "corner" };
  }
  return out.length >= 2 ? { closed: sp.closed, nodes: out } : sp;
}
