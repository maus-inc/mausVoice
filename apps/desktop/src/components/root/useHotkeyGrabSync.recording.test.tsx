// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { enqueueHotkeyWrite } from "../../utils/hotkey-write-queue";
import {
  beginLocalDataClear,
  getLocalDataClearGeneration,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../../utils/local-data-write-gate";
import { LOCAL_USER_ID } from "../../utils/user.utils";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "linux" }));

import {
  canRestoreRecordingGrabs,
  createLoadedHotkeySyncGuard,
} from "../../utils/hotkey-sync-readiness";
import {
  invalidateRetainedRecordingGrabs,
  removeRecordingGrabsFromNative,
  restoreRecordingGrabsFromNative,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import { useHotkeyGrabSync } from "./useHotkeyGrabSync";

ensureUiHarness();

const Hook = ({ main = true }: { main?: boolean }) => {
  useHotkeyGrabSync(main);
  return null;
};

const callsFor = (command: string) =>
  invoke.mock.calls
    .filter(([name]) => name === command)
    .map(
      ([, args]) =>
        args as {
          combos?: string[][];
          bindings?: { actionName: string; keys: string[] }[];
        },
    );

const drain = async () => {
  // This no-op shares the native queue, so everything the subscription already
  // requested has settled before assertions inspect the captured IPC payloads.
  await act(async () => {
    await syncHotkeyCombosToNative(() => false);
  });
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(undefined);
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyStrategy = "listener";
  state.settings.hotkeysStatus = "success";
  state.activeRecordingMode = "dictate";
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
    stylingMode: "manual",
  };
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
    cancel: {
      id: "cancel",
      actionName: "cancel-transcription",
      keys: ["Escape"],
    },
    forward: {
      id: "forward",
      actionName: "switch-writing-style-forward",
      keys: ["KeyF"],
    },
    shared: { id: "shared", actionName: "open-chat", keys: ["KeyF"] },
  };
  setAppState(state, true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

it.each(["loading", "error"] as const)(
  "removes recording-only grabs on stop while shortcuts are %s, without applying a stale map",
  async (status) => {
    act(() => root.render(<Hook />));
    await drain();
    expect(callsFor("sync_hotkey_combos").at(-1)?.combos).toEqual(
      expect.arrayContaining([["Escape"], ["KeyF"], ["KeyA"]]),
    );

    act(() => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = status;
        draft.hotkeyById.primary.keys = ["KeyZ"];
        draft.hotkeyById.cancel.keys = ["KeyX"];
        draft.activeRecordingMode = null;
      });
    });
    await drain();
    const cleanup = callsFor("sync_hotkey_combos").at(-1)?.combos;
    expect(cleanup).toContainEqual(["KeyA"]);
    expect(cleanup).toContainEqual(["KeyF"]); // also owned by open-chat
    expect(cleanup).not.toContainEqual(["Escape"]);
    expect(cleanup).not.toContainEqual(["KeyZ"]);
    expect(cleanup).not.toContainEqual(["KeyX"]);
    expect(callsFor("sync_compositor_hotkeys")).toHaveLength(0);

    act(() => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "success";
      });
    });
    await drain();
    const refreshed = callsFor("sync_hotkey_combos").at(-1)?.combos;
    expect(refreshed).toContainEqual(["KeyZ"]);
    expect(refreshed).not.toContainEqual(["KeyA"]);
  },
);

it("also removes a stale recording grab when an idle push only partially completed", async () => {
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
    });
    root.render(<Hook />);
  });
  await drain();
  expect(callsFor("sync_compositor_hotkeys").at(-1)?.bindings).toEqual(
    expect.arrayContaining([
      { actionName: "cancel-transcription", keys: ["Escape"] },
    ]),
  );

  let release!: () => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  // Temporarily unmount the subscription to queue an idle sync first, then
  // remount it and transition through recording -> stopped while that IPC is
  // in flight. The compositor still has the previous recording set.
  act(() => root.render(<Hook main={false} />));
  produceAppState((draft) => {
    draft.activeRecordingMode = null;
  });
  const syncing = syncHotkeyCombosToNative(
    () => getAppState().settings.hotkeysStatus === "success",
  );
  await Promise.resolve();
  act(() => {
    produceAppState((draft) => {
      draft.activeRecordingMode = "dictate";
    });
    root.render(<Hook />);
  });
  act(() => {
    produceAppState((draft) => {
      draft.activeRecordingMode = null;
      draft.settings.hotkeysStatus = "loading";
    });
  });
  release();
  await syncing;
  await drain();
  expect(callsFor("sync_compositor_hotkeys").at(-1)?.bindings).toEqual([
    { actionName: "dictate", keys: ["KeyA"] },
  ]);
});

it("removes bridge recording bindings without registering stale shortcuts", async () => {
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
    });
    root.render(<Hook />);
  });
  await drain();
  const initial = callsFor("sync_compositor_hotkeys").at(-1)?.bindings;
  expect(initial).toEqual(
    expect.arrayContaining([
      { actionName: "dictate", keys: ["KeyA"] },
      { actionName: "cancel-transcription", keys: ["Escape"] },
      { actionName: "switch-writing-style-forward", keys: ["KeyF"] },
    ]),
  );

  act(() => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "error";
      draft.hotkeyById.primary.keys = ["KeyZ"];
      draft.activeRecordingMode = null;
    });
  });
  await drain();
  expect(callsFor("sync_compositor_hotkeys").at(-1)?.bindings).toEqual([
    { actionName: "dictate", keys: ["KeyA"] },
  ]);
});

it("still attempts compositor cleanup when listener cleanup fails", async () => {
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
    });
    root.render(<Hook />);
  });
  await drain();
  const before = callsFor("sync_compositor_hotkeys").length;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    invoke.mockRejectedValueOnce(new Error("listener cleanup failed"));
    act(() => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
        draft.activeRecordingMode = null;
      });
    });
    await drain();
    expect(callsFor("sync_compositor_hotkeys")).toHaveLength(before + 1);
    expect(callsFor("sync_compositor_hotkeys").at(-1)?.bindings).toEqual([
      { actionName: "dictate", keys: ["KeyA"] },
    ]);
    expect(warn).toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

it.each(["listener", "bridge"] as const)(
  "does not activate an unconfirmed %s binding when a recording push fails",
  async (strategy) => {
    act(() => {
      produceAppState((draft) => {
        draft.hotkeyStrategy = strategy;
      });
      root.render(<Hook />);
    });
    await drain();
    act(() => root.render(<Hook main={false} />));
    produceAppState((draft) => {
      draft.hotkeyById.primary.keys = ["KeyZ"];
    });
    invoke.mockImplementation((command: string) => {
      if (
        command ===
        (strategy === "listener"
          ? "sync_hotkey_combos"
          : "sync_compositor_hotkeys")
      ) {
        return Promise.reject(new Error("native push failed"));
      }
      return Promise.resolve();
    });
    await expect(syncHotkeyCombosToNative()).rejects.toThrow(
      "native push failed",
    );
    invoke.mockResolvedValue(undefined);
    act(() => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
      });
      root.render(<Hook />);
    });
    act(() => {
      produceAppState((draft) => {
        draft.activeRecordingMode = null;
      });
    });
    await drain();
    const cleanup =
      strategy === "listener"
        ? callsFor("sync_hotkey_combos").at(-1)?.combos
        : callsFor("sync_compositor_hotkeys").at(-1)?.bindings;
    // A rejected IPC may have done nothing or partially applied. No shortcut
    // from that unconfirmed payload may be installed as a cleanup operation.
    expect(cleanup).toEqual([]);
  },
);

it("does not send the second cleanup IPC if recording starts during the first", async () => {
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
    });
    root.render(<Hook />);
  });
  await drain();
  let release!: () => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const compositorCalls = callsFor("sync_compositor_hotkeys").length;
  act(() => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "loading";
      draft.activeRecordingMode = null;
    });
  });
  await Promise.resolve();
  await Promise.resolve();
  act(() => {
    produceAppState((draft) => {
      draft.activeRecordingMode = "dictate";
    });
  });
  release();
  await drain();
  expect(callsFor("sync_compositor_hotkeys")).toHaveLength(compositorCalls);
});

it("invalidates cleanup queued before a new recording begins", async () => {
  act(() => root.render(<Hook />));
  await drain();
  let release!: () => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const blocked = syncHotkeyCombosToNative();
  await Promise.resolve();
  const before = callsFor("sync_hotkey_combos").length;
  act(() => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "loading";
      draft.activeRecordingMode = null;
    });
    produceAppState((draft) => {
      draft.activeRecordingMode = "dictate";
    });
  });
  release();
  await blocked;
  await drain();
  expect(callsFor("sync_hotkey_combos")).toHaveLength(before);
});

it("does not run a queued save sync against a refreshing shortcut map", async () => {
  let release!: () => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const blocked = syncHotkeyCombosToNative();
  await Promise.resolve();
  const guard = createLoadedHotkeySyncGuard();
  expect(guard()).toBe(true);
  const saved = syncHotkeyCombosToNative(guard);
  produceAppState((draft) => {
    draft.settings.hotkeysStatus = "loading";
    draft.hotkeyById.primary.keys = ["KeyZ"];
  });
  const before = callsFor("sync_hotkey_combos").length;
  release();
  await blocked;
  await saved;
  expect(callsFor("sync_hotkey_combos")).toHaveLength(before);
});

it("invalidates a saved-key sync when local clear starts", async () => {
  const guard = createLoadedHotkeySyncGuard();
  expect(guard()).toBe(true);
  const releaseClear = await beginLocalDataClear();
  expect(guard()).toBe(false);
  localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
  releaseClear();
  expect(guard()).toBe(false);
});

it.each(["clear", "teardown"] as const)(
  "does not run queued cleanup after %s independently invalidates it",
  async (reason) => {
    act(() => root.render(<Hook />));
    await drain();
    let release!: () => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const blocked = syncHotkeyCombosToNative();
    await Promise.resolve();
    const before = callsFor("sync_hotkey_combos").length;
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "loading";
        draft.activeRecordingMode = null;
      }),
    );
    let releaseClear: (() => void) | undefined;
    if (reason === "clear") releaseClear = await beginLocalDataClear();
    else act(() => root.render(<Hook main={false} />));
    release();
    await blocked;
    await drain();
    expect(callsFor("sync_hotkey_combos")).toHaveLength(before);
    if (releaseClear) {
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
  },
);

it.each(["listener", "bridge"] as const)(
  "restores the last confirmed %s recording grabs when a pending cleanup overlaps restart and a failed refresh",
  async (strategy) => {
    act(() => {
      produceAppState((draft) => {
        draft.hotkeyStrategy = strategy;
        draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
      });
      root.render(<Hook />);
    });
    await drain();
    let release!: () => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const before = callsFor("sync_hotkey_combos").length;
    act(() =>
      produceAppState((draft) => {
        draft.activeRecordingMode = null;
      }),
    );
    await act(async () => {
      await vi.waitFor(() =>
        expect(callsFor("sync_hotkey_combos")).toHaveLength(before + 1),
      );
    });
    expect(callsFor("sync_hotkey_combos").at(-1)?.combos).not.toContainEqual([
      "Escape",
    ]);
    // The changed live map is an uncommitted edit; recovery must wait for it.
    let finishWrite!: () => void;
    const writing = enqueueHotkeyWrite(
      () => new Promise<void>((resolve) => (finishWrite = resolve)),
    );
    await vi.waitFor(() => expect(finishWrite).toBeDefined());
    try {
      act(() => {
        produceAppState((draft) => {
          draft.activeRecordingMode = "dictate";
        });
        produceAppState((draft) => {
          draft.settings.hotkeysStatus = "loading";
          draft.hotkeyById.primary.keys = ["KeyZ"];
          draft.hotkeyById.cancel.keys = ["KeyX"];
        });
      });
      release();
      await drain();
      let listener = callsFor("sync_hotkey_combos").at(-1)?.combos;
      expect(listener).toContainEqual(["Escape"]);
      expect(listener).toContainEqual(["KeyA"]);
      expect(listener).not.toContainEqual(["KeyZ"]);
      expect(listener).not.toContainEqual(["KeyX"]);
      if (strategy === "bridge") {
        expect(callsFor("sync_compositor_hotkeys").at(-1)?.bindings).toEqual(
          expect.arrayContaining([
            { actionName: "cancel-transcription", keys: ["Escape"] },
          ]),
        );
      }
      act(() =>
        produceAppState((draft) => {
          draft.settings.hotkeysStatus = "error";
        }),
      );
      await drain();
      expect(callsFor("sync_hotkey_combos").at(-1)?.combos).toContainEqual([
        "Escape",
      ]);
      act(() => {
        finishWrite();
        produceAppState((draft) => {
          draft.settings.hotkeysStatus = "success";
        });
      });
      await writing;
      await drain();
      listener = callsFor("sync_hotkey_combos").at(-1)?.combos;
      expect(listener).toContainEqual(["KeyZ"]);
      expect(listener).toContainEqual(["KeyX"]);
      expect(listener).not.toContainEqual(["Escape"]);
    } finally {
      release();
      finishWrite();
      await writing;
    }
  },
);

it.each(["during", "after"] as const)(
  "does not restore an invalidated recording payload %s a database retry",
  async (when) => {
    act(() => root.render(<Hook />));
    await drain();
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "loading";
        draft.activeRecordingMode = null;
      }),
    );
    await drain();
    const before = callsFor("sync_hotkey_combos").length;
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
        draft.settings.hotkeysLoadedGeneration = null;
        draft.voquillMigration.retrying = when === "during";
        draft.activeRecordingMode = "dictate";
      }),
    );
    await drain();
    expect(callsFor("sync_hotkey_combos")).toHaveLength(before);
  },
);

it.each([
  ["listener", "during"],
  ["listener", "after"],
  ["bridge", "during"],
  ["bridge", "after"],
] as const)(
  "removes old %s grabs without reapplying an invalidated snapshot %s a database retry",
  async (strategy, when) => {
    act(() => {
      produceAppState((draft) => {
        draft.hotkeyStrategy = strategy;
        draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
      });
      root.render(<Hook />);
    });
    await drain();
    expect(callsFor("sync_hotkey_combos").at(-1)?.combos).toContainEqual([
      "KeyA",
    ]);
    expect(callsFor("sync_hotkey_combos").at(-1)?.combos).toContainEqual([
      "Escape",
    ]);

    // The database may have been replaced. Stopping a take must release its
    // grabs without publishing the old database's idle bindings again.
    invalidateRetainedRecordingGrabs();
    act(() => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
        draft.settings.hotkeysLoadedGeneration = null;
        draft.voquillMigration.retrying = when === "during";
        draft.activeRecordingMode = null;
      });
    });
    await drain();
    expect(callsFor("sync_hotkey_combos").at(-1)?.combos).toEqual([]);
    if (strategy === "bridge") {
      expect(callsFor("sync_compositor_hotkeys").at(-1)?.bindings).toEqual([]);
    }
  },
);

it.each(["sync_hotkey_combos", "sync_compositor_hotkeys"] as const)(
  "empties both old targets when the database is invalidated during %s cleanup",
  async (blockedCommand) => {
    act(() => {
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
        draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
      });
      root.render(<Hook />);
    });
    await drain();
    let release!: () => void;
    let blocked = false;
    const held = new Promise<void>((resolve) => (release = resolve));
    invoke.mockImplementation(async (command: string) => {
      if (!blocked && command === blockedCommand) {
        blocked = true;
        await held;
      }
    });
    try {
      act(() => {
        produceAppState((draft) => {
          draft.activeRecordingMode = null;
        });
      });
      await vi.waitFor(() => expect(blocked).toBe(true));
      invalidateRetainedRecordingGrabs();
      act(() => {
        produceAppState((draft) => {
          draft.settings.hotkeysStatus = "error";
          draft.settings.hotkeysLoadedGeneration = null;
          draft.voquillMigration.retrying = true;
        });
      });
      release();
      await drain();
      expect(callsFor("sync_hotkey_combos").at(-1)?.combos).toEqual([]);
      expect(callsFor("sync_compositor_hotkeys").at(-1)?.bindings).toEqual([]);
    } finally {
      release();
    }
  },
);

it("still clears both invalidated targets if the in-flight cleanup rejects", async () => {
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
      draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
    });
    root.render(<Hook />);
  });
  await drain();
  let rejectFirst!: (error: Error) => void;
  invoke.mockImplementationOnce(
    () => new Promise<void>((_, reject) => (rejectFirst = reject)),
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    act(() => {
      produceAppState((draft) => {
        draft.activeRecordingMode = null;
      });
    });
    await vi.waitFor(() => expect(rejectFirst).toBeDefined());
    invalidateRetainedRecordingGrabs();
    act(() => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
        draft.settings.hotkeysLoadedGeneration = null;
        draft.voquillMigration.retrying = true;
      });
    });
    rejectFirst(new Error("listener cleanup failed"));
    await drain();
    expect(callsFor("sync_hotkey_combos").at(-1)?.combos).toEqual([]);
    expect(callsFor("sync_compositor_hotkeys").at(-1)?.bindings).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "[AppSideEffects] recording grab cleanup failed",
      expect.any(Error),
    );
  } finally {
    rejectFirst?.(new Error("test finished"));
    warn.mockRestore();
  }
});

it("applies a newly loaded database snapshot after invalidated cleanup finishes", async () => {
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
      draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
    });
    root.render(<Hook />);
  });
  await drain();
  let release!: () => void;
  let blocked = false;
  invoke.mockImplementation(async (command: string) => {
    if (!blocked && command === "sync_compositor_hotkeys") {
      blocked = true;
      await new Promise<void>((resolve) => (release = resolve));
    }
  });
  try {
    act(() => {
      produceAppState((draft) => {
        draft.activeRecordingMode = null;
      });
    });
    await vi.waitFor(() => expect(blocked).toBe(true));
    invalidateRetainedRecordingGrabs();
    act(() => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "loading";
        draft.settings.hotkeysLoadedGeneration = null;
        draft.voquillMigration.retrying = true;
      });
      produceAppState((draft) => {
        draft.hotkeyById.primary.keys = ["KeyB"];
        draft.settings.hotkeysStatus = "success";
        draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
        draft.voquillMigration.retrying = false;
      });
    });
    release();
    await drain();
    const listeners = callsFor("sync_hotkey_combos");
    const compositors = callsFor("sync_compositor_hotkeys");
    const emptyListener = listeners.findIndex(
      ({ combos }) => combos?.length === 0,
    );
    const newListener = listeners.findIndex(({ combos }) =>
      combos?.some((combo) => combo.includes("KeyB")),
    );
    const emptyCompositor = compositors.findIndex(
      ({ bindings }) => bindings?.length === 0,
    );
    const newCompositor = compositors.findIndex(({ bindings }) =>
      bindings?.some(
        (binding) =>
          binding.actionName === "dictate" && binding.keys.includes("KeyB"),
      ),
    );
    expect(emptyListener).toBeGreaterThan(0);
    expect(emptyListener).toBeLessThan(newListener);
    expect(emptyCompositor).toBeGreaterThan(0);
    expect(emptyCompositor).toBeLessThan(newCompositor);
    expect(listeners.at(-1)?.combos).toContainEqual(["KeyB"]);
    expect(listeners.at(-1)?.combos).not.toContainEqual(["KeyA"]);
    expect(compositors.at(-1)?.bindings).toEqual([
      { actionName: "dictate", keys: ["KeyB"] },
    ]);
  } finally {
    release?.();
  }
});

it("rechecks recording ownership between corrective cleanup commands", async () => {
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
      draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
    });
    root.render(<Hook />);
  });
  await drain();
  let releaseFirst!: () => void;
  let releaseCorrection!: () => void;
  let listenerCalls = 0;
  invoke.mockImplementation(async (command: string) => {
    if (command !== "sync_hotkey_combos") return;
    listenerCalls += 1;
    if (listenerCalls === 1) {
      await new Promise<void>((resolve) => (releaseFirst = resolve));
    } else if (listenerCalls === 2) {
      await new Promise<void>((resolve) => (releaseCorrection = resolve));
    }
  });
  try {
    act(() => {
      produceAppState((draft) => {
        draft.activeRecordingMode = null;
      });
    });
    await vi.waitFor(() => expect(releaseFirst).toBeDefined());
    invalidateRetainedRecordingGrabs();
    act(() => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
        draft.settings.hotkeysLoadedGeneration = null;
        draft.voquillMigration.retrying = true;
      });
    });
    releaseFirst();
    await vi.waitFor(() => expect(releaseCorrection).toBeDefined());
    expect(callsFor("sync_hotkey_combos").at(-1)?.combos).toEqual([]);
    const before = callsFor("sync_compositor_hotkeys").length;
    act(() => {
      produceAppState((draft) => {
        draft.activeRecordingMode = "dictate";
      });
    });
    releaseCorrection();
    await drain();
    expect(callsFor("sync_compositor_hotkeys")).toHaveLength(before);
  } finally {
    releaseFirst?.();
    releaseCorrection?.();
  }
});

it.each(["confirmed", "in-flight"] as const)(
  "never restores a %s recording payload from before database replacement, even after a new read",
  async (phase) => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
      draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
    });
    let release!: () => void;
    if (phase === "in-flight") {
      invoke.mockImplementationOnce(
        () => new Promise<void>((resolve) => (release = resolve)),
      );
    }
    const initial = syncHotkeyCombosToNative();
    try {
      if (phase === "in-flight") {
        await vi.waitFor(() => expect(release).toBeDefined());
        invalidateRetainedRecordingGrabs();
        release();
      }
      await initial;
      produceAppState((draft) => {
        draft.activeRecordingMode = null;
      });
      await removeRecordingGrabsFromNative(() => true);
      if (phase === "confirmed") invalidateRetainedRecordingGrabs();

      // The new database is readable, but its first native sync fails before
      // replacing the compositor's older retained payload.
      produceAppState((draft) => {
        draft.hotkeyById.primary.keys = ["KeyB"];
        draft.settings.hotkeysStatus = "success";
        draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
      });
      invoke.mockRejectedValueOnce(new Error("native unavailable"));
      await expect(syncHotkeyCombosToNative()).rejects.toThrow(
        "native unavailable",
      );
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
        draft.activeRecordingMode = "dictate";
      });
      const compositorCalls = callsFor("sync_compositor_hotkeys").length;
      await restoreRecordingGrabsFromNative(() =>
        canRestoreRecordingGrabs(getLocalDataClearGeneration()),
      );
      expect(callsFor("sync_compositor_hotkeys")).toHaveLength(compositorCalls);
    } finally {
      release?.();
      await Promise.allSettled([initial]);
    }
  },
);

it("never restores or cleans up a recording payload from an earlier clear generation", async () => {
  act(() => root.render(<Hook />));
  await drain();
  expect(callsFor("sync_hotkey_combos").at(-1)?.combos).toContainEqual([
    "Escape",
  ]);
  const before = callsFor("sync_hotkey_combos").length;
  const releaseClear = await beginLocalDataClear();
  localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
  releaseClear();
  act(() =>
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "error";
      draft.activeRecordingMode = null;
    }),
  );
  await drain();
  act(() =>
    produceAppState((draft) => {
      draft.activeRecordingMode = "dictate";
    }),
  );
  await drain();
  expect(callsFor("sync_hotkey_combos")).toHaveLength(before);
});

it("does not send a bridge cleanup after the strategy changes during listener cleanup", async () => {
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
    });
    root.render(<Hook />);
  });
  await drain();
  let release!: () => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const listeners = callsFor("sync_hotkey_combos").length;
  const compositors = callsFor("sync_compositor_hotkeys").length;
  act(() =>
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "loading";
      draft.activeRecordingMode = null;
    }),
  );
  await act(async () => {
    await vi.waitFor(() =>
      expect(callsFor("sync_hotkey_combos")).toHaveLength(listeners + 1),
    );
  });
  act(() =>
    produceAppState((draft) => {
      draft.hotkeyStrategy = "listener";
    }),
  );
  release();
  await drain();
  expect(callsFor("sync_compositor_hotkeys")).toHaveLength(compositors);
});

it("does not restore a bridge payload after the strategy changes during listener restore", async () => {
  act(() => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
      draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
    });
    root.render(<Hook />);
  });
  await drain();
  let finishWrite!: () => void;
  const writing = enqueueHotkeyWrite(
    () => new Promise<void>((resolve) => (finishWrite = resolve)),
  );
  await vi.waitFor(() => expect(finishWrite).toBeDefined());
  let release!: () => void;
  try {
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
        draft.activeRecordingMode = null;
      }),
    );
    await drain();
    invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const listeners = callsFor("sync_hotkey_combos").length;
    const compositors = callsFor("sync_compositor_hotkeys").length;
    act(() =>
      produceAppState((draft) => {
        draft.activeRecordingMode = "dictate";
      }),
    );
    await act(async () => {
      await vi.waitFor(() =>
        expect(callsFor("sync_hotkey_combos")).toHaveLength(listeners + 1),
      );
    });
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = "listener";
      }),
    );
    release();
    await drain();
    expect(callsFor("sync_compositor_hotkeys")).toHaveLength(compositors);
  } finally {
    release?.();
    finishWrite();
    await writing;
  }
});

it("reports a partial sync if the strategy changes between the native commands", async () => {
  produceAppState((draft) => {
    draft.hotkeyStrategy = "bridge";
  });
  let release!: () => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const before = callsFor("sync_compositor_hotkeys").length;
  const syncing = syncHotkeyCombosToNative(createLoadedHotkeySyncGuard());
  await vi.waitFor(() =>
    expect(callsFor("sync_hotkey_combos")).toHaveLength(1),
  );
  produceAppState((draft) => {
    draft.hotkeyStrategy = "listener";
  });
  release();
  expect(await syncing).toBe(false);
  expect(callsFor("sync_compositor_hotkeys")).toHaveLength(before);
});

it.each(["listener", "bridge"] as const)(
  "reports a stale %s push when a newer snapshot becomes ready during listener IPC",
  async (strategy) => {
    produceAppState((draft) => {
      draft.hotkeyStrategy = strategy;
    });
    let release!: () => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const syncing = syncHotkeyCombosToNative(createLoadedHotkeySyncGuard());
    await vi.waitFor(() =>
      expect(callsFor("sync_hotkey_combos")).toHaveLength(1),
    );
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "loading";
    });
    produceAppState((draft) => {
      draft.hotkeyById.primary.keys = ["KeyZ"];
      draft.settings.hotkeysStatus = "success";
    });
    release();
    expect(await syncing).toBe(false);
    expect(callsFor("sync_compositor_hotkeys")).toHaveLength(0);
  },
);
