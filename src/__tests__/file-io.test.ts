import { afterEach, expect, it, vi } from "vitest";
import { writeSvgFile, writePngFile } from "../persist/file-io";

afterEach(() => vi.unstubAllGlobals());

it("cancelling the picker skips the write", async () => {
  vi.stubGlobal("window", {
    showSaveFilePicker: async () => {
      throw new DOMException("cancel", "AbortError");
    },
  });
  expect(await writeSvgFile("", "art.svg", null, true)).toBeNull();
});

it("reports an aborted write after picking and releases the stream for SVG and PNG", async () => {
  const failure = new DOMException("write failed", "AbortError");
  const stream = {
    write: vi.fn().mockRejectedValue(failure),
    close: vi.fn(),
    abort: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal("window", {
    showSaveFilePicker: async () => ({ createWritable: async () => stream }),
  });
  await expect(writeSvgFile("", "art.svg", null, true)).rejects.toBe(failure);
  await expect(writePngFile(new Blob(), "art.png")).rejects.toBe(failure);
  expect(stream.abort).toHaveBeenCalledTimes(2);
  expect(stream.close).not.toHaveBeenCalled();
});
