import type { Subpath } from "../doc/document";
import type { Vec } from "../geom/vec";

/** Shared by the SVG readers and edits that must survive a save and reload. */
export const MAX_COORD = 1e9;

export function exceedsLimit(value: number): boolean {
  return !(Math.abs(value) <= MAX_COORD);
}

function outside(point: Vec | null): boolean {
  return point !== null && (exceedsLimit(point.x) || exceedsLimit(point.y));
}

/** Control points can extend far beyond the visible bounds of a Bézier curve. */
export function pathOutOfRange(paths: readonly Subpath[]): boolean {
  return paths.some((sp) => sp.nodes.some((n) => outside(n.p) || outside(n.in) || outside(n.out)));
}
