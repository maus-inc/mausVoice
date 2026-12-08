// @vitest-environment jsdom
import type { Hotkey } from "@maus-inc/types";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, produceAppState, setAppState } from "../store";
import { LOCAL_USER_ID } from "../utils/user.utils";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  list: vi.fn<() => Promise<Hotkey[]>>(),
  error: vi.fn(),
  isMain: vi.fn(() => true),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: mocks.invoke,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "linux" }));
vi.mock("../i18n/intl", () => ({
  getIntl: () => ({
    formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
      defaultMessage,
  }),
}));
vi.mock("../repos", () => ({
  getHotkeyRepo: () => ({ listHotkeys: mocks.list }),
}));
vi.mock("../utils/local-data-write-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/local-data-write-gate")>()),
  isMainLocalDataWindow: mocks.isMain,
}));
vi.mock("./app.actions", () => ({ showErrorSnackbar: mocks.error }));

import { recoverHotkeysAfterFailedRefresh } from "../utils/hotkey-refresh-recovery";
import { createLoadedHotkeySyncScope } from "../utils/hotkey-sync-readiness";
import { enqueueHotkeyWrite } from "../utils/hotkey-write-queue";
import {
  clearNativeHotkeyGrabs,
  syncHotkeyCombosToNative,
} from "../utils/keyboard.utils";
import {
  beginLocalDataClear,
  getLocalDataClearGeneration,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../utils/local-data-write-gate";
import { loadHotkeys } from "./hotkey.actions";

ensureUiHarness();

const binding = (key: string): Hotkey => ({
  id: "primary",
  actionName: "dictate",
  keys: [key],
});

type Payload = {
  combos?: string[][];
  bindings?: { actionName: string; keys: string[] }[];
};

beforeEach(() => {
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.list.mockReset();
  mocks.error.mockReset();
  mocks.isMain.mockReturnValue(true);
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyStrategy = "bridge";
  state.settings.hotkeysStatus = "success";
  state.settings.hotkeyIds = ["primary"];
  state.hotkeyById.primary = binding("KeyB");
  state.onboarding.dictationOverrideEnabled = true;
  state.userById[LOCAL_USER_ID] = {
    id: LOCAL_USER_ID,
    name: "Tester",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    onboarded: true,
    playInteractionChime: false,
    hasFinishedTutorial: true,
    wordsThisMonth: 0,
    wordsTotal: 0,
  };
  setAppState(state, true);
});

afterEach(async () => {
  mocks.invoke.mockResolvedValue(undefined);
  await clearNativeHotkeyGrabs();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

const startPartialPush = async () => {
  const applied: Record<string, Payload> = {};
  const compositorHistory: Payload[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let blocked = false;
  mocks.invoke.mockImplementation(async (command: string, payload: Payload) => {
    if (
      !blocked &&
      command === "sync_hotkey_combos" &&
      payload.combos?.some((keys) => keys.includes("KeyA"))
    ) {
      blocked = true;
      await held;
    }
    applied[command] = payload;
    if (command === "sync_compositor_hotkeys") compositorHistory.push(payload);
  });

  await syncHotkeyCombosToNative();
  expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
    actionName: "dictate",
    keys: ["KeyB"],
  });
  mocks.list.mockResolvedValueOnce([binding("KeyA")]);
  await expect(loadHotkeys()).resolves.toBe(true);
  await vi.waitFor(() => expect(blocked).toBe(true));
  return { applied, compositorHistory, release };
};

const startFailingRefresh = async () => {
  let reject!: (error: Error) => void;
  const refresh = new Promise<Hotkey[]>((_, fail) => {
    reject = fail;
  });
  mocks.list.mockReturnValueOnce(refresh);
  const loading = loadHotkeys();
  await vi.waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
  return { reject, loading };
};

const drain = () => syncHotkeyCombosToNative(() => false);

it.each(["before", "after"] as const)(
  "finishes the unchanged last-loaded bridge snapshot when a refresh fails %s the first IPC",
  async (when) => {
    const { applied, release } = await startPartialPush();
    const { reject, loading } = await startFailingRefresh();
    try {
      if (when === "before") {
        reject(new Error("database unavailable"));
        await expect(loading).resolves.toBe(false);
      }
      release();
      await drain();
      expect(applied.sync_hotkey_combos.combos).toContainEqual(["KeyA"]);
      expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
        actionName: "dictate",
        keys: ["KeyA"],
      });
      expect(applied.sync_compositor_hotkeys.bindings).not.toContainEqual({
        actionName: "dictate",
        keys: ["KeyB"],
      });
      if (when === "after") {
        reject(new Error("database unavailable"));
        await expect(loading).resolves.toBe(false);
      }
      expect(getAppState().settings.hotkeysStatus).toBe("error");
    } finally {
      release();
      reject(new Error("test cleanup"));
      await Promise.allSettled([loading]);
    }
  },
);

it("retains the last complete snapshot if a new read starts immediately after publication", async () => {
  const applied: Record<string, Payload> = {};
  mocks.invoke.mockImplementation(async (command: string, payload: Payload) => {
    applied[command] = payload;
  });
  await syncHotkeyCombosToNative();
  let resolveFirst!: (rows: Hotkey[]) => void;
  let rejectSecond!: (error: Error) => void;
  mocks.list
    .mockReturnValueOnce(
      new Promise<Hotkey[]>((resolve) => {
        resolveFirst = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise<Hotkey[]>((_, reject) => {
        rejectSecond = reject;
      }),
    );
  const first = loadHotkeys();
  await vi.waitFor(() => expect(resolveFirst).toBeDefined());
  let second!: Promise<boolean>;
  try {
    resolveFirst([binding("KeyA")]);
    // The read continuation publishes A before this microtask, while the
    // caller of loadHotkeys has not yet resumed from Promise.race.
    queueMicrotask(() => {
      second = loadHotkeys();
    });
    await expect(first).resolves.toBe(true);
    await vi.waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    rejectSecond(new Error("database unavailable"));
    await expect(second).resolves.toBe(false);
    await drain();
    expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
      actionName: "dictate",
      keys: ["KeyA"],
    });
  } finally {
    rejectSecond(new Error("test cleanup"));
  }
});

const queueLastLoadedSnapshot = async () => {
  const applied: Record<string, Payload> = {};
  mocks.invoke.mockImplementation(async (command: string, payload: Payload) => {
    applied[command] = payload;
  });
  await syncHotkeyCombosToNative();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  mocks.invoke.mockImplementationOnce(
    async (command: string, payload: Payload) => {
      await held;
      applied[command] = payload;
    },
  );
  const blocking = syncHotkeyCombosToNative();
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(3));
  mocks.list.mockResolvedValueOnce([binding("KeyA")]);
  await expect(loadHotkeys()).resolves.toBe(true);
  return { applied, release, blocking };
};

it("retains the last complete snapshot if its native push is queued while a refresh is loading", async () => {
  const { applied, release, blocking } = await queueLastLoadedSnapshot();
  const { reject, loading } = await startFailingRefresh();
  try {
    release();
    await blocking;
    await drain();
    expect(getAppState().settings.hotkeysStatus).toBe("loading");
    expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
      actionName: "dictate",
      keys: ["KeyA"],
    });
    reject(new Error("database unavailable"));
    await expect(loading).resolves.toBe(false);
  } finally {
    release();
    reject(new Error("test cleanup"));
    await Promise.allSettled([blocking, loading]);
  }
});

it("retains the last complete snapshot if its native push is queued until a refresh fails", async () => {
  const { applied, release, blocking } = await queueLastLoadedSnapshot();
  mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
  try {
    await expect(loadHotkeys()).resolves.toBe(false);
    release();
    await blocking;
    await drain();
    expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
      actionName: "dictate",
      keys: ["KeyA"],
    });
  } finally {
    release();
    await Promise.allSettled([blocking]);
  }
});

it.each(["queued", "first IPC"] as const)(
  "does not continue a %s snapshot after a database migration invalidates it",
  async (phase) => {
    const queued = phase === "queued" ? await queueLastLoadedSnapshot() : null;
    const partial = phase === "first IPC" ? await startPartialPush() : null;
    const fixture = queued ?? partial;
    if (!fixture) throw new Error("Expected a native sync fixture");
    const { applied, release } = fixture;
    const { reject, loading } = await startFailingRefresh();
    try {
      produceAppState((draft) => {
        draft.voquillMigration.retrying = true;
        draft.settings.hotkeysLoadedGeneration = null;
      });
      reject(new Error("database unavailable"));
      await expect(loading).resolves.toBe(false);
      release();
      await queued?.blocking;
      await drain();
      expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
        actionName: "dictate",
        keys: ["KeyB"],
      });
      expect(applied.sync_compositor_hotkeys.bindings).not.toContainEqual({
        actionName: "dictate",
        keys: ["KeyA"],
      });
    } finally {
      release();
      reject(new Error("test cleanup"));
      await Promise.allSettled([queued?.blocking, loading]);
    }
  },
);

it.each(["owner", "pending write", "settled write", "clear"] as const)(
  "does not start a queued last-loaded push after %s changes",
  async (reason) => {
    const { applied, release, blocking } = await queueLastLoadedSnapshot();
    const { reject, loading } = await startFailingRefresh();
    let finishWrite: (() => void) | undefined;
    let writing: Promise<void> | undefined;
    let releaseClear: (() => void) | undefined;
    try {
      if (reason === "owner") {
        mocks.isMain.mockReturnValue(false);
      } else if (reason === "clear") {
        releaseClear = await beginLocalDataClear();
        localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
        releaseClear();
      } else {
        writing = enqueueHotkeyWrite(
          () => new Promise<void>((resolve) => (finishWrite = resolve)),
        );
        await vi.waitFor(() => expect(finishWrite).toBeDefined());
        if (reason === "settled write") {
          finishWrite?.();
          await writing;
        }
      }
      reject(new Error("database unavailable"));
      await expect(loading).resolves.toBe(false);
      if (reason === "clear") {
        // A later read can fail in the new generation while the old native
        // queue is still held. Status alone must not authorize the old push.
        mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
        await expect(loadHotkeys()).resolves.toBe(false);
        expect(getAppState().settings.hotkeysStatus).toBe("error");
      }
      release();
      await blocking;
      await drain();
      if (reason === "settled write") {
        // The old queued push must skip. The separate recovery may apply the
        // unchanged settled map after the failed read.
        const recoveredListenerCalls = (
          mocks.invoke.mock.calls as [string, Payload][]
        ).filter(
          ([command, payload]) =>
            command === "sync_hotkey_combos" &&
            payload.combos?.some((keys) => keys.includes("KeyA")),
        );
        expect(recoveredListenerCalls).toHaveLength(1);
        expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
          actionName: "dictate",
          keys: ["KeyA"],
        });
      } else {
        expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
          actionName: "dictate",
          keys: ["KeyB"],
        });
      }
    } finally {
      finishWrite?.();
      release();
      reject(new Error("test cleanup"));
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear?.();
      await Promise.allSettled([blocking, loading, writing]);
    }
  },
);

it.each(["pending", "settled"] as const)(
  "does not complete a partial bridge push after a %s write intervenes",
  async (writeState) => {
    const { applied, release } = await startPartialPush();
    const { reject, loading } = await startFailingRefresh();
    let finishWrite!: () => void;
    const writing = enqueueHotkeyWrite(
      () => new Promise<void>((resolve) => (finishWrite = resolve)),
    );
    try {
      await vi.waitFor(() => expect(finishWrite).toBeDefined());
      if (writeState === "settled") {
        finishWrite();
        await writing;
      }
      release();
      await drain();
      expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
        actionName: "dictate",
        keys: ["KeyB"],
      });
      reject(new Error("database unavailable"));
      await expect(loading).resolves.toBe(false);
    } finally {
      finishWrite?.();
      release();
      reject(new Error("test cleanup"));
      await Promise.allSettled([writing, loading]);
    }
  },
);

it.each(["queued", "first IPC"] as const)(
  "does not continue a %s snapshot captured while a write was already pending",
  async (phase) => {
    const applied: Record<string, Payload> = {};
    mocks.invoke.mockImplementation(
      async (command: string, payload: Payload) => {
        applied[command] = payload;
      },
    );
    await syncHotkeyCombosToNative();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let blocked = false;
    mocks.invoke.mockImplementationOnce(
      async (command: string, payload: Payload) => {
        blocked = true;
        await held;
        applied[command] = payload;
      },
    );
    const blocking =
      phase === "queued" ? syncHotkeyCombosToNative() : Promise.resolve(false);
    if (phase === "queued") await vi.waitFor(() => expect(blocked).toBe(true));
    let finishWrite!: () => void;
    const writing = enqueueHotkeyWrite(
      () => new Promise<void>((resolve) => (finishWrite = resolve)),
    );
    await vi.waitFor(() => expect(finishWrite).toBeDefined());
    produceAppState((draft) => {
      draft.hotkeyById.primary = binding("KeyA");
    });
    const scope = createLoadedHotkeySyncScope();
    const syncing = syncHotkeyCombosToNative(
      scope.shouldSync,
      scope.canContinueLoaded,
    );
    try {
      if (phase === "first IPC")
        await vi.waitFor(() => expect(blocked).toBe(true));
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
      });
      finishWrite();
      await writing;
      release();
      await blocking;
      await expect(syncing).resolves.toBe(false);
      expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
        actionName: "dictate",
        keys: ["KeyB"],
      });
    } finally {
      finishWrite();
      release();
      await Promise.allSettled([writing, blocking, syncing]);
    }
  },
);

it("does not complete a partial bridge push after main-window ownership changes", async () => {
  const { applied, release } = await startPartialPush();
  const { reject, loading } = await startFailingRefresh();
  try {
    mocks.isMain.mockReturnValue(false);
    release();
    await drain();
    expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
      actionName: "dictate",
      keys: ["KeyB"],
    });
    reject(new Error("database unavailable"));
    await expect(loading).resolves.toBe(false);
  } finally {
    release();
    reject(new Error("test cleanup"));
    await Promise.allSettled([loading]);
  }
});

it("skips the interrupted snapshot and applies a newer successful one", async () => {
  const { applied, compositorHistory, release } = await startPartialPush();
  try {
    mocks.list.mockResolvedValueOnce([binding("KeyC")]);
    await expect(loadHotkeys()).resolves.toBe(true);
    release();
    await drain();
    expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
      actionName: "dictate",
      keys: ["KeyC"],
    });
    expect(
      compositorHistory.flatMap((entry) => entry.bindings ?? []),
    ).not.toContainEqual({
      actionName: "dictate",
      keys: ["KeyA"],
    });
  } finally {
    release();
  }
});

it("uses the newer published snapshot rather than finishing an older identical push", async () => {
  const { applied, release } = await startPartialPush();
  let reject!: (error: Error) => void;
  try {
    mocks.list.mockResolvedValueOnce([binding("KeyA")]);
    await expect(loadHotkeys()).resolves.toBe(true);
    mocks.list.mockReturnValueOnce(
      new Promise<Hotkey[]>((_, fail) => {
        reject = fail;
      }),
    );
    const loading = loadHotkeys();
    await vi.waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(3));
    reject(new Error("database unavailable"));
    await expect(loading).resolves.toBe(false);
    release();
    await drain();
    expect(applied.sync_compositor_hotkeys.bindings).toContainEqual({
      actionName: "dictate",
      keys: ["KeyA"],
    });
    const calls = mocks.invoke.mock.calls as [string, Payload][];
    const listenerCalls = calls
      .map(([command, payload], index) =>
        command === "sync_hotkey_combos" &&
        payload.combos?.some((keys) => keys.includes("KeyA"))
          ? index
          : -1,
      )
      .filter((index) => index >= 0);
    const compositorIndex = calls.findIndex(
      ([command, payload]) =>
        command === "sync_compositor_hotkeys" &&
        payload.bindings?.some((entry) => entry.keys.includes("KeyA")),
    );
    // A failed-refresh recovery may enqueue another identical push. The first
    // compositor call must still follow the newer publication, not the old IPC.
    expect(listenerCalls.length).toBeGreaterThanOrEqual(2);
    expect(compositorIndex).toBeGreaterThan(listenerCalls[1]);
  } finally {
    release();
    reject?.(new Error("test cleanup"));
  }
});

it("never recovers native grabs after an initial read fails without a complete snapshot", async () => {
  mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
  await expect(loadHotkeys()).resolves.toBe(false);
  await drain();
  expect(getAppState().settings.hotkeysLoadedGeneration).toBeNull();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

it.each(["owner", "clear"] as const)(
  "abandons failed-refresh recovery if %s changes while a write is pending",
  async (reason) => {
    mocks.list.mockResolvedValueOnce([binding("KeyA")]);
    await expect(loadHotkeys()).resolves.toBe(true);
    await drain();
    const previousCalls = mocks.invoke.mock.calls.length;
    const { reject, loading } = await startFailingRefresh();
    let finishWrite!: () => void;
    const writing = enqueueHotkeyWrite(
      () => new Promise<void>((resolve) => (finishWrite = resolve)),
    );
    let releaseClear: (() => void) | undefined;
    try {
      await vi.waitFor(() => expect(finishWrite).toBeDefined());
      reject(new Error("database unavailable"));
      await expect(loading).resolves.toBe(false);
      if (reason === "owner") {
        mocks.isMain.mockReturnValue(false);
      } else {
        releaseClear = await beginLocalDataClear();
        localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
        releaseClear();
      }
      finishWrite();
      await writing;
      await drain();
      expect(mocks.invoke).toHaveBeenCalledTimes(previousCalls);
    } finally {
      finishWrite?.();
      reject(new Error("test cleanup"));
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear?.();
      await Promise.allSettled([loading, writing]);
    }
  },
);

it("lets a newer successful read replace a failed-refresh recovery waiting for a write", async () => {
  const history: Payload[] = [];
  mocks.invoke.mockImplementation(async (command: string, payload: Payload) => {
    if (command === "sync_compositor_hotkeys") history.push(payload);
  });
  mocks.list.mockResolvedValueOnce([binding("KeyA")]);
  await expect(loadHotkeys()).resolves.toBe(true);
  await drain();
  const { reject, loading } = await startFailingRefresh();
  let finishWrite!: () => void;
  const writing = enqueueHotkeyWrite(
    () => new Promise<void>((resolve) => (finishWrite = resolve)),
  );
  let newer: Promise<boolean> | undefined;
  try {
    await vi.waitFor(() => expect(finishWrite).toBeDefined());
    reject(new Error("database unavailable"));
    await expect(loading).resolves.toBe(false);
    mocks.list.mockResolvedValueOnce([binding("KeyC")]);
    newer = loadHotkeys();
    finishWrite();
    await writing;
    await expect(newer).resolves.toBe(true);
    await drain();
    expect(history.at(-1)?.bindings).toContainEqual({
      actionName: "dictate",
      keys: ["KeyC"],
    });
    expect(
      history.slice(1).flatMap((entry) => entry.bindings ?? []),
    ).not.toContainEqual({
      actionName: "dictate",
      keys: ["KeyA"],
    });
  } finally {
    finishWrite?.();
    reject(new Error("test cleanup"));
    await Promise.allSettled([loading, writing, newer]);
  }
});

it("coalesces repeated failed-refresh recoveries behind one held native call", async () => {
  mocks.list.mockResolvedValueOnce([binding("KeyA")]);
  await expect(loadHotkeys()).resolves.toBe(true);
  await drain();
  mocks.invoke.mockClear();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let blocked = false;
  mocks.invoke.mockImplementation(async (command: string) => {
    if (!blocked && command === "sync_hotkey_combos") {
      blocked = true;
      await held;
    }
  });
  mocks.list.mockRejectedValue(new Error("database unavailable"));
  try {
    await expect(loadHotkeys()).resolves.toBe(false);
    await vi.waitFor(() => expect(blocked).toBe(true));
    for (let i = 0; i < 5; i += 1) {
      await expect(loadHotkeys()).resolves.toBe(false);
    }
    expect(mocks.invoke).toHaveBeenCalledOnce();
    release();
    await drain();
    await drain();
    const listenerCalls = mocks.invoke.mock.calls.filter(
      ([command]) => command === "sync_hotkey_combos",
    );
    expect(listenerCalls.length).toBeLessThanOrEqual(2);
    expect(listenerCalls.length).toBeGreaterThanOrEqual(1);
  } finally {
    release();
  }
});

it.each(["current", "superseded"] as const)(
  "reports a %s failed-refresh activation error only while its snapshot is current",
  async (status) => {
    mocks.list.mockResolvedValueOnce([binding("KeyA")]);
    await expect(loadHotkeys()).resolves.toBe(true);
    await drain();
    let rejectNative!: (error: Error) => void;
    let dispatched = false;
    mocks.invoke.mockImplementationOnce(async () => {
      dispatched = true;
      await new Promise<void>((_, reject) => (rejectNative = reject));
    });
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
    try {
      await expect(loadHotkeys()).resolves.toBe(false);
      await vi.waitFor(() => expect(dispatched).toBe(true));
      if (status === "superseded") {
        mocks.list.mockResolvedValueOnce([binding("KeyC")]);
        await expect(loadHotkeys()).resolves.toBe(true);
      }
      rejectNative(new Error("native unavailable"));
      await drain();
      const activationFailures = mocks.error.mock.calls.filter(
        ([message]) =>
          message ===
          "Could not activate the current hotkey. Please try again.",
      );
      expect(activationFailures).toHaveLength(status === "current" ? 1 : 0);
    } finally {
      rejectNative?.(new Error("test cleanup"));
    }
  },
);

it("defers recovery throughout migration and resumes only after it settles", async () => {
  mocks.list.mockResolvedValueOnce([binding("KeyA")]);
  await expect(loadHotkeys()).resolves.toBe(true);
  await drain();
  mocks.invoke.mockClear();
  produceAppState((draft) => {
    draft.voquillMigration.retrying = true;
  });
  mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
  await expect(loadHotkeys()).resolves.toBe(false);
  await drain();
  expect(mocks.invoke).not.toHaveBeenCalled();
  produceAppState((draft) => {
    draft.voquillMigration.retrying = false;
  });
  recoverHotkeysAfterFailedRefresh(getLocalDataClearGeneration());
  await vi.waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith("sync_compositor_hotkeys", {
      bindings: expect.arrayContaining([
        { actionName: "dictate", keys: ["KeyA"] },
      ]),
    }),
  );
});

it.each(["owner", "clear"] as const)(
  "does not finish failed-refresh recovery when %s changes during its first IPC",
  async (reason) => {
    mocks.list.mockResolvedValueOnce([binding("KeyA")]);
    await expect(loadHotkeys()).resolves.toBe(true);
    await drain();
    mocks.invoke.mockClear();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let blocked = false;
    const applied: Record<string, Payload> = {};
    mocks.invoke.mockImplementation(
      async (command: string, payload: Payload) => {
        if (!blocked && command === "sync_hotkey_combos") {
          blocked = true;
          await held;
        }
        applied[command] = payload;
      },
    );
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
    let releaseClear: (() => void) | undefined;
    try {
      await expect(loadHotkeys()).resolves.toBe(false);
      await vi.waitFor(() => expect(blocked).toBe(true));
      if (reason === "owner") mocks.isMain.mockReturnValue(false);
      else releaseClear = await beginLocalDataClear();
      const clearing =
        reason === "clear" ? clearNativeHotkeyGrabs() : undefined;
      release();
      await clearing;
      await drain();
      const nonemptyCompositorCalls = (
        mocks.invoke.mock.calls as [string, Payload][]
      ).filter(
        ([command, payload]) =>
          command === "sync_compositor_hotkeys" &&
          (payload.bindings?.length ?? 0) > 0,
      );
      expect(nonemptyCompositorCalls).toHaveLength(0);
      if (reason === "clear") {
        expect(applied.sync_hotkey_combos.combos).toEqual([]);
        expect(applied.sync_compositor_hotkeys.bindings).toEqual([]);
      }
    } finally {
      release();
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear?.();
    }
  },
);
