// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  remove: vi.fn(),
  list: vi.fn(),
  replace: vi.fn(),
  sync: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({
    saveHotkey: mocks.save,
    deleteHotkey: mocks.remove,
    listHotkeys: mocks.list,
    replaceDictationLanguageHotkeys: mocks.replace,
  }),
}));
vi.mock("../../actions/tone.actions", () => ({ loadTones: vi.fn() }));
vi.mock("../../actions/user.actions", () => ({
  setPreferredLanguage: vi.fn(),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../../utils/keyboard.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/keyboard.utils")>()),
  syncHotkeyCombosToNative: mocks.sync,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { IntlProvider } from "react-intl";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { loadHotkeys } from "../../actions/hotkey.actions";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import { getAdditionalLanguageActionName } from "../../utils/keyboard.utils";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../../utils/local-data-write-gate";
import { useHotkeyPersistence } from "./hotkey-persistence";
import { saveDictationLanguageSettings } from "./save-dictation-language-settings";

ensureUiHarness();

type Api = ReturnType<typeof useHotkeyPersistence>;

const mountApi = (actionName: string) => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const api: { current: Api | undefined } = { current: undefined };
  const Probe = () => {
    api.current = useHotkeyPersistence(actionName);
    return null;
  };
  act(() =>
    root.render(
      createElement(
        IntlProvider,
        { locale: "en", messages: en },
        createElement(Probe),
      ),
    ),
  );
  return {
    api,
    cleanup: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
};

const seed = (
  hotkeys: Array<{ id: string; keys: string[]; actionName?: string }>,
) => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = Object.fromEntries(
    hotkeys.map((hotkey) => [
      hotkey.id,
      {
        id: hotkey.id,
        actionName: hotkey.actionName ?? "dictate",
        keys: hotkey.keys,
      },
    ]),
  );
  state.settings.hotkeyIds = hotkeys.map((hotkey) => hotkey.id);
  state.settings.hotkeysStatus = "success";
  setAppState(state, true);
};

beforeEach(() => {
  mocks.save.mockReset().mockImplementation(() => Promise.resolve());
  mocks.remove.mockReset().mockImplementation(() => Promise.resolve());
  mocks.list.mockReset().mockImplementation(() => Promise.resolve([]));
  mocks.replace.mockReset().mockImplementation(() => Promise.resolve());
  mocks.sync.mockReset().mockResolvedValue(true);
  mocks.error.mockReset();
});

it("takes a failed save back out of the store and reports it", async () => {
  seed([{ id: "h1", keys: ["KeyA"] }]);
  mocks.save.mockRejectedValue(new Error("disk full"));
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      await api.current?.saveKey("h1", ["KeyB"]);
    });
    // The row must not keep showing a binding the repo never kept.
    expect(getAppState().hotkeyById["h1"]?.keys).toEqual(["KeyA"]);
    expect(mocks.error).toHaveBeenCalled();
  } finally {
    cleanup();
  }
});

it("removes a newly added binding entirely when its first save fails", async () => {
  seed([]);
  mocks.save.mockRejectedValue(new Error("disk full"));
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      await api.current?.saveKey(undefined, ["KeyC"]);
    });
    expect(Object.keys(getAppState().hotkeyById)).toEqual([]);
    expect(getAppState().settings.hotkeyIds).toEqual([]);
  } finally {
    cleanup();
  }
});

it("restores a binding whose delete failed", async () => {
  seed([{ id: "h1", keys: ["KeyA"] }]);
  mocks.remove.mockRejectedValue(new Error("disk full"));
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      await api.current?.deleteHotkey("h1");
    });
    expect(getAppState().hotkeyById["h1"]?.keys).toEqual(["KeyA"]);
    expect(getAppState().settings.hotkeyIds).toContain("h1");
    expect(mocks.error).toHaveBeenCalled();
  } finally {
    cleanup();
  }
});

it("puts a binding back in its place when its delete fails", async () => {
  seed([
    { id: "h1", keys: ["KeyA"] },
    { id: "h2", keys: ["KeyB"] },
  ]);
  mocks.remove.mockRejectedValue(new Error("disk full"));
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      await api.current?.deleteHotkey("h1");
    });
    // Restoring it at the end would make h2 the primary binding, so a failed
    // delete would change which chord leads the action.
    expect(getAppState().settings.hotkeyIds).toEqual(["h1", "h2"]);
    expect(getAppState().hotkeyById["h1"]?.keys).toEqual(["KeyA"]);
  } finally {
    cleanup();
  }
});

it("leaves only the other binding when the delete succeeds", async () => {
  seed([
    { id: "h1", keys: ["KeyA"] },
    { id: "h2", keys: ["KeyB"] },
  ]);
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      await api.current?.deleteHotkey("h1");
    });
    expect(getAppState().settings.hotkeyIds).toEqual(["h2"]);
    expect(getAppState().hotkeyById["h1"]).toBeUndefined();
  } finally {
    cleanup();
  }
});

it("keeps the newer binding when an earlier queued save fails", async () => {
  seed([{ id: "h1", keys: ["KeyA"] }]);
  let failFirst = true;
  mocks.save.mockImplementation(() => {
    if (failFirst) {
      failFirst = false;
      return Promise.reject(new Error("disk full"));
    }
    return Promise.resolve();
  });
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      const first = api.current?.saveKey("h1", ["KeyB"]);
      const second = api.current?.saveKey("h1", ["KeyC"]);
      await Promise.all([first, second]);
    });
    // The second write owns the row; undoing the first must not discard it.
    expect(getAppState().hotkeyById["h1"]?.keys).toEqual(["KeyC"]);
  } finally {
    cleanup();
  }
});

it("leaves a successful save in place and syncs the native listener", async () => {
  seed([{ id: "h1", keys: ["KeyA"] }]);
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      await api.current?.saveKey("h1", ["KeyB"]);
    });
    expect(getAppState().hotkeyById["h1"]?.keys).toEqual(["KeyB"]);
    expect(mocks.sync).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    );
    expect(mocks.error).not.toHaveBeenCalled();
  } finally {
    cleanup();
  }
});

it("restores the durable binding after two consecutive failed saves", async () => {
  seed([{ id: "h1", keys: ["KeyA"] }]);
  mocks.save.mockImplementation(() => Promise.reject(new Error("disk full")));
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      const first = api.current?.saveKey("h1", ["KeyB"]);
      const second = api.current?.saveKey("h1", ["KeyC"]);
      await Promise.allSettled([first, second]);
    });
    // Neither edit reached disk. Restoring the store's current value would
    // leave the first unsaved edit on screen instead of the durable binding.
    expect(getAppState().hotkeyById["h1"]?.keys).toEqual(["KeyA"]);
  } finally {
    cleanup();
  }
});

it("undoes a failed save back to the last write that actually persisted", async () => {
  seed([{ id: "h1", keys: ["KeyA"] }]);
  let call = 0;
  mocks.save.mockImplementation(() => {
    call += 1;
    return call === 1
      ? Promise.resolve()
      : Promise.reject(new Error("disk full"));
  });
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      const first = api.current?.saveKey("h1", ["KeyB"]);
      const second = api.current?.saveKey("h1", ["KeyC"]);
      await Promise.allSettled([first, second]);
    });
    // The first save is on disk, so the undo lands on it rather than on the
    // value the row had before either edit.
    expect(getAppState().hotkeyById["h1"]?.keys).toEqual(["KeyB"]);
  } finally {
    cleanup();
  }
});

it("reports whether the binding reached disk so a caller can keep its draft", async () => {
  seed([{ id: "h1", keys: ["KeyA"] }]);
  const { api, cleanup } = mountApi("dictate");
  try {
    let saved: boolean | undefined;
    await act(async () => {
      saved = await api.current?.saveKey("h1", ["KeyB"]);
    });
    expect(saved).toBe(true);
    mocks.save.mockImplementation(() => Promise.reject(new Error("disk full")));
    await act(async () => {
      saved = await api.current?.saveKey("h1", ["KeyC"]);
    });
    // A caller that drops its draft on this result would lose the chord the
    // user just recorded, so the failure has to be distinguishable.
    expect(saved).toBe(false);
  } finally {
    cleanup();
  }
});

it("restores two failed deletes in their original order", async () => {
  seed([
    { id: "p", keys: ["KeyP"] },
    { id: "a", keys: ["KeyA"] },
    { id: "b", keys: ["KeyB"] },
  ]);
  mocks.remove.mockImplementation(() => Promise.reject(new Error("disk full")));
  const { api, cleanup } = mountApi("dictate");
  try {
    // Both deletes are issued before either write lands, so the second reads an
    // index the first optimistic removal already shifted.
    await act(async () => {
      const first = api.current?.deleteHotkey("a");
      const second = api.current?.deleteHotkey("b");
      await Promise.allSettled([first, second]);
    });
    expect(getAppState().settings.hotkeyIds).toEqual(["p", "a", "b"]);
  } finally {
    cleanup();
  }
});

it("restores a failed delete after its neighbour when that neighbour survived", async () => {
  seed([
    { id: "p", keys: ["KeyP"] },
    { id: "a", keys: ["KeyA"] },
    { id: "b", keys: ["KeyB"] },
  ]);
  mocks.remove.mockImplementation((id: string) =>
    id === "a" ? Promise.resolve() : Promise.reject(new Error("disk full")),
  );
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      const first = api.current?.deleteHotkey("a");
      const second = api.current?.deleteHotkey("b");
      await Promise.allSettled([first, second]);
    });
    // a really went, so b must not resurrect it and must land after p.
    expect(getAppState().settings.hotkeyIds).toEqual(["p", "b"]);
    expect(getAppState().hotkeyById["a"]).toBeUndefined();
  } finally {
    cleanup();
  }
});

it("rolls a failed save back to what a queued language save persisted", async () => {
  seed([{ id: "h1", keys: ["KeyA"] }]);
  mocks.list.mockImplementation(() =>
    Promise.resolve([{ id: "h1", actionName: "dictate", keys: ["KeyA"] }]),
  );
  let landLanguage: (() => void) | undefined;
  const replaceStarted = new Promise<void>((started) => {
    mocks.replace.mockImplementation(() => {
      started();
      return new Promise<void>((land) => {
        landLanguage = land;
      });
    });
  });
  mocks.save.mockImplementation(() => Promise.reject(new Error("disk full")));
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      const language = saveDictationLanguageSettings(
        [{ language: "en", hotkeyKeys: ["KeyL"] }],
        "en",
      );
      await replaceStarted;
      // The shortcut edit queues behind the in-flight language transaction.
      const edit = api.current?.saveKey("h1", ["KeyB"]);
      landLanguage?.();
      await Promise.allSettled([language, edit]);
    });
    // The language transaction is the last durable write for this row, so the
    // failed edit must land on its value, not on the pre-language one.
    expect(getAppState().hotkeyById["h1"]?.keys).toEqual(["KeyL"]);
    expect(mocks.error).toHaveBeenCalled();
  } finally {
    cleanup();
  }
});

it("does not resurrect a row the queued language save durably removed", async () => {
  const french = getAdditionalLanguageActionName("fr");
  seed([
    { id: "h1", keys: ["KeyA"] },
    { id: "a1", keys: ["KeyX"], actionName: french },
  ]);
  mocks.list.mockImplementation(() =>
    Promise.resolve([
      { id: "h1", actionName: "dictate", keys: ["KeyA"] },
      { id: "a1", actionName: french, keys: ["KeyX"] },
    ]),
  );
  let landLanguage: (() => void) | undefined;
  const replaceStarted = new Promise<void>((started) => {
    mocks.replace.mockImplementation(() => {
      started();
      return new Promise<void>((land) => {
        landLanguage = land;
      });
    });
  });
  mocks.save.mockImplementation(() => Promise.reject(new Error("disk full")));
  const { api, cleanup } = mountApi(french);
  try {
    await act(async () => {
      // The dialog drops French, so the transaction durably deletes a1.
      const language = saveDictationLanguageSettings(
        [{ language: "en", hotkeyKeys: ["KeyA"] }],
        "en",
      );
      await replaceStarted;
      const edit = api.current?.saveKey("a1", ["KeyY"]);
      landLanguage?.();
      await Promise.allSettled([language, edit]);
    });
    // The row is gone from disk; a failed edit must not put its old binding
    // back on screen.
    expect(getAppState().hotkeyById["a1"]).toBeUndefined();
    expect(getAppState().settings.hotkeyIds).toEqual(["h1"]);
  } finally {
    cleanup();
  }
});

it("reloads a custom shortcut from the repository after a store restart", async () => {
  const original = { id: "h1", actionName: "dictate", keys: ["KeyA"] };
  let disk = [original];
  mocks.save.mockImplementation(async (hotkey: typeof original) => {
    disk = [structuredClone(hotkey)];
    return hotkey;
  });
  mocks.list.mockImplementation(async () => structuredClone(disk));
  seed([original]);
  const { api, cleanup } = mountApi("dictate");
  try {
    await act(async () => {
      expect(await api.current?.saveKey("h1", ["KeyZ"])).toBe(true);
    });
    expect(disk[0]?.keys).toEqual(["KeyZ"]);

    // Zustand persists only `local`; a new process has an empty hotkey map.
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    expect(getAppState().hotkeyById).toEqual({});
    await act(async () => {
      await loadHotkeys();
    });
    expect(getAppState().settings.hotkeysStatus).toBe("success");
    expect(getAppState().hotkeyById.h1?.keys).toEqual(["KeyZ"]);
  } finally {
    cleanup();
  }
});

it("does not replace an in-flight optimistic edit with an older read", async () => {
  const original = { id: "h1", actionName: "dictate", keys: ["KeyA"] };
  const edited = { ...original, keys: ["KeyZ"] };
  let finishRead: (value: (typeof original)[]) => void = () => undefined;
  let finishSave: () => void = () => undefined;
  const oldRead = new Promise<(typeof original)[]>((resolve) => {
    finishRead = resolve;
  });
  const save = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  mocks.list.mockReturnValueOnce(oldRead).mockResolvedValue([edited]);
  mocks.save.mockImplementation(async () => {
    await save;
    return edited;
  });
  seed([original]);
  const { api, cleanup } = mountApi("dictate");
  try {
    let loading: Promise<boolean> | undefined;
    let writing: Promise<boolean> | undefined;
    await act(async () => {
      loading = loadHotkeys();
      await Promise.resolve();
    });
    expect(mocks.list).toHaveBeenCalledOnce();
    await act(async () => {
      writing = api.current?.saveKey("h1", ["KeyZ"]);
      finishRead([original]);
      await Promise.resolve();
    });
    expect(getAppState().settings.hotkeysStatus).toBe("loading");
    expect(getAppState().hotkeyById.h1?.keys).toEqual(["KeyZ"]);
    await act(async () => {
      finishSave();
      await writing;
      await loading;
    });
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(getAppState().settings.hotkeysStatus).toBe("success");
    expect(getAppState().hotkeyById.h1?.keys).toEqual(["KeyZ"]);
  } finally {
    finishSave();
    finishRead([original]);
    cleanup();
  }
});

it.each(["save", "delete"] as const)(
  "reports a committed %s when native activation was skipped",
  async (operation) => {
    seed([{ id: "h1", keys: ["KeyA"] }]);
    mocks.sync.mockResolvedValueOnce(false);
    const { api, cleanup } = mountApi("dictate");
    try {
      await act(async () => {
        if (operation === "save") await api.current?.saveKey("h1", ["KeyB"]);
        else await api.current?.deleteHotkey("h1");
      });
      expect(mocks.error).toHaveBeenCalledWith(
        "Could not activate the current hotkey. Please try again.",
      );
    } finally {
      cleanup();
    }
  },
);

const pendingOperation = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

it.each(["save", "delete"] as const)(
  "drains a durable write, but not a stalled native %s activation, before clear",
  async (operation) => {
    seed([
      { id: "h1", keys: ["KeyA"] },
      { id: "h2", keys: ["KeyB"] },
    ]);
    const native = pendingOperation<boolean>();
    const disk = pendingOperation<void>();
    mocks.sync.mockReturnValue(native.promise);
    mocks.save.mockImplementation((hotkey: { id: string }) =>
      hotkey.id === "h2" ? disk.promise : Promise.resolve(),
    );
    const { api, cleanup } = mountApi("dictate");
    let first: Promise<unknown> | undefined;
    let second: Promise<unknown> | undefined;
    let clear: Promise<() => void> | undefined;
    let clearReady = false;
    try {
      act(() => {
        first =
          operation === "save"
            ? api.current!.saveKey("h1", ["KeyC"])
            : api.current!.deleteHotkey("h1");
      });
      await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
      act(() => {
        second = api.current!.saveKey("h2", ["KeyD"]);
      });
      await vi.waitFor(() =>
        expect(
          mocks.save.mock.calls.some(([hotkey]) => hotkey.id === "h2"),
        ).toBe(true),
      );
      clear = beginLocalDataClear().then((release) => {
        clearReady = true;
        return release;
      });
      await Promise.resolve();
      expect(clearReady).toBe(false);
      disk.resolve();
      await vi.waitFor(() => expect(clearReady).toBe(true));
      // The old activation still has not settled. Cleanup must serialize with
      // it separately rather than holding the database-write barrier open.
      expect(mocks.sync).toHaveBeenCalled();
    } finally {
      disk.resolve();
      native.resolve(true);
      await act(async () => {
        await Promise.allSettled([first, second].filter(Boolean));
      });
      if (clear) {
        const release = await clear;
        window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
        release();
      }
      cleanup();
    }
  },
);

it("does not hold the shortcut write queue or clear behind language activation", async () => {
  seed([
    { id: "h1", keys: ["KeyA"] },
    { id: "h2", keys: ["KeyB"] },
  ]);
  mocks.list.mockResolvedValue([
    { id: "h1", actionName: "dictate", keys: ["KeyA"] },
    { id: "h2", actionName: "dictate", keys: ["KeyB"] },
  ]);
  const native = pendingOperation<boolean>();
  const disk = pendingOperation<void>();
  mocks.sync.mockReturnValue(native.promise);
  mocks.save.mockReturnValue(disk.promise);
  const { api, cleanup } = mountApi("dictate");
  let language: Promise<void> | undefined;
  let second: Promise<boolean> | undefined;
  let clear: Promise<() => void> | undefined;
  let clearReady = false;
  try {
    act(() => {
      language = saveDictationLanguageSettings(
        [{ language: "en", hotkeyKeys: ["KeyC"] }],
        "en",
      );
    });
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
    act(() => {
      second = api.current!.saveKey("h2", ["KeyD"]);
    });
    // A later durable shortcut write is independent of the first native IPC.
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    clear = beginLocalDataClear().then((release) => {
      clearReady = true;
      return release;
    });
    await Promise.resolve();
    expect(clearReady).toBe(false);
    disk.resolve();
    await vi.waitFor(() => expect(clearReady).toBe(true));
  } finally {
    disk.resolve();
    native.resolve(true);
    await act(async () => {
      await Promise.allSettled([language, second].filter(Boolean));
    });
    if (clear) {
      const release = await clear;
      window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      release();
    }
    cleanup();
  }
});
