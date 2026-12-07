// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../../utils/local-data-write-gate";
import { LOCAL_USER_ID } from "../../utils/user.utils";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "linux" }));

import { createLoadedHotkeySyncGuard } from "../../utils/hotkey-sync-readiness";
import { syncHotkeyCombosToNative } from "../../utils/keyboard.utils";
import { useHotkeyGrabSync } from "./useHotkeyGrabSync";

ensureUiHarness();

const Hook = ({ main = true }: { main?: boolean }) => {
  useHotkeyGrabSync(main);
  return null;
};

const callsFor = (command: string) =>
  invoke.mock.calls
    .filter(([name]) => name === command)
    .map(([, args]) => args as { combos?: string[][]; bindings?: unknown[] });

const drain = async () => {
  // This no-op shares the native queue, so everything the subscription already
  // requested has settled before assertions inspect the captured IPC payloads.
  await act(async () => syncHotkeyCombosToNative(() => false));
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

it("does not run queued cleanup after clear begins or the owning window unmounts", async () => {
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
  });
  const releaseClear = await beginLocalDataClear();
  act(() => root.render(<Hook main={false} />));
  release();
  await blocked;
  await drain();
  expect(callsFor("sync_hotkey_combos")).toHaveLength(before);
  localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
  releaseClear();
});
