import {
  isGradient,
  isHidden,
  midOf,
  midPaintOf,
  radialMatrix,
  type Doc,
  type Fill,
  type Node,
  type Paint,
} from "../doc/document";
import { shapeHit } from "../geom/hit";
import { applyMat, invert } from "../geom/mat";
import type { Vec } from "../geom/vec";
import type { Tool, ToolContext, ToolEvent } from "./tool";

function mix(a: Paint, b: Paint, t: number): Paint {
  const color = [1, 3, 5]
    .map((i) => {
      const x = parseInt(a.color.slice(i, i + 2), 16),
        y = parseInt(b.color.slice(i, i + 2), 16);
      return Math.round(x + (y - x) * t)
        .toString(16)
        .padStart(2, "0");
    })
    .join("");
  return { color: "#" + color, opacity: a.opacity + (b.opacity - a.opacity) * t };
}

export function paintAt(fill: Fill, p: Vec): Paint {
  if (!isGradient(fill)) return fill;
  let t: number;
  if (fill.kind === "linear") {
    const dx = fill.to.x - fill.from.x,
      dy = fill.to.y - fill.from.y;
    t = ((p.x - fill.from.x) * dx + (p.y - fill.from.y) * dy) / (dx * dx + dy * dy);
  } else {
    const inv = invert(radialMatrix(fill));
    if (!inv) return fill.end;
    const local = applyMat(inv, p);
    t = Math.hypot(local.x, local.y);
  }
  if (t <= 0) return fill.start;
  if (!(t < 1)) return fill.end;
  if (fill.mid === undefined && fill.midPaint === undefined) return mix(fill.start, fill.end, t);
  const mid = midOf(fill),
    color = midPaintOf(fill);
  return t <= mid ? mix(fill.start, color, t / mid) : mix(color, fill.end, (t - mid) / (1 - mid));
}

// Sample the top visible paint, including locked objects. Opacity on a layer
// of artwork is separate from the paint itself and stays on the source.
function sample(nodes: readonly Node[], at: Vec): Paint | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (isHidden(n)) continue;
    const inv = invert(n.transform);
    if (!inv) continue;
    const p = applyMat(inv, at);
    if (n.kind === "group") {
      const hit = n.opacity > 0 && sample(n.children, p);
      if (hit) return hit;
      continue;
    }
    if (n.style.opacity === 0) continue;
    const { stroke, fill, strokeWidth } = n.style;
    if (stroke && strokeWidth > 0 && shapeHit({ ...n, style: { ...n.style, fill: null } }, p, 0)) {
      const paint = paintAt(stroke, p);
      if (paint.opacity > 0) return paint;
    }
    if (fill && shapeHit({ ...n, style: { ...n.style, stroke: null } }, p, 0)) {
      const paint = paintAt(fill, p);
      if (paint.opacity > 0) return paint;
    }
  }
  return null;
}

export function sampleDocument(doc: Doc, at: Vec): Paint | null {
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const l = doc.layers[i];
    if (!l.visible) continue;
    const hit = sample(l.children, at);
    if (hit) return hit;
  }
  const { w, h, background } = doc.artboard;
  return at.x >= 0 && at.y >= 0 && at.x <= w && at.y <= h ? background : null;
}

function preview(ctx: ToolContext, e: ToolEvent) {
  const paint = sampleDocument(ctx.doc(), e.doc);
  ctx.setOverlay(
    paint ? { kind: "sample", at: e.screen, paint, slot: e.mods.shift ? "stroke" : "fill" } : null,
  );
}

export const eyedropper: Tool = {
  id: "eyedropper",
  cursor: "crosshair",
  hint: "Sample a colour for the fill · Shift for stroke · With nothing selected, set the drawing default",
  down: preview,
  move: preview,
  cancel(ctx) {
    ctx.setOverlay(null);
  },
  up(ctx, e) {
    ctx.setOverlay(null);
    const paint = sampleDocument(ctx.doc(), e.doc);
    if (!paint) return ctx.notify("info", "No paint here. Tap a fill or stroke.");
    const slot = e.mods.shift ? "stroke" : "fill";
    ctx.samplePaint(paint, slot);
    ctx.notify(
      "info",
      `${ctx.selection().length ? "" : "Default "}${slot} · ${paint.color.toUpperCase()}`,
    );
  },
};
