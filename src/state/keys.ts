import type { ToolId } from "../tools/types";

export type Command =
  | "undo"
  | "redo"
  | "save"
  | "saveAs"
  | "open"
  | "fit"
  | "zoom100"
  | "zoomIn"
  | "zoomOut"
  | "rotateCcw"
  | "rotateCw"
  | "rotateCcw90"
  | "rotateCw90"
  | "resetRotation";

export type KeyLike = {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
};

/** New document has no shortcut on purpose: browsers reserve ⌘N / Ctrl+N. */
export function commandForKey(e: KeyLike): Command | null {
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (mod) {
    switch (k) {
      case "z":
        return e.shiftKey ? "redo" : "undo";
      case "y":
        return "redo";
      case "s":
        return e.shiftKey ? "saveAs" : "save";
      case "o":
        return "open";
      case "0":
        return "fit";
      case "1":
        return "zoom100";
    }
  }
  // Rotate the view (spec M24 §6.2): by physical key, since Shift changes `key` and layouts differ
  // (Estonian Shift+0 types "=", US types ")").
  if (!mod && e.code === "Comma") return e.shiftKey ? "rotateCcw90" : "rotateCcw";
  if (!mod && e.code === "Period") return e.shiftKey ? "rotateCw90" : "rotateCw";
  if (!mod && e.code === "Digit0" && e.shiftKey) return "resetRotation";
  if (k === "=" || k === "+") return "zoomIn";
  if (k === "-" || k === "_") return "zoomOut";
  return null;
}

/** What kind of focused element a key press starts in: a text field (text inputs, textarea,
 *  contentEditable) or a non-text control (slider, colour swatch, checkbox, select, …). */
export type FieldScope = "text" | "control";

const FILE_COMMANDS: readonly Command[] = ["save", "saveAs", "open"];
const CONTROL_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " "]);

/** Whether an app shortcut should run although a field has focus (review M20/M21, 2026-09-30).
 *  A text field keeps its own keys — ⌘Z is its text undo, letters are typing — but not the file
 *  commands, which otherwise reached the browser as Save Page / Open File. A non-text control keeps
 *  only the keys it acts on (arrows step a slider or a select, Space toggles); everything else is
 *  the app's, where before a slider or swatch left focused swallowed every shortcut. */
export function fieldPassesKey(scope: FieldScope, e: KeyLike): boolean {
  if (scope === "text") {
    const cmd = commandForKey(e);
    return cmd !== null && FILE_COMMANDS.includes(cmd);
  }
  return !CONTROL_KEYS.has(e.key);
}

export type ZOrderOp = "forward" | "backward" | "front" | "back";

export type EditAction =
  | { kind: "tool"; tool: ToolId }
  | { kind: "delete" }
  | { kind: "duplicate" }
  | { kind: "repeat" }
  | { kind: "clear" }
  | { kind: "commit" }
  | { kind: "nudge"; dx: number; dy: number }
  | { kind: "toggleSnap" }
  | { kind: "zorder"; op: ZOrderOp }
  | { kind: "group" }
  | { kind: "ungroup" }
  | { kind: "selectAll" }
  | { kind: "invertSelection" }
  | { kind: "flip"; axis: "h" | "v" };

const TOOL_KEYS: Readonly<Record<string, ToolId>> = {
  v: "select",
  r: "rect",
  e: "ellipse",
  l: "line",
  y: "polygon",
  p: "pen",
  b: "brush",
  t: "text",
  n: "node",
  h: "hand",
  g: "gradient",
  i: "eyedropper",
  w: "warp",
};

/** Editing keys. Checked after `commandForKey`, and never while a text field has focus. */
export function editActionForKey(e: KeyLike): EditAction | null {
  const k = e.key.toLowerCase();
  if (e.metaKey || e.ctrlKey) {
    if (k === "d") return { kind: e.shiftKey ? "repeat" : "duplicate" };
    if (k === "g") return { kind: e.shiftKey ? "ungroup" : "group" };
    if (k === "a") return { kind: e.shiftKey ? "invertSelection" : "selectAll" };
    // By physical key: Shift turns "]" into "}" on many layouts.
    if (e.code === "BracketRight") return { kind: "zorder", op: e.shiftKey ? "front" : "forward" };
    if (e.code === "BracketLeft") return { kind: "zorder", op: e.shiftKey ? "back" : "backward" };
    return null;
  }
  if (e.key === "%") return { kind: "toggleSnap" };
  // Flip (2026-09-28): Shift+H / Shift+V. Plain H and V are tools, and tool keys ignore Shift.
  if (e.shiftKey && k === "h") return { kind: "flip", axis: "h" };
  if (e.shiftKey && k === "v") return { kind: "flip", axis: "v" };
  if (k === "delete" || k === "backspace") return { kind: "delete" };
  if (k === "escape") return { kind: "clear" };
  if (k === "enter") return { kind: "commit" };
  const step = e.shiftKey ? 10 : 1;
  switch (e.key) {
    case "ArrowLeft":
      return { kind: "nudge", dx: -step, dy: 0 };
    case "ArrowRight":
      return { kind: "nudge", dx: step, dy: 0 };
    case "ArrowUp":
      return { kind: "nudge", dx: 0, dy: -step };
    case "ArrowDown":
      return { kind: "nudge", dx: 0, dy: step };
  }
  const tool = e.shiftKey ? undefined : TOOL_KEYS[k];
  return tool ? { kind: "tool", tool } : null;
}
