import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDoc } from "../doc/document";
import { app, exportPng, replaceDocument } from "../state/appState.svelte";

/** The render needs a DOM, so it is stubbed; what is under test is what happens after it. */
vi.mock("../persist/png", () => ({
  rasterise: vi.fn(async () => new Blob(["png"], { type: "image/png" })),
  writeClipboardPng: vi.fn(async () => true),
}));
const writePngFile = vi.hoisted(() => vi.fn(async () => "Untitled.png"));
vi.mock("../persist/file-io", async (orig) => ({
  ...(await orig<typeof import("../persist/file-io")>()),
  writePngFile,
}));

beforeEach(() => {
  replaceDocument(createDoc(200, 100), "Untitled.svg", null, true);
  app.notices = [];
  writePngFile.mockClear();
});

describe("exportPng and the dialog's Cancel", () => {
  it("delivers the render while the export is live", async () => {
    await exportPng("artboard", 1, false, { live: () => true });
    expect(writePngFile).toHaveBeenCalledTimes(1);
  });

  it("discards a render the dialog cancelled meanwhile: nothing written, nothing said", async () => {
    let live = true;
    const run = exportPng("artboard", 1, false, { live: () => live });
    live = false; // Cancel, tapped while the render runs
    await run;
    expect(writePngFile).not.toHaveBeenCalled();
    expect(app.shareReady).toBe(null);
    expect(app.notices).toEqual([]);
  });
});
