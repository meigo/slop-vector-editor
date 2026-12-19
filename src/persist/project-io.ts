import { createDoc } from "../doc/document";
import {
  app,
  askConfirm,
  hasUnsavedWork,
  importSvgText,
  captureSave,
  trackDocument,
  notify,
  replaceDocument,
  reportDelivery,
} from "../state/appState.svelte";
import { DEFAULT_NAME, svgFileName } from "../state/doc-name";
import { parseSvg } from "../svg/parse";
import { serializeDoc } from "../svg/serialize";
import { loadAutosave, type AutosaveRecord } from "./autosave";
import { deliverFile } from "./deliver";
import { errorMessage } from "./errors";
import { pickSvgFile, writeSvgFile } from "./file-io";
import { saveToFilesAvailable } from "./share";

export function createNewDocument(w: number, h: number, name = DEFAULT_NAME): void {
  replaceDocument(createDoc(w, h), svgFileName(name), null, true);
}

export async function openDocument(): Promise<void> {
  const discard = () => askConfirm("Discard unsaved changes and open another file?", "Discard");
  const asked = hasUnsavedWork();
  if (asked && !(await discard())) return;
  const current = trackDocument();
  const approved = app.doc;
  const strokes = app.brushPending;
  const picked = await pickDrawing();
  if (!picked || !current()) return;
  // Consent only covers the drawing seen before the picker opened.
  if (
    (!asked || app.doc !== approved || app.brushPending !== strokes) &&
    hasUnsavedWork() &&
    !(await discard())
  )
    return;
  if (current()) openText(picked.text, picked.name, picked.handle);
}

async function pickDrawing() {
  try {
    return await pickSvgFile();
  } catch (err) {
    notify("error", `Could not open the file: ${errorMessage(err)}`);
    return null;
  }
}

export async function importDocument(): Promise<void> {
  const current = trackDocument();
  const picked = await pickDrawing();
  if (picked && current()) importSvgText(picked.text);
}

/** Parses fully BEFORE touching the open document, so a bad file leaves it intact. */
export function openText(text: string, name: string, handle: FileSystemFileHandle | null): void {
  let result;
  try {
    result = parseSvg(text);
  } catch (err) {
    notify("error", `${name} could not be read: ${errorMessage(err)}`);
    return;
  }
  // Only our own export format is safe to overwrite in place: re-saving a foreign file would
  // replace an Inkscape/Figma/Illustrator original with our lossy re-export.
  const keepHandle = result.native && result.dropped.length === 0;
  const discardedHandle = handle !== null && !keepHandle;
  replaceDocument(result.doc, name, keepHandle ? handle : null, true);
  const notes: string[] = [];
  if (discardedHandle) notes.push("Opened as a copy — Save will ask where to write it.");
  if (result.dropped.length > 0) {
    notes.push(`Some content was not imported: ${result.dropped.join(", ")}`);
  }
  if (notes.length > 0) notify("info", notes.join(" "));
}

let saving = false;

export async function saveDocument(asNew: boolean): Promise<void> {
  // Concurrent writable streams can close in reverse order on the same file.
  if (saving) return notify("info", "A save is in progress. Try again when it finishes.");
  saving = true;
  const { doc, fileName, fileHandle, complete } = captureSave();
  const current = trackDocument();
  try {
    if (saveToFilesAvailable()) {
      // `asNew` is deliberately ignored here: with no file handle there is no "in place" to save
      // to, so Save and Save As are the same action on iPad (spec M13 §7).
      const file = new File([serializeDoc(doc)], fileName, { type: "image/svg+xml" });
      // Serializing is synchronous, so the sheet can still ride the tap that started the save.
      const r = await deliverFile(file, { tryDirect: true });
      if (current())
        reportDelivery(r, { file, note: "", onSaved: () => complete(file.name, null) });
      return;
    }
    const r = await writeSvgFile(serializeDoc(doc), fileName, fileHandle, asNew);
    if (r) complete(r.name, r.handle);
  } catch (err) {
    notify("error", `Save failed: ${errorMessage(err)}`);
  } finally {
    saving = false;
  }
}

export function autosaveRecord(): AutosaveRecord {
  return { svg: serializeDoc(app.doc), fileName: app.fileName, dirty: app.dirty };
}

/** Resolves false when storage is unavailable, or when the stored copy could not be read, so the
 *  caller skips scheduling autosaves: in the first case they would fail moments later, in the
 *  second they would overwrite the unreadable copy. */
export async function restoreAutosave(): Promise<boolean> {
  // The app is live while IndexedDB is read. Work done meanwhile is not replaced unasked
  // (review L4, 2026-10-17): declining keeps it, and autosave then saves it over the old copy.
  const startup = app.doc;
  const startupName = app.fileName;
  let rec: AutosaveRecord | null;
  try {
    rec = await loadAutosave();
  } catch {
    notify("info", "Autosave is unavailable in this browser session — save your work manually.");
    return false;
  }
  if (!rec) return true;
  try {
    const { doc } = parseSvg(rec.svg);
    if (
      (app.doc !== startup || app.fileName !== startupName || app.brushPending.length > 0) &&
      !(await askConfirm(
        "Restore the autosaved document? It replaces what you have done since the page opened.",
        "Restore",
      ))
    ) {
      return true;
    }
    replaceDocument(doc, rec.fileName, null, !rec.dirty);
  } catch (err) {
    // The stored copy may be the only one: autosaving the blank startup document would overwrite
    // it 3 s later (review M10). Autosave stays off until a reload, which tries it again.
    notify(
      "error",
      `The autosaved document could not be restored (${errorMessage(err)}). Autosave is off for this session so that copy is kept — save your work manually.`,
    );
    return false;
  }
  return true;
}
