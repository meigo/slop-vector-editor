import { exceedsLimit } from "../svg/limits";
import { expandStrokes } from "../doc/outline-edit";
import { booleanShapes } from "../doc/boolean-edit";
import {
  extendCanvas,
  outOfRange,
  nodeOutOfRange,
  scaleDrawing,
  scaleRefusal,
  type Anchor,
} from "../doc/doc-resize";
import { svgFileName } from "./doc-name";
import {
  createDoc,
  DEFAULT_WEIGHT,
  isGradient,
  isHidden,
  isLocked,
  type Doc,
  type FlatStyle,
  type Node,
  type NodeType,
  type Paint,
  type PathShape,
  type Style,
  type Subpath,
  type TextMeta,
  withItalic,
  withWeight,
} from "../doc/document";
import {
  addShape,
  convertToPath,
  deleteNodes,
  enablePaint,
  flattenSkips,
  flattenTransform,
  setNodeHidden,
  setNodeLocked,
  setNodeOpacity,
  setPolygon,
  setArtboard,
  setRectRadius,
  setStyle,
  type PolygonPatch,
} from "../doc/edits";
import {
  addLayer,
  blockMessage,
  bringForward,
  bringToFront,
  deleteLayer,
  layerBlock,
  moveLayer,
  moveNodes,
  renameLayer,
  renameNode,
  resolveLayerId,
  sendBackward,
  sendToBack,
  setLayerLocked,
  setLayerVisible,
} from "../doc/layers";
import {
  alignNodes,
  alignTargetCount,
  distributeNodes,
  type AlignOp,
  type DistributeAxis,
} from "../doc/align";
import { type FlipAxis } from "../doc/flip";
import { groupNodes, ungroupNodes } from "../doc/group";
import {
  closeSubpath,
  deletePathNodes,
  movePathNodes,
  setNodeType,
  type NodeRef,
} from "../doc/path-edit";
import {
  convertGradients,
  gradientsToRemember,
  setGradientMid as applyGradientMid,
  setGradientMidAuto as applyGradientMidAuto,
  setGradientStop as applyGradientStop,
  setPaintKind,
  type GradientKind,
  type PaintSlot,
  type RememberedGradient,
  type StopEnd,
} from "../doc/paint-edit";
import {
  combine,
  breakApart,
  pathOpRefusal,
  reverseSelection,
  subdivideSelection,
  PATH_LABEL,
} from "../doc/path-ops";
import { simplifyShapes } from "../doc/simplify-edit";
import { allIds, invertIds, sameIds, type MatchField } from "../doc/select-match";
import { filterToSelection } from "../doc/subset";
import { ancestorIds, blocked, findNode, mapNodes, pruneSelection, shapesOf } from "../doc/tree";
import { BOOL_LABEL, BOOL_REASON, type BoolOp } from "../geom/boolean";
import type { Box } from "../geom/box";
import type { Vec } from "../geom/vec";
import { MAX_TEXT_LENGTH, type CharOverride } from "../text/attrs";
import { applyMat, IDENTITY, invert as invertMat, multiply as multiplyMat } from "../geom/mat";
import { simplifyOf } from "../geom/simplify";
import { brushStyle, brushTolerance } from "../brush/commit";
import { outlineSubpath, polygonArea } from "../brush/outline";
import { latchOn, type Latch } from "../input/dock";
import { clearedOverride, propsOpen } from "../lib/split";
import { BUNDLED } from "../text/fonts";
import {
  fileSafeText,
  indexAt,
  remapIndex,
  remapOverrides,
  wordAt,
  type CaretStop,
  type TextEdit,
} from "../text/edit";
import { newSeed } from "../text/random";
import { serializeDoc } from "../svg/serialize";
import {
  loadFace,
  caretStops,
  charHits,
  familyHasItalic,
  fontAvailable,
  fontChoices,
  familyWeights,
  outlineText,
  FontUnavailableError,
  noGlyphsFor,
  previewFace,
  registerFontFile,
  registerGoogleFamily,
  setFontRegistryListener,
  unshapedScript,
  Woff2Error,
  type FaceRequest,
  type LoadedFont,
} from "../text/font";
import { familyDir, familyIdOf, googleFontId, type GoogleFamily } from "../text/google-catalogue";
import {
  fetchFaceFile,
  fetchMetadata,
  FontDownloadError,
  looksLikeFont,
  type FaceEntry,
  type Fetcher,
} from "../text/google-fonts";
import { faceKey, idbFontStore, type CachedFamily, type FontStore } from "../persist/font-cache";
import {
  loadPrefs,
  sanitizePrefs,
  savePrefs,
  type PolygonPrefs,
  type Prefs,
  type SectionId,
} from "../persist/preferences";
import { clampPercent, clampPress, clampSize, type BrushPrefs } from "../brush/settings";
import { deliverFile, type DeliverResult } from "../persist/deliver";
import { errorMessage } from "../persist/errors";
import { downloadBlob, writePngFile } from "../persist/file-io";
import { rasterise, writeClipboardPng } from "../persist/png";
import { saveToFilesAvailable, shareFile } from "../persist/share";
import { readClipboardText, writeClipboardText } from "../persist/system-clipboard";
import { pointerTolerance, type Overlay } from "../tools/tool";
import { hitTest } from "../geom/hit";
import { opensContextMenu } from "../input/long-press";
import type { Mods, ToolId } from "../tools/types";
import { clipboardText, isPasteError, looksLikeSvg, planPaste, type Clip } from "./clipboard";
import { canRedo, canUndo } from "./history";
import { droppedTitle } from "../doc/resize";
import {
  exportBox,
  exportRefusal,
  exportSize,
  pngFileName,
  type ExportRegion,
} from "./export-plan";
import { repeatOn, type RepeatTransform } from "../tools/repeat";
import { geometryTransform, type GeometryField } from "./properties";
import {
  beginGesture,
  commit,
  endGesture,
  isDirty,
  markSaved,
  newSession,
  redoSession,
  undoSession,
  type Session,
} from "./session";
import {
  fitRect,
  rotateAt,
  visibleDocBox as visibleDocBoxOf,
  steppedRotation,
  viewAngle,
  zoomAt,
  type View,
} from "./viewport";

export type Notice = { id: number; kind: "info" | "error"; text: string };
export type DialogKind = "offset" | "new" | "settings" | "export" | "googleFonts" | null;
export type ConfirmRequest = {
  text: string;
  confirmLabel: string;
  resolve: (ok: boolean) => void;
};
/** A built file waiting for a fresh tap to open the share sheet (spec M13 §5). Carries a payload,
 *  so it follows `ConfirmRequest`'s shape rather than the `DialogKind` enum. */
export type ShareReadyRequest = {
  file: File;
  /** Only document saves update the saved snapshot. */
  onSaved?: () => void;
  /** Extra context for the notice, e.g. a PNG's pixel size. */
  note: string;
  /** The browser's own message when a direct share failed outright; empty for an expired tap. */
  error: string;
};
export type ContextMenuState = { x: number; y: number } | null;
export type { TextEdit };
export type DockState = { shift: Latch; alt: Latch };

/** The single app store. Exported as `app`, never `state`, so components that use the `$state`
 *  rune can import it without the `store_rune_conflict` error the sibling apps hit.
 *  Immutable values are `$state.raw`: they are replaced, never mutated, and raw keeps reference
 *  equality intact for the dirty check and for selection pruning. */
class AppState {
  session = $state.raw<Session>(newSession(createDoc(1920, 1080), true));
  /** Where new objects go (spec M3a §2). Not saved, not undoable. */
  currentLayerId = $state<string>(resolveLayerId(this.session.doc, null));
  /** The group being worked inside (spec M3b §3). Not saved, not undoable. */
  enteredGroupId = $state<string | null>(null);
  /** The path being node-edited and the nodes selected in it (spec M4a §2). Not saved, not undoable. */
  nodeTarget = $state<string | null>(null);
  nodeSel = $state.raw<readonly NodeRef[]>([]);
  fileName = $state("Untitled.svg");
  view = $state.raw<View>({ x: 0, y: 0, zoom: 1 });
  viewportSize = $state.raw({ w: 0, h: 0 });
  /** Bumped to ask the canvas to fit the artboard (on load and on document replace). */
  fitNonce = $state(0);
  notices = $state.raw<Notice[]>([]);
  dialog = $state<DialogKind>(null);
  confirm = $state.raw<ConfirmRequest | null>(null);
  shareReady = $state.raw<ShareReadyRequest | null>(null);
  /** Where Save writes without asking. Not reactive: nothing renders from it. */
  fileHandle: FileSystemFileHandle | null = null;
  /** Gradients set aside when their paint went Flat, or changed kind (Linear ↔ Radial), keyed
   *  `id:fill` / `id:stroke`, so switching back brings them back (fix M16). Session memory: not
   *  saved, not undoable, not reactive — nothing renders from it — and cleared by
   *  `replaceDocument`, whose ids mean other shapes. */
  gradientMemory = new Map<string, RememberedGradient>();

  /** Collapsed rows in the Layers panel, by layer or group id (spec M3a §5). Store state, not
   *  saved or undoable, so the drawer's panel and the docked one agree and a closed drawer
   *  remembers (review L11, 2026-10-17). Mutated in place; reset by `replaceDocument`. */
  collapsedRows = $state<Record<string, boolean>>({});

  /** Top-level node ids; not part of undo history. */
  selection = $state.raw<readonly string[]>([]);
  toolId = $state<ToolId>("select");
  prefs = $state.raw<Prefs>(loadPrefs());
  dock = $state.raw<DockState>({ shift: "off", alt: "off" });
  spaceHeld = $state(false);
  overlay = $state.raw<Overlay>(null);
  /** Brush strokes drawn but not yet in the document — Paper is simplifying them (spec M21 §5).
   *  Store state, not the tool's overlay: they outlive the gesture and may outlive the tool. Each
   *  is dropped when its commit settles, so a stroke never flickers out between pen-up and commit.
   *  Replaced, never mutated. */
  brushPending = $state.raw<{ outline: Vec[]; fill: Paint; opacity: number }[]>([]);
  contextMenu = $state.raw<ContextMenuState>(null);
  /** The properties drawer on narrow screens. */
  propertiesOpen = $state(false);
  /** The Properties panel's collapse, when the user has overridden what the selection implies
   *  (spec M8 §5). Not saved and not undoable: a decision made with nothing selected does not
   *  survive selecting something. */
  propsOverride = $state<boolean | null>(null);
  /** The character of the selected title being tweaked (spec M10 §6), and the quads a click is
   *  tested against. Store state like `nodeSel`: not saved, not undoable, cleared with the
   *  selection. The quads are cached because computing them needs the font, which is an async
   *  lazy-chunk load, and a tool's `down` is synchronous. */
  charSel = $state<number | null>(null);
  charQuads = $state.raw<Vec[][]>([]);
  /** String index of each quad. The quad list skips newlines, so slot and index disagree. */
  charAt = $state.raw<number[]>([]);
  /** A caret position for every index of the selected title, plus the end (spec M22 §2). */
  caretStops = $state.raw<CaretStop[]>([]);
  /** The title being edited on the canvas and its selection (spec M22 §2). Store state like
   *  `charSel`: not saved, not undoable, replaced never mutated. */
  textEdit = $state.raw<TextEdit | null>(null);
  /** The field of the session is empty (fix 2026-09-29). The document refuses an empty title — a
   *  path needs an outline — so without this the canvas kept drawing the old text under the caret.
   *  `NodeView` hides the edited title while it is set. */
  editEmpty = $state(false);
  lastTransform = $state.raw<RepeatTransform | null>(null);
  /** Which paint the Gradient tool edits (spec M15 §6). Not saved, not undoable; kept for the
   *  session. */
  gradientTarget = $state<PaintSlot>("fill");
  /** Kind of gradient the tool draws next, and the Type row's default when nothing selected has
   *  one (spec M16 §5). Not saved, not undoable; kept for the session. */
  gradientType = $state<GradientKind>("linear");
  /** The stop picked on the canvas, highlighted in the panel (spec M15 §7). Store state like
   *  `nodeSel`: not saved, not undoable, cleared with the selection. */
  gradientStop = $state.raw<{ id: string; stop: StopEnd; which: PaintSlot } | null>(null);
  /** A cursor named by a tool's `hover` for whatever is under the pointer (spec M17 §6), shown in
   *  place of the tool's static cursor; null restores it. Not saved, not undoable. */
  hoverCursor = $state<string | null>(null);
  /** Last pointer type on the canvas; handle sizes follow it. */
  lastPointerType = $state("mouse");
  /** Tooltip text of whatever the mouse is over, shown in the status bar (spec M2e §4). */
  hoverHint = $state<string | null>(null);

  get doc(): Doc {
    return this.session.doc;
  }
  get dirty(): boolean {
    return isDirty(this.session);
  }
  get canUndo(): boolean {
    return canUndo(this.session.history);
  }
  get canRedo(): boolean {
    return canRedo(this.session.history);
  }
}

export const app = new AppState();

/** Set by the canvas while a tool gesture is running; any outside edit cancels the drag first.
 *  `gestureTool` is the id of the tool that owns it — not necessarily `app.toolId`, which a key
 *  press can change mid-drag while the canvas keeps driving the gesture's own tool. */
let gestureCancel: (() => void) | null = null;
let gestureTool: ToolId | null = null;

/** Counts tool gestures, so an async edit can tell one that began after it was issued (and must
 *  not cancel) from one that was already running (invariant 15). */
let gestureSerial = 0;
/** Released when the running tool gesture ends, however it ends. */
let gestureWaiters: (() => void)[] = [];

export function registerGestureCancel(fn: (() => void) | null, toolId: ToolId | null = null): void {
  gestureCancel = fn;
  gestureTool = fn ? toolId : null;
  if (fn) gestureSerial += 1;
  else releaseGestureWaiters();
}

/** Called first by every store action that edits the document (invariant 15). It also settles the
 *  typing bracket (`settleTyping`), so the edit is an undo step of its own, after the typing. */
export function cancelActiveGesture(): void {
  cancelToolGesture();
  settleTyping();
}

/** `cancelActiveGesture` without settling the typing bracket — for the paths that are part of the
 *  typing (a title's reshape, entering a session, a panel drag joining it, review L2) or that
 *  leave the session themselves first (undo, redo, replacing the document). */
function cancelToolGesture(): void {
  const fn = gestureCancel;
  gestureCancel = null;
  gestureTool = null;
  fn?.();
  toolSettle?.();
  if (fn) releaseGestureWaiters();
}

function releaseGestureWaiters(): void {
  const waiters = gestureWaiters;
  gestureWaiters = [];
  for (const release of waiters) release();
}

/** Waits until no tool gesture newer than `serial` is running; true if it had to wait. */
async function gestureAfter(serial: number): Promise<boolean> {
  let waited = false;
  while (gestureCancel && gestureSerial > serial) {
    waited = true;
    await new Promise<void>((release) => gestureWaiters.push(release));
  }
  return waited;
}

/** Set once by `tools/context.ts`: drops the active tool's draft without committing it (spec M4b
 *  §2). A draft is not a registered gesture, so `cancelActiveGesture` deliberately doesn't reach
 *  it; only the three store paths that replace the whole document do. */
let toolDiscard: (() => void) | null = null;

export function registerToolDiscard(fn: (() => void) | null): void {
  toolDiscard = fn;
}

/** A draft is built on a document that these paths throw away, so it can't be committed after. */
function discardToolDraft(): void {
  toolDiscard?.();
}

/** Set once by `tools/context.ts`: something outside the active tool is about to edit the
 *  document or change the selection (spec M14 §5, plan ruling 1). */
let toolSettle: (() => void) | null = null;

export function registerToolSettle(fn: (() => void) | null): void {
  toolSettle = fn;
}

/** Keeps the Properties panel's override tied to the selection state it was made in (spec M8 §5).
 *  Called from every path that assigns `app.selection`, never from an effect.
 *
 *  The comparison is deferred to a microtask, and only the first `wasEmpty` of a tick is kept, so
 *  one user action is judged by its net effect. Unite and Ungroup both delete every selected id and
 *  select the result on the next statement: seen per assignment, that is a flip to empty and back,
 *  which would throw away a collapse the user had just asked for. */
let pendingWasEmpty: boolean | null = null;

/** A character selection belongs to one title, and a picked gradient stop to one selection; any
 *  change of selection ends both. */
function clearSubSelections(): void {
  if (app.charSel !== null) app.charSel = null;
  if (app.gradientStop !== null) app.gradientStop = null;
}

function syncPropsOverride(wasEmpty: boolean): void {
  if (pendingWasEmpty !== null) return;
  pendingWasEmpty = wasEmpty;
  queueMicrotask(() => {
    const was = pendingWasEmpty ?? false;
    pendingWasEmpty = null;
    const next = clearedOverride(app.propsOverride, was, app.selection.length === 0);
    if (next !== app.propsOverride) app.propsOverride = next;
  });
}

/** Every id anywhere in the document, at any depth — one walk, so `setSession`'s prune (below) can
 *  test membership in a Set instead of running `findNode` (itself an O(depth) search) once per
 *  memory key on every session change, including every pointermove commit of a drag (fix M16 final
 *  review finding 2). */
function allNodeIds(doc: Doc): Set<string> {
  const out = new Set<string>();
  const walk = (nodes: readonly Node[]) => {
    for (const n of nodes) {
      out.add(n.id);
      if (n.kind === "group") walk(n.children);
    }
  };
  for (const l of doc.layers) walk(l.children);
  return out;
}

/** Every session change goes through here, so the selection never names a node that is gone,
 *  hidden or locked. */
function setSession(s: Session): void {
  const wasEmpty = app.selection.length === 0;
  app.session = s;
  // Fix M16 review finding 1c: a memory entry outlives the shape it was stashed for, keyed by an
  // id `idFor` can hand a LATER shape once undo goes past the original's creation and the counter
  // is reused — pruning here, wherever the id is actually gone, is what keeps that new shape from
  // inheriting a dead one's memory. Cheap only when there is something to prune.
  if (app.gradientMemory.size > 0) {
    const ids = allNodeIds(s.doc);
    for (const key of app.gradientMemory.keys()) {
      if (!ids.has(key.slice(0, key.indexOf(":")))) app.gradientMemory.delete(key);
    }
  }
  const pruned = pruneSelection(s.doc, app.selection);
  if (pruned !== app.selection) app.selection = pruned;
  syncPropsOverride(wasEmpty);
  const current = resolveLayerId(s.doc, app.currentLayerId);
  if (current !== app.currentLayerId) app.currentLayerId = current;
  if (app.enteredGroupId !== null) {
    const entered = findNode(s.doc, app.enteredGroupId);
    // `blocked` covers the node, its ancestors and its layer. Layer-only used to leave "Inside …"
    // up, and Escape trying to select a group the user can no longer enter.
    if (!entered || entered.node.kind !== "group" || blocked(s.doc, app.enteredGroupId)) {
      app.enteredGroupId = null;
    }
  }
  if (app.nodeTarget !== null) {
    const target = findNode(s.doc, app.nodeTarget);
    const path = target && target.node.kind === "path" ? target.node : null;
    if (!path || blocked(s.doc, app.nodeTarget)) {
      app.nodeTarget = null;
      app.nodeSel = [];
    } else {
      const kept = app.nodeSel.filter((r) => (path.subpaths[r.sub]?.nodes.length ?? 0) > r.i);
      if (kept.length !== app.nodeSel.length) app.nodeSel = kept;
    }
  }
  if (app.textEdit && !editStillValid()) queueEditCheck();
}

/** The text edit session outlives nothing it edits (spec M22 §3): `setSession` can prune the
 *  edited title from the selection (its layer locked or hidden, the title dragged into one) or
 *  bake its text away without `setSelection` ever running. True while the session still has its
 *  title, selected alone and still a title. */
function editStillValid(): boolean {
  const edit = app.textEdit;
  if (!edit) return true;
  if (app.selection.length !== 1 || app.selection[0] !== edit.id) return false;
  const n = findNode(app.doc, edit.id)?.node;
  return !!n && n.kind === "path" && !!n.text;
}

/** Deferred to a microtask, and re-checked there, rather than leaving inside `setSession`: the
 *  leave closes the typing bracket (`endDocGesture` → `setSession` again) and blurs the field, and
 *  `setSession` runs in the middle of other store actions — `beginDocGesture` would have the
 *  gesture it is opening closed under it, and `beginTextEdit`'s re-entry passes through a moment
 *  where the selection is not yet the title. After the caller's whole synchronous action, only a
 *  session that is still invalid ends; no event (a keystroke) can run in between. */
let editCheckQueued = false;

function queueEditCheck(): void {
  if (editCheckQueued) return;
  editCheckQueued = true;
  queueMicrotask(() => {
    editCheckQueued = false;
    // Whichever session is open now — the one that went invalid, or one entered since — ends only
    // if it is invalid now. `leaveTextEdit` does nothing with no session.
    if (!editStillValid()) leaveTextEdit(false);
  });
}

export function commitDoc(next: Doc): void {
  setSession(commit(app.session, next));
}

/** Identifies the open document gesture, so a panel that unmounts mid-typing can close *that*
 *  bracket after the outline drain and not a newer one that started while it was waiting. */
let gestureEpoch = 0;

export function beginDocGesture(): number {
  if (app.session.gestureBase === null) gestureEpoch += 1;
  setSession(beginGesture(app.session));
  return gestureEpoch;
}

/** A document gesture opened by the UI (a colour picker drag, a typing burst — invariant 42), not
 *  by a tool. It settles the active tool FIRST: the Warp tool holds its own bracket open across
 *  drags, and opening this one inside it would make it a no-op — the first edit's
 *  `cancelActiveGesture` would then settle the warp and close the bracket this caller believes it
 *  owns, leaving every later value its own undo step. */
export function beginUiGesture(): number {
  cancelToolGesture();
  // A UI bracket still open here is one whose owner already let go but closes late (a TextPanel
  // drag waiting on its outlines, `finishCharDrag`). Joining it would let that late close end this
  // drag partway through (review L1, 2026-10-17): close it now, and this drag gets its own epoch.
  if (app.session.gestureBase !== null && !insideTyping()) endDocGesture();
  uiJoinedTyping = insideTyping();
  uiGestureEpoch = beginDocGesture();
  return uiGestureEpoch;
}

/** The epoch of the last bracket a UI control opened. */
let uiGestureEpoch = -1;
/** True while a panel drag that began inside the typing bracket runs: it joined that bracket
 *  (review L2), so its edits must not settle it (`settleTyping`). */
let uiJoinedTyping = false;

/** True while a panel control's drag holds the open bracket — not a tool's, not the typing
 *  session's (whose own leave runs first in `undo`). */
function insideUiGesture(): boolean {
  return app.session.gestureBase !== null && gestureEpoch === uiGestureEpoch && !insideTyping();
}

export function endDocGesture(): void {
  setSession(endGesture(app.session));
}

/** A panel control's close (`onliveend`). Inside the typing bracket the drag opened nothing, so
 *  it must not close the bracket the text session owns (review L2, 2026-10-17), exactly as
 *  `endToolGesture` does for a tool. */
export function endUiGesture(): void {
  uiJoinedTyping = false;
  if (!insideTyping()) endDocGesture();
}

/** The character drag's outline commit is async. Closing the bracket in `pointerup` would land
 *  that commit outside it, as its own undo step. */
export function finishCharDrag(): void {
  uiJoinedTyping = false;
  const epoch = gestureEpoch;
  void titleInFlight().then(() => {
    if (gestureEpoch === epoch && !insideTyping()) endDocGesture();
  });
}

/** A tool's own `beginGesture` (through `ToolContext`). Inside the canvas text session it joins
 *  the typing bracket, so a character drag stays part of the session's one undo step (invariant
 *  49). The panel field's bracket is different: the press that began this gesture blurred that
 *  field, so its burst is over, but the field closes the bracket only after awaiting its commit —
 *  joining it let that late close end this drag partway, and every later move became an undo step
 *  of its own. The typing bracket is closed now, and the tool gets one of its own. */
export function beginToolGesture(): void {
  if (insideTyping() && !app.textEdit) {
    titleTyping = false;
    endDocGesture();
  }
  beginDocGesture();
}

/** A tool's own `endGesture` (through `ToolContext`). A tool gesture inside the typing bracket —
 *  a character drag while editing on the canvas — opened nothing (`beginDocGesture` inside an open
 *  gesture is a no-op), so it must not close the bracket that the typing session owns. */
export function endToolGesture(): void {
  if (!insideTyping()) endDocGesture();
}

/** A stroke still landing is the newest edit. Undoing before it lands would
 * remove the previous edit and then lose redo. Never follow it into a new file. */
function moveHistory(direction: "undo" | "redo"): void {
  if (app.brushPending.length > 0) {
    const current = trackDocument();
    void brushChain.then(() => {
      if (current()) moveHistory(direction);
    });
    return;
  }
  leaveTextEdit(false);
  cancelToolGesture();
  // A panel drag owns the document until it lets go.
  if (insideUiGesture()) return;
  const back = direction === "undo";
  if (!(back ? canUndo : canRedo)(app.session.history)) return;
  discardToolDraft();
  setSession((back ? undoSession : redoSession)(app.session));
}

export function undo(): void {
  moveHistory("undo");
}

export function redo(): void {
  moveHistory("redo");
}

let documentEpoch = 0;
let fileRevision = 0;

/** Ordinary edits keep the same document, even though each edit creates a new Doc. */
export function trackDocument() {
  const epoch = documentEpoch;
  return () => epoch === documentEpoch;
}

/** Carry the saved snapshot through pickers and share retries. A rename or replacement
 * invalidates the destination, while edits stay dirty relative to this snapshot. */
export function captureSave() {
  const revision = ++fileRevision;
  const { doc, fileName, fileHandle } = app;
  return {
    doc,
    fileName,
    fileHandle,
    complete(name: string, handle: FileSystemFileHandle | null) {
      if (revision === fileRevision) markDocSaved(doc, name, handle);
    },
  };
}

export function replaceDocument(
  doc: Doc,
  fileName: string,
  handle: FileSystemFileHandle | null,
  saved: boolean,
): void {
  leaveTextEdit(false);
  cancelToolGesture();
  discardToolDraft();
  app.selection = [];
  app.propsOverride = null;
  app.overlay = null;
  setSession(newSession(doc, saved));
  app.currentLayerId = resolveLayerId(doc, null);
  app.enteredGroupId = null;
  app.nodeTarget = null;
  app.nodeSel = [];
  app.gradientMemory.clear();
  app.collapsedRows = {}; // another document's ids
  documentEpoch++;
  app.lastTransform = null;
  if (app.dialog === "offset") app.dialog = null;
  queuedPatch = null;
  queuedTarget = null;
  brushChain = Promise.resolve();
  fileRevision++;
  app.shareReady = null;
  app.confirm?.resolve(false);
  app.brushPending = [];
  app.fileName = fileName;
  app.fileHandle = handle;
  app.fitNonce++;
}

/** Document settings' Name (2026-09-30). Not an undo step: it names the file, not the drawing. A
 *  changed name drops the save-in-place link, so the next Save asks where to write the file under
 *  its new name, rather than overwriting the old file and taking the old name back from it. */
export function renameDocument(name: string): void {
  const next = svgFileName(name);
  if (next === app.fileName) return;
  fileRevision++;
  app.fileName = next;
  app.fileHandle = null;
}

export function markDocSaved(
  doc: Doc,
  fileName: string,
  handle: FileSystemFileHandle | null,
): void {
  setSession(markSaved(app.session, doc));
  app.fileName = fileName;
  app.fileHandle = handle;
}

/** Map a `deliverFile` result onto notices, the dirty marker and the fresh-tap dialog.
 *
 *  **A completed sheet clears the dirty marker, and the wording never says "Saved"** (spec M13 §6).
 *  The sheet completing does not prove the file reached Files — AirDrop, Messages and Copy complete
 *  it too, and iPadOS reports nothing about which. Treating it as saved is the lesser evil: the
 *  alternative is a dirty dot that no action on iPad can ever clear, which teaches people to ignore
 *  it and never retires the autosave warning either. The honest wording is the price of that, and
 *  it is not optional. */
export function reportDelivery(
  result: DeliverResult,
  { file, note, onSaved }: Omit<ShareReadyRequest, "error">,
): void {
  const tail = note ? ` — ${note}` : "";
  switch (result.kind) {
    case "shared":
      onSaved?.();
      notify("info", `Sent ${file.name} to the share sheet${tail}.`);
      return;
    case "downloaded":
      onSaved?.();
      notify("info", `Downloaded ${file.name}${tail}.`);
      return;
    case "dismissed":
      // Closing the sheet is a choice, not a failure, and nothing was saved.
      notify("info", `${file.name} was not saved — the share sheet was closed.`);
      return;
    case "ready":
      app.shareReady = { file, note, error: result.error, onSaved };
      return;
  }
}

/** The dialog's Save to Files… button. THIS tap is the fresh activation the direct attempt
 *  lacked, so `shareFile` must be called before anything awaits (spec M13 §4). */
export async function shareReadyRetry(): Promise<void> {
  const r = app.shareReady;
  if (!r) return;
  const out = await shareFile(r.file);
  if (app.shareReady !== r) return;
  if (out.outcome === "shared") {
    app.shareReady = null;
    reportDelivery({ kind: "shared" }, r);
    return;
  }

  app.shareReady = {
    ...r,
    error:
      out.outcome === "dismissed"
        ? ""
        : out.outcome === "needs-tap"
          ? "The browser refused to open the share sheet."
          : errorMessage(out.error),
  };
}

export function shareReadyDownload(): void {
  const r = app.shareReady;
  if (!r) return;
  app.shareReady = null;
  downloadBlob(r.file, r.file.name);
  reportDelivery({ kind: "downloaded" }, r);
}

export function shareReadyCancel(): void {
  app.shareReady = null;
}

export function setView(v: View): void {
  app.view = v;
}

export function setViewportSize(w: number, h: number): void {
  if (app.viewportSize.w !== w || app.viewportSize.h !== h) app.viewportSize = { w, h };
}

export function fitArtboard(keepRotation = true): void {
  const { w, h } = app.viewportSize;
  if (w <= 0 || h <= 0) return;
  const ab = app.doc.artboard;
  app.view = fitRect(
    { x: 0, y: 0, w: ab.w, h: ab.h },
    w,
    h,
    undefined,
    keepRotation ? viewAngle(app.view) : 0,
  );
}

export function zoomBy(factor: number): void {
  const { w, h } = app.viewportSize;
  app.view = zoomAt(app.view, { x: w / 2, y: h / 2 }, factor);
}

/** Turns the view to the next multiple of `step` in `dir`, about the viewport centre (spec M24
 *  §6.2). The same view object when the angle would not change. */
export function rotateViewStep(step: number, dir: 1 | -1): void {
  const { w, h } = app.viewportSize;
  const a = viewAngle(app.view);
  const next = steppedRotation(a, step, dir);
  if (next === a) return;
  app.view = rotateAt(app.view, { x: w / 2, y: h / 2 }, next - a);
}

/** Back to upright about the viewport centre (spec M24 §6.2). */
export function resetRotation(): void {
  const { w, h } = app.viewportSize;
  const a = viewAngle(app.view);
  if (a === 0) return;
  app.view = rotateAt(app.view, { x: w / 2, y: h / 2 }, -a);
}

export function zoomTo(zoom: number): void {
  zoomBy(zoom / app.view.zoom);
}

let noticeSeq = 0;

export function notify(kind: Notice["kind"], text: string): void {
  const id = ++noticeSeq;
  app.notices = [...app.notices, { id, kind, text }];
  // Errors stay until dismissed; info fades on its own.
  if (kind === "info") setTimeout(() => dismissNotice(id), 6000);
}

export function dismissNotice(id: number): void {
  app.notices = app.notices.filter((n) => n.id !== id);
}

/** In-app replacement for window.confirm (native dialogs block the page and browser automation). */
/** Unsaved changes, counting a brush stroke still landing: it is not in the document yet, but it
 *  will be, and replacing the document drops it (review L5, 2026-10-17). */
export function hasUnsavedWork(): boolean {
  return app.dirty || app.brushPending.length > 0;
}

export function askConfirm(text: string, confirmLabel: string): Promise<boolean> {
  if (app.confirm) return Promise.resolve(false);
  return new Promise((resolve) => {
    app.confirm = {
      text,
      confirmLabel,
      resolve: (ok) => {
        app.confirm = null;
        resolve(ok);
      },
    };
  });
}

// ----- selection, tools, preferences -----

/** `pruneSelection` returns `ids` itself when nothing was filtered, but callers pass fresh array
 *  literals (`setSelection([id])`), so two calls with the same ids would otherwise look like a
 *  change. Comparing content here
 *  keeps `app.selection` — and so the settle hook below — stable across a no-op reselect. */
function sameSelection(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export function setSelection(ids: readonly string[]): void {
  let pruned = pruneSelection(app.doc, ids);
  // Before `clearSubSelections`: `beginTextEdit` itself selects exactly the edited title, which
  // must neither end the session nor lose the `charSel` it derives (spec M22 §3).
  const edit = app.textEdit;
  if (edit && !(pruned.length === 1 && pruned[0] === edit.id)) {
    leaveTextEdit();
    // Leaving with an empty field removes the title, which may be among the ids asked for.
    pruned = pruneSelection(app.doc, ids);
  }
  const wasEmpty = app.selection.length === 0;
  const before = app.selection;
  app.selection = sameSelection(pruned, before) ? before : pruned;
  if (app.selection !== before) {
    clearSubSelections();
    toolSettle?.();
  }
  syncPropsOverride(wasEmpty);
  // The layer of the last selected object becomes current (spec M3a §2).
  const last = app.selection[app.selection.length - 1];
  const found = last === undefined ? null : findNode(app.doc, last);
  if (found && found.layer.id !== app.currentLayerId) app.currentLayerId = found.layer.id;
}

export function setCurrentLayer(id: string): void {
  app.currentLayerId = resolveLayerId(app.doc, id);
}

/** Set once by `tools/context.ts`: finishes a tool that still holds a draft (spec M4b §3). The
 *  store can't import the registry itself without a cycle through the tool context. */
let finishActiveTool: (() => void) | null = null;

export function registerToolFinish(fn: (() => void) | null): void {
  finishActiveTool = fn;
}

/** Set once by `tools/context.ts`: the newly active tool may want to reset its own state (spec
 *  M14 §5, plan ruling 1). */
let toolActivate: (() => void) | null = null;

export function registerToolActivate(fn: (() => void) | null): void {
  toolActivate = fn;
}

export function setTool(id: ToolId): void {
  if (app.toolId === id) return;
  // The Text tool is where editing lives (the Select tool's double-click switches to it); any
  // other tool ends the session (spec M22 §3).
  if (id !== "text") leaveTextEdit();
  finishActiveTool?.();
  app.toolId = id;
  app.overlay = null;
  app.hoverCursor = null;
  toolActivate?.();
}

export function setHoverCursor(c: string | null): void {
  if (app.hoverCursor !== c) app.hoverCursor = c;
}

export function setOverlay(o: Overlay): void {
  app.overlay = o;
}

export function setDock(key: keyof DockState, latch: Latch): void {
  app.dock = { ...app.dock, [key]: latch };
}

/** The dock's own contribution. Everything it turns on is latched by definition — `Canvas.svelte`
 *  combines this with the physical keys and decides `shiftLatched` from both. */
export function dockMods(): Mods {
  return {
    shift: latchOn(app.dock.shift),
    alt: latchOn(app.dock.alt),
    shiftLatched: latchOn(app.dock.shift),
  };
}

/** A properties-panel section's collapse (spec M10e §1). Prefs, not session state: it is a view
 *  preference, not document data, so it is neither saved in the file nor undoable. */
export function toggleSection(id: SectionId): void {
  const closed = app.prefs.closedSections;
  setPrefs({
    ...app.prefs,
    closedSections: closed.includes(id) ? closed.filter((s) => s !== id) : [...closed, id],
  });
}

export function setPrefs(p: Prefs): void {
  const clean = sanitizePrefs(p);
  app.prefs = clean;
  savePrefs(clean);
}

/** Whether Properties has anything to say: a selection, or the Brush tool, whose settings live
 *  there and which never selects. The sidebar and the header toggle both read this. */
export function propsHasContent(): boolean {
  return app.selection.length > 0 || app.toolId === "brush";
}

/** The Properties panel's header chevron (spec M8 §5). It records the opposite of what is showing,
 *  and every path that assigns the selection drops it again when the selection's emptiness flips.
 *  Unlike `prefs.dockExpanded`, this never returns to `null` by toggling: "undecided" is the state
 *  the content puts it in, not one the user can ask for. Both override values agree with `null`
 *  in the state a click can reach them from: `propsOpen(false, c) === propsOpen(null, c)` only when
 *  `c` is false, and an override is set only from what is showing, so it always flips the view. */
export function togglePropsPanel(): void {
  app.propsOverride = !propsOpen(app.propsOverride, propsHasContent());
}

export function setPolygonPrefs(patch: Partial<PolygonPrefs>): void {
  setPrefs({ ...app.prefs, polygon: { ...app.prefs.polygon, ...patch } });
}

export function setBrushPrefs(patch: Partial<BrushPrefs>): void {
  const cur = app.prefs.brush;
  const next: BrushPrefs = { ...cur, ...patch };
  if (patch.size !== undefined) next.size = clampSize(patch.size);
  if (patch.pressure !== undefined) next.pressure = clampPress(patch.pressure);
  if (patch.stream !== undefined) next.stream = clampPercent(patch.stream, cur.stream);
  if (patch.smooth !== undefined) next.smooth = clampPercent(patch.smooth, cur.smooth);
  setPrefs({ ...app.prefs, brush: next });
}

export function toggleSnap(): void {
  setPrefs({ ...app.prefs, snap: !app.prefs.snap });
}

// ----- selection actions (keyboard, top bar, context menu) -----

/** Document settings' Apply (spec M23 §3). Settles any running tool first, as every store edit
 *  does (invariant 15, review M7: a Warp session left open folded the artboard change into its
 *  step, and its next cage drag put the old artboard back). One commit, so one undo step: the
 *  background and the size change together. */
export type DocSize =
  { mode: "extend"; w: number; h: number; ax: Anchor; ay: Anchor } | { mode: "scale"; k: number };

export function applyDocumentSize(size: DocSize, background: Paint | null): boolean {
  cancelActiveGesture();
  // A pen draft is in the old page's coordinates: finish it first, so the resize moves or scales
  // it with everything else (review M1, 2026-10-17).
  finishActiveTool?.();
  if (size.mode === "scale") {
    const reason = scaleRefusal(app.doc, size.k);
    if (reason) {
      notify("error", `Document size — ${reason}.`);
      return false;
    }
  }
  const { w, h } = app.doc.artboard;
  const painted = setArtboard(app.doc, { w, h, background });
  if (size.mode === "scale") {
    const scaled = scaleDrawing(painted, size.k);
    if (outOfRange(scaled)) {
      notify("error", `Document size — scaling by ${size.k}× would put the drawing out of range.`);
      return false;
    }
    // Remembered gradients are at the old scale (invariant 46); restoring one would be the wrong size.
    if (scaled !== painted) app.gradientMemory.clear();
    commitDoc(scaled);
  } else {
    const extended = extendCanvas(painted, size.w, size.h, size.ax, size.ay);
    if (
      extended.layers !== painted.layers &&
      extended.layers.some((l) => l.children.some((n) => n.transform.some(exceedsLimit)))
    ) {
      notify("error", "Document size — moving the drawing would put it out of range.");
      return false;
    }
    commitDoc(extended);
  }
  return true;
}

export function deleteSelection(): void {
  cancelActiveGesture();
  if (app.selection.length > 0) commitDoc(deleteNodes(app.doc, app.selection));
}

export function rememberTransform(op: RepeatTransform): void {
  app.lastTransform = op;
}

function transformSelection(op: RepeatTransform): void {
  const ids = app.selection;
  if (!ids.length) return;
  const before = app.doc;
  const result = repeatOn(before, ids, op);
  if (result.doc === before) return;
  if (
    result.ids.some((id) => {
      const node = findNode(result.doc, id)?.node;
      return (
        node && (op.kind === "resize" ? nodeOutOfRange(node) : node.transform.some(exceedsLimit))
      );
    })
  ) {
    notify("info", "That transformation would put the drawing out of range.");
    return;
  }
  commitDoc(result.doc);
  if (result.ids !== ids) setSelection(result.ids);
  rememberTransform(op);
  if (op.kind === "resize" && droppedTitle(before, result.doc, ids))
    notify("info", "Resizing one axis made the text no longer editable — undo to keep it.");
}

export function repeatLastTransform(): void {
  cancelActiveGesture();
  if (!app.lastTransform || !app.selection.length)
    return notify("info", "Select an object and make a transformation first.");
  transformSelection(app.lastTransform);
}

export function duplicateSelection(): void {
  cancelActiveGesture();
  transformSelection({ kind: "move", dx: 10, dy: 10, copy: true });
}

export function nudgeSelection(dx: number, dy: number): void {
  cancelActiveGesture();
  transformSelection({ kind: "move", dx, dy });
}

export function convertSelectionToPath(): void {
  cancelActiveGesture();
  commitDoc(convertToPath(app.doc, app.selection));
}

/** Flip horizontal (⇧H) / vertical (⇧V), 2026-09-28: mirrors the selection about its own centre,
 *  as a transform, one undo step (`flipNodes`). */
export function flipSelection(axis: FlipAxis): void {
  cancelActiveGesture();
  if (app.selection.length === 0) return;
  transformSelection({ kind: "flip", axis });
}

/** Align (spec M19): several selected objects to their bounds, a single one to the artboard. */
export function alignSelection(op: AlignOp): void {
  cancelActiveGesture();
  if (app.selection.length === 0) return;
  commitDoc(alignNodes(app.doc, app.selection, op));
}

/** Distribute (spec M19): equal gaps between three or more selected objects. */
export function distributeSelection(axis: DistributeAxis): void {
  cancelActiveGesture();
  if (alignTargetCount(app.doc, app.selection) < 3) return;
  commitDoc(distributeNodes(app.doc, app.selection, axis));
}

export function flattenSelection(): void {
  cancelActiveGesture();
  const kept = flattenSkips(app.doc, app.selection);
  commitDoc(flattenTransform(app.doc, app.selection));
  if (kept > 0) {
    notify(
      "info",
      `Flatten transform left ${kept === 1 ? "a stroked shape" : `${kept} stroked shapes`} as ${kept === 1 ? "it was" : "they were"}: a stretched or skewed stroke can't be baked into one width.`,
    );
  }
}

export function setSelectionRectRadius(rx: number): void {
  cancelActiveGesture();
  commitDoc(setRectRadius(app.doc, app.selection, rx));
}

export function setSelectionPolygon(patch: PolygonPatch): void {
  cancelActiveGesture();
  commitDoc(setPolygon(app.doc, app.selection, patch));
}

/** Merges a style patch into the defaults for new shapes. Spec M15 §2: new shapes are drawn flat,
 *  so a gradient paint never reaches the preferences — the default colour is left as it was. */
function rememberStyle(patch: Partial<Style>): void {
  const { fill, stroke, ...rest } = patch;
  const flat: Partial<FlatStyle> = { ...rest };
  if (fill !== undefined && !isGradient(fill)) flat.fill = fill;
  if (stroke !== undefined && !isGradient(stroke)) flat.stroke = stroke;
  setPrefs({ ...app.prefs, style: { ...app.prefs.style, ...flat } });
}

/** With nothing selected, style edits change the defaults for new shapes. With a selection they
 *  change it AND become the defaults (2026-09-28): the last style you set is what you draw next,
 *  as in Illustrator and Affinity. Only an edit counts — selecting alone never touches them. */
export function setSelectionStyle(patch: Partial<Style>): void {
  cancelActiveGesture();
  if (app.selection.length > 0) commitDoc(setStyle(app.doc, app.selection, patch));
  rememberStyle(patch);
}

/** Fill or Stroke "On" (review M23): the shapes with no paint in `slot` get `paint`; the others
 *  keep theirs. */
export function enableSelectionPaint(slot: PaintSlot, paint: Paint): void {
  cancelActiveGesture();
  if (app.selection.length > 0) commitDoc(enablePaint(app.doc, app.selection, slot, paint));
  rememberStyle({ [slot]: paint });
}

export function setGradientTarget(which: PaintSlot): void {
  app.gradientTarget = which;
}

/** Sets the kind the Gradient tool draws next and, with a selection, converts the target paint's
 *  gradients of the other kind to it — one undo step (spec M16 §5, the Type row). Converting is a
 *  no-op edit when the selection has nothing to convert, so `commitDoc` records no history then
 *  (invariant 1). The conversion consults `gradientMemory` (a gradient stashed by an EARLIER call,
 *  restoring it instead of rebuilding a fresh default) before this call's own gradients are
 *  stashed — stashing first would overwrite the very memory this call needs to read, which is what
 *  turned a Radial→Linear→Radial round trip's ellipse into a circle (fix M16). */
export function setGradientType(kind: GradientKind): void {
  cancelActiveGesture();
  app.gradientType = kind;
  if (app.selection.length > 0) {
    const toStash = gradientsToRemember(app.doc, app.selection, app.gradientTarget);
    const next = convertGradients(app.doc, app.selection, app.gradientTarget, kind, (id) =>
      app.gradientMemory.get(`${id}:${app.gradientTarget}`),
    );
    for (const [id, r] of toStash) {
      if (r.g.kind !== kind) app.gradientMemory.set(`${id}:${app.gradientTarget}`, r);
    }
    commitDoc(next);
  }
}

export function setGradientStop(
  pick: { id: string; stop: StopEnd; which: PaintSlot } | null,
): void {
  app.gradientStop = pick;
}

/** Drops the memory entries a committed Gradient-tool draw or knob/line drag makes stale (fix M16
 *  review finding 1a): once a NEWER gradient is on a shape, the older one its paint gave up on an
 *  EARLIER Flat/Type conversion must not outlive it in `gradientMemory`, or switching Type back
 *  later would resurrect that older gradient instead of the one just drawn. Forgetting a key with
 *  no entry is harmless, so callers need not check first.
 *
 *  Memory is keyed by LEAF shape id — `gradientsToRemember`/`convertGradients` descend into groups
 *  via `mapShapesWorld`, and stash under each leaf's own id, never the group's — so an id here that
 *  names a GROUP must be expanded to the shapes it repainted, or forgetting the group's own key is
 *  a no-op and every leaf's stale memory survives (fix M16 final review finding 1). `shapesOf`
 *  (`doc/tree.ts`) is the same expansion `mapShapesWorld` itself is built on. */
export function forgetGradients(ids: readonly string[], which: PaintSlot): void {
  for (const id of ids) {
    app.gradientMemory.delete(`${id}:${which}`);
    const found = findNode(app.doc, id);
    if (found) {
      for (const s of shapesOf(found.node)) app.gradientMemory.delete(`${s.id}:${which}`);
    }
  }
}

/** Every gradient about to be discarded — Flat drops any kind, Linear/Radial drops the other kind
 *  — is stashed for a LATER call to restore, but only after this call's own conversion has read
 *  whatever an earlier call left there (fix M16; see `setGradientType`'s comment — the two must
 *  not be interleaved, or a round trip in one call would overwrite the memory it needs). A
 *  gradient already of the requested kind is left out, so it can't overwrite a better memory. */
export function setSelectionPaintKind(which: PaintSlot, kind: "flat" | GradientKind): void {
  cancelActiveGesture();
  if (app.selection.length === 0) return;
  const toStash = gradientsToRemember(app.doc, app.selection, which);
  const next = setPaintKind(app.doc, app.selection, which, kind, (id) =>
    app.gradientMemory.get(`${id}:${which}`),
  );
  for (const [id, r] of toStash) {
    if (kind === "flat" || r.g.kind !== kind) app.gradientMemory.set(`${id}:${which}`, r);
  }
  commitDoc(next);
}

export function setSelectionGradientStop(which: PaintSlot, stop: StopEnd, paint: Paint): void {
  cancelActiveGesture();
  if (app.selection.length === 0) return;
  commitDoc(applyGradientStop(app.doc, app.selection, which, stop, paint));
}

/** Spec M17 §5: the Midpoint row. Its slider brackets a drag in `beginDocGesture`/`endDocGesture`
 *  (invariant 42), so the per-`input` commits here collapse into one undo step. */
export function setSelectionGradientMid(which: PaintSlot, mid: number): void {
  cancelActiveGesture();
  if (app.selection.length === 0) return;
  commitDoc(applyGradientMid(app.doc, app.selection, which, mid));
}

/** Spec M18 §4: the Midpoint row's Auto toggle. Off seeds the current mix, so nothing visibly
 *  changes; on drops the custom colours. One commit, one undo step. */
export function setSelectionGradientMidAuto(which: PaintSlot, auto: boolean): void {
  cancelActiveGesture();
  if (app.selection.length === 0) return;
  commitDoc(applyGradientMidAuto(app.doc, app.selection, which, auto));
}

export function applyGeometry(field: GeometryField, value: number): void {
  cancelActiveGesture();
  const op = geometryTransform(app.doc, app.selection, field, value);
  if (!op) return;
  const before = app.doc;
  const base = insideUiGesture() ? app.session.gestureBase : null;
  transformSelection(op);
  // A number-field scrub sends many absolute values. Repeat the entire
  // gesture, not the last one-pixel step before release.
  if (base && before !== app.doc) {
    const full = geometryTransform(base, app.selection, field, value);
    if (full) rememberTransform(full);
  }
}

/** Paper loads on demand. Check and apply the result in the same turn so a later
 * pointer-down cannot slip between validation and commit. */
function geometryCommand<Args extends unknown[], Result>(
  labelFor: (...args: Args) => string,
  compute: (doc: Doc, ids: readonly string[], ...args: Args) => Promise<Result>,
  apply: (result: Result, ids: readonly string[], ...args: Args) => void,
) {
  let running = false;
  return async (...args: Args): Promise<void> => {
    if (running) return;
    running = true;
    try {
      cancelActiveGesture();
      const before = app.doc;
      const ids = app.selection;
      const current = trackDocument();
      const label = labelFor(...args);
      let result: Result;
      try {
        result = await compute(before, ids, ...args);
      } catch (error) {
        if (current() && error instanceof RangeError)
          return notify("info", `${label} — ${error.message}`);
        // The browser caches failed module imports until reload.
        if (current())
          notify(
            "error",
            `${label} — the operation could not load. Check your connection, then reload the page.`,
          );
        return;
      }
      if (!current()) return;
      if (app.doc !== before || gestureCancel || app.session.gestureBase !== null) {
        notify("info", `${label} — the document changed while it loaded; try again.`);
        return;
      }
      apply(result, ids, ...args);
    } finally {
      running = false;
    }
  };
}

export const strokeToPath = geometryCommand(
  () => "Stroke to path",
  expandStrokes,
  (doc, ids) => {
    forgetGradients(ids, "fill");
    forgetGradients(ids, "stroke");
    commitDoc(doc);
    if (app.nodeTarget && ids.includes(app.nodeTarget)) setNodeSel([]);
  },
);

export const booleanSelection = geometryCommand(
  (op: BoolOp) => BOOL_LABEL[op],
  booleanShapes,
  (out, ids, op) => {
    if (out.kind === "refused")
      return notify("info", `${BOOL_LABEL[op]} — ${BOOL_REASON[out.why]}`);
    if (out.kind === "empty") return notify("info", `${BOOL_LABEL[op]} left nothing.`);
    const keepResult = app.selection === ids;
    commitDoc(out.doc);
    // The result reuses an id with different nodes. Preserve unrelated node edits.
    if (app.nodeTarget === out.id) setNodeSel([]);
    if (keepResult) setSelection([out.id]);
  },
);

/** Spec (M11) §5. */
export function subdivideSelectionNodes(): void {
  cancelActiveGesture();
  const why = pathOpRefusal(app.doc, app.selection, "subdivide");
  if (why) return notify("info", `${PATH_LABEL.subdivide} — ${why}`);
  commitDoc(subdivideSelection(app.doc, app.selection));
  // Subdivide renumbers every subpath's nodes (i → 2i), so a stale node selection would land on
  // different nodes rather than being dropped — setSession's pruning only checks the index is in
  // range, not that it still names the same node.
  setNodeSel([]);
}

/** Spec (M11) §4. */
export function reverseSelectionDirection(): void {
  cancelActiveGesture();
  const why = pathOpRefusal(app.doc, app.selection, "reverse");
  if (why) return notify("info", `${PATH_LABEL.reverse} — ${why}`);
  commitDoc(reverseSelection(app.doc, app.selection));
  // Reverse inverts each subpath's node order, so a stale node selection would land on different
  // nodes rather than being dropped — setSession's pruning only checks the index is in range, not
  // that it still names the same node.
  setNodeSel([]);
}

/** Spec (M11) §3. */
export function breakApartSelection(): void {
  cancelActiveGesture();
  const why = pathOpRefusal(app.doc, app.selection, "breakApart");
  if (why) return notify("info", `${PATH_LABEL.breakApart} — ${why}`);
  const out = breakApart(app.doc, app.selection);
  commitDoc(out.doc);
  setSelection(out.ids);
}

/** Spec (M11) §3. */
export function combineSelection(): void {
  cancelActiveGesture();
  const why = pathOpRefusal(app.doc, app.selection, "combine");
  if (why) return notify("info", `${PATH_LABEL.combine} — ${why}`);
  const out = combine(app.doc, app.selection);
  if (!out) return notify("info", `${PATH_LABEL.combine} — nothing to combine.`);
  commitDoc(out.doc);
  setNodeSel([]);
  setSelection([out.id]);
}

export const simplifySelection = geometryCommand(
  () => PATH_LABEL.simplify,
  simplifyShapes,
  (out, ids) => {
    if (out.kind === "refused") return notify("info", `${PATH_LABEL.simplify} — ${out.why}`);
    if (out.kind === "none") return notify("info", `${PATH_LABEL.simplify} — nothing to remove.`);
    commitDoc(out.doc);
    if (app.nodeTarget && ids.includes(app.nodeTarget)) setNodeSel([]);
    notify("info", `Simplified — ${out.before} nodes → ${out.after}.`);
  },
);

/** Spec (M6) §2–§4. These change no document, but a selection that moves under a running drag is
 *  the hazard invariant 15 exists for, so the gesture is cancelled first. */
export function selectAll(): void {
  cancelActiveGesture();
  setSelection(allIds(app.doc, app.enteredGroupId));
}

export function invertSelection(): void {
  cancelActiveGesture();
  setSelection(invertIds(app.doc, app.selection, app.enteredGroupId));
}

/** Escape does this too, but Escape is a keyboard: the modifier dock exists for devices that have
 *  none, and with Shift latched a tap on empty canvas is the only other route. This is the one that
 *  always works. */
export function deselectAll(): void {
  cancelActiveGesture();
  setSelection([]);
}

export function selectSame(field: MatchField): void {
  cancelActiveGesture();
  setSelection(sameIds(app.doc, app.selection, app.enteredGroupId, field));
}

// ----- clipboard (spec M2b §2) -----

/** Our last copy, used to recognise repeated pastes and as the fallback when the system
 *  clipboard can't be read. Nothing renders it, so it isn't reactive. */
let clip: Clip | null = null;

/** The canvas viewport in document coordinates. */
export function visibleDocBox(): Box {
  return visibleDocBoxOf(app.view, app.viewportSize.w, app.viewportSize.h);
}

// ----- PNG export (spec M12) -----

/** Spec (M12) §3–§6. Builds the SVG for a region and hands it to the rasteriser.
 *
 *  This reads the document but never edits it, so it needs no `cancelActiveGesture()` — nothing it
 *  does can be clobbered by, or clobber, a running tool drag. */
async function pngFor(
  region: ExportRegion,
  scale: number,
  transparent: boolean,
): Promise<{ blob: Blob; w: number; h: number } | string> {
  const doc = app.doc;
  const ids = app.selection;
  const box = exportBox(doc, region, ids);
  const why = exportRefusal(box, scale);
  // `!box` only narrows the type for the `exportSize(box, …)` below — `exportRefusal(null, …)`
  // always returns a string, so `why` alone already covers the null case; `?? "nothing to export"`
  // is dead in practice, not a second way this can fail.
  if (why || !box) return why ?? "nothing to export";
  const { w, h } = exportSize(box, scale);
  const picked = region === "selection" ? filterToSelection(doc, ids) : doc;
  const source = transparent
    ? { ...picked, artboard: { ...picked.artboard, background: null } }
    : picked;
  const blob = await rasterise(serializeDoc(source, box), w, h);
  return { blob, w, h };
}

/** `live` is the dialog's: it turns false on Cancel/close, and a render that finishes after that
 *  is discarded — not delivered, not reported (the user already said no). */
export async function exportPng(
  region: ExportRegion,
  scale: number,
  transparent: boolean,
  opts: { live?: () => boolean } = {},
): Promise<void> {
  try {
    const out = await pngFor(region, scale, transparent);
    if (opts.live && !opts.live()) return;
    if (typeof out === "string") return notify("info", `Export PNG — ${out}`);
    const name = pngFileName(app.fileName);
    if (saveToFilesAvailable()) {
      const file = new File([out.blob], name, { type: "image/png" });
      // `tryDirect: false`: rasterising awaited `img.decode()`, so the tap that opened the dialog
      // is long gone and a direct share would only earn a NotAllowedError (spec M13 §4).
      const r = await deliverFile(file, { tryDirect: false });
      reportDelivery(r, { file, note: `${out.w} × ${out.h}` });
      return;
    }
    const saved = await writePngFile(out.blob, name);
    // A null name is the user cancelling the picker, which is not a failure and says nothing.
    if (saved) notify("info", `Exported ${saved} — ${out.w} × ${out.h}.`);
  } catch (err) {
    notify("error", `Export PNG — ${errorMessage(err)}`);
  }
}

/** Spec (M12) §8. The whole artboard at 1×, with its background — the clipboard has no dialog.
 *
 *  Everything up to `writeClipboardPng` must stay synchronous: that call has to happen inside the
 *  click's user activation for Safari to allow it, which is the whole reason the blob is handed
 *  over as a PENDING promise rather than awaited first. `pngFor` (which itself awaits
 *  `img.decode()`) is started but never awaited here — only its returned promise, still settling,
 *  is passed on. */
export async function copyPng(): Promise<void> {
  const box = exportBox(app.doc, "artboard", app.selection);
  const why = exportRefusal(box, 1);
  if (why || !box) return notify("info", `Copy as PNG — ${why ?? "nothing to export"}`);
  const { w, h } = exportSize(box, 1);
  const pending = pngFor("artboard", 1, false).then((out) =>
    typeof out === "string" ? Promise.reject(new Error(out)) : out.blob,
  );
  const ok = await writeClipboardPng(pending);
  if (ok) return notify("info", `Copied ${w} × ${h} to the clipboard.`);
  // The render can fail as well as the clipboard; blaming the clipboard for it pointed at the
  // wrong fix (review L8).
  const rendered = await pending.then(
    () => null,
    (e: unknown) => errorMessage(e),
  );
  notify(
    "error",
    rendered !== null
      ? `Copy as PNG — the picture could not be made: ${rendered}`
      : "Copy as PNG — this browser refused the clipboard. Use File ▸ Export PNG… instead.",
  );
}

/** Returns the SVG text for the system clipboard, or null when nothing is selected. */
export function copySelection(): string | null {
  cancelActiveGesture();
  const text = clipboardText(app.doc, app.selection);
  if (text !== null) clip = { text, pastes: 0 };
  return text;
}

export function cutSelection(): string | null {
  const text = copySelection();
  if (text !== null) commitDoc(deleteNodes(app.doc, app.selection));
  return text;
}

/** One undo step; selects what was pasted. */
export function pasteText(text: string): void {
  cancelActiveGesture();
  const r = planPaste(app.doc, text, clip, visibleDocBox(), app.currentLayerId);
  if (isPasteError(r)) {
    notify("error", r.error);
    return;
  }
  clip = r.clip;
  commitDoc(r.doc);
  setSelection(r.ids);
  if (r.dropped.length > 0) {
    notify("info", `Some content was not imported: ${r.dropped.join(", ")}`);
  }
}

/** File ▸ Import SVG… and a file dropped on the canvas (2026-09-30): the file's drawing goes into
 *  the current layer through the paste plan — centred in the view, one undo step, selected, with
 *  anything unsupported reported. The in-app clipboard is left alone: an import is not a paste of
 *  our own copy, so it neither cascades nor resets the next paste's cascade. */
export function importSvgText(text: string): void {
  cancelActiveGesture();
  const r = planPaste(app.doc, text, clip, visibleDocBox(), app.currentLayerId, "file");
  if (isPasteError(r)) {
    notify("error", r.error);
    return;
  }
  commitDoc(r.doc);
  setSelection(r.ids);
  if (r.dropped.length > 0) {
    notify("info", `Some content was not imported: ${r.dropped.join(", ")}`);
  }
}

/** For buttons and menu items. Keyboard paste uses the window `paste` event instead. */
export async function pasteFromClipboard(): Promise<void> {
  cancelActiveGesture();
  const current = trackDocument();
  const system = await readClipboardText();
  if (!current()) return;
  if (system !== null && looksLikeSvg(system)) return pasteText(system);
  if (clip) return pasteText(clip.text);
  if (system !== null) return pasteText(system);
  notify("info", "Nothing to paste.");
}

/** For buttons and menu items: a failed system write is silent — the in-app copy still works. */
export function copyToSystem(): void {
  const text = copySelection();
  if (text !== null) void writeClipboardText(text);
}

export function cutToSystem(): void {
  const text = cutSelection();
  if (text !== null) void writeClipboardText(text);
}

// ----- layers, objects and z-order (spec M3a §4) -----

export function addLayerAboveCurrent(): void {
  cancelActiveGesture();
  const r = addLayer(app.doc, app.currentLayerId);
  commitDoc(r.doc);
  app.currentLayerId = r.id;
}

export async function deleteCurrentLayer(): Promise<void> {
  cancelActiveGesture();
  const layer = app.doc.layers.find((l) => l.id === app.currentLayerId);
  if (!layer || app.doc.layers.length <= 1) return;
  const n = layer.children.length;
  if (n > 0) {
    const what = `${n} ${n === 1 ? "object" : "objects"}`;
    if (!(await askConfirm(`Delete layer “${layer.name}” and its ${what}?`, "Delete"))) return;
  }
  if (!app.doc.layers.includes(layer)) return;
  cancelActiveGesture();
  commitDoc(deleteLayer(app.doc, layer.id));
}

export function renameLayerById(id: string, name: string): void {
  cancelActiveGesture();
  commitDoc(renameLayer(app.doc, id, name));
}

/** Spec M9 §6. A hidden or locked node cannot be selected, so these two are reached from its row
 *  in the Layers panel — which is why that row's own buttons stay live while the row is blocked. */
export function toggleNodeVisible(id: string): void {
  cancelActiveGesture();
  const found = findNode(app.doc, id);
  if (found) commitDoc(setNodeHidden(app.doc, [id], !isHidden(found.node)));
}

export function toggleNodeLocked(id: string): void {
  cancelActiveGesture();
  const found = findNode(app.doc, id);
  if (found) commitDoc(setNodeLocked(app.doc, [id], !isLocked(found.node)));
}

export function toggleLayerVisible(id: string): void {
  cancelActiveGesture();
  const layer = app.doc.layers.find((l) => l.id === id);
  if (layer) commitDoc(setLayerVisible(app.doc, id, !layer.visible));
}

export function toggleLayerLocked(id: string): void {
  cancelActiveGesture();
  const layer = app.doc.layers.find((l) => l.id === id);
  if (layer) commitDoc(setLayerLocked(app.doc, id, !layer.locked));
}

export function moveLayerTo(id: string, index: number): void {
  cancelActiveGesture();
  commitDoc(moveLayer(app.doc, id, index));
}

/** The moved objects become the selection (and so their new layer becomes current). */
export function moveNodesTo(ids: readonly string[], parentId: string, index: number): void {
  cancelActiveGesture();
  const layerId = app.doc.layers.some((l) => l.id === parentId)
    ? parentId
    : findNode(app.doc, parentId)?.layer.id;
  if (layerId === undefined || layerBlock(app.doc, layerId)) return;
  if (parentId !== layerId && blocked(app.doc, parentId)) return; // review M19, as `dropTarget`
  const next = moveNodes(app.doc, ids, parentId, index);
  if (next === app.doc) return;
  commitDoc(next);
  setSelection(ids);
}

export function renameNodeById(id: string, name: string): void {
  cancelActiveGesture();
  commitDoc(renameNode(app.doc, id, name));
}

/** A panel row tap: replace the selection, or toggle the row in it. */
export function selectFromPanel(id: string, additive: boolean): void {
  cancelActiveGesture();
  if (!additive) {
    setSelection([id]);
  } else {
    setSelection(
      app.selection.includes(id) ? app.selection.filter((s) => s !== id) : [...app.selection, id],
    );
  }
  app.enteredGroupId = ancestorIds(app.doc, id).at(-1) ?? null;
}

export function bringSelectionForward(): void {
  cancelActiveGesture();
  commitDoc(bringForward(app.doc, app.selection));
}

export function sendSelectionBackward(): void {
  cancelActiveGesture();
  commitDoc(sendBackward(app.doc, app.selection));
}

export function bringSelectionToFront(): void {
  cancelActiveGesture();
  commitDoc(bringToFront(app.doc, app.selection));
}

export function sendSelectionToBack(): void {
  cancelActiveGesture();
  commitDoc(sendToBack(app.doc, app.selection));
}

// ----- groups (spec M3b §3, §4) -----

export function setEnteredGroup(id: string | null): void {
  app.enteredGroupId = id;
}

export function setNodeTarget(id: string | null): void {
  app.nodeTarget = id;
  app.nodeSel = [];
}

export function setNodeSel(refs: readonly NodeRef[]): void {
  app.nodeSel = refs;
}

/** The path being node-edited, or null when there isn't one. */
function targetPath(): PathShape | null {
  if (app.nodeTarget === null) return null;
  const found = findNode(app.doc, app.nodeTarget);
  return found && found.node.kind === "path" ? found.node : null;
}

export function moveSelectedNodes(dx: number, dy: number): void {
  cancelActiveGesture();
  const path = targetPath();
  if (!path || app.nodeSel.length === 0) return;
  commitDoc(mapNodes(app.doc, [path.id], () => movePathNodes(path, app.nodeSel, dx, dy)));
}

export function deleteSelectedNodes(): void {
  cancelActiveGesture();
  const path = targetPath();
  if (!path || app.nodeSel.length === 0) return;
  const next = deletePathNodes(path, app.nodeSel);
  if (next === path) return;
  if (next === null) {
    commitDoc(deleteNodes(app.doc, [path.id]));
    app.nodeTarget = null;
  } else {
    commitDoc(mapNodes(app.doc, [path.id], () => next));
  }
  app.nodeSel = [];
}

/** Opens the canvas context menu (2026-09-30: shared by right-click and the touch/Pencil long
 *  press). With the Select tool, the object under the point becomes the selection unless it is
 *  already part of it — a right-click on one member of a multi-selection acts on all of them. Only
 *  the Select and Node tools have a menu; returns whether it opened. `at` is in document space,
 *  `client` in window coordinates (where the menu is drawn). */
export function openContextMenu(
  at: Vec,
  client: { x: number; y: number },
  pointerType: string,
): boolean {
  if (!opensContextMenu(app.toolId)) return false;
  cancelActiveGesture();
  if (app.toolId === "select") {
    const tol = pointerTolerance(pointerType) / app.view.zoom;
    const hit = hitTest(app.doc, at, tol, app.enteredGroupId);
    if (hit && !app.selection.includes(hit.nodeId)) setSelection([hit.nodeId]);
  }
  app.contextMenu = { x: client.x, y: client.y };
  return true;
}

/** Whether Delete means "these nodes" rather than "this object": the Node tool with nodes selected.
 *  The one rule behind ⌫, the top bar's Delete and the Node section's Delete (touch has no ⌫). */
export function deletesNodes(): boolean {
  return app.toolId === "node" && app.nodeSel.length > 0;
}

/** Delete, routed like ⌫: the selected nodes in the Node tool, otherwise the selected objects. */
export function deleteSelectionOrNodes(): void {
  if (deletesNodes()) deleteSelectedNodes();
  else deleteSelection();
}

export function setSelectedNodeType(type: NodeType): void {
  cancelActiveGesture();
  const path = targetPath();
  if (!path || app.nodeSel.length === 0) return;
  commitDoc(mapNodes(app.doc, [path.id], () => setNodeType(path, app.nodeSel, type)));
}

export function closeTargetSubpath(sub: number): void {
  cancelActiveGesture();
  const path = targetPath();
  if (!path) return;
  commitDoc(mapNodes(app.doc, [path.id], () => closeSubpath(path, sub)));
}

/** Escape: leave the group one level at a time, and only then clear the selection. */
export function clearOrLeaveGroup(): void {
  cancelActiveGesture();
  // Spec M10 §6: a character is the innermost thing selected, so Escape lets it go first
  // (the same walk invariant 31 describes for node selection).
  if (app.charSel !== null) {
    app.charSel = null;
    return;
  }
  if (app.gradientStop !== null) {
    app.gradientStop = null;
    return;
  }
  if (app.toolId === "node" && app.nodeSel.length > 0) {
    app.nodeSel = [];
    return;
  }
  if (app.toolId === "node" && app.nodeTarget !== null) {
    app.nodeTarget = null;
    setTool("select");
    return;
  }
  const entered = app.enteredGroupId;
  if (entered === null) {
    if (app.selection.length > 0) {
      app.selection = [];
      syncPropsOverride(false);
    }
    return;
  }
  const above = ancestorIds(app.doc, entered);
  app.enteredGroupId = above.length > 0 ? above[above.length - 1] : null;
  setSelection([entered]);
}

export function groupSelection(): void {
  cancelActiveGesture();
  const r = groupNodes(app.doc, app.selection);
  if (r.id === null) return;
  commitDoc(r.doc);
  setSelection([r.id]);
}

export function ungroupSelection(): void {
  cancelActiveGesture();
  const r = ungroupNodes(app.doc, app.selection);
  if (r.doc === app.doc) return;
  commitDoc(r.doc);
  setSelection(r.ids);
}

export function setSelectionOpacity(value: number): void {
  cancelActiveGesture();
  // Remembered for new shapes either way, like the other style edits (2026-09-28).
  if (app.selection.length > 0) commitDoc(setNodeOpacity(app.doc, app.selection, value));
  rememberStyle({ opacity: value });
}

// ---------------------------------------------------------------------------
// Titles (spec M10). Outlining needs the font, which is a lazy-chunk load, so every one of these
// is async and follows M7's rule: capture the document before awaiting and refuse to commit if it
// moved meanwhile, and raise an **error** notice when the load fails, because a failed chunk fetch
// is cached by the browser's module map and only a reload clears it.
// ---------------------------------------------------------------------------

/** The font a new title gets, and what the picker last showed. Not saved, not undoable. */
let currentFontId = BUNDLED[0].id;

/** Bumped when a font is added, so the picker's `$derived` list actually recomputes. */
let fontsVersion = $state(0);
setFontRegistryListener(() => fontsVersion++);

export function fontsChangedTick(): number {
  return fontsVersion;
}

function defaultMeta(text: string): TextMeta {
  return {
    text,
    font: currentFontId,
    size: 96,
    letterSpacing: 0,
    lineHeight: 1.2,
    align: "left",
    seed: newSeed(),
    amounts: { rotate: 0, scale: 0, offset: 0, skew: 0 },
    overrides: {},
  };
}

/** True when the string needs shaping we cannot do (spec M10 §9) — refused, not drawn wrongly. */
function refuseUnshaped(text: string, quiet = false): boolean {
  if (!unshapedScript(text)) return false;
  if (!quiet) {
    notify(
      "error",
      "That script needs letter shaping this editor can't do yet — the glyphs would come out detached.",
    );
  }
  return true;
}

/** Loads the face a title asks for — font, weight and italic (spec M20 §3). */
async function withFont<T>(
  req: FaceRequest,
  run: (f: LoadedFont) => T,
  quiet = false,
): Promise<T | null> {
  try {
    return run(await loadFace(req));
  } catch (e) {
    // Four different causes, four different truths. Telling someone to reload when nothing was
    // ever downloaded — a session font from a previous session — is simply false, and a Google
    // face that couldn't be downloaded says so itself ("Couldn't download Lora — check your
    // connection"): the download is retried on the next attempt, no reload needed.
    const text =
      e instanceof Woff2Error || e instanceof FontUnavailableError || e instanceof FontDownloadError
        ? e.message
        : "The font couldn't be loaded. Reload the page and try again — a failed download is cached until you do.";
    // Quiet for a live keystroke (review M6): offline with an uncached weight, every keystroke
    // raised the same error. The burst's own commit reports it once.
    if (!quiet) notify("error", text);
    return null;
  }
}

/** Spec M21 §4. Strokes are chained so they land in drawing order; `documentEpoch` is bumped by
 *  `replaceDocument`, so a stroke drawn on a document that was since replaced never lands in the
 *  new one. A stroke INSERTS a node and never commits from a stale base, so the document moving
 *  during the await is harmless (invariant 15 does not apply). */
let brushChain: Promise<void> = Promise.resolve();

let brushFallbackWarned = false;

export function commitBrushStroke(outline: readonly Vec[]): Promise<void> {
  const epoch = documentEpoch;
  const zoom = app.view.zoom;
  const layerId = app.currentLayerId;
  const style = brushStyle(app.prefs.style);
  const pending = { outline: [...outline], fill: style.fill as Paint, opacity: style.opacity };
  app.brushPending = [...app.brushPending, pending];
  const land = async () => {
    try {
      // The copy, not the caller's array: this runs after the call has returned.
      const exact = outlineSubpath(pending.outline);
      if (!exact || polygonArea(pending.outline) < 1e-6) return;
      let subpaths: Subpath[];
      try {
        subpaths = await simplifyOf([exact], brushTolerance(zoom));
      } catch {
        subpaths = [exact];
        if (!brushFallbackWarned) {
          brushFallbackWarned = true;
          notify(
            "error",
            "Brush — the simplifier could not load, so strokes are kept unsimplified (heavier files). Check your connection, then reload the page.",
          );
        }
      }
      if (epoch !== documentEpoch) return;
      if (subpaths.reduce((n, s) => n + s.nodes.length, 0) < 2) return;
      const target = app.doc.layers.some((l) => l.id === layerId) ? layerId : app.currentLayerId;
      const block = layerBlock(app.doc, target);
      if (block) {
        notify("info", blockMessage(block, "draw"));
        return;
      }
      // The next brush stroke may already be in progress; it is a draft, not a drag committing
      // from a base document, and cancelling it would throw away what the user is drawing. Keyed
      // on the RUNNING gesture's tool, not `app.toolId`: a key press mid-drag makes them differ,
      // and any other tool's drag would commit from its base on its next move, erasing this one.
      if (gestureTool !== "brush") cancelActiveGesture();
      // A stroke landing after a text session began is not part of its typing.
      else settleTyping();
      const shape: PathShape = { kind: "path", id: "", transform: IDENTITY, style, subpaths };
      commitDoc(addShape(app.doc, target, shape).doc);
    } catch {
      // Never reject: the context calls this with `void`, and the next stroke must still land.
      notify("error", "Brush — the stroke could not be added.");
    } finally {
      app.brushPending = app.brushPending.filter((p) => p !== pending);
    }
  };
  brushChain = brushChain.then(land, land);
  return brushChain;
}

/** Only one outline job at a time (invariant 37): these all await a lazy-chunk fetch, and two in
 *  flight would race to commit from the same base document. */
let titleRunning = false;

export async function placeTitle(at: Vec): Promise<void> {
  // A title job, reshape or placement, is in flight: a tap now does nothing, as before.
  if (titleRunning || titleWork) return;
  // Placement holds `titleRunning` across its font load like a reshape, so it is a drain too
  // (review M9): a panel edit queued meanwhile is applied — or dropped with a notice — when the
  // placement settles, never left for a later reshape to apply over a newer edit.
  const work: Promise<void> = placeTitleNow(at)
    .then(drainTitleQueue)
    .finally(() => {
      if (titleWork === work) titleWork = null;
    });
  titleWork = work;
  return work;
}

async function placeTitleNow(at: Vec): Promise<void> {
  cancelActiveGesture();
  const layerId = app.currentLayerId;
  const b = layerBlock(app.doc, layerId);
  if (b) {
    notify("info", blockMessage(b, "draw"));
    return;
  }
  // Focus the canvas text field now, inside the tap (spec M22 §1): iOS raises the keyboard only
  // for a focus made synchronously there, and the outline below awaits the font. `beginTextEdit`
  // focuses it again; any way out that does not reach it lets the field go, so the keyboard does
  // not stay up (with the app's shortcuts off) over a placement that never happened. A focused
  // field with no session ignores input and blur.
  textFocus?.();
  try {
    const before = app.doc;
    const current = trackDocument();
    const meta = defaultMeta("Text");
    titleRunning = true;
    const subpaths = await withFont(meta, (f) => outlineText(f, meta)).finally(() => {
      titleRunning = false;
    });
    if (!current() || !subpaths || subpaths.length === 0) return;
    if (app.doc !== before) {
      // A patch queued meanwhile was made against the document that moved (review M8).
      dropTitleQueue();
      notify("info", "The document changed while the font loaded — try placing the title again.");
      return;
    }
    // Re-checked after the await: the layer may have been locked, and a canvas drag may have begun
    // (invariant 15 — the first `cancelActiveGesture` was before the fetch, which is too early).
    const again = layerBlock(app.doc, layerId);
    if (again) {
      notify("info", blockMessage(again, "draw"));
      return;
    }
    cancelActiveGesture();
    const shape: PathShape = {
      kind: "path",
      id: "",
      transform: [1, 0, 0, 1, at.x, at.y],
      style: { ...app.prefs.style },
      subpaths,
      text: meta,
    };
    const r = addShape(app.doc, layerId, shape);
    commitDoc(r.doc);
    setSelection([r.id]);
    // Spec M22 §3: placing a title enters editing with its whole text selected, so typing replaces
    // "Text". Synchronously, in this same call: see `beginTextEdit` on the tap. Only while the
    // Text tool is still active: a tool changed during the font load ended editing, and the
    // `finally` below lets the field go.
    if (app.toolId === "text") beginTextEdit(r.id, "all");
  } finally {
    if (!app.textEdit) textBlur?.();
  }
}

/** The single selected title, or null. */
export function selectedTitle(): PathShape | null {
  if (app.selection.length !== 1) return null;
  const found = findNode(app.doc, app.selection[0]);
  const n = found?.node;
  return n && n.kind === "path" && n.text ? n : null;
}

/** The newest request that arrived while one was already running. Dropping it outright was wrong:
 *  every move of a character drag calls in here, and discarding all but the first left the letter
 *  lagging well behind the pointer and stopping short of where it was released. Coalescing keeps
 *  the "one outline at a time" property the guard exists for, while making the **last** intent the
 *  one that lands. */
let queuedPatch: Partial<TextMeta> | null = null;
/** The title the queued patch was meant for, never whatever title is selected when it drains. A
 *  committing edit lands there if it is still a title; a live keystroke still queued when the
 *  selection moves on is dropped — its burst's own commit carries the text (spec M22 §3). */
let queuedTarget: string | null = null;

/** Newest wins, merged — but only for the same title: a patch meant for another title replaces
 *  the queue, or one title's pending change would be applied to the next. */
function enqueueTitlePatch(
  patch: Partial<TextMeta>,
  target: string | null = selectedTitle()?.id ?? null,
): void {
  queuedPatch =
    queuedPatch !== null && queuedTarget === target ? { ...queuedPatch, ...patch } : { ...patch };
  queuedTarget = target;
}
/** Where the caret stood after the newest queued text edit (code points in its new text), so
 *  overrides follow the right twin of a doubled letter (review M5). Follows the newest arrival. */
let titleCaret: number | undefined;

/** Drops the queued patch — said out loud unless it was a live keystroke, whose burst's own
 *  commit reports. */
function dropTitleQueue(): void {
  if (queuedPatch !== null && !titleQuiet) {
    notify("info", "The document changed while the font loaded — try that again.");
  }
  queuedPatch = null;
  queuedTarget = null;
}

/** True while the text field is being typed in (spec M10e §5). A live keystroke is a state the
 *  user is passing THROUGH, not one they asked for: an empty field on the way to retyping, or a
 *  half-typed word the font has no glyph for, are both ordinary. So a live reshape fails silently
 *  and the panel keeps whatever is in the field; the commit on blur is what reports and corrects.
 *  Without this, typing raised an error notice per keystroke and yanked the caret back. */
let titleQuiet = false;
/** A character drag is itself the tool gesture. Cancelling it aborts the drag on the first move. */
let titleKeepGesture = false;

/** The title `id`, if it still exists and is still a title. */
function titleById(id: string | null): PathShape | null {
  const n = id === null ? undefined : findNode(app.doc, id)?.node;
  return n && n.kind === "path" && n.text ? n : null;
}

/** Re-outlines title `targetId` — the title that was selected when the edit was MADE, never
 *  whatever is selected when the font resolves (review 2026-11-14): a number field commits on the
 *  blur a canvas press causes, and that press's `down` (selecting another object, starting a drag)
 *  runs before the load does.
 *
 *  Resolves "stale" when the outline was dropped because the document moved while the font
 *  loaded: a patch queued behind it was made against that same moved document. */
async function reshapeTitle(
  targetId: string | null,
  patch: Partial<TextMeta>,
  quiet = false,
  keepGesture = false,
  caret?: number,
): Promise<"stale" | undefined> {
  if (titleRunning) {
    enqueueTitlePatch(patch, targetId);
    // A burst that ends on a live keystroke must stay quiet when it drains, and one that ends on
    // the commit must not — so the flag follows the newest arrival, like the patch itself.
    titleQuiet = quiet;
    titleKeepGesture = keepGesture;
    titleCaret = caret;
    return;
  }
  // Not `cancelActiveGesture`: a keystroke is part of the typing bracket it would settle.
  if (!keepGesture) cancelToolGesture();
  // A tool gesture registered after this point began after the edit was made: it is waited for,
  // not cancelled (below).
  const issued = gestureSerial;
  const current = trackDocument();
  const target = titleById(targetId);
  if (!target?.text) return;
  const meta = withFace({
    ...target.text,
    ...patch,
    ...(patch.text !== undefined ? { text: fileSafeText(patch.text) } : {}),
  });
  // Overrides never outlive the string they were made for (spec M10 §4). Drop them before
  // `sameMeta`, or a stale character index writes a key, the filter removes it, and the commit
  // still records an undo step for a change that is not there.
  const len = [...meta.text].length;
  if (patch.text !== undefined) {
    // An edit to the string moves characters: overrides and the picked character follow theirs
    // (spec M22 §4), rather than staying at the same index.
    meta.overrides = remapOverrides(target.text.text, meta.text, meta.overrides, caret);
  } else {
    meta.overrides = Object.fromEntries(
      Object.entries(meta.overrides).filter(([k]) => Number(k) < len),
    );
  }
  // Invariant 1: an edit that changes nothing must not outline, commit or push an undo step.
  // Re-picking the current font, or tapping the alignment button already on, reached here.
  if (sameMeta(meta, target.text)) return;
  if (refuseUnshaped(meta.text, quiet)) return;
  // The importer reads a title back only up to `MAX_TEXT_LENGTH` characters; a longer one saved
  // but reopened as a plain path with its text lost (review M4).
  if (len > MAX_TEXT_LENGTH) {
    if (!quiet) notify("error", `A title can be at most ${MAX_TEXT_LENGTH} characters long.`);
    return;
  }
  const before = app.doc;
  const beforeSel = app.selection;
  const id = target.id;
  titleRunning = true;
  let noGlyphs = false;
  let subpaths: Subpath[] | null;
  try {
    subpaths = await withFont(
      meta,
      (f) => {
        noGlyphs = noGlyphsFor(f, meta.text);
        return noGlyphs ? [] : outlineText(f, meta);
      },
      quiet,
    );
    // Replacement clears the old queue. Anything queued since then belongs to
    // the new document and must drain even though this result is obsolete.
    if (!current() || !subpaths) return;
    if (noGlyphs) {
      if (!quiet) notify("error", "This font has no letters for that text.");
      return;
    }
    // A live keystroke still follows the selection (invariant 49): when it moved, the burst's own
    // commit (`endTextEdit`, the panel field's blur) writes the whole text and reports, so the
    // keystroke is dropped quietly. A committing edit lands on its own title whatever is selected.
    if (app.doc !== before || (quiet && app.selection !== beforeSel)) {
      if (!quiet) notify("info", "The document changed while the font loaded — try that again.");
      // Only a moved DOCUMENT takes the queue with it (review M8). A moved selection alone does
      // not: a patch queued for the newly selected title is still good, and the drain's target
      // check drops a keystroke meant for the old title.
      return app.doc !== before ? "stale" : undefined;
    }
    if (subpaths.length === 0) {
      // The importer drops a path with no subpaths (the M2 constraint), so an empty title may not
      // be written. The old outlines stay until there is something to replace them with.
      if (!quiet) notify("info", "A title needs at least one character.");
      return;
    }
    // A tool gesture begun after the edit was made — the very press whose blur committed it — is
    // not cancelled: it is waited for. Writing under it would not work either, since it commits
    // from its own base (invariant 15) and would wipe the edit on its next move. Once it ends, the
    // edit lands as its own undo step, provided the title's text is still what it was made from
    // (the drag may have moved the title; that is kept).
    if (!keepGesture && (await gestureAfter(issued))) {
      if (!current()) return;
      const now = titleById(id);
      if (now?.text !== target.text || (quiet && selectedTitle()?.id !== id)) {
        if (!quiet) notify("info", "The title changed while the font loaded — try that again.");
        return "stale";
      }
    }
  } finally {
    titleRunning = false;
  }
  if (!current()) return;
  if (!keepGesture) cancelToolGesture();
  // An edit landing on a title other than the selected one is no part of the selected title's
  // typing: settled out of its bracket like any other document edit.
  if (selectedTitle()?.id !== id) settleTyping();
  // The picked character follows its letter only once the edit is accepted: moved before the
  // checks above, every refused keystroke shifted it again (1→2→4→6→null). It belongs to the
  // selected title, which may no longer be this one.
  if (selectedTitle()?.id === id) {
    if (patch.text !== undefined && app.charSel !== null && app.textEdit?.id !== id) {
      // In a canvas session `charSel` is derived from the field's selection, which is already in
      // the new text: remapping it again moved it onto the neighbour (review L2).
      app.charSel = remapIndex(target.text.text, meta.text, app.charSel, caret);
    }
    if (app.charSel !== null && app.charSel >= len) app.charSel = null;
  }
  commitDoc(
    mapNodes(app.doc, [id], (n) => (n.kind === "path" ? { ...n, subpaths, text: meta } : n)),
  );
}

/** A merged patch's weight and italic in their one representation (invariant 39): a patch can
 *  only carry values, so `{ weight: 400 }` or `{ italic: undefined }` would otherwise leave a key
 *  spelled out at its default. `withWeight` also rounds and clamps. */
function withFace(m: TextMeta): TextMeta {
  const base: TextMeta = { ...m };
  delete base.weight;
  delete base.italic;
  return withItalic(withWeight(base, m.weight ?? DEFAULT_WEIGHT), m.italic === true);
}

/** Field by field, because `amounts` and `overrides` are nested objects. */
function sameMeta(a: TextMeta, b: TextMeta): boolean {
  return (
    a.text === b.text &&
    a.font === b.font &&
    a.weight === b.weight &&
    a.italic === b.italic &&
    a.size === b.size &&
    a.letterSpacing === b.letterSpacing &&
    a.lineHeight === b.lineHeight &&
    a.align === b.align &&
    a.seed === b.seed &&
    JSON.stringify(a.amounts) === JSON.stringify(b.amounts) &&
    JSON.stringify(a.overrides) === JSON.stringify(b.overrides)
  );
}

/** Runs `reshapeTitle` and then whatever arrived while it was busy, newest wins. */
/** The drain currently in flight, so a caller that only queued a patch can still await the work
 *  that will pick it up. Without this, `await setTitleText(...)` resolved the instant it queued —
 *  and the typing gesture closed while keystrokes were still draining, so those last commits
 *  landed outside the bracket and became undo steps of their own. */
let titleWork: Promise<void> | null = null;

/** The in-flight title drain, or a resolved promise when nothing is queued. */
export function titleInFlight(): Promise<void> {
  return titleWork ?? Promise.resolve();
}

/** Applies whatever arrived while a title job ran, newest wins. A job dropped because the
 *  document moved takes the queue with it (review M8): the queued patch was made against the
 *  same moved state, and applying it after an undo committed onto the undone document and wiped
 *  redo. The field keeps the text, so a typing burst's own commit still writes it. */
async function drainTitleQueue(): Promise<void> {
  while (queuedPatch !== null && !titleRunning) {
    const next = queuedPatch;
    const target = queuedTarget;
    queuedPatch = null;
    // A live keystroke is dropped once the selection has moved on (its burst's own commit
    // reports); a committing edit goes to its own title unless that is no longer a title.
    if (titleQuiet ? target !== (selectedTitle()?.id ?? null) : !titleById(target)) {
      if (!titleQuiet) notify("info", "The title changed while the font loaded — try that again.");
      break;
    }
    if ((await reshapeTitle(target, next, titleQuiet, titleKeepGesture, titleCaret)) === "stale") {
      dropTitleQueue();
      break;
    }
  }
}

function reshapeTitleDraining(
  patch: Partial<TextMeta>,
  quiet = false,
  keepGesture = false,
  caret?: number,
): Promise<void> {
  if (titleRunning) {
    // Queued onto the running drain; awaiting *that* is what makes the caller wait for this patch.
    enqueueTitlePatch(patch);
    titleQuiet = quiet;
    titleKeepGesture = keepGesture;
    titleCaret = caret;
    return titleWork ?? Promise.resolve();
  }
  titleQuiet = quiet;
  titleKeepGesture = keepGesture;
  titleCaret = caret;
  // The title the edit is made for is captured now, not when the font resolves.
  const target = selectedTitle()?.id ?? null;
  const work = (async () => {
    if ((await reshapeTitle(target, patch, quiet, keepGesture, caret)) === "stale") {
      dropTitleQueue();
    } else await drainTitleQueue();
  })().finally(() => {
    if (titleWork === work) titleWork = null;
  });
  titleWork = work;
  return work;
}

export const setTitleText = (text: string): Promise<void> => reshapeTitleDraining({ text });

/** A keystroke in the text field (spec M10e §5). The canvas follows the typing, and the whole
 *  burst is one undo step because the shared typing bracket (`startTitleTyping`, invariants 41 and 49) wraps it —
 *  the same shape as dragging the colour picker. `quiet`, so the states a burst passes through
 *  raise nothing. */
export const typeTitleText = (text: string, caret?: number): Promise<void> =>
  reshapeTitleDraining({ text }, true, false, caret);
export const setTitleOpts = (patch: Partial<TextMeta>): Promise<void> =>
  reshapeTitleDraining(patch);

/** Spec M10 §4. Amounts of zero make this a visible no-op, which is correct and needs no special
 *  case: the seed changes, `sameMeta` lets it through, and the outlines come back identical. */
export function rerollTitle(): Promise<void> {
  return setTitleOpts({ seed: newSeed() });
}

/** The weight in `weights` nearest to `w`; a tie goes to the heavier one. */
function nearestWeight(weights: readonly number[], w: number): number {
  let best = weights[0] ?? DEFAULT_WEIGHT;
  for (const c of weights) {
    const d = Math.abs(c - w) - Math.abs(best - w);
    if (d < 0 || (d === 0 && c > best)) best = c;
  }
  return best;
}

/** A switch carries the face over as far as the new family allows: the nearest weight it offers
 *  (Regular for a bundled or file-added font) and italic only if it has one. In the same patch as
 *  the font, so it is one undo step — and it serves the select, the Google Fonts dialog's Add and
 *  the missing-font download alike. */
export async function setTitleFont(id: string): Promise<void> {
  currentFontId = id;
  const t = selectedTitle()?.text;
  if (!t) return;
  const weight = nearestWeight(familyWeights(id), t.weight ?? DEFAULT_WEIGHT);
  const italic = t.italic === true && familyHasItalic(id) ? true : undefined;
  await reshapeTitleDraining({ font: id, weight, italic });
}

/** The font a new title gets (the picker's last choice, or the family just added). */
export function newTitleFont(): string {
  return currentFontId;
}

/** Spec M20 §6: the Weight menu. One reshape, so one undo step; 400 deletes the key. */
export const setTitleWeight = (w: number): Promise<void> => reshapeTitleDraining({ weight: w });

/** Spec M20 §6: the Italic toggle. A family without italic draws upright (`chooseFace`). */
export const setTitleItalic = (on: boolean): Promise<void> =>
  reshapeTitleDraining({ italic: on ? true : undefined });

/** Registers a font file for the session and switches the selection to it. */
export async function addFontFile(file: File): Promise<void> {
  try {
    const id = await registerFontFile(file);
    await setTitleFont(id);
    notify("info", `Added ${file.name}.`);
  } catch (e) {
    notify("error", e instanceof Error ? e.message : "That font couldn't be read.");
  }
}

// ---------------------------------------------------------------------------
// Google Fonts (spec M20 §5, §6). A family's faces come from the cache, else jsDelivr (and are
// then cached); `src/text/font.ts` only ever sees the bytes (invariant 40).
// ---------------------------------------------------------------------------

let fontStore: FontStore | null = null;
let fontFetcher: Fetcher | undefined;

function googleStore(): FontStore {
  fontStore ??= idbFontStore();
  return fontStore;
}

/** Test hook: a memory cache and a fake network in place of IndexedDB and `fetch`. */
export function setGoogleFontIo(io: { store: FontStore; fetcher?: Fetcher }): void {
  fontStore = io.store;
  fontFetcher = io.fetcher;
  metadataLoads.clear();
}

/** Reads a face from the cache, else downloads and caches it. A cache that can't be read or
 *  written costs only the caching — the download still draws the title. */
function faceLoader(
  store: FontStore,
  entry: CachedFamily,
): (filename: string) => Promise<ArrayBuffer> {
  return async (filename) => {
    const key = faceKey(entry.id, filename);
    // Only font-shaped bytes are served from or written to the cache (review M5, 2026-10-17): a
    // portal's HTML page cached here failed that face on every later try, across sessions.
    const cached = await store.getFace(key).catch(() => null);
    if (cached && looksLikeFont(cached)) return cached;
    const buf = await fetchFaceFile(
      familyDir(entry.family),
      filename,
      fontFetcher,
      entry.family.family,
    );
    if (looksLikeFont(buf)) {
      await store
        .putFace(key, buf)
        .catch((e: unknown) => console.warn("Font cache write failed", e));
    }
    return buf;
  };
}

/** A family's METADATA.pb, fetched once per session so a preview's download serves the Add that
 *  follows it. The promise is cached and cleared on rejection (invariant 37). */
const metadataLoads = new Map<string, Promise<FaceEntry[]>>();

function familyMetadata(f: GoogleFamily): Promise<FaceEntry[]> {
  const id = googleFontId(f);
  let p = metadataLoads.get(id);
  if (!p) {
    p = fetchMetadata(familyDir(f), fontFetcher, f.family).catch((e: unknown) => {
      metadataLoads.delete(id);
      throw e;
    });
    metadataLoads.set(id, p);
  }
  return p;
}

/** Downloads (or reads from the cache) the family's metadata and regular face and parses it. */
async function fetchRegular(f: GoogleFamily): Promise<{ entry: CachedFamily; font: LoadedFont }> {
  const entry: CachedFamily = { id: googleFontId(f), family: f, faces: await familyMetadata(f) };
  const font = await previewFace(entry, faceLoader(googleStore(), entry));
  return { entry, font };
}

function googleError(f: GoogleFamily, e: unknown): string {
  return e instanceof FontDownloadError ? e.message : `${f.family} couldn't be read.`;
}

/** On startup (spec M20 §5): the cached families back into the font menu. Silent on failure — a
 *  missing cache only means nothing was added yet, or IndexedDB is unavailable. */
export async function restoreGoogleFonts(store: FontStore = googleStore()): Promise<void> {
  try {
    for (const entry of await store.getFamilies()) {
      registerGoogleFamily(entry, faceLoader(store, entry));
    }
  } catch (e) {
    console.warn("Couldn't restore the Google Fonts cache", e);
  }
}

/** The dialog's preview: downloads the metadata and regular face (both cached), does NOT
 *  register. The reason for a failure is returned for the dialog to show, never a notice. */
export async function previewGoogleFamily(
  f: GoogleFamily,
): Promise<{ font: LoadedFont } | { error: string }> {
  try {
    return { font: (await fetchRegular(f)).font };
  } catch (e) {
    return { error: googleError(f, e) };
  }
}

/** Adds a family for good (spec M20 §6): its regular face is downloaded first, so a failure
 *  registers, persists and commits nothing — an error notice only (Review Focus 3). Then it is
 *  persisted, registered, and the selected title — or the default for new titles — switches to
 *  it.
 *
 *  The target is captured BEFORE the download: the switch happens only if that same title (or
 *  "no title") is still what is selected when it finishes, and only while `live()` still says
 *  yes — the dialog passes one that turns false on Cancel/close. Otherwise the family is just
 *  registered, and no title and not the new-title default changes. */
export async function addGoogleFamily(
  f: GoogleFamily,
  opts: { live?: () => boolean } = {},
): Promise<boolean> {
  const target = selectedTitle()?.id ?? null;
  let entry: CachedFamily;
  try {
    entry = (await fetchRegular(f)).entry;
  } catch (e) {
    notify("error", googleError(f, e));
    return false;
  }
  const store = googleStore();
  // Registered for this session even when the cache can't keep it.
  await store.putFamily(entry).catch((e: unknown) => console.warn("Font cache write failed", e));
  registerGoogleFamily(entry, faceLoader(store, entry));
  const live = opts.live?.() ?? true;
  if (live && (selectedTitle()?.id ?? null) === target) await setTitleFont(entry.id);
  return true;
}

// ---------------------------------------------------------------------------
// Per-character tweaking (spec M10 §6).
// ---------------------------------------------------------------------------

export function setCharSel(i: number | null): void {
  app.charSel = i;
}

/** The selected title's character under a document point, or null (spec M22 §3: the Text tool
 *  asks whether a press is on the selected one). Synchronous on purpose: the quads are kept up to
 *  date as the selection changes, because loading the font is async and a tool's `down` is not. */
export function charAtPoint(at: Vec): number | null {
  return charHit(at) ?? null;
}

/** The character index under `at`, null for a miss, or undefined when there is nothing to test
 *  against (no selected title, no quads yet, a singular matrix). */
function charHit(at: Vec): number | null | undefined {
  const t = selectedTitle();
  const quads = app.charQuads;
  if (!t || quads.length === 0) return undefined;
  const found = findNode(app.doc, t.id);
  if (!found) return undefined;
  const world = multiplyMat(found.parent, t.transform);
  const inv = invertMat(world);
  if (!inv) return undefined; // a singular matrix has no inside (invariant 26)
  const p = applyMat(inv, at);
  // Last match wins: later characters are drawn on top, so that is what the eye picked.
  for (let i = quads.length - 1; i >= 0; i--) {
    if (pointInQuad(p, quads[i])) return app.charAt[i] ?? i;
  }
  return null;
}

function pointInQuad(p: Vec, q: readonly Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const a = q[i];
    const b = q[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Writes one character's override. Goes through `reshapeTitle`, so it inherits its guards. */
export function setCharOverride(patch: CharOverride): Promise<void> {
  const t = selectedTitle();
  const i = app.charSel;
  if (!t?.text || i === null) return Promise.resolve();
  const overrides = { ...t.text.overrides, [i]: { ...t.text.overrides[i], ...patch } };
  return setTitleOpts({ overrides });
}

export function clearCharOverride(): Promise<void> {
  const t = selectedTitle();
  const i = app.charSel;
  if (!t?.text || i === null || t.text.overrides[i] === undefined) return Promise.resolve();
  const overrides = { ...t.text.overrides };
  delete overrides[i];
  return setTitleOpts({ overrides });
}

/** The selected character's current offset, so a drag can work from an absolute base. */
export function charOffset(): { dx: number; dy: number } {
  const o = selectedTitle()?.text?.overrides[app.charSel ?? -1];
  return { dx: o?.dx ?? 0, dy: o?.dy ?? 0 };
}

/** Sets the selected character's offset **absolutely** (spec M10 §6).
 *
 *  Deliberately not an increment. Every call re-outlines, which is async, and calls that arrive
 *  while one is in flight are coalesced — only the newest lands — which during a drag is most of
 *  them. An increment would lose each skipped delta for good, so the character crawled along at a
 *  fraction of the pointer's speed. An absolute value makes every call carry the whole drag, so a
 *  skipped one costs nothing and the next one lands the character exactly where the pointer is. */
export function setCharOffset(dx: number, dy: number): Promise<void> {
  const t = selectedTitle();
  const i = app.charSel;
  if (!t?.text || i === null) return Promise.resolve();
  const overrides = { ...t.text.overrides, [i]: { ...t.text.overrides[i], dx, dy } };
  // Keep the text tool's drag. `reshapeTitle` otherwise cancels the gesture that called it.
  return reshapeTitleDraining({ overrides }, true, true);
}

// ---------------------------------------------------------------------------
// On-canvas text editing (spec M22). The session is store state; the textarea that mirrors it
// lives in Canvas, which registers its focus and blur here.
// ---------------------------------------------------------------------------

/** Which title `app.caretStops` belongs to. The stops follow the selection through an effect, so
 *  just after `setSelection` they can still be the previous title's. Not reactive. */
let caretStopsFor: string | null = null;
/** A click point that entered editing before the stops were loaded (spec M22 §2). */
let pendingAt: Vec | null = null;
/** The last text the textarea sent, committed with reporting when the session ends. */
let editText: string | null = null;
/** Bumped by every leave, so an `endTextEdit` still awaiting its commit does not end a newer
 *  session. */
let editSeq = 0;
let endingEdit: Promise<void> | null = null;

let textFocus: (() => void) | null = null;
let textBlur: (() => void) | null = null;

/** Canvas registers its textarea focus here (spec §1). */
export function registerTextFocus(fn: (() => void) | null): void {
  textFocus = fn;
}

/** Canvas registers its textarea blur here, for the store-driven leaves. */
export function registerTextBlur(fn: (() => void) | null): void {
  textBlur = fn;
}

/** The shared typing bracket (spec M22 §3, invariant 41), used by the panel field and the canvas
 *  session alike: a whole typing burst is one undo step. `beginUiGesture` settles the active tool
 *  first (invariant 47). */
let titleTyping = false;
let titleTypingEpoch = 0;

export function startTitleTyping(): void {
  // Reopened when something closed the gesture under the flag, so the rest of a burst is still
  // bracketed rather than one undo step per keystroke.
  if (titleTyping && app.session.gestureBase !== null) return;
  titleTyping = true;
  titleTypingEpoch = beginUiGesture();
}

/** True while the open document gesture is the typing bracket itself. */
function insideTyping(): boolean {
  return titleTyping && app.session.gestureBase !== null && gestureEpoch === titleTypingEpoch;
}

/** Closes the typing bracket — the panel field's or the canvas session's — before a document edit
 *  that is not part of the typing (review 2026-11-14). Inside it, a Delete, a flip or a lock
 *  joined the burst's one undo step, and one that removed the title left the typed text in no
 *  history state at all. The session itself stays open: whether it ends is still invariant 49's
 *  leave rules, and its next keystroke opens a new bracket (`startTitleTyping`). Not while a panel
 *  drag that joined the bracket runs (review L2): its values are part of it. */
function settleTyping(): void {
  if (insideTyping() && !uiJoinedTyping) endDocGesture();
}

/** Closes the bracket now — after an awaited commit, or when a leave must not wait. Only the
 *  bracket typing opened: one something else opened since (a tool's, a panel drag's) is its
 *  owner's to close, as `endToolGesture` and `endUiGesture` already respect. */
export function endTitleTyping(): void {
  if (!titleTyping) return;
  const inside = insideTyping();
  titleTyping = false;
  if (inside) endDocGesture();
}

/** Closes the bracket once the outline drain settles, and only if no newer gesture began meanwhile
 *  — for an end that cannot await the commit (the panel unmounting mid-burst). */
export function abandonTitleTyping(): void {
  if (!titleTyping) return;
  titleTyping = false;
  const epoch = titleTypingEpoch;
  void titleInFlight().then(() => {
    if (gestureEpoch === epoch) endDocGesture();
  });
}

function editedTitle(): PathShape | null {
  const edit = app.textEdit;
  if (!edit) return null;
  const n = findNode(app.doc, edit.id)?.node;
  return n && n.kind === "path" && n.text ? n : null;
}

/** The panel's missing-font wording (`TextPanel`), without the catalogue lookup it does for a
 *  Google family's display name. */
function missingFontText(font: string): string {
  const gf = familyIdOf(font);
  const label = fontChoices().find((c) => c.id === font)?.label ?? gf ?? font;
  return gf !== null
    ? `Needs the font “${label}”, which isn't downloaded — download it from Google Fonts`
    : `Needs the font “${label}”, which isn't loaded — add it from a file`;
}

/** Installs the caret stops for title `id` (the store's quad effect; tests call it directly), and
 *  resolves a click point that entered editing before they arrived. */
export function setCaretStops(id: string | null, stops: CaretStop[]): void {
  caretStopsFor = id;
  app.caretStops = stops;
  const edit = app.textEdit;
  if (pendingAt && edit && edit.id === id) {
    const i = textIndexAt(pendingAt);
    if (i !== null) {
      pendingAt = null;
      setTextSelection(i, i);
    }
  }
}

/** Enter editing `id` (selects it). `at` is a document point (caret there, resolved when stops
 *  arrive if they are not loaded yet), or "all" (select the whole text). Calls the registered
 *  focus function synchronously. Refuses (notice) when the title's font is unavailable.
 *
 *  Why on the canvas and not in the panel (this replaces M10's focus of the panel's field after
 *  placing): on iPad, entering a title is immediately followed by typing it, and the keyboard
 *  appears only for a focus made synchronously inside the tap. Below 900px the sidebar is a drawer
 *  that is not mounted until opened, and a wide window can have a hidden copy of it first in the
 *  document, so the panel field meant a deferred focus — and hunting for a field in a panel that
 *  had just re-laid out. The canvas textarea is always mounted, so the focus can be synchronous. */
export function beginTextEdit(id: string, at: Vec | "all"): void {
  const n = findNode(app.doc, id)?.node;
  if (!n || n.kind !== "path" || !n.text) return;
  if (!fontAvailable(n.text.font)) {
    notify("info", missingFontText(n.text.font));
    return;
  }
  // Re-entering the title being edited keeps its session — and its bracket, so it stays one undo
  // step. Any other session ends first; its keystrokes are already committed live.
  if (app.textEdit && app.textEdit.id !== id) leaveTextEdit();
  // An `endTextEdit` still awaiting its commit must not end the session entered now.
  editSeq++;
  endingEdit = null;
  cancelToolGesture();
  setSelection([id]);
  // A hidden or locked title cannot be selected (invariant 39), so it cannot be edited either.
  if (app.selection.length !== 1 || app.selection[0] !== id) return;
  if (app.textEdit?.id !== id) {
    editText = n.text.text;
    const end = [...editText].length;
    app.textEdit = { id, anchor: end, focus: end };
  }
  // Re-entering measures the session's text, which the document may still trail.
  const len = [...(editText ?? n.text.text)].length;
  pendingAt = null;
  if (at === "all") {
    setTextSelection(0, len);
  } else {
    const i = textIndexAt(at);
    if (i === null) pendingAt = at;
    else setTextSelection(i, i);
  }
  // Synchronously, still inside the tap: iOS raises the keyboard only for a focus made there.
  textFocus?.();
  startTitleTyping();
}

/** Set the selection (code points). Derives `app.charSel` (spec §2): a one-character selection is
 *  the picked character, unless that character is a newline; anything else picks nothing. */
export function setTextSelection(anchor: number, focus: number): void {
  const edit = app.textEdit;
  // The textarea's text, which the document trails by an outline during a typing burst.
  const text = editText ?? editedTitle()?.text?.text;
  if (!edit || text === undefined) return;
  const chars = [...text];
  const clamp = (i: number) => Math.min(Math.max(Math.round(i), 0), chars.length);
  const a = clamp(anchor);
  const f = clamp(focus);
  if (a !== edit.anchor || f !== edit.focus) app.textEdit = { id: edit.id, anchor: a, focus: f };
  const lo = Math.min(a, f);
  const pick = Math.abs(f - a) === 1 && chars[lo] !== "\n" ? lo : null;
  if (app.charSel !== pick) app.charSel = pick;
}

/** Document point → index in the edited title, through its world matrix; null if not editing,
 *  stops not loaded, or the matrix is singular. */
export function textIndexAt(at: Vec): number | null {
  const edit = app.textEdit;
  if (!edit || caretStopsFor !== edit.id || app.caretStops.length === 0) return null;
  const found = findNode(app.doc, edit.id);
  if (!found) return null;
  const inv = invertMat(multiplyMat(found.parent, found.node.transform));
  if (!inv) return null; // invariant 26
  const text = found.node.kind === "path" ? found.node.text?.text : undefined;
  // The stops are the document's title; past a keystroke still outlining they and the text agree.
  const i = indexAt(
    app.caretStops,
    applyMat(inv, at),
    text !== undefined && [...text].length + 1 === app.caretStops.length ? text : undefined,
  );
  return i < 0 ? null : i;
}

/** The caret stops, when they belong to the edited title — else null (not editing, or the stops
 *  are still the previous title's or not loaded). Reactive through `app.textEdit` and
 *  `app.caretStops`, which `setCaretStops` always assigns together with `caretStopsFor`. */
export function editCaretStops(): CaretStop[] | null {
  const edit = app.textEdit;
  const stops = app.caretStops;
  return edit && caretStopsFor === edit.id && stops.length > 0 ? stops : null;
}

/** The word around `index` in the edited title (the tool's double tap). */
export function textWordAt(index: number): { start: number; end: number } {
  return wordAt(editedTitle()?.text?.text ?? "", index);
}

/** Live keystroke from the textarea: typeTitleText + bracket start (idempotent). */
export function typeTextEdit(text: string, caret?: number): void {
  if (!app.textEdit) return;
  editText = text;
  app.editEmpty = text === "";
  startTitleTyping();
  void typeTitleText(text, caret);
}

/** Leave editing: commit the textarea's text (setTitleText — reporting), close the bracket. The
 *  same end as the panel field's blur: a refused text is reported here, once. */
export function endTextEdit(): Promise<void> {
  if (!app.textEdit) return Promise.resolve();
  if (endingEdit) return endingEdit;
  const seq = editSeq;
  const text = editText ?? editedTitle()?.text?.text ?? "";
  const ending: Promise<void> = (async () => {
    // An empty field is not a refusal to report: leaving removes the title (`leaveTextEdit`).
    if (text !== "") await setTitleText(text);
    // A store-driven leave, or a re-entry, may have run while the commit awaited its outline.
    if (seq === editSeq) leaveTextEdit();
  })().finally(() => {
    if (endingEdit === ending) endingEdit = null;
  });
  endingEdit = ending;
  return ending;
}

/** The one leave both paths share. Synchronous, for the store-driven leaves (selection, undo, redo,
 *  replace, tool change, and `setSession` finding the title gone from the selection) that must end
 *  the session BEFORE the store acts: every keystroke already went to the live path, so there is
 *  nothing left to write. The bracket closes now, so an undo that follows removes the whole session
 *  as one step. A keystroke whose outline is still in flight (or queued) at that moment is dropped
 *  by `reshapeTitle`'s own check, since the selection or document moved under it — quietly, as a
 *  live keystroke is: it needs a keystroke and a leave within one outline, and a store-driven leave
 *  deliberately reports nothing (a refused text, too, goes unreported here; only `endTextEdit`, the
 *  committing path, reports). `textEdit` is cleared before the blur, so the field's blur handler
 *  finds no session and does not start a second leave. */
function leaveTextEdit(removeEmpty = true): void {
  if (!app.textEdit) return;
  const { id } = app.textEdit;
  const empty = editText === "";
  app.textEdit = null;
  app.editEmpty = false;
  editSeq++;
  pendingAt = null;
  editText = null;
  // A title left empty is removed, as Illustrator and Figma drop an empty text object — inside the
  // session's bracket, so one undo brings back the title and its text together. Not for undo, redo
  // or a replace (they revert or discard the document themselves) nor for `setSession` finding the
  // title gone or out of reach; `textEdit` is already null, so the commit's own check stays quiet.
  if (removeEmpty && empty && findNode(app.doc, id)) commitDoc(deleteNodes(app.doc, [id]));
  endTitleTyping();
  textBlur?.();
}

/** The quads follow the selected title. This lives in the store, not in `TextPanel`, because M8 put
 *  that panel behind `{#if expanded}` — with Properties collapsed, character picking would have
 *  silently stopped working. */
let quadGen = 0;

$effect.root(() => {
  $effect(() => {
    const t = selectedTitle();
    // Re-run when a font is registered: a title whose `gf:` family arrives later (Download, or a
    // late startup cache restore) has the same meta, so the selection alone never re-runs this.
    fontsChangedTick();
    const gen = ++quadGen;
    if (!t?.text) {
      if (app.charQuads.length > 0) app.charQuads = [];
      if (app.charAt.length > 0) app.charAt = [];
      if (app.caretStops.length > 0 || caretStopsFor !== null) setCaretStops(null, []);
      return;
    }
    const id = t.id;
    const meta = t.text;
    void loadFace(meta)
      .then((f) => {
        // A slower load for the previous font or string must not overwrite the quads, and a
        // failure for that old request must not clear the ones a newer load already installed.
        if (gen !== quadGen || selectedTitle()?.id !== id) return;
        const hits = charHits(f, meta);
        app.charQuads = hits.map((h) => h.quad);
        app.charAt = hits.map((h) => h.index);
        setCaretStops(id, caretStops(f, meta));
      })
      .catch(() => {
        if (gen !== quadGen) return;
        app.charQuads = [];
        app.charAt = [];
        setCaretStops(null, []);
      });
  });
});
