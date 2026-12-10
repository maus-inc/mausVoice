import type { Hotkey } from "@maus-inc/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import {
  getAppState,
  produceAppState,
  setAppState,
  useAppStore,
} from "../store";
import { upsertHotkey } from "../utils/app.utils";
import { enqueueHotkeyWrite } from "../utils/hotkey-write-queue";
import { applyReplacedStyleHotkeys } from "../utils/style-hotkey";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../utils/local-data-write-gate";

const mocks = vi.hoisted(() => ({
  list: vi.fn<() => Promise<Hotkey[]>>(),
  sync: vi.fn<() => Promise<void>>(),
  error: vi.fn(),
  isMainWindow: vi.fn(() => true),
  formatMessage: vi.fn(
    ({ defaultMessage }: { defaultMessage: string }) =>
      `translated:${defaultMessage}`,
  ),
}));

vi.mock("../i18n/intl", () => ({
  getIntl: () => ({ formatMessage: mocks.formatMessage }),
}));
vi.mock("../repos", () => ({
  getHotkeyRepo: () => ({ listHotkeys: mocks.list }),
}));
vi.mock("../utils/keyboard.utils", () => ({
  getHotkeySyncRevision: () => 0,
  syncHotkeyCombosToNative: mocks.sync,
}));
vi.mock("../utils/local-data-write-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/local-data-write-gate")>()),
  isMainLocalDataWindow: mocks.isMainWindow,
}));
vi.mock("./app.actions", () => ({ showErrorSnackbar: mocks.error }));

import { loadHotkeys } from "./hotkey.actions";

const deferred = <T>() => {
  let resolve: (value: T) => void = () => {
    throw new Error("Promise was not initialized");
  };
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
};

const binding = (keys: string[], id = "primary"): Hotkey => ({
  id,
  actionName: "dictate",
  keys,
});

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

describe("shortcut load readiness", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sync.mockResolvedValue(undefined);
    mocks.isMainWindow.mockReturnValue(true);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.hotkeyStrategy = "listener";
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("replaces the complete snapshot, removing records deleted on disk", async () => {
    produceAppState((draft) => {
      draft.hotkeyById = { removed: binding(["KeyA"], "removed") };
      draft.settings.hotkeyIds = ["removed"];
      draft.settings.hotkeysStatus = "success";
    });
    mocks.list.mockResolvedValue([binding(["KeyZ"])]);

    await loadHotkeys();

    expect(getAppState().hotkeyById).toEqual({ primary: binding(["KeyZ"]) });
    expect(getAppState().settings.hotkeyIds).toEqual(["primary"]);
  });

  it("does not let an older read overwrite a newer completed request", async () => {
    const oldRead = deferred<Hotkey[]>();
    const newRead = deferred<Hotkey[]>();
    mocks.list
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValueOnce(newRead.promise);

    const older = loadHotkeys();
    await flush();
    const newer = loadHotkeys();
    await flush();
    newRead.resolve([binding(["KeyN"])]);
    await expect(newer).resolves.toBe(true);
    oldRead.resolve([binding(["KeyO"])]);
    await expect(older).resolves.toBe(false);

    expect(getAppState().hotkeyById.primary?.keys).toEqual(["KeyN"]);
    expect(getAppState().settings.hotkeysStatus).toBe("success");
  });

  it("keeps a newer failure authoritative when an older read completes", async () => {
    const oldRead = deferred<Hotkey[]>();
    mocks.list
      .mockReturnValueOnce(oldRead.promise)
      .mockRejectedValueOnce(new Error("database unavailable"));

    const older = loadHotkeys();
    await flush();
    await loadHotkeys();
    oldRead.resolve([binding(["KeyO"])]);
    await older;

    expect(getAppState().settings.hotkeysStatus).toBe("error");
    expect(getAppState().hotkeyById.primary).toBeUndefined();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("waits for a concurrent optimistic edit and rereads instead of publishing an older snapshot", async () => {
    const oldRead = deferred<Hotkey[]>();
    const writeFinished = deferred<void>();
    const edited = binding(["KeyN"]);
    mocks.list.mockReturnValueOnce(oldRead.promise).mockResolvedValue([edited]);

    const loading = loadHotkeys();
    await flush();
    produceAppState((draft) => upsertHotkey(draft, edited));
    const writing = enqueueHotkeyWrite(async () => {
      await writeFinished.promise;
    });
    oldRead.resolve([binding(["KeyO"])]);
    await flush();

    expect(getAppState().settings.hotkeysStatus).toBe("loading");
    expect(getAppState().hotkeyById.primary?.keys).toEqual(["KeyN"]);
    writeFinished.resolve();
    await writing;
    await loading;

    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(getAppState().hotkeyById.primary?.keys).toEqual(["KeyN"]);
    expect(getAppState().settings.hotkeysStatus).toBe("success");
  });

  it("rereads a held snapshot after an unqueued style replacement publishes", async () => {
    const original: Hotkey = {
      id: "style",
      actionName: "switch-to-style:test",
      keys: ["KeyA"],
    };
    const edited = { ...original, keys: ["KeyZ"] };
    const oldRead = deferred<Hotkey[]>();
    produceAppState((draft) => upsertHotkey(draft, original));
    mocks.list.mockReturnValueOnce(oldRead.promise).mockResolvedValue([edited]);

    const loading = loadHotkeys();
    await flush();
    expect(mocks.list).toHaveBeenCalledOnce();
    // The style editor publishes after its repo call, outside the write queue.
    produceAppState((draft) =>
      applyReplacedStyleHotkeys(draft, "switch-to-style:", [edited]),
    );
    oldRead.resolve([original]);

    await expect(loading).resolves.toBe(true);
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(getAppState().hotkeyById.style.keys).toEqual(["KeyZ"]);
  });

  it("publishes a resolved read atomically before a later microtask edits it", async () => {
    const oldRead = deferred<Hotkey[]>();
    const edited = binding(["KeyN"]);
    mocks.list.mockReturnValueOnce(oldRead.promise).mockResolvedValue([edited]);
    const loading = loadHotkeys();
    await flush();
    expect(mocks.list).toHaveBeenCalledOnce();
    const snapshots: string[][] = [];
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (state.hotkeyById !== previous.hotkeyById) {
        snapshots.push(state.hotkeyById.primary?.keys ?? []);
      }
    });

    try {
      oldRead.resolve([binding(["KeyO"])]);
      queueMicrotask(() => {
        produceAppState((draft) => upsertHotkey(draft, edited));
        void enqueueHotkeyWrite(async () => undefined);
      });
      await loading;

      expect(snapshots).toEqual([["KeyO"], ["KeyN"]]);
      expect(mocks.list).toHaveBeenCalledOnce();
      expect(getAppState().hotkeyById.primary?.keys).toEqual(["KeyN"]);
    } finally {
      unsubscribe();
    }
  });

  it("rereads when an edit runs after resolution but before the read continuation", async () => {
    const oldRead = deferred<Hotkey[]>();
    const edited = binding(["KeyN"]);
    mocks.list.mockReturnValueOnce(oldRead.promise).mockResolvedValue([edited]);
    const loading = loadHotkeys();
    await flush();
    expect(mocks.list).toHaveBeenCalledOnce();
    const published: string[][] = [];
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (
        state.settings.hotkeysStatus === "success" &&
        previous.settings.hotkeysStatus !== "success"
      ) {
        published.push(state.hotkeyById.primary?.keys ?? []);
      }
    });

    try {
      // The edit is queued first but runs after resolve, before the read's await.
      queueMicrotask(() => {
        produceAppState((draft) => upsertHotkey(draft, edited));
        void enqueueHotkeyWrite(async () => undefined);
      });
      oldRead.resolve([binding(["KeyO"])]);
      await loading;

      expect(mocks.list).toHaveBeenCalledTimes(2);
      expect(published).toEqual([["KeyN"]]);
      expect(getAppState().hotkeyById.primary?.keys).toEqual(["KeyN"]);
    } finally {
      unsubscribe();
    }
  });

  it("times out a hung read, permits retry, and ignores the late result", async () => {
    vi.useFakeTimers();
    const hung = deferred<Hotkey[]>();
    mocks.list
      .mockReturnValueOnce(hung.promise)
      .mockResolvedValue([binding(["KeyN"])]);

    const first = loadHotkeys();
    await flush();
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(first).resolves.toBe(false);
    expect(getAppState().settings.hotkeysStatus).toBe("error");
    expect(getAppState().settings.hotkeysRequestId).toBeNull();

    await loadHotkeys();
    hung.resolve([binding(["KeyO"])]);
    await flush();
    expect(getAppState().hotkeyById.primary?.keys).toEqual(["KeyN"]);
    expect(getAppState().settings.hotkeysStatus).toBe("success");
  });

  it("reports a repository error and succeeds on retry", async () => {
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
    mocks.list.mockResolvedValueOnce([binding(["KeyR"])]);

    await expect(loadHotkeys()).resolves.toBe(false);
    expect(getAppState().settings.hotkeysStatus).toBe("error");
    expect(mocks.error).toHaveBeenCalledWith(
      "translated:Failed to load hotkeys. Please try again.",
    );
    await expect(loadHotkeys()).resolves.toBe(true);
    expect(getAppState().settings.hotkeysStatus).toBe("success");
    expect(getAppState().hotkeyById.primary?.keys).toEqual(["KeyR"]);
  });

  it("does not push the native grab from a secondary window or before the strategy is known", async () => {
    mocks.list.mockResolvedValue([binding(["KeyN"])]);
    mocks.isMainWindow.mockReturnValue(false);
    await loadHotkeys();
    await flush();
    expect(getAppState().settings.hotkeysStatus).toBe("success");
    expect(mocks.sync).not.toHaveBeenCalled();

    mocks.isMainWindow.mockReturnValue(true);
    produceAppState((draft) => {
      draft.hotkeyStrategy = null;
    });
    await loadHotkeys();
    await flush();
    expect(getAppState().settings.hotkeysStatus).toBe("success");
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("keeps the loaded bindings available when native activation fails", async () => {
    mocks.list.mockResolvedValue([binding(["KeyN"])]);
    mocks.sync.mockRejectedValue(new Error("native listener unavailable"));

    await loadHotkeys();
    await flush();

    expect(getAppState().settings.hotkeysStatus).toBe("success");
    expect(getAppState().hotkeyById.primary?.keys).toEqual(["KeyN"]);
    expect(mocks.error).toHaveBeenCalledWith(
      "translated:Could not activate the current hotkey. Please try again.",
    );
  });

  it("does not request native sync if a clear starts during publication", async () => {
    mocks.list.mockResolvedValue([binding(["KeyN"])]);
    let clearing: Promise<() => void> | undefined;
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (
        state.settings.hotkeysStatus === "success" &&
        previous.settings.hotkeysStatus === "loading"
      ) {
        clearing = beginLocalDataClear();
      }
    });

    try {
      await expect(loadHotkeys()).resolves.toBe(false);
      expect(clearing).toBeDefined();
      expect(mocks.sync).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      const release = await clearing;
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      release?.();
    }
  });

  it("does not remain silently idle if a data clear blocks the read", async () => {
    const releaseClear = await beginLocalDataClear();
    try {
      await loadHotkeys();
      expect(mocks.list).not.toHaveBeenCalled();
      expect(getAppState().settings.hotkeysStatus).toBe("error");
    } finally {
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
  });
});
