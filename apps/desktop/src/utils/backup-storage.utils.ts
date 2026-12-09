import {
  LEGACY_LOCAL_STATE_STORAGE_KEY,
  LOCAL_STATE_STORAGE_KEY,
  PREVIEW_LOCAL_STATE_STORAGE_KEY,
  isAppOwnedStorageKey,
} from "./local-storage.utils";
import { LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY } from "./local-data-write-gate";
import { PENDING_DELETE_STORAGE_KEY } from "./pending-transcription-delete";

/**
 * Keys that are either transported separately (the persisted Zustand slice) or
 * must not travel at all (the clear latch, analytics queues).
 */
const EXCLUDED_KEYS = new Set([
  LOCAL_STATE_STORAGE_KEY,
  PREVIEW_LOCAL_STATE_STORAGE_KEY,
  LEGACY_LOCAL_STATE_STORAGE_KEY,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
  PENDING_DELETE_STORAGE_KEY,
]);

const isExcluded = (key: string): boolean =>
  EXCLUDED_KEYS.has(key) || key.startsWith("mp_") || key.startsWith("__mpq_");

/** The persisted Zustand slice exactly as the store wrote it. */
export const readPersistedLocalState = (): string | null => {
  try {
    return localStorage.getItem(LOCAL_STATE_STORAGE_KEY);
  } catch {
    return null;
  }
};

/**
 * Every other app-owned localStorage entry, as a key/value object. The backup
 * carries values verbatim so a restore does not reinterpret a preference.
 */
export const readApplicationStorage = (): string | null => {
  try {
    const entries: Record<string, string> = {};
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || isExcluded(key) || !isAppOwnedStorageKey(key)) continue;
      const value = localStorage.getItem(key);
      if (value !== null) entries[key] = value;
    }
    return Object.keys(entries).length > 0 ? JSON.stringify(entries) : null;
  } catch {
    return null;
  }
};

const parsePersistedState = (raw: string): void => {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The restored store is not an object.");
  }
};

const parseObject = (raw: string): Record<string, string> => {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The restored settings are not an object.");
  }
  const result: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string") {
      throw new TypeError("The restored settings contain a non-text value.");
    }
    result[key] = value;
  }
  return result;
};

type BrowserStateSnapshot = {
  entries: Map<string, string>;
  clearLatch: string | null;
  pendingDeletes: string | null;
};

const collectBrowserState = (): BrowserStateSnapshot => {
  const entries = new Map<string, string>();
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key || (!isAppOwnedStorageKey(key) && key !== LOCAL_STATE_STORAGE_KEY))
      continue;
    const value = localStorage.getItem(key);
    if (value !== null) entries.set(key, value);
  }
  return {
    entries,
    clearLatch: localStorage.getItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY),
    pendingDeletes: localStorage.getItem(PENDING_DELETE_STORAGE_KEY),
  };
};

const restoreBrowserState = (snapshot: BrowserStateSnapshot): void => {
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (key && (isAppOwnedStorageKey(key) || key === LOCAL_STATE_STORAGE_KEY)) {
      localStorage.removeItem(key);
    }
  }
  for (const [key, value] of snapshot.entries) localStorage.setItem(key, value);
  if (snapshot.clearLatch !== null) {
    localStorage.setItem(
      LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
      snapshot.clearLatch,
    );
  }
  if (snapshot.pendingDeletes !== null) {
    localStorage.setItem(PENDING_DELETE_STORAGE_KEY, snapshot.pendingDeletes);
  }
};

const clearBrowserState = (): void => {
  const stale: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key && isAppOwnedStorageKey(key) && !EXCLUDED_KEYS.has(key)) {
      stale.push(key);
    }
  }
  for (const key of stale) localStorage.removeItem(key);
  for (const key of [
    LOCAL_STATE_STORAGE_KEY,
    PREVIEW_LOCAL_STATE_STORAGE_KEY,
    LEGACY_LOCAL_STATE_STORAGE_KEY,
    LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
    PENDING_DELETE_STORAGE_KEY,
  ]) {
    localStorage.removeItem(key);
  }
};

const writeBrowserState = (
  localState: string | null,
  entries: Record<string, string>,
): void => {
  if (localState !== null) {
    localStorage.setItem(LOCAL_STATE_STORAGE_KEY, localState);
  }
  for (const [key, value] of Object.entries(entries)) {
    localStorage.setItem(key, value);
  }
};

const validateRestoredBrowserState = (input: {
  localState: string | null;
  applicationStorage: string | null;
}): Record<string, string> => {
  if (input.localState !== null) parsePersistedState(input.localState);
  const entries =
    input.applicationStorage !== null
      ? parseObject(input.applicationStorage)
      : {};
  for (const key of Object.keys(entries)) {
    if (isExcluded(key) || !isAppOwnedStorageKey(key)) {
      throw new Error("The restored settings contain an unexpected key.");
    }
  }
  return entries;
};

/**
 * Apply the restored browser state and return a function that puts the previous
 * state back. Runs while the local-data write gate is closed, so it writes
 * storage directly rather than through the guarded store.
 */
export const applyRestoredBrowserState = (input: {
  localState: string | null;
  applicationStorage: string | null;
}): (() => void) => {
  const entries = validateRestoredBrowserState(input);
  const previous = collectBrowserState();
  const restorePrevious = () => restoreBrowserState(previous);

  try {
    clearBrowserState();
    writeBrowserState(input.localState, entries);
  } catch (error) {
    restorePrevious();
    throw error;
  }
  return restorePrevious;
};
