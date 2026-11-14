import { afterEach, describe, expect, it, vi } from "vitest";

/** Review 2026-11-14: a failed autosave write dropped the connection but was never retried, and
 *  `flushAutosave` ran only while a debounce timer was pending — so on iPad a lost Safari
 *  connection, one edit and then backgrounding lost that edit. */

function fakeIndexedDB() {
  const env = { broken: false, opens: 0, dbs: [] as { dead: boolean }[] };
  const data = new Map<string, unknown>();
  const idb = {
    open() {
      env.opens++;
      const state = { dead: false };
      env.dbs.push(state);
      const req: { result?: unknown; onsuccess?: () => void } = {};
      queueMicrotask(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => undefined,
          close() {},
          transaction() {
            if (state.dead || env.broken) {
              throw new DOMException("Connection lost", "InvalidStateError");
            }
            const tx: { oncomplete?: () => void; objectStore: () => unknown } = {
              objectStore: () => ({ put: (v: unknown, k: string) => data.set(k, v) }),
            };
            setTimeout(() => tx.oncomplete?.(), 0);
            return tx;
          },
        };
        req.onsuccess?.();
      });
      return req;
    },
  };
  return { idb, env, data };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("autosave after a failed write", () => {
  it("retries once on a reopened connection, with no notice", async () => {
    const fake = fakeIndexedDB();
    vi.stubGlobal("indexedDB", fake.idb);
    const { writeAutosave, scheduleAutosave, flushAutosave } = await import("../persist/autosave");
    await writeAutosave({ svg: "<svg/>", fileName: "old.svg", dirty: false });
    fake.env.dbs[0].dead = true; // Safari lost it without `onclose`
    const onError = vi.fn();
    scheduleAutosave(() => ({ svg: "<svg/>", fileName: "edit.svg", dirty: true }), onError);
    flushAutosave(); // the page is being hidden
    await settle();
    expect(onError).not.toHaveBeenCalled();
    expect((fake.data.get("current") as { fileName: string }).fileName).toBe("edit.svg");
  });

  it("keeps the write pending, so the next flush writes it again", async () => {
    const fake = fakeIndexedDB();
    vi.stubGlobal("indexedDB", fake.idb);
    const { scheduleAutosave, flushAutosave } = await import("../persist/autosave");
    fake.env.broken = true;
    const onError = vi.fn();
    scheduleAutosave(() => ({ svg: "<svg/>", fileName: "edit.svg", dirty: true }), onError);
    flushAutosave();
    await settle();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(fake.data.has("current")).toBe(false);
    fake.env.broken = false;
    flushAutosave(); // no new edit, only the page hidden again
    await settle();
    expect((fake.data.get("current") as { fileName: string }).fileName).toBe("edit.svg");
    // One notice per outage (invariant 9), however many writes it took.
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
