import type { Doc } from "../doc/document";
import { duplicateNodes, rotateNodes, translateNodes } from "../doc/edits";
import { flipNodes, type FlipAxis } from "../doc/flip";
import { resizeNodes } from "../doc/resize";
import type { Box } from "../geom/box";
import { frameCenter, frameResizeMap, selectionFrame } from "./frame";

export type RepeatTransform =
  | { kind: "move"; dx: number; dy: number; copy?: boolean }
  | { kind: "rotate"; angle: number }
  | { kind: "flip"; axis: FlipAxis }
  | { kind: "resize"; sx: number; sy: number; left: number; top: number };

// Fractions of the original frame preserve the handle's anchor, even when
// the next selection has different dimensions or a different rotation.
export function resizeTransform(from: Box, to: Box): RepeatTransform {
  return {
    kind: "resize",
    sx: from.w ? to.w / from.w : 1,
    sy: from.h ? to.h / from.h : 1,
    left: from.w ? (to.x - from.x) / from.w : 0,
    top: from.h ? (to.y - from.y) / from.h : 0,
  };
}

export function repeatOn(
  doc: Doc,
  ids: readonly string[],
  op: RepeatTransform,
): { doc: Doc; ids: readonly string[] } {
  if (op.kind === "move") {
    if (op.copy) return duplicateNodes(doc, ids, op.dx, op.dy);
    return { doc: translateNodes(doc, ids, op.dx, op.dy), ids };
  }
  if (op.kind === "flip") return { doc: flipNodes(doc, ids, op.axis), ids };
  const f = selectionFrame(doc, ids);
  if (!f) return { doc, ids };
  if (op.kind === "rotate") return { doc: rotateNodes(doc, ids, op.angle, frameCenter(f)), ids };
  const b = f.box;
  const to = { x: b.x + op.left * b.w, y: b.y + op.top * b.h, w: b.w * op.sx, h: b.h * op.sy };
  return { doc: resizeNodes(doc, ids, frameResizeMap(f.angle, b, to)), ids };
}
