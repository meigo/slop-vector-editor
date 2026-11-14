import type { Doc, PathShape } from "../doc/document";
import { rowLabel } from "../doc/layers";
import { insertNode, moveHandle, movePathNodes, setNodeType, type NodeRef } from "../doc/path-edit";
import { findNode, mapNodes } from "../doc/tree";
import { nearestOnSubpath } from "../geom/bezier";
import { boxFromPoints, type Box } from "../geom/box";
import { hitTest } from "../geom/hit";
import { applyMat, invert, multiply, type Mat } from "../geom/mat";
import {
  collectTargets,
  hasGuides,
  SNAP_PX,
  snapPoint,
  type Axes,
  type SnapTargets,
} from "../geom/snap";
import type { Vec } from "../geom/vec";
import { isDoubleTap, type Tap } from "../input/double-tap";
import { docToScreen, screenToDoc, type View } from "../state/viewport";
import { SNAP_45 } from "./shape-tools";
import { movedEnough, pointerTolerance, type Tool, type ToolContext, type ToolEvent } from "./tool";

/** Spec (M4a) §6. Editing one path's nodes; everything happens in that path's own space. */

type Target = { path: PathShape; world: Mat; inv: Mat; scale: number };

type Pick =
  | { kind: "handle"; ref: NodeRef; which: "in" | "out" }
  | { kind: "node"; ref: NodeRef }
  | { kind: "segment"; ref: NodeRef; seg: number; t: number }
  | null;

type Mode =
  | { kind: "pending"; start: ToolEvent; pick: Pick; collapseOnUp: boolean; toggleOnUp: boolean }
  | {
      kind: "nodes";
      base: Doc;
      start: Vec;
      /** The press point in document space, so Shift can constrain to 45° the way the user sees
       *  it, regardless of the path's own rotation (spec M4a §7). */
      startDoc: Vec;
      refs: readonly NodeRef[];
      targets: SnapTargets | null;
      /** The grabbed node minus the press point, in the path's space: what snaps is where the
       *  node lands, not the pointer (review M15). */
      grab: Vec;
    }
  | { kind: "handle"; base: Doc; ref: NodeRef; which: "in" | "out" }
  /** The marquee is a screen rectangle, like the select tool's own (spec M24 §6.5); `start` is
   *  the press in screen px. Nodes are tested by their world position, not the path's own space. */
  | { kind: "marquee"; start: Vec; base: readonly NodeRef[] };

const sameRef = (a: NodeRef, b: NodeRef) => a.sub === b.sub && a.i === b.i;
const refKey = (r: NodeRef) => `${r.sub}:${r.i}`;
const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);

/** Shift constrains a node drag to the nearest 45°, mirroring the select tool's own drag
 *  constraint (spec M4a §7). The `axes` it implies are passed on to `snapPoint`, so snapping to
 *  a target near the locked-out axis can't pull the drag off the exact 45°. */
function constrain45(dx: number, dy: number): { d: Vec; axes: Axes } {
  const angle = Math.round(Math.atan2(dy, dx) / SNAP_45) * SNAP_45;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const along = dx * c + dy * s;
  const horizontal = Math.abs(s) < 1e-9;
  const vertical = Math.abs(c) < 1e-9;
  const axes: Axes = horizontal
    ? { x: true, y: false }
    : vertical
      ? { x: false, y: true }
      : { x: false, y: false };
  return { d: { x: vertical ? 0 : along * c, y: horizontal ? 0 : along * s }, axes };
}

function targetOf(ctx: ToolContext): Target | null {
  const id = ctx.nodeTarget();
  if (id === null) return null;
  const found = findNode(ctx.doc(), id);
  if (!found || found.node.kind !== "path") return null;
  const world = multiply(found.parent, found.node.transform);
  const inv = invert(world);
  if (!inv) return null;
  const scale = Math.sqrt(Math.abs(world[0] * world[3] - world[1] * world[2])) || 1;
  return { path: found.node, world, inv, scale };
}

/** What the pointer is over, in the path's own space. Handles of selected nodes win, then nodes,
 *  then segments. */
function pickAt(t: Target, sel: readonly NodeRef[], p: Vec, tol: number): Pick {
  const selected = new Set(sel.map(refKey));
  for (let sub = 0; sub < t.path.subpaths.length; sub++) {
    const nodes = t.path.subpaths[sub].nodes;
    for (let i = 0; i < nodes.length; i++) {
      const ref = { sub, i };
      if (!selected.has(refKey(ref))) continue;
      const n = nodes[i];
      if (n.in && dist(n.in, p) <= tol) return { kind: "handle", ref, which: "in" };
      if (n.out && dist(n.out, p) <= tol) return { kind: "handle", ref, which: "out" };
    }
  }
  for (let sub = 0; sub < t.path.subpaths.length; sub++) {
    const nodes = t.path.subpaths[sub].nodes;
    for (let i = 0; i < nodes.length; i++) {
      if (dist(nodes[i].p, p) <= tol) return { kind: "node", ref: { sub, i } };
    }
  }
  for (let sub = 0; sub < t.path.subpaths.length; sub++) {
    const near = nearestOnSubpath(t.path.subpaths[sub], p);
    if (near && near.dist <= tol) {
      return { kind: "segment", ref: { sub, i: near.seg }, seg: near.seg, t: near.t };
    }
  }
  return null;
}

function replacePath(ctx: ToolContext, base: Doc, path: PathShape, next: PathShape): void {
  // A drag commits every move from the gesture base. Returning here when the node is back where
  // it started leaves the previous commit on screen. Committing the base restores it; committing
  // the current document onto itself is a no-op.
  if (next === path) {
    ctx.commit(base);
    return;
  }
  ctx.commit(mapNodes(base, [path.id], () => next));
}

/** Applies a drag/marquee mode at event `e`, taking the mode explicitly rather than reading a
 *  closure variable — `up` calls this with its own captured mode after clearing that variable,
 *  so the release position and modifiers are never dropped (mirrors `select.ts`'s `drag`). */
function applyMove(
  ctx: ToolContext,
  e: ToolEvent,
  t: Target,
  m: Exclude<Mode, { kind: "pending" }>,
): void {
  const p = applyMat(t.inv, e.doc);

  if (m.kind === "handle") {
    const path = pathOf(m.base, t.path.id);
    if (path) replacePath(ctx, m.base, path, moveHandle(path, m.ref, m.which, p, e.mods.alt));
    return;
  }
  if (m.kind === "nodes") {
    const path = pathOf(m.base, t.path.id);
    if (!path) return;
    let to = p;
    // Shift constrains to the nearest 45° in document space, matching what the user sees,
    // regardless of the path's own rotation (spec M4a §7). The implied axes are carried into
    // snapping below, so a target near the locked-out axis can't pull the drag off it.
    let axes: Axes | undefined;
    if (e.mods.shift) {
      const constrained = constrain45(e.doc.x - m.startDoc.x, e.doc.y - m.startDoc.y);
      to = applyMat(t.inv, {
        x: m.startDoc.x + constrained.d.x,
        y: m.startDoc.y + constrained.d.y,
      });
      axes = constrained.axes;
    }
    if (m.targets) {
      const node = { x: to.x + m.grab.x, y: to.y + m.grab.y };
      const snapped = snapPoint(
        applyMat(t.world, node),
        m.targets,
        SNAP_PX / ctx.view().zoom,
        axes,
      );
      ctx.setOverlay(hasGuides(snapped.guides) ? { kind: "guides", ...snapped.guides } : null);
      const landed = applyMat(t.inv, snapped.p);
      to = { x: landed.x - m.grab.x, y: landed.y - m.grab.y };
    }
    replacePath(ctx, m.base, path, movePathNodes(path, m.refs, to.x - m.start.x, to.y - m.start.y));
    return;
  }
  if (m.kind === "marquee") {
    const view = ctx.view();
    const box = boxFromPoints([m.start, e.screen]);
    if (!box) return;
    const quad = [
      m.start,
      { x: e.screen.x, y: m.start.y },
      e.screen,
      { x: m.start.x, y: e.screen.y },
    ].map((p) => screenToDoc(view, p));
    ctx.setOverlay({ kind: "marquee", quad });
    ctx.setNodeSel(mergeRefs(m.base, nodesIn(t, box, view)));
  }
}

/** What a press may change before it knows whether it is a click: restored when the press is
 *  cancelled (a pinch's first finger), as the select tool restores its own (review M3). */
type Snapshot = {
  selection: readonly string[];
  nodeTarget: string | null;
  nodeSel: readonly NodeRef[];
};

function snapshot(ctx: ToolContext): Snapshot {
  return { selection: ctx.selection(), nodeTarget: ctx.nodeTarget(), nodeSel: ctx.nodeSel() };
}

function restore(ctx: ToolContext, s: Snapshot): void {
  if (ctx.selection() !== s.selection) ctx.setSelection(s.selection);
  // Setting the target clears the node selection, so the node selection goes back after it.
  if (ctx.nodeTarget() !== s.nodeTarget) ctx.setNodeTarget(s.nodeTarget);
  if (ctx.nodeSel() !== s.nodeSel) ctx.setNodeSel(s.nodeSel);
}

export function createNodeTool(): Tool {
  let mode: Mode | null = null;
  let lastTap: Tap | null = null;
  /** The state before the current press, until its pointer-up. */
  let pressStart: Snapshot | null = null;

  function cancelMode(ctx: ToolContext): void {
    const m = mode;
    const s = pressStart;
    mode = null;
    pressStart = null;
    if (m) cancelGesture(ctx, m);
    if (s) restore(ctx, s);
  }

  function cancelGesture(ctx: ToolContext, m: Mode): void {
    ctx.setOverlay(null);
    if (m.kind === "nodes" || m.kind === "handle") {
      ctx.commit(m.base);
      ctx.endGesture();
    }
  }

  const cycle = (ctx: ToolContext, t: Target, ref: NodeRef) => {
    const node = t.path.subpaths[ref.sub]?.nodes[ref.i];
    if (!node) return;
    const next =
      node.type === "corner" ? "smooth" : node.type === "smooth" ? "symmetric" : "corner";
    replacePath(ctx, ctx.doc(), t.path, setNodeType(t.path, [ref], next));
  };

  return {
    id: "node",
    hint: "Click a node · drag to move · double-click a segment to add · Shift: add",
    cursor: "default",

    down(ctx, e) {
      cancelMode(ctx);
      pressStart = snapshot(ctx);
      const t = targetOf(ctx);
      if (!t) {
        pickTarget(ctx, e);
        return;
      }
      const p = applyMat(t.inv, e.doc);
      const tol = pointerTolerance(e.pointerType) / (ctx.view().zoom * t.scale);
      const pick = pickAt(t, ctx.nodeSel(), p, tol);

      // A second tap on the same thing adds a node or cycles a type (spec M4a §6). A handle's
      // key includes which one, so an `in` tap followed by an `out` tap is never a double tap.
      const tap =
        pick === null
          ? null
          : {
              id:
                pick.kind === "handle"
                  ? `handle:${refKey(pick.ref)}:${pick.which}`
                  : `${pick.kind}:${refKey(pick.ref)}`,
              time: e.time,
            };
      const second = tap !== null && isDoubleTap(lastTap, tap);
      lastTap = second ? null : tap;
      if (second && pick) {
        // A double tap's edit is committed on the press (invariant 32), so it is not undone on a
        // cancel either; restoring the node selection over an inserted node would shift it.
        pressStart = null;
        if (pick.kind === "segment") {
          const r = insertNode(t.path, pick.ref.sub, pick.seg, pick.t);
          if (r.path !== t.path) {
            replacePath(ctx, ctx.doc(), t.path, r.path);
            ctx.setNodeSel([r.ref]);
          }
          return;
        }
        if (pick.kind === "node") {
          cycle(ctx, t, pick.ref);
          return;
        }
      }

      if (pick === null) {
        // Empty space: either retarget to whatever is under the pointer, or start a marquee.
        const hit = hitTest(
          ctx.doc(),
          e.doc,
          pointerTolerance(e.pointerType) / ctx.view().zoom,
          ctx.enteredGroupId(),
        );
        if (hit && hit.nodeId !== t.path.id) {
          pickTarget(ctx, e);
          return;
        }
        mode = { kind: "marquee", start: e.screen, base: e.mods.shift ? ctx.nodeSel() : [] };
        if (!e.mods.shift) ctx.setNodeSel([]);
        return;
      }

      let collapseOnUp = false;
      let toggleOnUp = false;
      if (pick.kind === "node") {
        const sel = ctx.nodeSel();
        const already = sel.some((r) => sameRef(r, pick.ref));
        // Shift is also the 45° constrain. Toggling on pointer-down removes the grabbed node from
        // a drag. Apply it on pointer-up, and only when the gesture stayed a click.
        if (e.mods.shift) toggleOnUp = true;
        else if (!already) ctx.setNodeSel([pick.ref]);
        else if (sel.length > 1) {
          // A plain click on an already-selected node narrows the selection to it, but only if
          // the gesture turns out to be a click rather than a drag (spec M4a §6).
          collapseOnUp = true;
        }
      }
      mode = { kind: "pending", start: e, pick, collapseOnUp, toggleOnUp };
    },

    move(ctx, e) {
      const t = targetOf(ctx);
      if (!mode || !t) return;

      if (mode.kind === "pending") {
        if (!movedEnough(mode.start.screen, e.screen)) return;
        const pick = mode.pick;
        if (pick?.kind === "handle") {
          ctx.beginGesture();
          mode = { kind: "handle", base: ctx.doc(), ref: pick.ref, which: pick.which };
        } else if (pick?.kind === "node") {
          ctx.beginGesture();
          let refs = ctx.nodeSel();
          // A Shift-drag from an unselected node adds it and drags the union (Illustrator); the
          // toggle deferred to the lift is for a click, which this no longer is.
          if (mode.toggleOnUp && !refs.some((r) => sameRef(r, pick.ref))) {
            refs = [...refs, pick.ref];
            ctx.setNodeSel(refs);
          }
          const start = applyMat(t.inv, mode.start.doc);
          const at = t.path.subpaths[pick.ref.sub]?.nodes[pick.ref.i]?.p ?? start;
          mode = {
            kind: "nodes",
            base: ctx.doc(),
            start,
            grab: { x: at.x - start.x, y: at.y - start.y },
            startDoc: mode.start.doc,
            refs: refs.length > 0 ? refs : [pick.ref],
            targets: ctx.snapEnabled()
              ? collectTargets(ctx.doc(), [t.path.id], { nodes: true })
              : null,
          };
        } else {
          return;
        }
      }

      applyMove(ctx, e, t, mode);
    },

    up(ctx, e) {
      const m = mode;
      mode = null;
      pressStart = null;
      if (!m) return;
      if (m.kind === "pending") {
        // The gesture stayed a click (never dragged): apply a deferred toggle or collapse now.
        if (m.toggleOnUp && m.pick && m.pick.kind === "node") {
          const sel = ctx.nodeSel();
          const ref = m.pick.ref;
          const already = sel.some((r) => sameRef(r, ref));
          ctx.setNodeSel(already ? sel.filter((r) => !sameRef(r, ref)) : [...sel, ref]);
        } else if (m.collapseOnUp && m.pick && m.pick.kind === "node") ctx.setNodeSel([m.pick.ref]);
        return;
      }
      const t = targetOf(ctx);
      if (t) applyMove(ctx, e, t, m);
      ctx.setOverlay(null);
      if (m.kind !== "marquee") ctx.endGesture();
    },

    cancel(ctx) {
      cancelMode(ctx);
    },
  };
}

function pathOf(base: Doc, id: string): PathShape | null {
  const found = findNode(base, id);
  return found && found.node.kind === "path" ? found.node : null;
}

/** Nodes are tested by their world position (spec M4a §7), seen on screen: `box` is the screen
 *  rectangle the user dragged. */
function nodesIn(t: Target, box: Box, view: View): NodeRef[] {
  const out: NodeRef[] = [];
  t.path.subpaths.forEach((sp, sub) => {
    sp.nodes.forEach((n, i) => {
      const q = docToScreen(view, applyMat(t.world, n.p));
      if (q.x >= box.x && q.x <= box.x + box.w && q.y >= box.y && q.y <= box.y + box.h) {
        out.push({ sub, i });
      }
    });
  });
  return out;
}

function mergeRefs(base: readonly NodeRef[], found: readonly NodeRef[]): NodeRef[] {
  const seen = new Set(base.map(refKey));
  const out = [...base];
  for (const r of found) {
    if (seen.has(refKey(r))) continue;
    seen.add(refKey(r));
    out.push(r);
  }
  return out;
}

/** Clicking away from the current target: pick a new path, refuse a live shape, or clear. */
function pickTarget(ctx: ToolContext, e: ToolEvent): void {
  const doc = ctx.doc();
  const hit = hitTest(
    doc,
    e.doc,
    pointerTolerance(e.pointerType) / ctx.view().zoom,
    ctx.enteredGroupId(),
  );
  if (!hit) {
    ctx.setNodeTarget(null);
    ctx.setSelection([]);
    return;
  }
  const found = findNode(doc, hit.nodeId);
  const node = found?.node;
  if (!node) return;
  ctx.setSelection([node.id]);
  if (node.kind === "path") {
    ctx.setNodeTarget(node.id);
    return;
  }
  ctx.setNodeTarget(null);
  if (node.kind !== "group") {
    ctx.notify(
      "info",
      `“${rowLabel(node)}” is a live shape — use Convert to path to edit its nodes.`,
    );
  }
}
