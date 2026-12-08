// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { recordHotkeySyncSuccess } from "../../utils/hotkey-sync-episode";
import {
  beginLocalDataClear,
  getLocalDataClearGeneration,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../../utils/local-data-write-gate";

const mocks = vi.hoisted(() => ({
  sync: vi.fn<(shouldSync?: () => boolean) => Promise<boolean>>(),
  list: vi.fn(),
  error: vi.fn(),
  clearing: vi.fn(() => false),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({ listHotkeys: mocks.list }),
}));
vi.mock("../../utils/keyboard.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/keyboard.utils")>()),
  syncHotkeyCombosToNative: mocks.sync,
}));
vi.mock("../../utils/local-data-write-gate", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/local-data-write-gate")
  >()),
  isLocalDataClearRequested: mocks.clearing,
  isMainLocalDataWindow: () => true,
}));

import { loadHotkeys } from "../../actions/hotkey.actions";
import { useHotkeyGrabSync } from "./useHotkeyGrabSync";

ensureUiHarness();

const Hook = ({ main }: { main: boolean }) => {
  useHotkeyGrabSync(main);
  return null;
};

const completeSync = async () => {
  recordHotkeySyncSuccess(getLocalDataClearGeneration());
  return true;
};

describe("native hotkey grab synchronization", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clearing.mockReturnValue(false);
    mocks.sync.mockReset().mockImplementation(completeSync);
    mocks.list.mockReset().mockResolvedValue([]);
    recordHotkeySyncSuccess(getLocalDataClearGeneration());
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const render = (main = true) => act(() => root.render(<Hook main={main} />));
  const update = (recipe: Parameters<typeof produceAppState>[0]) =>
    act(() => produceAppState(recipe));

  it("queues only one native sync for each successful repository load", async () => {
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    mocks.list.mockResolvedValue([
      { id: "primary", actionName: "dictate", keys: ["KeyZ"] },
    ]);

    await act(async () => {
      await expect(loadHotkeys()).resolves.toBe(true);
    });
    expect(getAppState().hotkeyById.primary?.keys).toEqual(["KeyZ"]);
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    expect(mocks.sync.mock.calls[0]?.[0]?.()).toBe(true);

    await act(async () => {
      await expect(loadHotkeys()).resolves.toBe(true);
    });
    expect(mocks.sync).toHaveBeenCalledTimes(2);
  });

  it("schedules one recovery when a repository refresh fails", async () => {
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    await act(async () => {
      await expect(loadHotkeys()).resolves.toBe(true);
    });
    mocks.sync.mockClear();
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));

    await act(async () => {
      await expect(loadHotkeys()).resolves.toBe(false);
      // Allow the recovery task and its coalescing finalizer to settle.
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(getAppState().settings.hotkeysStatus).toBe("error");
    expect(mocks.sync).toHaveBeenCalledTimes(1);
  });

  it("resumes a loaded snapshot when an asset-only migration retry settles", async () => {
    update((draft) => {
      draft.settings.hotkeysStatus = "success";
      draft.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
      draft.hotkeyStrategy = "listener";
      draft.voquillMigration.retrying = true;
    });
    render();
    expect(mocks.sync).not.toHaveBeenCalled();

    await act(async () => {
      update((draft) => {
        draft.voquillMigration.retrying = false;
      });
    });
    expect(mocks.sync).toHaveBeenCalledOnce();
    expect(mocks.sync.mock.calls[0]?.[0]?.()).toBe(true);
  });

  it("still syncs after the strategy arrives later than the loaded shortcuts", async () => {
    render();
    await act(async () => {
      await expect(loadHotkeys()).resolves.toBe(true);
    });
    expect(mocks.sync).not.toHaveBeenCalled();

    update((draft) => {
      draft.hotkeyStrategy = "bridge";
    });
    expect(mocks.sync).toHaveBeenCalledOnce();
  });

  it("notifies once when the late strategy sync fails, and can notify again after recovery", async () => {
    update((draft) => {
      draft.settings.hotkeysStatus = "success";
    });
    render();
    expect(mocks.sync).not.toHaveBeenCalled();
    mocks.sync.mockRejectedValue(new Error("native listener unavailable"));
    await act(async () => {
      update((draft) => {
        draft.hotkeyStrategy = "bridge";
      });
    });
    expect(mocks.error).toHaveBeenCalledWith(
      "Could not activate the current hotkey. Please try again.",
    );
    await act(async () => {
      update((draft) => {
        draft.hotkeyById.primary = {
          id: "primary",
          actionName: "dictate",
          keys: ["KeyA"],
        };
      });
    });
    expect(mocks.error).toHaveBeenCalledTimes(1);

    mocks.sync.mockImplementation(completeSync);
    await act(async () => {
      update((draft) => {
        draft.hotkeyById.primary.keys = ["KeyB"];
      });
    });
    mocks.sync.mockRejectedValue(new Error("native listener unavailable"));
    await act(async () => {
      update((draft) => {
        draft.hotkeyById.primary.keys = ["KeyC"];
      });
    });
    expect(mocks.error).toHaveBeenCalledTimes(2);
  });

  it.each(["readiness", "owner", "clear", "newer snapshot"] as const)(
    "does not notify a native failure after %s changes",
    async (reason) => {
      let reject!: (error: Error) => void;
      mocks.sync.mockReturnValueOnce(
        new Promise((_, fail) => {
          reject = fail;
        }),
      );
      update((draft) => {
        draft.settings.hotkeysStatus = "success";
        draft.hotkeyStrategy = "bridge";
      });
      render();
      let releaseClear: (() => void) | undefined;
      try {
        if (reason === "readiness") {
          update((draft) => {
            draft.settings.hotkeysStatus = "loading";
          });
        } else if (reason === "owner") {
          render(false);
        } else if (reason === "clear") {
          releaseClear = await beginLocalDataClear();
          localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
          releaseClear();
        } else {
          update((draft) => {
            draft.hotkeyById.primary = {
              id: "primary",
              actionName: "dictate",
              keys: ["KeyN"],
            };
          });
        }
        await act(async () => reject(new Error("native listener unavailable")));
        expect(mocks.error).not.toHaveBeenCalled();
      } finally {
        if (releaseClear) {
          localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
          releaseClear();
        }
      }
    },
  );

  it("reports a failed load-triggered native sync without invalidating the snapshot", async () => {
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    mocks.sync.mockRejectedValueOnce(new Error("native listener unavailable"));

    await act(async () => {
      await expect(loadHotkeys()).resolves.toBe(true);
    });
    expect(mocks.sync).toHaveBeenCalledOnce();
    expect(getAppState().settings.hotkeysStatus).toBe("success");
    expect(mocks.error).toHaveBeenCalledWith(
      "Could not activate the current hotkey. Please try again.",
    );
  });

  it("reports a new failure after a successful load-triggered recovery", async () => {
    update((draft) => {
      draft.settings.hotkeysStatus = "success";
      draft.hotkeyStrategy = "listener";
    });
    mocks.sync.mockRejectedValueOnce(new Error("native listener unavailable"));
    await act(async () => render());
    expect(mocks.error).toHaveBeenCalledTimes(1);

    mocks.sync.mockImplementationOnce(completeSync);
    await act(async () => {
      await loadHotkeys();
    });
    mocks.sync.mockRejectedValueOnce(new Error("native listener unavailable"));
    await act(async () => {
      update((draft) => {
        draft.hotkeyById.primary = {
          id: "primary",
          actionName: "dictate",
          keys: ["KeyR"],
        };
      });
    });
    expect(mocks.error).toHaveBeenCalledTimes(2);
  });

  it("does not repeat a load-triggered activation failure until recovery", async () => {
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    mocks.sync.mockRejectedValue(new Error("native listener unavailable"));
    await act(async () => {
      await loadHotkeys();
      await loadHotkeys();
    });
    expect(mocks.error).toHaveBeenCalledTimes(1);
  });

  it("does not report an old load's activation failure after a newer load succeeds", async () => {
    let reject!: (error: Error) => void;
    mocks.sync.mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    mocks.list
      .mockResolvedValueOnce([
        { id: "primary", actionName: "dictate", keys: ["KeyA"] },
      ])
      .mockResolvedValueOnce([
        { id: "primary", actionName: "dictate", keys: ["KeyB"] },
      ]);
    await act(async () => {
      await loadHotkeys();
      await loadHotkeys();
    });
    await act(async () => reject(new Error("old activation failed")));
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("waits for shortcuts if the strategy arrives first, and syncs a successfully empty list", () => {
    render();
    update((draft) => {
      draft.hotkeyStrategy = "bridge";
    });
    expect(mocks.sync).not.toHaveBeenCalled();
    update((draft) => {
      draft.settings.hotkeysStatus = "success";
    });
    expect(getAppState().hotkeyById).toEqual({});
    expect(mocks.sync).toHaveBeenCalledOnce();
  });

  it("waits for the strategy if the saved shortcut arrives first", () => {
    render();
    update((draft) => {
      draft.hotkeyById.primary = {
        id: "primary",
        actionName: "dictate",
        keys: ["KeyZ"],
      };
      draft.settings.hotkeysStatus = "success";
    });
    expect(mocks.sync).not.toHaveBeenCalled();
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    expect(mocks.sync).toHaveBeenCalledOnce();
    expect(getAppState().hotkeyById.primary?.keys).toEqual(["KeyZ"]);
  });

  it("does not push a loading, failed, or clearing snapshot and resumes after a successful refresh", () => {
    update((draft) => {
      draft.hotkeyStrategy = "listener";
      draft.settings.hotkeysStatus = "success";
    });
    render();
    expect(mocks.sync).toHaveBeenCalledOnce();
    update((draft) => {
      draft.settings.hotkeysStatus = "loading";
      draft.hotkeyById.primary = {
        id: "primary",
        actionName: "dictate",
        keys: ["KeyN"],
      };
    });
    update((draft) => {
      draft.settings.hotkeysStatus = "error";
    });
    expect(mocks.sync).toHaveBeenCalledOnce();
    mocks.clearing.mockReturnValue(true);
    update((draft) => {
      draft.settings.hotkeysStatus = "success";
    });
    expect(mocks.sync).toHaveBeenCalledOnce();
    mocks.clearing.mockReturnValue(false);
    update((draft) => {
      draft.hotkeyById.primary.keys = ["KeyR"];
    });
    expect(mocks.sync).toHaveBeenCalledTimes(2);
  });

  it("invalidates queued sync when readiness, clear generation or ownership changes", async () => {
    update((draft) => {
      draft.hotkeyStrategy = "listener";
      draft.settings.hotkeysStatus = "success";
    });
    render();
    const shouldSync = mocks.sync.mock.calls[0]?.[0];
    expect(shouldSync?.()).toBe(true);

    update((draft) => {
      draft.settings.hotkeysStatus = "loading";
    });
    expect(shouldSync?.()).toBe(false);
    update((draft) => {
      draft.settings.hotkeysStatus = "success";
    });
    expect(shouldSync?.()).toBe(true);

    const releaseClear = await beginLocalDataClear();
    try {
      expect(shouldSync?.()).toBe(false);
    } finally {
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
    expect(shouldSync?.()).toBe(false);

    update((draft) => {
      draft.hotkeyById.primary = {
        id: "primary",
        actionName: "dictate",
        keys: ["KeyN"],
      };
    });
    const current = mocks.sync.mock.calls.at(-1)?.[0];
    expect(current?.()).toBe(true);
    render(false);
    expect(current?.()).toBe(false);
  });

  it("resyncs when reordered bindings change a compositor action's primary chord", () => {
    update((draft) => {
      draft.hotkeyStrategy = "bridge";
      draft.settings.hotkeysStatus = "success";
      draft.hotkeyById = {
        first: { id: "first", actionName: "dictate", keys: ["KeyA"] },
        second: { id: "second", actionName: "dictate", keys: ["KeyB"] },
      };
    });
    render();
    expect(mocks.sync).toHaveBeenCalledOnce();
    update((draft) => {
      draft.hotkeyById = {
        second: draft.hotkeyById.second,
        first: draft.hotkeyById.first,
      };
    });
    expect(mocks.sync).toHaveBeenCalledTimes(2);
  });

  it("never pushes process-global grabs from another window", () => {
    update((draft) => {
      draft.hotkeyStrategy = "listener";
      draft.settings.hotkeysStatus = "success";
    });
    render(false);
    update((draft) => {
      draft.hotkeyById.primary = {
        id: "primary",
        actionName: "dictate",
        keys: ["KeyZ"],
      };
    });
    expect(mocks.sync).not.toHaveBeenCalled();
  });
});
