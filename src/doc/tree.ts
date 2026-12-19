import { IDENTITY, multiply, type Mat } from "../geom/mat";
import {
  isHidden,
  isLocked,
  type Doc,
  type Group,
  type Layer,
  type Node,
  type Shape,
} from "./document";

export type Found = {
  layer: Layer;
  layerIndex: number;
  /** Child indices from the layer down; the last entry is the node's own index. */
  path: readonly number[];
  /** The node's index in its own parent — `path`'s last entry, kept for callers that only need it. */
  index: number;
  node: Node;
  /** The accumulated matrix of the node's ancestors, without the node's own transform. */
  parent: Mat;
  /** The group holding the node, or null when it sits directly in a layer. */
  parentGroup: Group | null;
};

// Keep only the most recently queried tree. A WeakMap keyed by every revision
// would retain a full index for each document still reachable through undo.
type Entry = { found: Found; blocked: boolean };
let indexedLayers: Doc["layers"] | undefined;
let entries = new Map<string, Entry>();

function indexFor(doc: Doc): ReadonlyMap<string, Entry> {
  if (indexedLayers === doc.layers) return entries;
  const index = new Map<string, Entry>();
  doc.layers.forEach((layer, layerIndex) => {
    function visit(
      children: readonly Node[],
      parent: Mat,
      parentGroup: Group | null,
      prefix: readonly number[],
      inaccessible: boolean,
    ) {
      children.forEach((node, i) => {
        const path = [...prefix, i];
        const blocked = inaccessible || isHidden(node) || isLocked(node);
        const found = { layer, layerIndex, path, index: i, node, parent, parentGroup };
        index.set(node.id, { found, blocked });
        if (node.kind === "group")
          visit(node.children, multiply(parent, node.transform), node, path, blocked);
      });
    }
    visit(layer.children, IDENTITY, null, [], !layer.visible || layer.locked);
  });
  indexedLayers = doc.layers;
  entries = index;
  return index;
}

/** Spec (M3b) §2.1: a node at any depth, with the matrix of everything above it. */
export function findNode(doc: Doc, id: string): Found | null {
  return indexFor(doc).get(id)?.found ?? null;
}

/** The groups above `id`, outermost first; empty when it sits directly in a layer. */
export function ancestorIds(doc: Doc, id: string): string[] {
  const index = indexFor(doc);
  const ids: string[] = [];
  let group = index.get(id)?.found.parentGroup;
  while (group) {
    ids.push(group.id);
    group = index.get(group.id)?.found.parentGroup;
  }
  return ids.reverse();
}

export type Reachable = { node: Node; layer: Layer; parent: Mat };

/** True when this node, or anything containing it, is hidden or locked — its layer included. */
export function blocked(doc: Doc, id: string): boolean {
  return indexFor(doc).get(id)?.blocked ?? true;
}

/** The entered group's children, or **null** when that group cannot be entered right now — it is
 *  gone, is not a group, or it (or something above it) is hidden or locked. Null is not the same as
 *  an empty list: callers fall back to the top level on null, which is what stops the canvas going
 *  dead the moment a group the user is inside gets hidden. */
export function enteredReach(doc: Doc, enteredGroupId: string | null): Reachable[] | null {
  if (enteredGroupId === null) return null;
  const found = findNode(doc, enteredGroupId);
  if (!found || found.node.kind !== "group" || blocked(doc, enteredGroupId)) return null;
  const parent = multiply(found.parent, found.node.transform);
  return found.node.children
    .filter((n) => !isHidden(n) && !isLocked(n))
    .map((node) => ({ node, layer: found.layer, parent }));
}

/** Every top-level node on a visible, unlocked layer that is not itself hidden or locked. */
export function topLevelReach(doc: Doc): Reachable[] {
  const out: Reachable[] = [];
  for (const layer of doc.layers) {
    if (!layer.visible || layer.locked) continue;
    for (const node of layer.children) {
      if (isHidden(node) || isLocked(node)) continue;
      out.push({ node, layer, parent: IDENTITY });
    }
  }
  return out;
}

/** What a *selection* command may reach: inside a valid entered group, that group's children alone;
 *  otherwise the top level. Document order; callers wanting z-order walk it backwards.
 *
 *  `hitTest` deliberately does NOT use this — see its own comment. The three rules share their
 *  ingredients (`enteredReach`, `topLevelReach`) rather than one verdict, so the hidden/locked
 *  clause is still written once (invariant 37, spec M9 §5). */
export function reachableNodes(doc: Doc, enteredGroupId: string | null = null): Reachable[] {
  return enteredReach(doc, enteredGroupId) ?? topLevelReach(doc);
}

export function selectableIds(doc: Doc, enteredGroupId: string | null = null): Set<string> {
  return new Set(reachableNodes(doc, enteredGroupId).map((r) => r.node.id));
}

export function pruneSelection(doc: Doc, ids: readonly string[]): readonly string[] {
  if (!ids.length) return ids;
  const index = indexFor(doc);
  const seen = new Set<string>();
  const kept = ids.filter((id) => {
    if (index.get(id)?.blocked !== false || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return kept.length === ids.length ? ids : kept;
}

/** Edits nodes by id at any depth. `fn` receives the node's parent matrix; a node that `fn`
 *  replaces is not descended into (a moved group carries its selected child once), while one it
 *  returns unchanged is. Same reference when nothing changes. */
export function mapNodes(
  doc: Doc,
  ids: readonly string[],
  fn: (n: Node, parent: Mat) => Node,
): Doc {
  const set = new Set(ids);
  if (set.size === 0) return doc;
  const walk = (children: readonly Node[], parent: Mat): Node[] | null => {
    let hit = false;
    const out = children.map((n) => {
      if (set.has(n.id)) {
        const m = fn(n, parent);
        if (m !== n) {
          hit = true;
          return m;
        }
        // Left alone, so a selected node inside it is still reached (a group and its own child
        // can both be selected). A deterministic `fn` that walks the subtree itself changed
        // nothing in there, so meeting a child again changes nothing either.
      }
      if (n.kind === "group") {
        const inner = walk(n.children, multiply(parent, n.transform));
        if (inner) {
          hit = true;
          return { ...n, children: inner };
        }
      }
      return n;
    });
    return hit ? out : null;
  };
  let changed = false;
  const layers = doc.layers.map((layer) => {
    const children = walk(layer.children, IDENTITY);
    if (!children) return layer;
    changed = true;
    return { ...layer, children };
  });
  return changed ? { ...doc, layers } : doc;
}

export function mapShapes(node: Node, fn: (s: Shape) => Shape): Node {
  if (node.kind !== "group") return fn(node);
  let changed = false;
  const children = node.children.map((c) => {
    const m = mapShapes(c, fn);
    if (m !== c) changed = true;
    return m;
  });
  return changed ? { ...node, children } : node;
}

export function shapesOf(node: Node): Shape[] {
  if (node.kind !== "group") return [node];
  return node.children.flatMap(shapesOf);
}

/** Like `shapesOf`, with each shape's world matrix given the node's `parent` matrix. */
export function shapesWithWorld(node: Node, parent: Mat): { shape: Shape; world: Mat }[] {
  const world = multiply(parent, node.transform);
  if (node.kind !== "group") return [{ shape: node, world }];
  return node.children.flatMap((c) => shapesWithWorld(c, world));
}

/** Paint order: later children sit in front, so the greatest key is the frontmost. Shared by the
 *  booleans and by Combine, both of which build their result in the frontmost operand's place. */
export const paintKey = (layerIndex: number, path: readonly number[]): number[] => [
  layerIndex,
  ...path,
];

export const isAfter = (a: readonly number[], b: readonly number[]): boolean => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? -1;
    const y = b[i] ?? -1;
    if (x !== y) return x > y;
  }
  return false;
};

/** Replaces one node with several, in its own parent and at its own index. Same reference when `id`
 *  is not found, or when `nodes` is empty — emptying a group that way would leave the shape the
 *  importer drops (invariant 27).
 *
 *  `mapNodes` is 1→1 and `insertNodes` appends to a layer, so neither can express Break apart's
 *  requirement that the fragments keep the original's place in the z-order (spec M11 §3). */
export function replaceNode(doc: Doc, id: string, nodes: readonly Node[]): Doc {
  if (nodes.length === 0) return doc;
  let hit = false;
  const walk = (children: readonly Node[]): Node[] | null => {
    const i = children.findIndex((n) => n.id === id);
    if (i >= 0) {
      hit = true;
      return [...children.slice(0, i), ...nodes, ...children.slice(i + 1)];
    }
    let changed = false;
    const out = children.map((n) => {
      if (n.kind !== "group") return n;
      const inner = walk(n.children);
      if (!inner) return n;
      changed = true;
      return { ...n, children: inner };
    });
    return changed ? out : null;
  };
  const layers = doc.layers.map((l) => {
    const c = walk(l.children);
    return c ? { ...l, children: c } : l;
  });
  return hit ? { ...doc, layers } : doc;
}
