import { ancestorIds } from "../doc/tree";
import { isHidden, type Doc, type Node } from "../doc/document";
import { nodeBounds } from "./bounds";
import type { Box } from "./box";
import { applyMat, IDENTITY, multiply, type Mat } from "./mat";
import type { Vec } from "./vec";

/** Snap distance in screen pixels; callers divide by the zoom. */
export const SNAP_PX = 8;

export type SnapTargets = { xs: number[]; ys: number[] };
export type Guides = { xs: number[]; ys: number[] };
export type Axes = { x: boolean; y: boolean };

export const NO_GUIDES: Guides = { xs: [], ys: [] };
const BOTH: Axes = { x: true, y: true };

export function hasGuides(g: Guides): boolean {
  return g.xs.length > 0 || g.ys.length > 0;
}

// Unchanged top-level siblings keep their bounds across gestures and edits.
// A nested node's parent matrix can change independently of the node.
const boundsCache = new WeakMap<Node, Box | null>();
function bounds(node: Node, parent: Mat) {
  if (parent !== IDENTITY) return nodeBounds(node, parent);
  let b = boundsCache.get(node);
  if (b === undefined) {
    b = nodeBounds(node, parent);
    boundsCache.set(node, b);
  }
  return b;
}

/** Keep unrelated groups as single bounding boxes. Open the branches containing
 * moving nodes to expose sibling bounds, excluding the moving nodes themselves.
 * Node and pen tools can also snap to visible path anchors at any depth. */
export function collectTargets(
  doc: Doc,
  exclude: readonly string[],
  opts: { nodes?: boolean } = {},
): SnapTargets {
  const skip = new Set(exclude);
  const { w, h } = doc.artboard;
  const xs = [0, w / 2, w];
  const ys = [0, h / 2, h];
  const open = new Set(exclude.flatMap((id) => ancestorIds(doc, id)));
  function visit(n: Node, parent: Mat, offerBounds: boolean) {
    if (skip.has(n.id) || isHidden(n)) return;
    const expanded = open.has(n.id);
    if (offerBounds && !expanded) {
      const b = bounds(n, parent);
      if (b) {
        xs.push(b.x, b.x + b.w / 2, b.x + b.w);
        ys.push(b.y, b.y + b.h / 2, b.y + b.h);
      }
    }
    if (n.kind === "group" && (expanded || opts.nodes)) {
      const world = multiply(parent, n.transform);
      for (const child of n.children) visit(child, world, expanded);
    } else if (opts.nodes && n.kind === "path") {
      const world = multiply(parent, n.transform);
      for (const sp of n.subpaths)
        for (const node of sp.nodes) {
          const q = applyMat(world, node.p);
          xs.push(q.x);
          ys.push(q.y);
        }
    }
  }
  for (const layer of doc.layers) {
    if (layer.visible) for (const n of layer.children) visit(n, IDENTITY, true);
  }
  return { xs: xs.sort((a, b) => a - b), ys: ys.sort((a, b) => a - b) };
}

/** The closest (value, target) pair within `threshold`. Ties keep the earlier value, then the
 *  smaller target (targets are ascending). */
export function snapValue(
  values: readonly number[],
  targets: readonly number[],
  threshold: number,
): { delta: number; at: number } | null {
  let best: { delta: number; at: number } | null = null;
  for (const v of values) {
    // Only the neighbours of the insertion point can win. Check the
    // lower one first to preserve tie-breaking on equidistant guides.
    let lo = 0,
      hi = targets.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (targets[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    for (let i = Math.max(0, lo - 1); i <= lo && i < targets.length; i++) {
      const t = targets[i];
      const d = t - v;
      if (Math.abs(d) > threshold) continue;
      if (!best || Math.abs(d) < Math.abs(best.delta)) best = { delta: d, at: t };
    }
  }
  return best;
}

export function snapBox(
  box: Box,
  targets: SnapTargets,
  threshold: number,
  axes: Axes = BOTH,
): { dx: number; dy: number; guides: Guides } {
  const sx = axes.x
    ? snapValue([box.x, box.x + box.w / 2, box.x + box.w], targets.xs, threshold)
    : null;
  const sy = axes.y
    ? snapValue([box.y, box.y + box.h / 2, box.y + box.h], targets.ys, threshold)
    : null;
  return {
    dx: sx?.delta ?? 0,
    dy: sy?.delta ?? 0,
    guides: { xs: sx ? [sx.at] : [], ys: sy ? [sy.at] : [] },
  };
}

export function snapPoint(
  p: Vec,
  targets: SnapTargets,
  threshold: number,
  axes: Axes = BOTH,
): { p: Vec; guides: Guides } {
  const sx = axes.x ? snapValue([p.x], targets.xs, threshold) : null;
  const sy = axes.y ? snapValue([p.y], targets.ys, threshold) : null;
  return {
    p: { x: p.x + (sx?.delta ?? 0), y: p.y + (sy?.delta ?? 0) },
    guides: { xs: sx ? [sx.at] : [], ys: sy ? [sy.at] : [] },
  };
}
