/** Open/save plain .svg files. Chromium desktop gets the File System Access API (save in place);
 *  everything else (iPad Safari, Firefox) opens through a file input and saves as a download. */

type PickerType = { description: string; accept: Record<string, string[]> };

declare global {
  interface Window {
    showOpenFilePicker?: (opts: { types: PickerType[] }) => Promise<FileSystemFileHandle[]>;
    showSaveFilePicker?: (opts: {
      suggestedName: string;
      types: PickerType[];
    }) => Promise<FileSystemFileHandle>;
  }
}

const TYPES: PickerType[] = [{ description: "SVG image", accept: { "image/svg+xml": [".svg"] } }];
const PNG_TYPES: PickerType[] = [{ description: "PNG image", accept: { "image/png": [".png"] } }];

/** How long the object URL outlives the click. Revoking it in the same tick is what MDN's example
 *  does, but the browser only has to have **started** the fetch by then — and on iPad a short
 *  revoke can kill a download it has only just begun. slop-animator found this with multi-hundred-
 *  MB project zips; our files are smaller, but the reasoning holds and the cost is nil
 *  (spec M13 §8). */
const REVOKE_DELAY_MS = 60_000;

/** Trigger a browser download of `blob` as `name`. The fallback for every browser without a save
 *  picker — and on iPad, the thing Save to Files exists to replace. */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}

export type OpenedFile = { text: string; name: string; handle: FileSystemFileHandle | null };

const isAbort = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

export async function pickSvgFile(): Promise<OpenedFile | null> {
  if (window.showOpenFilePicker) {
    const handles = await pick(() => window.showOpenFilePicker!({ types: TYPES }));
    if (!handles) return null;
    const [handle] = handles;
    const file = await handle.getFile();
    return { text: await file.text(), name: file.name, handle };
  }
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".svg,image/svg+xml";
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
  return file ? { text: await file.text(), name: file.name, handle: null } : null;
}

/** Only the picker can be cancelled silently. An AbortError during I/O is a failure. */
async function pick<T>(show: () => Promise<T>): Promise<T | null> {
  try {
    return await show();
  } catch (err) {
    if (isAbort(err)) return null;
    throw err;
  }
}

async function writeTo(handle: FileSystemFileHandle, data: string | Blob): Promise<void> {
  const stream = await handle.createWritable();
  try {
    await stream.write(data);
    await stream.close();
  } catch (err) {
    await stream.abort().catch(() => undefined);
    throw err;
  }
}

export async function writeSvgFile(
  text: string,
  name: string,
  handle: FileSystemFileHandle | null,
  asNew: boolean,
): Promise<{ name: string; handle: FileSystemFileHandle | null } | null> {
  if (handle && !asNew) {
    await writeTo(handle, text);
    return { name: handle.name, handle };
  }
  if (window.showSaveFilePicker) {
    const target = await pick(() =>
      window.showSaveFilePicker!({ suggestedName: name, types: TYPES }),
    );
    if (!target) return null;
    await writeTo(target, text);
    return { name: target.name, handle: target };
  }
  downloadBlob(new Blob([text], { type: "image/svg+xml" }), name);
  return { name, handle: null };
}

/** Spec (M12) §3. Deliberately separate from `writeSvgFile` rather than a generalisation of it: a
 *  PNG never saves in place, so it needs none of the handle bookkeeping invariant 10 protects, and
 *  entangling the two would put that rule at risk for no gain. Returns the saved name, or null if
 *  the user cancelled the picker. */
export async function writePngFile(blob: Blob, name: string): Promise<string | null> {
  if (window.showSaveFilePicker) {
    const target = await pick(() =>
      window.showSaveFilePicker!({ suggestedName: name, types: PNG_TYPES }),
    );
    if (!target) return null;
    await writeTo(target, blob);
    return target.name;
  }
  downloadBlob(blob, name);
  return name;
}
