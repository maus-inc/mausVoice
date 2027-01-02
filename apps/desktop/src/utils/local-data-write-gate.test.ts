import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getCurrentWindowMock } = vi.hoisted(() => ({
  getCurrentWindowMock: vi.fn(() => ({ label: "main" })),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: getCurrentWindowMock,
}));

import {
  beginLocalDataClear,
  beginLocalDataRestore,
  beginLocalDataWrite,
  getLocalDataClearGeneration,
  hasActiveLocalDataWrites,
  hasPendingLocalDataClear,
  isLocalDataClearRequested,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
  subscribeToLocalDataClearRequested,
  waitForLocalDataWrites,
  withLocalDataWrite,
} from "./local-data-write-gate";

let storageEntries = new Map<string, string>();

const createStorage = (): Storage =>
  ({
    get length() {
      return storageEntries.size;
    },
    key: (index: number) => [...storageEntries.keys()][index] ?? null,
    getItem: (key: string) => storageEntries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storageEntries.set(key, value);
    },
    removeItem: (key: string) => {
      storageEntries.delete(key);
    },
    clear: () => storageEntries.clear(),
  }) satisfies Storage;

describe("local data write gate", () => {
  beforeEach(() => {
    getCurrentWindowMock.mockReturnValue({ label: "main" });
    storageEntries = new Map();
    vi.stubGlobal("window", { localStorage: createStorage() });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("resolves a write wait only once the last lease is released", async () => {
    const releaseFirstWrite = beginLocalDataWrite();
    const releaseSecondWrite = beginLocalDataWrite();
    expect(hasActiveLocalDataWrites()).toBe(true);

    let settled = false;
    const waiting = waitForLocalDataWrites().then(() => {
      settled = true;
    });

    releaseFirstWrite?.();
    await Promise.resolve();
    expect(settled).toBe(false);

    releaseSecondWrite?.();
    await waiting;
    expect(hasActiveLocalDataWrites()).toBe(false);
    await expect(waitForLocalDataWrites()).resolves.toBeUndefined();
  });

  it("drains active writes and blocks new writes until every clear finishes", async () => {
    const releaseFirstWrite = beginLocalDataWrite();
    const releaseSecondWrite = beginLocalDataWrite();
    expect(releaseFirstWrite).not.toBeNull();
    expect(releaseSecondWrite).not.toBeNull();

    let releaseFirstClear: (() => void) | undefined;
    let releaseSecondClear: (() => void) | undefined;
    const firstClear = beginLocalDataClear();
    const secondClear = beginLocalDataClear();
    let firstClearReady = false;
    let secondClearReady = false;
    const firstClearObserved = firstClear.then((release) => {
      releaseFirstClear = release;
      firstClearReady = true;
    });
    const secondClearObserved = secondClear.then((release) => {
      releaseSecondClear = release;
      secondClearReady = true;
    });

    try {
      expect(beginLocalDataWrite()).toBeNull();
      expect(firstClearReady).toBe(false);
      expect(secondClearReady).toBe(false);

      releaseFirstWrite?.();
      await Promise.resolve();
      expect(firstClearReady).toBe(false);
      expect(secondClearReady).toBe(false);

      releaseSecondWrite?.();
      await Promise.all([
        firstClear,
        firstClearObserved,
        secondClear,
        secondClearObserved,
      ]);
      expect(firstClearReady).toBe(true);
      expect(secondClearReady).toBe(true);
      expect(beginLocalDataWrite()).toBeNull();
      expect(hasPendingLocalDataClear()).toBe(true);

      releaseFirstClear?.();
      expect(beginLocalDataWrite()).toBeNull();
      storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseSecondClear?.();
      const releaseNextWrite = beginLocalDataWrite();
      expect(releaseNextWrite).not.toBeNull();
      releaseNextWrite?.();
    } finally {
      releaseFirstWrite?.();
      releaseSecondWrite?.();
      storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseFirstClear?.();
      releaseSecondClear?.();
      if (!releaseFirstClear) {
        const release = await firstClear;
        release();
      }
      if (!releaseSecondClear) {
        const release = await secondClear;
        release();
      }
    }
  });

  it("keeps the interruption marker until the clear is completed", async () => {
    expect(isLocalDataClearRequested()).toBe(false);

    const releaseClear = await beginLocalDataClear();
    try {
      expect(isLocalDataClearRequested()).toBe(true);
      expect(hasPendingLocalDataClear()).toBe(true);
      expect(beginLocalDataWrite()).toBeNull();
    } finally {
      storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }

    expect(isLocalDataClearRequested()).toBe(false);
  });

  it("notifies cancellation listeners before waiting for local writes to drain", async () => {
    const releaseWrite = beginLocalDataWrite();
    expect(releaseWrite).not.toBeNull();
    if (!releaseWrite) throw new Error("expected an active write");

    const listener = vi.fn();
    const unsubscribe = subscribeToLocalDataClearRequested(listener);
    const lateListener = vi.fn();
    let unsubscribeLate: (() => void) | undefined;
    let releaseClear: (() => void) | undefined;
    const clearing = beginLocalDataClear().then((release) => {
      releaseClear = release;
      return release;
    });

    try {
      expect(listener).toHaveBeenCalledTimes(1);
      expect(isLocalDataClearRequested()).toBe(true);
      expect(beginLocalDataWrite()).toBeNull();

      unsubscribeLate = subscribeToLocalDataClearRequested(lateListener);
      expect(lateListener).toHaveBeenCalledTimes(1);

      releaseWrite();
      releaseClear = await clearing;
      expect(beginLocalDataWrite()).toBeNull();
    } finally {
      releaseWrite();
      unsubscribe();
      unsubscribeLate?.();
      storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      if (releaseClear) {
        releaseClear();
      } else {
        (await clearing)();
      }
    }
  });

  it("does not finish beginning a clear while a subsystem is still closing", async () => {
    let finishClose: () => void = () => undefined;
    const unsubscribe = subscribeToLocalDataClearRequested(
      () =>
        new Promise<void>((resolve) => {
          finishClose = resolve;
        }),
    );
    const started = vi.fn();
    const clearing = beginLocalDataClear().then((release) => {
      started();
      return release;
    });
    try {
      await Promise.resolve();
      expect(started).not.toHaveBeenCalled();
      expect(isLocalDataClearRequested()).toBe(true);
    } finally {
      finishClose();
      unsubscribe();
      storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      (await clearing)();
    }
    expect(started).toHaveBeenCalledOnce();
  });

  it("invalidates remote work across every clear attempt, including retries", async () => {
    const initialGeneration = getLocalDataClearGeneration();
    const releaseFirstClear = await beginLocalDataClear();
    expect(getLocalDataClearGeneration()).toBe(initialGeneration + 1);

    storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    releaseFirstClear();
    expect(getLocalDataClearGeneration()).toBe(initialGeneration + 1);

    const releaseRetry = await beginLocalDataClear();
    expect(getLocalDataClearGeneration()).toBe(initialGeneration + 2);
    storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    releaseRetry();
  });

  it("preserves the value of a recovery marker that already exists", async () => {
    storageEntries.set(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY, "interrupted");

    const releaseClear = await beginLocalDataClear();
    try {
      expect(hasPendingLocalDataClear()).toBe(true);
      expect(storageEntries.get(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY)).toBe(
        "interrupted",
      );
    } finally {
      storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }

    expect(isLocalDataClearRequested()).toBe(false);
  });

  it("keeps writes blocked if the clear marker cannot be checked on release", async () => {
    const releaseClear = await beginLocalDataClear();
    const storage = window.localStorage;
    const originalGetItem = storage.getItem.bind(storage);
    storage.getItem = () => {
      throw new Error("localStorage became unavailable");
    };

    releaseClear();
    expect(isLocalDataClearRequested()).toBe(true);
    expect(beginLocalDataWrite()).toBeNull();

    storage.getItem = originalGetItem;
    const retryRelease = await beginLocalDataClear();
    storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    retryRelease();
    expect(isLocalDataClearRequested()).toBe(false);
  });

  it("fails closed when the current window identity cannot be read", async () => {
    getCurrentWindowMock.mockImplementation(() => {
      throw new Error("window label unavailable");
    });

    expect(beginLocalDataWrite()).toBeNull();
    await expect(withLocalDataWrite(async () => undefined)).rejects.toThrow(
      "Local data writes are only allowed from the main window.",
    );
    await expect(beginLocalDataClear()).rejects.toThrow(
      "Only the main window can clear local data.",
    );
  });

  it("keeps an explicit lease valid until every nested write settles", async () => {
    const releaseOwner = beginLocalDataWrite();
    expect(releaseOwner).not.toBeNull();
    if (!releaseOwner) throw new Error("expected an owner lease");

    let finishChild: (() => void) | undefined;
    const child = withLocalDataWrite(
      (lease) =>
        new Promise<void>((resolve) => {
          expect(lease).toBe(releaseOwner.lease);
          finishChild = resolve;
        }),
      releaseOwner.lease,
    );

    releaseOwner();
    let clearReady = false;
    const clearing = beginLocalDataClear().then((release) => {
      clearReady = true;
      return release;
    });
    await Promise.resolve();
    expect(clearReady).toBe(false);

    finishChild?.();
    await child;
    const releaseClear = await clearing;
    expect(clearReady).toBe(true);
    storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    releaseClear();
  });

  it("rejects a guarded operation instead of starting it during clear", async () => {
    const releaseClear = await beginLocalDataClear();
    let didWrite = false;

    try {
      await expect(
        withLocalDataWrite(async () => {
          didWrite = true;
        }),
      ).rejects.toThrow("Local data is being cleared.");
      expect(didWrite).toBe(false);
    } finally {
      storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
  });

  it("allows preview repository writes without enabling a local-data clear", async () => {
    vi.stubEnv("MODE", "preview");
    getCurrentWindowMock.mockReturnValue({ label: "preview" });

    const operation = vi.fn(async () => "preview write");
    await expect(withLocalDataWrite(operation)).resolves.toBe("preview write");
    expect(operation).toHaveBeenCalledTimes(1);
    await expect(beginLocalDataClear()).rejects.toThrow(
      "Only the main window can clear local data.",
    );
  });

  it("allows a restore from the preview window without enabling a clear", async () => {
    vi.stubEnv("MODE", "preview");
    getCurrentWindowMock.mockReturnValue({ label: "preview" });

    const release = await beginLocalDataRestore();
    expect(isLocalDataClearRequested()).toBe(true);
    release();
    expect(isLocalDataClearRequested()).toBe(false);
    await expect(beginLocalDataClear()).rejects.toThrow(
      "Only the main window can clear local data.",
    );
  });

  it("allows local-data writes and clears only from the main window", async () => {
    getCurrentWindowMock.mockReturnValue({ label: "composer" });

    expect(beginLocalDataWrite()).toBeNull();
    await expect(withLocalDataWrite(async () => undefined)).rejects.toThrow(
      "Local data writes are only allowed from the main window.",
    );
    await expect(beginLocalDataClear()).rejects.toThrow(
      "Only the main window can clear local data.",
    );
  });

  it("closes writes for a restore without leaving a durable clear latch", async () => {
    const release = await beginLocalDataRestore();
    expect(isLocalDataClearRequested()).toBe(true);
    expect(storageEntries.has(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY)).toBe(
      false,
    );
    release();
    expect(isLocalDataClearRequested()).toBe(false);
  });

  it("refuses a clear during a restore without leaving a clear latch", async () => {
    const release = await beginLocalDataRestore();

    await expect(beginLocalDataClear()).rejects.toThrow(
      "Finish the restore before clearing local data.",
    );
    expect(storageEntries.has(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY)).toBe(
      false,
    );

    release();
    expect(isLocalDataClearRequested()).toBe(false);
  });

  it("rejects a restore started outside the main window", async () => {
    getCurrentWindowMock.mockReturnValue({ label: "composer" });

    await expect(beginLocalDataRestore()).rejects.toThrow(
      "Only the main window can restore local data.",
    );
    expect(storageEntries.has(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY)).toBe(
      false,
    );
  });

  it("rejects a restore while a clear is still pending", async () => {
    storageEntries.set(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY, "1");

    await expect(beginLocalDataRestore()).rejects.toThrow(
      "Finish the pending local-data clear before restoring a backup.",
    );
  });

  it("rejects a restore when the clear marker cannot be read", async () => {
    const storage = createStorage();
    vi.stubGlobal("window", {
      localStorage: {
        ...storage,
        getItem: () => {
          throw new Error("storage denied");
        },
      },
    });
    await expect(beginLocalDataRestore()).rejects.toThrow(
      "Unable to confirm that no local-data clear is pending",
    );
  });

  it("restores the write block when a pending clear survives a WebView reload", async () => {
    storageEntries.set(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY, "1");
    vi.resetModules();

    const reloadedGate = await import("./local-data-write-gate");
    expect(reloadedGate.hasPendingLocalDataClear()).toBe(true);
    expect(reloadedGate.isLocalDataClearRequested()).toBe(true);
    expect(reloadedGate.beginLocalDataWrite()).toBeNull();

    storageEntries.delete(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    const storage = window.localStorage;
    const originalGetItem = storage.getItem.bind(storage);
    storage.getItem = () => {
      throw new Error("localStorage is temporarily unavailable");
    };
    vi.resetModules();
    const unreadableGate = await import("./local-data-write-gate");
    expect(unreadableGate.isLocalDataClearRequested()).toBe(true);
    expect(unreadableGate.beginLocalDataWrite()).toBeNull();

    storage.getItem = originalGetItem;
    vi.resetModules();
    const cleanGate = await import("./local-data-write-gate");
    expect(cleanGate.isLocalDataClearRequested()).toBe(false);
  });
});
