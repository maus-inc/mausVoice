import { getCurrentWindow } from "@tauri-apps/api/window";
import { getLogger } from "./log.utils";

const LOCAL_DATA_WRITE_LEASE = Symbol("local-data-write-lease");
const LOCAL_DATA_CLEAR_ERROR = "Local data is being cleared.";
const MAIN_WINDOW_WRITE_ERROR =
  "Local data writes are only allowed from the main window.";
export const LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY =
  "mausvoice:local-data-clear-pending";

type Release = () => void;

type LeaseState = {
  activeReferences: number;
  active: boolean;
};

export type LocalDataWriteLease = {
  readonly [LOCAL_DATA_WRITE_LEASE]: true;
};

export type LocalDataWriteRelease = Release & {
  readonly lease: LocalDataWriteLease;
};

const leaseStates = new WeakMap<LocalDataWriteLease, LeaseState>();

const getBrowserStorage = (): Storage | null => {
  try {
    if (typeof window !== "undefined") return window.localStorage;
    // Tests run in Node with an explicit Storage stub. Production always has a
    // WebView window; the main-window identity check still rejects all writes
    // in any non-browser process.
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/** True when a previous clear still needs to be retried or completed. */
const readPendingLocalDataClearMarker = (): boolean | null => {
  const storage = getBrowserStorage();
  if (!storage) return null;

  try {
    const marker = storage.getItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    return typeof marker === "string" && marker.length > 0;
  } catch {
    return null;
  }
};

export const hasPendingLocalDataClear = (): boolean =>
  readPendingLocalDataClearMarker() === true;

let activeWrites = 0;
let activeClears = 0;
let activeRestores = 0;
let clearRequestGeneration = 0;
let clearRequested = readPendingLocalDataClearMarker() !== false;
let writesDrained: Promise<void> | null = null;
let resolveWritesDrained: (() => void) | null = null;
const writeIdleListeners = new Set<() => void>();
let synchronousLease: LocalDataWriteLease | null = null;

/** True from the start of a clear request until every clear owner releases it. */
export const isLocalDataClearRequested = (): boolean => clearRequested;

/** True while any local-data write lease is held. */
export const hasActiveLocalDataWrites = (): boolean => activeWrites > 0;

/**
 * Resolves once every held write lease is released. A restart reads the store
 * for the work it must not cut short, and a lease is not part of that state, so
 * the caller that is about to quit waits here instead.
 */
export const waitForLocalDataWrites = (): Promise<void> => {
  if (activeWrites === 0) return Promise.resolve();
  return new Promise<void>((resolve) => writeIdleListeners.add(resolve));
};

/** A monotonic token that invalidates remote work started before any clear. */
export const getLocalDataClearGeneration = (): number => clearRequestGeneration;

type LocalDataClearRequestedListener = () => void | Promise<void>;
const localDataClearRequestedListeners =
  new Set<LocalDataClearRequestedListener>();

const notifyLocalDataClearRequestedListener = async (
  listener: LocalDataClearRequestedListener,
): Promise<void> => {
  try {
    await listener();
  } catch (error) {
    getLogger().warning("Local-data clear listener failed", error);
  }
};

/** Subscribe to the clear transition for side effects that need cancellation. */
export const subscribeToLocalDataClearRequested = (
  listener: LocalDataClearRequestedListener,
): (() => void) => {
  localDataClearRequestedListeners.add(listener);
  if (clearRequested) void notifyLocalDataClearRequestedListener(listener);
  return () => {
    localDataClearRequestedListeners.delete(listener);
  };
};

const isPreviewWindow = (): boolean => {
  try {
    return (
      import.meta.env.MODE === "preview" &&
      getCurrentWindow().label === "preview"
    );
  } catch {
    return false;
  }
};

export const isMainLocalDataWindow = (): boolean => {
  try {
    return getCurrentWindow().label === "main";
  } catch {
    return false;
  }
};

const isLocalDataWriteWindow = (): boolean => {
  // The browser preview uses an in-memory repository. Allow its UI to exercise
  // ordinary repository writes, but keep destructive clear operations main-only.
  return isMainLocalDataWindow() || isPreviewWindow();
};

const blockedWriteError = (): Error =>
  new Error(
    isLocalDataWriteWindow() ? LOCAL_DATA_CLEAR_ERROR : MAIN_WINDOW_WRITE_ERROR,
  );

export const assertLocalDataWriteLease = (lease: LocalDataWriteLease): void => {
  if (!leaseStates.get(lease)?.active) {
    throw new Error("Local data write lease is no longer active.");
  }
};

const releaseReference = (lease: LocalDataWriteLease): void => {
  const state = leaseStates.get(lease);
  if (!state?.active) return;

  state.activeReferences -= 1;
  if (state.activeReferences > 0) return;

  state.active = false;
  leaseStates.delete(lease);
  activeWrites -= 1;
  if (activeWrites === 0) {
    resolveWritesDrained?.();
    for (const listener of writeIdleListeners) listener();
    writeIdleListeners.clear();
  }
};

const retainLease = (lease: LocalDataWriteLease): Release => {
  assertLocalDataWriteLease(lease);
  const state = leaseStates.get(lease);
  if (!state) throw new Error("Local data write lease is no longer active.");

  state.activeReferences += 1;
  let retained = true;
  return () => {
    if (!retained) return;
    retained = false;
    releaseReference(lease);
  };
};

export const beginLocalDataWrite = (): LocalDataWriteRelease | null => {
  if (!isLocalDataWriteWindow() || clearRequested) return null;

  const lease = Object.freeze({
    [LOCAL_DATA_WRITE_LEASE]: true as const,
  });
  leaseStates.set(lease, { activeReferences: 1, active: true });
  activeWrites += 1;

  let released = false;
  const release = (() => {
    if (released) return;
    released = true;
    releaseReference(lease);
  }) as LocalDataWriteRelease;
  Object.defineProperty(release, "lease", { value: lease });
  return release;
};

export const withLocalDataWrite = async <T>(
  operation: (lease: LocalDataWriteLease) => Promise<T>,
  existingLease?: LocalDataWriteLease,
): Promise<T> => {
  let lease: LocalDataWriteLease;
  let releaseWrite: Release;

  if (existingLease) {
    lease = existingLease;
    releaseWrite = retainLease(existingLease);
  } else {
    const write = beginLocalDataWrite();
    if (!write) throw blockedWriteError();
    lease = write.lease;
    releaseWrite = write;
  }

  try {
    return await operation(lease);
  } finally {
    releaseWrite();
  }
};

export const withSynchronousLocalDataWriteLease = <T>(
  lease: LocalDataWriteLease,
  operation: () => T,
): T => {
  assertLocalDataWriteLease(lease);
  const previousLease = synchronousLease;
  synchronousLease = lease;
  try {
    return operation();
  } finally {
    synchronousLease = previousLease;
  }
};

export const getSynchronousLocalDataWriteLease =
  (): LocalDataWriteLease | null => synchronousLease;

const runWithSyncWriteLease = <T>(
  operation: (lease: LocalDataWriteLease) => T,
  existingLease: LocalDataWriteLease | undefined,
  onBlocked: () => T,
): T => {
  let lease: LocalDataWriteLease;
  let releaseWrite: Release;

  if (existingLease) {
    lease = existingLease;
    releaseWrite = retainLease(existingLease);
  } else {
    const write = beginLocalDataWrite();
    if (!write) return onBlocked();
    lease = write.lease;
    releaseWrite = write;
  }

  try {
    return withSynchronousLocalDataWriteLease(lease, () => operation(lease));
  } finally {
    releaseWrite();
  }
};

export const withLocalDataWriteSync = <T>(
  operation: (lease: LocalDataWriteLease) => T,
  existingLease?: LocalDataWriteLease,
): T | undefined =>
  runWithSyncWriteLease<T | undefined>(
    operation,
    existingLease,
    () => undefined,
  );

export const withRequiredLocalDataWriteSync = <T>(
  operation: (lease: LocalDataWriteLease) => T,
  existingLease?: LocalDataWriteLease,
): T =>
  runWithSyncWriteLease(operation, existingLease, () => {
    throw blockedWriteError();
  });

const assertCanBeginExclusiveOperation = (
  markClearPending: boolean,
  action: "clear" | "restore",
  storage: Storage | null,
): Storage => {
  const canRun =
    isMainLocalDataWindow() || (action === "restore" && isPreviewWindow());
  if (!canRun) {
    throw new Error(`Only the main window can ${action} local data.`);
  }
  if (!storage) {
    const pastTense = action === "clear" ? "cleared" : "restored";
    throw new Error(
      `Browser storage is unavailable, so local data cannot be ${pastTense} safely.`,
    );
  }
  if (!markClearPending) {
    const pendingClear = readPendingLocalDataClearMarker();
    if (pendingClear !== false) {
      throw new Error(
        pendingClear === true
          ? "Finish the pending local-data clear before restoring a backup."
          : "Unable to confirm that no local-data clear is pending, so the backup was not restored.",
      );
    }
  }
  return storage;
};

const writeClearLatch = (storage: Storage): void => {
  try {
    // Keep a durable latch so a WebView reload after a partial clear cannot
    // silently reopen browser-side writes before the user retries the clear.
    if (storage.getItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY) === null) {
      storage.setItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY, "1");
    }
  } catch (error) {
    throw new Error(
      "Unable to protect the local-data clear from interruption.",
      {
        cause: error,
      },
    );
  }
};

const beginExclusiveLocalDataOperation = async (
  markClearPending: boolean,
  action: "clear" | "restore",
): Promise<Release> => {
  const storage = assertCanBeginExclusiveOperation(
    markClearPending,
    action,
    getBrowserStorage(),
  );
  if (markClearPending && activeRestores > 0) {
    throw new Error("Finish the restore before clearing local data.");
  }
  if (!markClearPending && activeRestores > 0) {
    throw new Error("Finish the current restore before starting another.");
  }
  if (markClearPending) writeClearLatch(storage);

  clearRequested = true;
  activeClears += 1;
  if (!markClearPending) activeRestores += 1;
  clearRequestGeneration += 1;
  const stopping = Promise.all(
    Array.from(
      localDataClearRequestedListeners,
      notifyLocalDataClearRequestedListener,
    ),
  );

  if (activeWrites > 0) {
    writesDrained ??= new Promise<void>((resolve) => {
      resolveWritesDrained = resolve;
    });
    await writesDrained;
  }
  await stopping;

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    activeClears -= 1;
    if (!markClearPending) activeRestores -= 1;
    if (activeClears === 0 && readPendingLocalDataClearMarker() === false) {
      clearRequested = false;
      writesDrained = null;
      resolveWritesDrained = null;
    }
  };
};

export const beginLocalDataClear = (): Promise<Release> =>
  beginExclusiveLocalDataOperation(true, "clear");

/**
 * Close browser-side writes for a profile restore. It shares the clear gate's
 * generation and listener fan-out, so a window that is mid-write cannot write
 * its stale slice back over the restored profile. Unlike a clear it writes no
 * durable latch: a restore that never completes is recovered on the next
 * launch from the native restore marker.
 */
export const beginLocalDataRestore = (): Promise<Release> =>
  beginExclusiveLocalDataOperation(false, "restore");
