import C from "clipper-lib";
import { miterLimitOf, type Style, type Subpath } from "../doc/document";
import { exceedsLimit } from "../svg/limits";
import { segmentCubic, splitCubic, type Cubic } from "./bezier";
import { dist, type Vec } from "./vec";

// Clipper uses integer coordinates. The grid is finer than the curve tolerance.
const GRID = 100000;
const toInt = ({ x, y }: Vec): C.IntPoint => {
  if (exceedsLimit(x) || exceedsLimit(y))
    throw new RangeError("The outline would exceed the SVG coordinate limit.");
  return { X: Math.round(x * GRID), Y: Math.round(y * GRID) };
};

function flatten(sp: Subpath, tol: number): Vec[] {
  const points: Vec[] = [];
  const push = (p: Vec) => {
    if (points.length && dist(points[points.length - 1], p) < 1 / GRID) return;
    points.push(p);
  };
  function curve(c: Cubic, depth: number) {
    // Deviation of both controls from a straight cubic with the same endpoints.
    const [a, b, d, e] = c;
    if (
      depth === 12 ||
      (Math.hypot(3 * b.x - 2 * a.x - e.x, 3 * b.y - 2 * a.y - e.y) <= 3 * tol &&
        Math.hypot(3 * d.x - a.x - 2 * e.x, 3 * d.y - a.y - 2 * e.y) <= 3 * tol)
    ) {
      push(e);
      return;
    }
    const [l, r] = splitCubic(c, 0.5);
    curve(l, depth + 1);
    curve(r, depth + 1);
  }
  const n = sp.nodes;
  if (!n.length) return [];
  push(n[0].p);
  for (let i = 1; i < n.length + Number(sp.closed); i++) {
    const b = n[i % n.length];
    const c = segmentCubic(n[i - 1], b);
    if (c) curve(c, 0);
    else push(b.p);
  }
  if (sp.closed && points.length > 1 && dist(points[0], points[points.length - 1]) < 1 / GRID)
    points.pop();
  return points;
}

function result(paths: C.Paths): Subpath[] {
  return paths
    .filter((path) => path.length >= 3)
    .map((path) => ({
      closed: true,
      nodes: path.map(({ X, Y }) => ({
        p: { x: X / GRID, y: Y / GRID },
        in: null,
        out: null,
        type: "corner",
      })),
    }));
}

export type Corner = "round" | "miter" | "square";
export function offsetPaths(paths: Subpath[], distance: number, corner: Corner): Subpath[] {
  const tolerance = Math.min(0.08, Math.abs(distance) / 16);
  const polygons = paths.map((sp) => flatten(sp, tolerance).map(toInt));
  // Normalize winding before offsetting. SVG nonzero compound paths can have holes.
  const clean = C.Clipper.SimplifyPolygons(polygons, C.PolyFillType.pftNonZero);
  const offset = new C.ClipperOffset(4, tolerance * GRID);
  const join = {
    round: C.JoinType.jtRound,
    miter: C.JoinType.jtMiter,
    square: C.JoinType.jtSquare,
  };
  offset.AddPaths(clean, join[corner], C.EndType.etClosedPolygon);
  const out: C.Paths = [];
  offset.Execute(out, distance * GRID);
  return result(out);
}

// Sweep both sides in opposite directions, always keeping the ink on the
// left. At inside corners the walk folds back through the anchor. A positive
// winding union resolves those overlaps and self-intersections in one pass.
export function strokePaths(paths: Subpath[], style: Style): Subpath[] {
  const r = style.strokeWidth / 2;
  const tolerance = Math.min(0.06, r / 12);
  const pieces: C.Paths = [];
  const add = (p: Vec, v: Vec, k = 1) => ({ x: p.x + v.x * k, y: p.y + v.y * k });
  const normal = (a: Vec, b: Vec) => {
    const k = r / dist(a, b);
    return { x: (b.y - a.y) * k, y: (a.x - b.x) * k };
  };
  function arc(out: Vec[], p: Vec, n: Vec, angle: number) {
    const step = Math.max(Math.PI / 256, 2 * Math.acos(1 - tolerance / r));
    const count = 2 * Math.ceil(angle / (2 * step));
    const start = Math.atan2(n.y, n.x);
    for (let i = 1; i < count; i++) {
      const t = start + (angle * i) / count;
      out.push({ x: p.x + r * Math.cos(t), y: p.y + r * Math.sin(t) });
    }
  }
  function side(pts: Vec[], closed: boolean, out: Vec[]) {
    const count = pts.length;
    for (let i = 0; i < count; i++) {
      const p = pts[i],
        prev = pts[(i + count - 1) % count],
        next = pts[(i + 1) % count];
      if (!closed && (i === 0 || i === count - 1)) {
        const n = i === 0 ? normal(p, next) : normal(prev, p);
        const v = { x: -n.y, y: n.x };
        const end = style.cap === "square" ? add(p, v, i === 0 ? -1 : 1) : p;
        out.push(add(end, n));
        if (i > 0 && style.cap === "round") arc(out, p, n, Math.PI);
        continue;
      }
      const a = normal(prev, p),
        b = normal(p, next);
      const cross = a.x * b.y - a.y * b.x,
        dot = a.x * b.x + a.y * b.y;
      const denom = 1 + dot / (r * r);
      if (
        cross > 0 &&
        style.join === "miter" &&
        denom > 0 &&
        2 / denom <= miterLimitOf(style) ** 2
      ) {
        out.push(add(p, { x: a.x + b.x, y: a.y + b.y }, 1 / denom));
        continue;
      }
      out.push(add(p, a));
      if (cross < 0) out.push(p);
      else if (style.join === "round") arc(out, p, a, Math.atan2(Math.abs(cross), dot));
      out.push(add(p, b));
    }
  }
  for (const sp of paths) {
    const pts = flatten(sp, tolerance);
    if (pts.length < 2) {
      if (!pts.length || style.cap === "butt") continue;
      const p = pts[0];
      const out = [{ x: p.x + r, y: p.y }];
      if (style.cap === "round") arc(out, p, { x: r, y: 0 }, 2 * Math.PI);
      else
        out.splice(
          0,
          1,
          { x: p.x - r, y: p.y - r },
          { x: p.x + r, y: p.y - r },
          { x: p.x + r, y: p.y + r },
          { x: p.x - r, y: p.y + r },
        );
      pieces.push(out.map(toInt));
      continue;
    }
    const out: Vec[] = [];
    side(pts, sp.closed, out);
    if (sp.closed) {
      pieces.push(out.map(toInt));
      out.length = 0;
    }
    side(pts.reverse(), sp.closed, out);
    pieces.push(out.map(toInt));
  }
  const union = new C.Clipper();
  union.AddPaths(pieces, C.PolyType.ptSubject, true);
  const solution: C.Paths = [];
  union.Execute(
    C.ClipType.ctUnion,
    solution,
    C.PolyFillType.pftPositive,
    C.PolyFillType.pftPositive,
  );
  return result(solution);
}
