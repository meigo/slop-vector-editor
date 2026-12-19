import { createAutosaveScheduler } from "./autosave-scheduler";

const DB_NAME = "slop-vector-editor";
const DB_VERSION = 1;
const STORE = "autosave";
const KEY = "current";

export type AutosaveRecord = { svg: string; fileName: string; dirty: boolean };

/** One shared connection, memoised as a promise; dropped on failure/close so it is retried. */
let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  }).catch((err: unknown) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

/** Runs `fn` on the shared connection, dropping the connection when it fails so the next call
 *  reopens it (review M4, 2026-10-17): Safari can lose one without `onclose`, after which every
 *  `transaction()` on it throws — and autosave stayed dead for the session. */
async function withDb<T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const p = open();
  const db = await p;
  try {
    return await fn(db);
  } catch (err) {
    if (dbPromise === p) {
      dbPromise = null;
      db.close();
    }
    throw err;
  }
}

export function loadAutosave(): Promise<AutosaveRecord | null> {
  return withDb(async (db) => {
    const rec = await request(db.transaction(STORE, "readonly").objectStore(STORE).get(KEY));
    return (rec as AutosaveRecord | undefined) ?? null;
  });
}

export function writeAutosave(rec: AutosaveRecord): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(rec, KEY);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    });
  });
}

export const { scheduleAutosave, flushAutosave } = createAutosaveScheduler(writeAutosave);
