// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../../utils/local-data-write-gate";

const mocks = vi.hoisted(() => ({
  sync: vi.fn<(shouldSync?: () => boolean) => Promise<void>>(),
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

describe("native hotkey grab synchronization", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clearing.mockReturnValue(false);
    mocks.sync.mockReset().mockResolvedValue(undefined);
    mocks.list.mockReset().mockResolvedValue([]);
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
