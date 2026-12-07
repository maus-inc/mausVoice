// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: mocks.invoke,
}));
vi.mock("@tauri-apps/api/window", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/window")>()),
  getCurrentWindow: () => ({ label: "main" }),
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "linux" }));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({ saveHotkey: mocks.save, deleteHotkey: mocks.remove }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("react-intl", async (original) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(original);
});

import { useHotkeyGrabSync } from "../root/useHotkeyGrabSync";
import {
  clearNativeHotkeyGrabs,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import { useHotkeyPersistence } from "./hotkey-persistence";

ensureUiHarness();

type Api = ReturnType<typeof useHotkeyPersistence>;
let api: Api;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const Probe = () => {
  useHotkeyGrabSync(true);
  api = useHotkeyPersistence("dictate");
  return null;
};
const combos = () =>
  mocks.invoke.mock.calls
    .filter(([command]) => command === "sync_hotkey_combos")
    .map(([, payload]) => (payload as { combos: string[][] }).combos);
const drain = async () => {
  await act(async () => {
    await syncHotkeyCombosToNative(() => false);
  });
};
const deferred = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

beforeEach(async () => {
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.save.mockReset().mockResolvedValue(undefined);
  mocks.remove.mockReset().mockResolvedValue(undefined);
  mocks.error.mockReset();
  await clearNativeHotkeyGrabs();
  mocks.invoke.mockClear();
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyStrategy = "listener";
  state.settings.hotkeysStatus = "success";
  state.onboarding.dictationOverrideEnabled = true;
  state.hotkeyById.primary = {
    id: "primary",
    actionName: "dictate",
    keys: ["KeyA"],
  };
  state.settings.hotkeyIds = ["primary"];
  setAppState(state, true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <IntlProvider locale="en">
        <Probe />
      </IntlProvider>,
    ),
  );
  await drain();
  expect(combos().at(-1)).toContainEqual(["KeyA"]);
});

afterEach(async () => {
  await drain();
  act(() => root.unmount());
  host.remove();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

it("never grabs a failed optimistic edit while its disk write is pending", async () => {
  const pending = deferred();
  mocks.save.mockReturnValueOnce(pending.promise);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    let saving!: Promise<boolean>;
    act(() => {
      saving = api.saveKey("primary", ["KeyB"]);
    });
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    await drain();
    expect(getAppState().hotkeyById.primary.keys).toEqual(["KeyB"]);
    expect(combos().flat()).not.toContainEqual(["KeyB"]);
    await act(async () => {
      pending.reject(new Error("disk failed"));
      expect(await saving).toBe(false);
    });
    await drain();
    expect(combos().at(-1)).toContainEqual(["KeyA"]);
    expect(combos().flat()).not.toContainEqual(["KeyB"]);
  } finally {
    pending.resolve();
    error.mockRestore();
  }
});

it("does not activate a newer uncommitted edit when an older save commits", async () => {
  const first = deferred();
  const second = deferred();
  mocks.save
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    let saveFirst!: Promise<boolean>;
    let saveSecond!: Promise<boolean>;
    act(() => {
      saveFirst = api.saveKey("primary", ["KeyB"]);
      saveSecond = api.saveKey("primary", ["KeyC"]);
    });
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    await act(async () => {
      first.resolve();
      await saveFirst;
    });
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    await drain();
    expect(combos().flat()).not.toContainEqual(["KeyC"]);
    await act(async () => {
      second.reject(new Error("disk failed"));
      await saveSecond;
    });
    await drain();
    expect(getAppState().hotkeyById.primary.keys).toEqual(["KeyB"]);
    expect(combos().at(-1)).toContainEqual(["KeyB"]);
    expect(combos().flat()).not.toContainEqual(["KeyC"]);
  } finally {
    first.resolve();
    second.resolve();
    error.mockRestore();
  }
});

it("does not replace a pending failed delete with the platform default", async () => {
  const pending = deferred();
  mocks.remove.mockReturnValueOnce(pending.promise);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    let deleting!: Promise<void>;
    act(() => {
      deleting = api.deleteHotkey("primary");
    });
    await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledOnce());
    await drain();
    expect(combos().at(-1)).toContainEqual(["KeyA"]);
    await act(async () => {
      pending.reject(new Error("disk failed"));
      await deleting;
    });
    await drain();
    expect(combos().at(-1)).toContainEqual(["KeyA"]);
    expect(combos().flat()).not.toContainEqual([
      "ControlLeft",
      "AltLeft",
      "Space",
    ]);
  } finally {
    pending.resolve();
    error.mockRestore();
  }
});

it("restores the original bridge primary after a failed delete", async () => {
  const pending = deferred();
  mocks.remove.mockReturnValueOnce(pending.promise);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
        draft.hotkeyById.second = {
          id: "second",
          actionName: "dictate",
          keys: ["KeyD"],
        };
        draft.settings.hotkeyIds.push("second");
      }),
    );
    await drain();
    let deleting!: Promise<void>;
    act(() => {
      deleting = api.deleteHotkey("primary");
    });
    await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledOnce());
    await act(async () => {
      pending.reject(new Error("disk failed"));
      await deleting;
    });
    await drain();
    const bindings = mocks.invoke.mock.calls
      .filter(([command]) => command === "sync_compositor_hotkeys")
      .map(
        ([, payload]) =>
          (
            payload as {
              bindings: Array<{ actionName: string; keys: string[] }>;
            }
          ).bindings,
      );
    expect(bindings.at(-1)).toContainEqual({
      actionName: "dictate",
      keys: ["KeyA"],
    });
    expect(getAppState().settings.hotkeyIds).toEqual(["primary", "second"]);
  } finally {
    pending.resolve();
    error.mockRestore();
  }
});

it("restores bridge priority after a failed delete and a failed edit queued behind it", async () => {
  const first = deferred();
  const second = deferred();
  mocks.remove.mockReturnValueOnce(first.promise);
  mocks.save.mockReturnValueOnce(second.promise);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
        draft.hotkeyById.second = {
          id: "second",
          actionName: "dictate",
          keys: ["KeyD"],
        };
        draft.settings.hotkeyIds.push("second");
      }),
    );
    await drain();
    let deleting!: Promise<void>;
    let saving!: Promise<boolean>;
    act(() => {
      deleting = api.deleteHotkey("primary");
      saving = api.saveKey("primary", ["KeyB"]);
    });
    await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledOnce());
    await act(async () => {
      first.reject(new Error("delete failed"));
      await deleting;
    });
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    await act(async () => {
      second.reject(new Error("save failed"));
      await saving;
    });
    await drain();
    const bindings = mocks.invoke.mock.calls
      .filter(([command]) => command === "sync_compositor_hotkeys")
      .map(
        ([, payload]) =>
          (
            payload as {
              bindings: Array<{ actionName: string; keys: string[] }>;
            }
          ).bindings,
      );
    expect(bindings.at(-1)).toContainEqual({
      actionName: "dictate",
      keys: ["KeyA"],
    });
    expect(getAppState().settings.hotkeyIds).toEqual(["primary", "second"]);
  } finally {
    first.resolve();
    second.resolve();
    error.mockRestore();
  }
});

it.each([false, true])(
  "keeps bridge priority when a delete (succeeds: %s) is followed by a successful edit",
  async (deleteSucceeds) => {
    const first = deferred();
    const second = deferred();
    mocks.remove.mockReturnValueOnce(first.promise);
    mocks.save.mockReturnValueOnce(second.promise);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      act(() =>
        produceAppState((draft) => {
          draft.hotkeyStrategy = "bridge";
          draft.hotkeyById.second = {
            id: "second",
            actionName: "dictate",
            keys: ["KeyD"],
          };
          draft.settings.hotkeyIds.push("second");
        }),
      );
      await drain();
      let deleting!: Promise<void>;
      let saving!: Promise<boolean>;
      act(() => {
        deleting = api.deleteHotkey("primary");
        saving = api.saveKey("primary", ["KeyB"]);
      });
      await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledOnce());
      await act(async () => {
        if (deleteSucceeds) first.resolve();
        else first.reject(new Error("delete failed"));
        await deleting;
      });
      await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
      await act(async () => {
        second.resolve();
        expect(await saving).toBe(true);
      });
      await drain();
      const bindings = mocks.invoke.mock.calls
        .filter(([command]) => command === "sync_compositor_hotkeys")
        .at(-1)?.[1] as {
        bindings: Array<{ actionName: string; keys: string[] }>;
      };
      expect(bindings.bindings).toContainEqual({
        actionName: "dictate",
        keys: ["KeyB"],
      });
      expect(getAppState().settings.hotkeyIds).toEqual(["primary", "second"]);
    } finally {
      first.resolve();
      second.resolve();
      error.mockRestore();
    }
  },
);

it("keeps a successful delete when a later edit of the same row fails", async () => {
  const first = deferred();
  const second = deferred();
  mocks.remove.mockReturnValueOnce(first.promise);
  mocks.save.mockReturnValueOnce(second.promise);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
        draft.hotkeyById.second = {
          id: "second",
          actionName: "dictate",
          keys: ["KeyD"],
        };
        draft.settings.hotkeyIds.push("second");
      }),
    );
    await drain();
    let deleting!: Promise<void>;
    let saving!: Promise<boolean>;
    act(() => {
      deleting = api.deleteHotkey("primary");
      saving = api.saveKey("primary", ["KeyB"]);
    });
    await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledOnce());
    await act(async () => {
      first.resolve();
      await deleting;
    });
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    await act(async () => {
      second.reject(new Error("save failed"));
      expect(await saving).toBe(false);
    });
    await drain();
    expect(getAppState().hotkeyById.primary).toBeUndefined();
    expect(getAppState().settings.hotkeyIds).toEqual(["second"]);
    const bindings = mocks.invoke.mock.calls
      .filter(([command]) => command === "sync_compositor_hotkeys")
      .at(-1)?.[1] as {
      bindings: Array<{ actionName: string; keys: string[] }>;
    };
    expect(bindings.bindings).toContainEqual({
      actionName: "dictate",
      keys: ["KeyD"],
    });
  } finally {
    first.resolve();
    second.resolve();
    error.mockRestore();
  }
});

it("retains an activation warning when retry is skipped for a pending edit", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const pending = deferred();
  try {
    mocks.invoke.mockRejectedValueOnce(new Error("native failed"));
    await act(async () => {
      expect(await api.saveKey("primary", ["KeyB"])).toBe(true);
    });
    expect(api.activationFailed).toBe(true);
    mocks.save.mockReturnValueOnce(pending.promise);
    let saving!: Promise<boolean>;
    act(() => {
      saving = api.saveKey("primary", ["KeyC"]);
    });
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    await act(async () => api.retryActivation());
    expect(api.activationFailed).toBe(true);
    await act(async () => {
      pending.reject(new Error("disk failed"));
      expect(await saving).toBe(false);
    });
    expect(api.activationFailed).toBe(false);
    expect(combos().at(-1)).toContainEqual(["KeyB"]);
  } finally {
    pending.resolve();
    error.mockRestore();
  }
});

it("does not use an unconfirmed recording candidate when a refresh is also pending", async () => {
  const pending = deferred();
  mocks.save.mockReturnValueOnce(pending.promise);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    let saving!: Promise<boolean>;
    act(() => {
      saving = api.saveKey("primary", ["KeyB"]);
    });
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "loading";
        draft.activeRecordingMode = "dictate";
      }),
    );
    await drain();
    expect(combos().at(-1)).toContainEqual(["KeyA"]);
    expect(combos().at(-1)).not.toContainEqual(["Escape"]);
    expect(combos().flat()).not.toContainEqual(["KeyB"]);
    await act(async () => {
      pending.resolve();
      await saving;
    });
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "success";
      }),
    );
    await drain();
    expect(combos().at(-1)).toContainEqual(["KeyB"]);
    expect(combos().at(-1)).toContainEqual(["Escape"]);
  } finally {
    pending.resolve();
    error.mockRestore();
  }
});

it.each(["listener", "bridge"] as const)(
  "updates %s recording-only grabs from the last durable snapshot during an optimistic edit",
  async (strategy) => {
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = strategy;
      }),
    );
    await drain();
    const pending = deferred();
    mocks.save.mockReturnValueOnce(pending.promise);
    try {
      let saving!: Promise<boolean>;
      act(() => {
        saving = api.saveKey("primary", ["KeyB"]);
      });
      await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
      act(() =>
        produceAppState((draft) => {
          draft.activeRecordingMode = "dictate";
        }),
      );
      await drain();
      expect(combos().at(-1)).toContainEqual(["KeyA"]);
      expect(combos().at(-1)).toContainEqual(["Escape"]);
      expect(combos().flat()).not.toContainEqual(["KeyB"]);
      if (strategy === "bridge") {
        const last = mocks.invoke.mock.calls
          .filter(([command]) => command === "sync_compositor_hotkeys")
          .at(-1)?.[1] as {
          bindings: Array<{ actionName: string; keys: string[] }>;
        };
        expect(last.bindings).toContainEqual({
          actionName: "dictate",
          keys: ["KeyA"],
        });
        expect(last.bindings).toContainEqual({
          actionName: "cancel-transcription",
          keys: ["Escape"],
        });
        expect(last.bindings).not.toContainEqual({
          actionName: "dictate",
          keys: ["KeyB"],
        });
      }
      act(() =>
        produceAppState((draft) => {
          draft.activeRecordingMode = null;
        }),
      );
      await drain();
      expect(combos().at(-1)).not.toContainEqual(["Escape"]);
      await act(async () => {
        pending.resolve();
        await saving;
      });
      await drain();
      expect(combos().at(-1)).toContainEqual(["KeyB"]);
    } finally {
      pending.resolve();
    }
  },
);
