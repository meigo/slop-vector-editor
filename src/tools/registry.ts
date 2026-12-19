import { eyedropper } from "./eyedropper";
import { createBrushTool } from "./brush-tool";
import { createGradientTool } from "./gradient-tool";
import { createNodeTool } from "./node-tool";
import { createPenTool } from "./pen";
import { createSelectTool } from "./select";
import {
  createEllipseTool,
  createHandTool,
  createLineTool,
  createPolygonTool,
  createRectTool,
} from "./shape-tools";
import { createTextTool } from "./text-tool";
import { createWarpTool } from "./warp-tool";
import type { Tool } from "./tool";
import type { ToolId } from "./types";

/** One instance per tool; tools keep their in-progress gesture state in closures. */
export const TOOLS: Readonly<Record<ToolId, Tool>> = {
  select: createSelectTool(),
  rect: createRectTool(),
  ellipse: createEllipseTool(),
  line: createLineTool(),
  polygon: createPolygonTool(),
  pen: createPenTool(),
  brush: createBrushTool(),
  eyedropper,
  text: createTextTool(),
  node: createNodeTool(),
  hand: createHandTool(),
  gradient: createGradientTool(),
  warp: createWarpTool(),
};
