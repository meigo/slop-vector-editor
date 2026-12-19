import type { AutosaveRecord } from "./autosave";

type Job = { get: () => AutosaveRecord; onError: (err: unknown) => void };

export function createAutosaveScheduler(write: (record: AutosaveRecord) => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: Job | null = null;
  let latest: Job | null = null;
  let reported = false;

  async function run(job: Job) {
    try {
      const record = job.get();
      try {
        await write(record);
      } catch {
        // IndexedDB will reopen on retry. Never enqueue an older snapshot after a newer flush.
        if (latest !== job) return;
        await write(record);
      }
      if (latest === job) reported = false;
    } catch (err) {
      if (latest !== job) return;
      pending ??= job;
      if (!reported) {
        reported = true;
        job.onError(err);
      }
    }
  }

  function flushAutosave() {
    if (!pending) return;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    latest = pending;
    pending = null;
    void run(latest);
  }

  function scheduleAutosave(get: Job["get"], onError: Job["onError"]) {
    if (timer !== null) clearTimeout(timer);
    pending = { get, onError };
    timer = setTimeout(flushAutosave, 3000);
  }

  return { scheduleAutosave, flushAutosave };
}
