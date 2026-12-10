// @vitest-environment jsdom
import type { Hotkey } from "@maus-inc/types";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { upsertHotkey } from "../../utils/app.utils";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../../utils/local-data-write-gate";

const mocks = vi.hoisted(() => ({
  list: vi.fn<() => Promise<Hotkey[]>>(),
  sync: vi.fn<() => Promise<void>>(),
  error: vi.fn(),
  main: vi.fn(() => true),
}));

vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({ listHotkeys: mocks.list }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../../i18n/intl", () => ({
  getIntl: () => ({
    formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
      defaultMessage,
  }),
}));
vi.mock("../../utils/keyboard.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/keyboard.utils")>()),
  syncHotkeyCombosToNative: mocks.sync,
}));
vi.mock("../../utils/local-data-write-gate", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/local-data-write-gate")
  >()),
  isMainLocalDataWindow: mocks.main,
}));

import { loadHotkeys } from "../../actions/hotkey.actions";
import { useHotkeyGrabSync } from "./useHotkeyGrabSync";

ensureUiHarness();

const saved: Hotkey = { id: "primary", actionName: "dictate", keys: ["KeyZ"] };
const deferred = <T,>() => {
  let resolve: (value: T) => void = () => {
    throw new Error("Promise was not initialized");
  };
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
};

const Harness = ({ main }: { main: boolean }) => {
  useHotkeyGrabSync(main);
  return null;
};

describe("startup native hotkey synchronization", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockReset();
    mocks.sync.mockReset().mockResolvedValue(undefined);
    mocks.main.mockReturnValue(true);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const render = (main = true) =>
    act(() => root.render(<Harness main={main} />));
  const update = (recipe: Parameters<typeof produceAppState>[0]) =>
    act(() => produceAppState(recipe));

  it("waits for the first complete snapshot before syncing when strategy arrives first", async () => {
    const read = deferred<Hotkey[]>();
    mocks.list.mockReturnValueOnce(read.promise);
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    let loading: Promise<boolean>;
    await act(async () => {
      loading = loadHotkeys();
      await Promise.resolve();
    });
    expect(mocks.list).toHaveBeenCalledOnce();
    expect(mocks.sync).not.toHaveBeenCalled();

    await act(async () => {
      read.resolve([saved]);
      await loading;
    });
    expect(getAppState().hotkeyById.primary).toEqual(saved);
    expect(mocks.sync).toHaveBeenCalledOnce();
  });

  it("does not mistake an optimistic row for a snapshot after remount", async () => {
    const read = deferred<Hotkey[]>();
    mocks.list.mockReturnValueOnce(read.promise);
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    let loading: Promise<boolean>;
    await act(async () => {
      loading = loadHotkeys();
      await Promise.resolve();
    });
    update((draft) => upsertHotkey(draft, saved));
    act(() => root.render(null));
    render();
    expect(mocks.sync).not.toHaveBeenCalled();

    mocks.list.mockResolvedValueOnce([saved]);
    await act(async () => {
      read.resolve([]);
      await loading;
    });
    expect(mocks.sync).toHaveBeenCalledOnce();
  });

  it("syncs after strategy arrives when the snapshot was loaded first", async () => {
    mocks.list.mockResolvedValueOnce([saved]);
    render();
    await act(async () => {
      await loadHotkeys();
    });
    expect(mocks.sync).not.toHaveBeenCalled();
    update((draft) => {
      draft.hotkeyStrategy = "bridge";
    });
    expect(mocks.sync).toHaveBeenCalledOnce();
  });

  it("reports a failed initial sync when the strategy arrives after the snapshot", async () => {
    mocks.list.mockResolvedValueOnce([saved]);
    mocks.sync.mockRejectedValueOnce(new Error("native listener unavailable"));
    render();
    await act(async () => {
      await loadHotkeys();
    });
    expect(mocks.sync).not.toHaveBeenCalled();

    await act(async () => {
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
      });
      await Promise.resolve();
    });

    expect(mocks.sync).toHaveBeenCalledOnce();
    expect(mocks.error).toHaveBeenCalledWith(
      "Could not activate the current hotkey. Please try again.",
    );
    expect(getAppState().hotkeyById.primary).toEqual(saved);
  });

  it("does not report an obsolete initial sync failure after an edit", async () => {
    let rejectSync: (error: Error) => void = () => {
      throw new Error("Promise was not initialized");
    };
    mocks.list.mockResolvedValueOnce([saved]);
    mocks.sync.mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        rejectSync = reject;
      }),
    );
    render();
    await act(async () => {
      await loadHotkeys();
    });
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    update((draft) => upsertHotkey(draft, { ...saved, keys: ["KeyY"] }));
    await act(async () => {
      rejectSync(new Error("obsolete native failure"));
      await Promise.resolve();
    });
    expect(mocks.sync).toHaveBeenCalledTimes(2);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("does not report an initial failure after a newer recording-mode sync succeeds", async () => {
    let rejectInitialSync: (error: Error) => void = () => {
      throw new Error("Promise was not initialized");
    };
    const newerSync = deferred<void>();
    mocks.list.mockResolvedValueOnce([saved]);
    mocks.sync
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            rejectInitialSync = reject;
          }),
      )
      .mockReturnValueOnce(newerSync.promise);
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    await act(async () => {
      await loadHotkeys();
    });
    expect(mocks.sync).toHaveBeenCalledOnce();

    update((draft) => {
      draft.activeRecordingMode = "dictate";
    });
    expect(mocks.sync).toHaveBeenCalledTimes(2);
    await act(async () => {
      newerSync.resolve();
      await newerSync.promise;
    });

    await act(async () => {
      rejectInitialSync(new Error("obsolete native failure"));
      await Promise.resolve();
    });
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("syncs an authoritative empty snapshot once", async () => {
    mocks.list.mockResolvedValueOnce([]);
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    await act(async () => {
      await loadHotkeys();
    });
    expect(mocks.sync).toHaveBeenCalledOnce();
  });

  it("keeps syncing edits if the owner remounts during a later refresh of an empty snapshot", async () => {
    const read = deferred<Hotkey[]>();
    const edited = { ...saved, keys: ["KeyY"] };
    mocks.list
      .mockResolvedValueOnce([])
      .mockReturnValueOnce(read.promise)
      .mockResolvedValueOnce([edited]);
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    await act(async () => {
      await loadHotkeys();
    });
    let loading: Promise<boolean>;
    await act(async () => {
      loading = loadHotkeys();
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => root.render(null));
    render();
    mocks.sync.mockClear();

    update((draft) => upsertHotkey(draft, edited));
    expect(mocks.sync).toHaveBeenCalledOnce();
    await act(async () => {
      read.resolve([]);
      await loading;
    });
    expect(getAppState().hotkeyById.primary).toEqual(edited);
  });

  it("continues syncing immediate edits during a later refresh", async () => {
    const read = deferred<Hotkey[]>();
    const edited = { ...saved, keys: ["KeyY"] };
    mocks.list
      .mockResolvedValueOnce([saved])
      .mockReturnValueOnce(read.promise)
      .mockResolvedValueOnce([edited]);
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render();
    await act(async () => {
      await loadHotkeys();
    });
    mocks.sync.mockClear();

    let loading: Promise<boolean>;
    await act(async () => {
      loading = loadHotkeys();
      await Promise.resolve();
      await Promise.resolve();
    });
    update((draft) => upsertHotkey(draft, edited));
    expect(mocks.sync).toHaveBeenCalledOnce();
    await act(async () => {
      read.resolve([saved]);
      await loading;
    });
    expect(getAppState().hotkeyById.primary).toEqual(edited);
    expect(mocks.sync).toHaveBeenCalledTimes(2);
  });

  it("does not sync from a secondary window or after a clear begins", async () => {
    mocks.list.mockResolvedValue([saved]);
    mocks.main.mockReturnValue(false);
    update((draft) => {
      draft.hotkeyStrategy = "listener";
    });
    render(false);
    await act(async () => {
      await loadHotkeys();
    });
    expect(mocks.sync).not.toHaveBeenCalled();

    mocks.main.mockReturnValue(true);
    render();
    expect(mocks.sync).toHaveBeenCalledOnce();
    const release = await beginLocalDataClear();
    try {
      update((draft) => upsertHotkey(draft, { ...saved, keys: ["KeyY"] }));
      expect(mocks.sync).toHaveBeenCalledOnce();
    } finally {
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      release();
    }
  });
});
