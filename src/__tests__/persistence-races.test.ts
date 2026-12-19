import { expect, it, vi } from "vitest";
import { createDoc } from "../doc/document";
import { createAutosaveScheduler } from "../persist/autosave-scheduler";
import {
  app,
  captureSave,
  commitDoc,
  renameDocument,
  replaceDocument,
  undo,
} from "../state/appState.svelte";

const handle = { name: "Old.svg" } as FileSystemFileHandle;
function startSave() {
  replaceDocument(createDoc(100, 100), handle.name, handle, false);
  return captureSave();
}

it("a late save cannot link a replacement document to the old file", () => {
  const save = startSave();
  replaceDocument(createDoc(20, 20), "New.svg", null, true);
  save.complete(handle.name, handle);
  expect(app.fileHandle).toBeNull();
  expect(app.fileName).toBe("New.svg");
  expect(app.dirty).toBe(false);
});

it("renaming away and back still invalidates the old destination", () => {
  const save = startSave();
  renameDocument("Changed");
  renameDocument("Old");
  save.complete(handle.name, handle);
  expect(app.fileHandle).toBeNull();
  expect(app.dirty).toBe(true);
});

it("undoing edits made during Save returns to the saved snapshot", () => {
  const save = startSave();
  commitDoc({ ...app.doc, artboard: { ...app.doc.artboard, w: 30 } });
  save.complete("Copy.svg", null);
  expect(app.dirty).toBe(true);
  undo();
  expect(app.dirty).toBe(false);
  expect(app.fileName).toBe("Copy.svg");
});

const record = { svg: "<svg/>", fileName: "old.svg", dirty: true };
it("a failed older write cannot retry over a newer flush", async () => {
  const write = vi.fn(async (_rec: typeof record) => {}).mockRejectedValueOnce(new Error("lost"));
  const { scheduleAutosave, flushAutosave } = createAutosaveScheduler(write);
  const error = vi.fn();
  for (const fileName of ["old.svg", "new.svg"]) {
    scheduleAutosave(() => ({ ...record, fileName }), error);
    flushAutosave();
  }
  await Promise.resolve();
  flushAutosave();
  expect(write.mock.calls.map(([r]) => r.fileName)).toEqual(["old.svg", "new.svg"]);
  expect(error).not.toHaveBeenCalled();
});

it("serialization errors are reported once and retried on flush", () => {
  const write = vi.fn(async () => {});
  const { scheduleAutosave, flushAutosave } = createAutosaveScheduler(write);
  const error = vi.fn();
  let fails = true;
  scheduleAutosave(() => {
    if (fails) throw new Error("serialization");
    return record;
  }, error);
  flushAutosave();
  flushAutosave();
  expect(error).toHaveBeenCalledTimes(1);
  fails = false;
  flushAutosave();
  expect(write).toHaveBeenCalledWith(record);
});
