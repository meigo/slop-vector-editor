import { idFor, type Doc, type Node, type PathShape, type Shape } from "./document";
import { findNode, mapNodes, replaceNode } from "./tree";
import { IDENTITY, invert, multiply } from "../geom/mat";
import { toPath, transformSubpaths } from "../geom/shapes";
import { pathOutOfRange } from "../svg/limits";
import type { Corner } from "../geom/outline";

export function outlineRefusal(
  doc: Doc,
  ids: readonly string[],
  kind: "stroke" | "offset",
): string | null {
  if (!ids.length) return "Select a shape first";
  for (const id of ids) {
    const n = findNode(doc, id)?.node;
    if (!n || n.kind === "group") return "Select individual shapes inside the group";
    if (kind === "stroke" && (!n.style.stroke || n.style.strokeWidth <= 0))
      return "Select shapes with a stroke";
    if (kind === "offset" && n.kind === "path" && n.subpaths.some((sp) => !sp.closed))
      return "Select closed paths or convert the stroke to a path first";
  }
  return null;
}

function pathOf(shape: Shape) {
  return shape.kind === "path" ? shape : toPath(shape);
}

export async function expandStrokes(doc: Doc, ids: readonly string[]) {
  const reason = outlineRefusal(doc, ids, "stroke");
  if (reason) throw new RangeError(reason);
  const { strokePaths } = await import("../geom/outline");
  let nextId = doc.nextId;
  const next = mapNodes(doc, ids, (node): Node => {
    if (node.kind === "group") return node;
    const { style, transform, id } = node;
    const path = pathOf(node);
    const subpaths = strokePaths(path.subpaths, style);
    if (!subpaths.length || pathOutOfRange(subpaths))
      throw new RangeError("The stroke cannot be outlined at this size.");
    const outline: PathShape = {
      kind: "path",
      id,
      transform,
      subpaths,
      style: { ...style, fill: style.stroke, stroke: null },
    };
    if (node.name !== undefined) outline.name = node.name;
    const hasInterior = path.subpaths.some(
      (sp) => sp.nodes.length > 2 || sp.nodes.some((n) => n.in || n.out),
    );
    if (!style.fill || !hasInterior) return outline;
    // SVG applies object opacity after painting fill and stroke. Put it on the
    // group once, and keep the original live fill under the new stroke outline.
    const fill = {
      ...node,
      id: idFor(nextId++),
      transform: IDENTITY,
      style: { ...style, stroke: null, opacity: 1 },
    };
    const edge = {
      ...outline,
      id: idFor(nextId++),
      transform: IDENTITY,
      style: { ...outline.style, opacity: 1 },
    };
    return {
      kind: "group",
      id,
      name: node.name,
      transform,
      opacity: style.opacity,
      children: [fill, edge],
    };
  });
  return { ...next, nextId };
}

export type OffsetResult = { doc: Doc; ids: string[] };

export async function offsetSelection(
  doc: Doc,
  ids: readonly string[],
  distance: number,
  corner: Corner,
  copy: boolean,
): Promise<OffsetResult> {
  const reason = outlineRefusal(doc, ids, "offset");
  if (reason) throw new RangeError(reason);
  if (!Number.isFinite(distance) || Math.abs(distance) < 0.001 || Math.abs(distance) > 100000)
    throw new RangeError("Enter a distance from 0.001 to 100,000 px in either direction.");
  const { offsetPaths } = await import("../geom/outline");
  let nextId = doc.nextId;
  const selected: string[] = [];
  let next = doc;
  for (const id of new Set(ids)) {
    const { node, parent } = findNode(doc, id)!;
    if (node.kind === "group") continue;
    const world = multiply(parent, node.transform);
    const inv = invert(world);
    if (!inv) throw new RangeError("A collapsed transform cannot be offset.");
    const input = transformSubpaths(pathOf(node).subpaths, world);
    const paths = offsetPaths(input, distance, corner);
    if (!paths.length) throw new RangeError("This offset leaves no area. Try a smaller inset.");
    const subpaths = transformSubpaths(paths, inv);
    if (pathOutOfRange(subpaths))
      throw new RangeError("The offset would exceed the SVG coordinate limit.");
    const shape: PathShape = {
      kind: "path",
      id: copy ? idFor(nextId++) : id,
      style: node.style,
      transform: node.transform,
      subpaths,
    };
    if (node.name !== undefined) shape.name = node.name;
    selected.push(shape.id);
    next = replaceNode(next, id, !copy ? [shape] : distance > 0 ? [shape, node] : [node, shape]);
  }
  return { doc: { ...next, nextId }, ids: selected };
}
