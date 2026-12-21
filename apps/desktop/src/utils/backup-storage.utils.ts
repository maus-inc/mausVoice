import {
  LEGACY_LOCAL_STATE_STORAGE_KEY,
  LOCAL_STATE_STORAGE_KEY,
  PREVIEW_LOCAL_STATE_STORAGE_KEY,
  isAppOwnedStorageKey,
} from "./local-storage.utils";
import { LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY } from "./local-data-write-gate";
import { PENDING_DELETE_STORAGE_KEY } from "./pending-transcription-delete";

export const BROWSER_STATE_RECOVERY_STORAGE_KEY =
  "mausvoice:browser-state-recovery";
export const RESTORE_CREDENTIAL_NOTICE_STORAGE_KEY =
  "__mausvoice-restore-credential-notice";

/**
 * Keys that are either transported separately (the persisted Zustand slice) or
 * must not travel at all (the clear latch, the recovery snapshot, analytics
 * queues).
 */
const EXCLUDED_KEYS = new Set([
  LOCAL_STATE_STORAGE_KEY,
  PREVIEW_LOCAL_STATE_STORAGE_KEY,
  LEGACY_LOCAL_STATE_STORAGE_KEY,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
  PENDING_DELETE_STORAGE_KEY,
  BROWSER_STATE_RECOVERY_STORAGE_KEY,
  RESTORE_CREDENTIAL_NOTICE_STORAGE_KEY,
]);

const isExcluded = (key: string): boolean =>
  EXCLUDED_KEYS.has(key) || key.startsWith("mp_") || key.startsWith("__mpq_");

export type BackupValidationCode =
  | "store-invalid-json"
  | "store-not-object"
  | "store-unexpected-key"
  | "settings-invalid-json"
  | "settings-not-object"
  | "settings-non-text"
  | "settings-unexpected-key";

export class BackupValidationError extends Error {
  constructor(readonly code: BackupValidationCode) {
    super(code);
    this.name = "BackupValidationError";
  }
}

export class BackupStorageReadError extends Error {
  constructor(
    readonly field: "preferences" | "settings",
    cause: unknown,
  ) {
    super(
      field === "preferences"
        ? "Unable to read the saved preferences for the backup."
        : "Unable to read the saved settings for the backup.",
      { cause },
    );
    this.name = "BackupStorageReadError";
  }
}

/** The persisted Zustand slice exactly as the store wrote it. */
export const readPersistedLocalState = (): string | null => {
  try {
    return localStorage.getItem(LOCAL_STATE_STORAGE_KEY);
  } catch (error) {
    throw new BackupStorageReadError("preferences", error);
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
  } catch (error) {
    throw new BackupStorageReadError("settings", error);
  }
};

const parsePersistedState = (raw: string): void => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BackupValidationError("store-invalid-json");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BackupValidationError("store-not-object");
  }
  const state = (parsed as { state?: unknown }).state;
  if (state === undefined) return;
  if (state === null || typeof state !== "object" || Array.isArray(state)) {
    throw new BackupValidationError("store-not-object");
  }
  for (const key of Object.keys(state)) {
    if (key !== "local") {
      throw new BackupValidationError("store-unexpected-key");
    }
  }
  const local = (state as { local?: unknown }).local;
  if (
    local !== undefined &&
    (local === null || typeof local !== "object" || Array.isArray(local))
  ) {
    throw new BackupValidationError("store-not-object");
  }
};

const parseObject = (raw: string): Record<string, string> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BackupValidationError("settings-invalid-json");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BackupValidationError("settings-not-object");
  }
  const result: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string") {
      throw new BackupValidationError("settings-non-text");
    }
    result[key] = value;
  }
  return result;
};

type BrowserStateSnapshot = {
  entries: Map<string, string>;
  previewLocalState: string | null;
  legacyLocalState: string | null;
  clearLatch: string | null;
  pendingDeletes: string | null;
  restoreOnStartup?: boolean;
};

const collectBrowserState = (): BrowserStateSnapshot => {
  const entries = new Map<string, string>();
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (
      !key ||
      (isExcluded(key) && key !== LOCAL_STATE_STORAGE_KEY) ||
      (!isAppOwnedStorageKey(key) && key !== LOCAL_STATE_STORAGE_KEY)
    ) {
      continue;
    }
    const value = localStorage.getItem(key);
    if (value !== null) entries.set(key, value);
  }
  return {
    entries,
    previewLocalState: localStorage.getItem(PREVIEW_LOCAL_STATE_STORAGE_KEY),
    legacyLocalState: localStorage.getItem(LEGACY_LOCAL_STATE_STORAGE_KEY),
    clearLatch: localStorage.getItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY),
    pendingDeletes: localStorage.getItem(PENDING_DELETE_STORAGE_KEY),
  };
};

const isRestorableStorageKey = (key: string): boolean =>
  key !== BROWSER_STATE_RECOVERY_STORAGE_KEY &&
  (isAppOwnedStorageKey(key) || key === LOCAL_STATE_STORAGE_KEY);

const clearAppOwnedBrowserState = (): void => {
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (key && isRestorableStorageKey(key)) localStorage.removeItem(key);
  }
};

const writeStoredValue = (key: string, value: string | null): void => {
  if (value !== null) localStorage.setItem(key, value);
};

const restoreBrowserState = (snapshot: BrowserStateSnapshot): void => {
  clearAppOwnedBrowserState();
  for (const [key, value] of snapshot.entries) localStorage.setItem(key, value);
  writeStoredValue(PREVIEW_LOCAL_STATE_STORAGE_KEY, snapshot.previewLocalState);
  writeStoredValue(LEGACY_LOCAL_STATE_STORAGE_KEY, snapshot.legacyLocalState);
  writeStoredValue(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY, snapshot.clearLatch);
  writeStoredValue(PENDING_DELETE_STORAGE_KEY, snapshot.pendingDeletes);
};

type StoredBrowserStateSnapshot = {
  entries: [string, string][];
  previewLocalState: string | null;
  legacyLocalState: string | null;
  clearLatch: string | null;
  pendingDeletes: string | null;
  restoreOnStartup: boolean;
};

const serializeBrowserState = (
  snapshot: BrowserStateSnapshot,
): StoredBrowserStateSnapshot => ({
  entries: [...snapshot.entries],
  previewLocalState: snapshot.previewLocalState,
  legacyLocalState: snapshot.legacyLocalState,
  clearLatch: snapshot.clearLatch,
  pendingDeletes: snapshot.pendingDeletes,
  restoreOnStartup: snapshot.restoreOnStartup === true,
});

const parseSnapshotObject = (
  raw: string,
): Partial<StoredBrowserStateSnapshot> => {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError(
      "The browser-state recovery snapshot is not an object.",
    );
  }
  return parsed as Partial<StoredBrowserStateSnapshot>;
};

const isSnapshotEntry = (entry: unknown): entry is [string, string] =>
  Array.isArray(entry) &&
  entry.length === 2 &&
  typeof entry[0] === "string" &&
  typeof entry[1] === "string";

const parseSnapshotEntries = (value: unknown): Map<string, string> => {
  if (!Array.isArray(value)) {
    throw new TypeError("The browser-state recovery snapshot has no entries.");
  }
  const entries = new Map<string, string>();
  for (const entry of value) {
    if (!isSnapshotEntry(entry)) {
      throw new TypeError("The browser-state recovery snapshot is malformed.");
    }
    entries.set(entry[0], entry[1]);
  }
  return entries;
};

const optionalSnapshotString = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

const parseBrowserState = (raw: string): BrowserStateSnapshot => {
  const stored = parseSnapshotObject(raw);
  return {
    entries: parseSnapshotEntries(stored.entries),
    previewLocalState: optionalSnapshotString(stored.previewLocalState),
    legacyLocalState: optionalSnapshotString(stored.legacyLocalState),
    clearLatch: optionalSnapshotString(stored.clearLatch),
    pendingDeletes: optionalSnapshotString(stored.pendingDeletes),
    restoreOnStartup: stored.restoreOnStartup === true,
  };
};

const writeBrowserStateRecoverySnapshot = (
  snapshot: BrowserStateSnapshot,
): void => {
  localStorage.setItem(
    BROWSER_STATE_RECOVERY_STORAGE_KEY,
    JSON.stringify(serializeBrowserState(snapshot)),
  );
};

const readBrowserStateRecoverySnapshot = (): BrowserStateSnapshot | null => {
  const raw = localStorage.getItem(BROWSER_STATE_RECOVERY_STORAGE_KEY);
  return raw === null ? null : parseBrowserState(raw);
};

/** Put back the state captured before a restore replaced the browser profile. */
export const restoreBrowserStateFromRecoverySnapshot = (): boolean => {
  const snapshot = readBrowserStateRecoverySnapshot();
  if (snapshot === null) return false;
  restoreBrowserState(snapshot);
  clearBrowserStateRecoverySnapshot();
  return true;
};

export const clearBrowserStateRecoverySnapshot = (): void => {
  localStorage.removeItem(BROWSER_STATE_RECOVERY_STORAGE_KEY);
};

/** Mark the snapshot for a restore on the next launch after a failed rollback. */
export const markBrowserStateRecoveryPending = (): boolean => {
  const snapshot = readBrowserStateRecoverySnapshot();
  if (snapshot === null) return false;
  writeBrowserStateRecoverySnapshot({
    ...snapshot,
    restoreOnStartup: true,
  });
  return true;
};

/**
 * Record that the native profile has reached its commit point, so a restart
 * keeps the imported browser state instead of restoring the previous one.
 */
export const markBrowserStateRecoveryCommitted = (): boolean => {
  const snapshot = readBrowserStateRecoverySnapshot();
  if (snapshot === null) return false;
  writeBrowserStateRecoverySnapshot({
    ...snapshot,
    restoreOnStartup: false,
  });
  return true;
};

export const hasPendingBrowserStateRecovery = (): boolean =>
  readBrowserStateRecoverySnapshot()?.restoreOnStartup === true;

export class BrowserStateRollbackError extends Error {
  constructor(applyError: unknown, rollbackError: unknown) {
    super("The previous browser state could not be restored.", {
      cause: rollbackError,
    });
    this.name = "BrowserStateRollbackError";
    this.applyError = applyError;
  }

  readonly applyError: unknown;
}

export const isBrowserStateRollbackError = (
  error: unknown,
): error is BrowserStateRollbackError =>
  error instanceof BrowserStateRollbackError;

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
      throw new BackupValidationError("settings-unexpected-key");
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
  // Until the native restore records its applied marker, a restart rolls the
  // native profile back, so the previous browser state must come back too.
  writeBrowserStateRecoverySnapshot({ ...previous, restoreOnStartup: true });
  const restorePrevious = () => {
    restoreBrowserState(previous);
    clearBrowserStateRecoverySnapshot();
  };

  try {
    clearBrowserState();
    writeBrowserState(input.localState, entries);
  } catch (error) {
    try {
      restorePrevious();
    } catch (rollbackError) {
      throw new BrowserStateRollbackError(error, rollbackError);
    }
    throw error;
  }
  return restorePrevious;
};
