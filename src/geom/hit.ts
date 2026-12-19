import {
  isHidden,
  type Doc,
  type EllipseShape,
  type Node,
  type PathShape,
  type PolygonShape,
  type Shape,
  type Subpath,
} from "../doc/document";
import { enteredReach, reachableNodes, topLevelReach, type Reachable } from "../doc/tree";
import { flattenSubpath } from "./bezier";
import { nodeBounds } from "./bounds";
import { boxContains, type Box } from "./box";
import { applyMat, IDENTITY, invert, multiply, type Mat } from "./mat";
import { polygonSubpath } from "./shapes";
import type { Vec } from "./vec";

export type Hit = { layerId: string; nodeId: string };

// A cubic stays within its control points' box. Reject distant probes before
// flattening complex paths, and keep only the latest scale per immutable geometry.
type PathProbe = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  bucket: number;
  polys: Vec[][];
};
const probes = new WeakMap<readonly Subpath[], PathProbe>();

function pathPolylines(s: PathShape, p: Vec, reach: number, scale: number): Vec[][] | null {
  let probe = probes.get(s.subpaths);
  if (!probe) {
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    const include = (point: Vec) => {
      left = Math.min(left, point.x);
      top = Math.min(top, point.y);
      right = Math.max(right, point.x);
      bottom = Math.max(bottom, point.y);
    };
    for (const sp of s.subpaths)
      for (const node of sp.nodes) {
        include(node.p);
        if (node.in) include(node.in);
        if (node.out) include(node.out);
      }
    probe = { left, top, right, bottom, bucket: 0, polys: [] };
    probes.set(s.subpaths, probe);
  }
  if (
    p.x < probe.left - reach ||
    p.x > probe.right + reach ||
    p.y < probe.top - reach ||
    p.y > probe.bottom + reach
  )
    return null;
  const bucket = scale > 0 && Number.isFinite(scale) ? 2 ** Math.round(Math.log2(scale)) : 1;
  if (probe.bucket !== bucket) {
    probe.polys = s.subpaths.map((sp) => flattenSubpath(sp, bucket));
    probe.bucket = bucket;
  }
  return probe.polys;
}

/** Reflect into the first quadrant with the major axis horizontal. The normalized
 * radius gives cheap lower and upper distance bounds. Only ambiguous probes
 * need the nearest point, found by bisecting the derivative of squared distance. */
function ellipseHit(s: EllipseShape, p: Vec, reach: number): boolean {
  const horizontal = s.rx >= s.ry;
  const a = Math.max(s.rx, s.ry);
  const b = Math.min(s.rx, s.ry);
  const dx = Math.abs(p.x - s.cx);
  const dy = Math.abs(p.y - s.cy);
  const x = horizontal ? dx : dy;
  const y = horizontal ? dy : dx;
  if (b <= 0) return Math.hypot(Math.max(0, x - a), y) <= reach;
  if (x > a + reach || y > b + reach) return false;
  const radius = Math.hypot(x / a, y / b);
  if (s.style.fill && radius <= 1) return true;
  const delta = Math.abs(radius - 1);
  if (delta * a <= reach) return true;
  if (delta * b > reach) return false;

  // With u = tan(angle/2), sin = 2u/(1+u²), cos = (1-u²)/(1+u²).
  // The derivative divided by sin is monotone on this quadrant.
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 48; i++) {
    const u = (lo + hi) / 2;
    const cos = (1 - u * u) / (1 + u * u);
    const sin = (2 * u) / (1 + u * u);
    if ((a * a - b * b) * cos * sin + b * y * cos > a * x * sin) lo = u;
    else hi = u;
  }
  const u = (lo + hi) / 2;
  return Math.hypot((a * (1 - u * u)) / (1 + u * u) - x, (b * 2 * u) / (1 + u * u) - y) <= reach;
}

/** Polygon outline, cached per (immutable) polygon object. */
const polygonCache = new WeakMap<PolygonShape, Vec[][]>();

function polygonPolylines(s: PolygonShape): Vec[][] {
  let polys = polygonCache.get(s);
  if (!polys) {
    polys = [flattenSubpath(polygonSubpath(s))];
    polygonCache.set(s, polys);
  }
  return polys;
}

function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distToPolylines(p: Vec, polys: Vec[][]): number {
  let best = Infinity;
  for (const poly of polys) {
    if (poly.length === 1) best = Math.min(best, Math.hypot(p.x - poly[0].x, p.y - poly[0].y));
    for (let i = 1; i < poly.length; i++)
      best = Math.min(best, distToSegment(p, poly[i - 1], poly[i]));
  }
  return best;
}

/** Nonzero winding over all polylines, each implicitly closed. */
function insideNonzero(p: Vec, polys: Vec[][]): boolean {
  let winding = 0;
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const cross = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
      if (a.y <= p.y) {
        if (b.y > p.y && cross > 0) winding++;
      } else if (b.y <= p.y && cross < 0) {
        winding--;
      }
    }
  }
  return winding !== 0;
}

export function shapeHit(s: Shape, p: Vec, tol: number, scale = 1): boolean {
  const reach = tol + (s.style.stroke ? s.style.strokeWidth / 2 : 0);
  switch (s.kind) {
    case "rect": {
      // Signed distance to the inset box, offset by the corner radius.
      const r = Math.min(Math.max(s.rx, 0), s.w / 2, s.h / 2);
      const x = Math.abs(p.x - s.x - s.w / 2) - s.w / 2 + r;
      const y = Math.abs(p.y - s.y - s.h / 2) - s.h / 2 + r;
      const d = Math.hypot(Math.max(x, 0), Math.max(y, 0)) + Math.min(Math.max(x, y), 0) - r;
      return (s.style.fill !== null && d <= 0) || Math.abs(d) <= reach;
    }
    case "ellipse":
      return ellipseHit(s, p, reach);
    case "polygon": {
      const polys = polygonPolylines(s);
      if (s.style.fill && insideNonzero(p, polys)) return true;
      return distToPolylines(p, polys) <= reach;
    }
    case "path": {
      const polys = pathPolylines(s, p, reach, scale);
      if (!polys) return false;
      if (s.style.fill && insideNonzero(p, polys)) return true;
      return distToPolylines(p, polys) <= reach;
    }
  }
}

function nodeHit(n: Node, p: Vec, tol: number, scale = 1): boolean {
  // A hidden descendant of a group is not offered to hitTest on its own — the group is — so the
  // check has to happen here, before the walk. A locked child stays hittable: it is visible, and
  // the click selects the group.
  if (isHidden(n)) return false;
  const inv = invert(n.transform);
  if (!inv) return false;
  const m = n.transform;
  const s = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  const lp = applyMat(inv, p);
  const lt = tol / s;
  if (n.kind === "group") return n.children.some((c) => nodeHit(c, lp, lt, scale * s));
  return shapeHit(n, lp, lt, scale * s);
}

function hitIn(reach: readonly Reachable[], p: Vec, tol: number): Hit | null {
  for (let i = reach.length - 1; i >= 0; i--) {
    const { node, layer, parent } = reach[i];
    if (parent === IDENTITY) {
      if (nodeHit(node, p, tol)) return { layerId: layer.id, nodeId: node.id };
      continue;
    }
    const inv = invert(parent);
    if (!inv) continue;
    const scale = Math.sqrt(Math.abs(parent[0] * parent[3] - parent[1] * parent[2]));
    if (nodeHit(node, applyMat(inv, p), tol / scale, scale)) {
      return { layerId: layer.id, nodeId: node.id };
    }
  }
  return null;
}

/** Hit-testing searches in **two tiers** when the user is inside a group: the group's children
 *  first, then the top level. That second tier is not an oversight — it is what lets a click on a
 *  sibling outside the group select it, and a click on empty canvas leave the group (invariant 28).
 *  `selectableIds` and `marqueeSelect` stop at the first tier, which is why all three share
 *  `enteredReach`/`topLevelReach` rather than a single verdict. */
export function hitTest(
  doc: Doc,
  p: Vec,
  tol: number,
  enteredGroupId: string | null = null,
): Hit | null {
  const inner = enteredReach(doc, enteredGroupId);
  return (inner && hitIn(inner, p, tol)) ?? hitIn(topLevelReach(doc), p, tol);
}

/** `box` lives in the space `toBox` maps the document into (identity: the document itself). The
 *  select tool passes the screen rectangle and the view matrix, so on a turned view the marquee
 *  stays the rectangle the user sees (spec M24 §6.5). */
export function marqueeSelect(
  doc: Doc,
  box: Box,
  enteredGroupId: string | null = null,
  toBox: Mat = IDENTITY,
): string[] {
  const out: string[] = [];
  for (const { node, parent } of reachableNodes(doc, enteredGroupId)) {
    const b = nodeBounds(node, multiply(toBox, parent));
    if (b && boxContains(box, b)) out.push(node.id);
  }
  return out;
}
