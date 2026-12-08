// @vitest-environment jsdom
import { act, type ReactNode } from "react";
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
  list: vi.fn(),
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
vi.mock("../common/HotkeyBadge", () => ({
  HotkeyBadge: ({ keys }: { keys: string[] }) => <span>{keys.join("+")}</span>,
}));
vi.mock("../common/KeyPressSimulator", () => ({
  KeyPressSimulator: () => null,
}));
vi.mock("../onboarding/OnboardingCommon", () => ({
  BackButton: () => null,
  DualPaneLayout: ({ left, right }: { left: ReactNode; right: ReactNode }) => (
    <div>
      {left}
      {right}
    </div>
  ),
  OnboardingFormLayout: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("../../utils/analytics.utils", () => ({ trackButtonClick: vi.fn() }));
vi.mock("../../actions/onboarding.actions", () => ({
  goToOnboardingPage: vi.fn(),
}));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({
    saveHotkey: mocks.save,
    deleteHotkey: mocks.remove,
    listHotkeys: mocks.list,
  }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("react-intl", async (original) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(original);
});

import { loadHotkeys } from "../../actions/hotkey.actions";
import { KeybindingsForm } from "../onboarding/KeybindingsForm";
import { useHotkeyGrabSync } from "../root/useHotkeyGrabSync";
import {
  clearNativeHotkeyGrabs,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import {
  beginLocalDataClear,
  getLocalDataClearGeneration,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../../utils/local-data-write-gate";
import { stopLocalDataSubsystems } from "../../utils/stop-local-data-subsystems";
import { enqueueHotkeyWrite } from "../../utils/hotkey-write-queue";
import { HotkeySetting } from "./HotkeySetting";
import { useHotkeyPersistence } from "./hotkey-persistence";

ensureUiHarness();

type Api = ReturnType<typeof useHotkeyPersistence>;
let api: Api;
let agentApi: Api;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const Editors = () => {
  api = useHotkeyPersistence("dictate");
  agentApi = useHotkeyPersistence("agent-dictate");
  return null;
};
const Probe = ({ showEditors = true }: { showEditors?: boolean }) => {
  useHotkeyGrabSync(true);
  return showEditors ? <Editors /> : null;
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
  mocks.list.mockReset();
  mocks.error.mockReset();
  await clearNativeHotkeyGrabs();
  mocks.invoke.mockClear();
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyStrategy = "listener";
  state.settings.hotkeysStatus = "success";
  state.settings.hotkeysLoadedGeneration = getLocalDataClearGeneration();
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

it("activates the last complete snapshot when the native strategy arrives after a failed refresh", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = null;
      }),
    );
    mocks.invoke.mockClear();
    mocks.list.mockResolvedValueOnce([
      { id: "primary", actionName: "dictate", keys: ["KeyA"] },
    ]);
    await act(async () => {
      expect(await loadHotkeys()).toBe(true);
    });
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
    await act(async () => {
      expect(await loadHotkeys()).toBe(false);
    });
    expect(mocks.invoke).not.toHaveBeenCalled();

    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
      }),
    );
    await vi.waitFor(() => {
      const applied = mocks.invoke.mock.calls.find(
        ([command, payload]) =>
          command === "sync_compositor_hotkeys" &&
          (
            payload as { bindings: { actionName: string; keys: string[] }[] }
          ).bindings.some(
            ({ actionName, keys }) =>
              actionName === "dictate" && keys.includes("KeyA"),
          ),
      );
      expect(applied).toBeDefined();
    });
    expect(combos().at(-1)).toContainEqual(["KeyA"]);
    expect(getAppState().settings.hotkeysStatus).toBe("error");
  } finally {
    error.mockRestore();
  }
});

it("does not activate defaults when the strategy arrives after the first read fails", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = null;
        draft.settings.hotkeysStatus = "idle";
        draft.settings.hotkeysLoadedGeneration = null;
        draft.settings.hotkeyIds = [];
        draft.hotkeyById = {};
      }),
    );
    mocks.invoke.mockClear();
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
    await act(async () => {
      expect(await loadHotkeys()).toBe(false);
    });
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
      }),
    );
    await drain();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(getAppState().settings.hotkeysStatus).toBe("error");
  } finally {
    error.mockRestore();
  }
});

it.each(["succeeds", "fails"] as const)(
  "activates the settled value when a later edit %s while a failed refresh remains visible",
  async (outcome) => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const pending = deferred();
    try {
      act(() =>
        produceAppState((draft) => {
          draft.hotkeyStrategy = "bridge";
        }),
      );
      mocks.list.mockResolvedValueOnce([
        { id: "primary", actionName: "dictate", keys: ["KeyA"] },
      ]);
      await act(async () => {
        expect(await loadHotkeys()).toBe(true);
      });
      await drain();
      mocks.invoke.mockClear();
      mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
      await act(async () => {
        expect(await loadHotkeys()).toBe(false);
      });
      await vi.waitFor(() => expect(combos().at(-1)).toContainEqual(["KeyA"]));
      await drain();
      mocks.invoke.mockClear();

      mocks.save.mockReturnValueOnce(pending.promise);
      let saving!: Promise<boolean>;
      act(() => {
        saving = api.saveKey("primary", ["KeyB"]);
      });
      await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
      await drain();
      expect(combos().flat()).not.toContainEqual(["KeyB"]);
      await act(async () => {
        if (outcome === "succeeds") pending.resolve();
        else pending.reject(new Error("disk failed"));
        expect(await saving).toBe(outcome === "succeeds");
      });
      const key = outcome === "succeeds" ? "KeyB" : "KeyA";
      await vi.waitFor(() => expect(combos().at(-1)).toContainEqual([key]));
      const compositor = mocks.invoke.mock.calls
        .filter(([command]) => command === "sync_compositor_hotkeys")
        .at(-1)?.[1] as
        { bindings: { actionName: string; keys: string[] }[] } | undefined;
      expect(compositor?.bindings).toContainEqual({
        actionName: "dictate",
        keys: [key],
      });
      if (outcome === "fails") {
        expect(combos().flat()).not.toContainEqual(["KeyB"]);
      }
      expect(getAppState().settings.hotkeysStatus).toBe("error");
    } finally {
      pending.resolve();
      error.mockRestore();
    }
  },
);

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

const addAgentShortcut = async () => {
  act(() =>
    produceAppState((draft) => {
      draft.hotkeyById.agent = {
        id: "agent",
        actionName: "agent-dictate",
        keys: ["KeyD"],
      };
      draft.settings.hotkeyIds.push("agent");
    }),
  );
  await drain();
};

it("does not report an obsolete row failure while a newer saved row is activating", async () => {
  const oldNative = deferred();
  const newNative = deferred();
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let first: Promise<boolean> | undefined;
  let second: Promise<boolean> | undefined;
  let oldStarted = false;
  let newStarted = false;
  try {
    await addAgentShortcut();
    mocks.invoke.mockImplementation((command: string, payload?: unknown) => {
      const keys = (payload as { combos?: string[][] })?.combos;
      if (
        command === "sync_hotkey_combos" &&
        keys?.some((k) => k.includes("KeyB"))
      ) {
        if (keys.some((k) => k.includes("KeyC"))) {
          newStarted = true;
          return newNative.promise;
        }
        oldStarted = true;
        return oldNative.promise;
      }
      return Promise.resolve();
    });
    act(() => {
      first = api.saveKey("primary", ["KeyB"]);
    });
    await vi.waitFor(() => expect(oldStarted).toBe(true));
    act(() => {
      second = agentApi.saveKey("agent", ["KeyC"]);
    });
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    await act(async () => {
      oldNative.reject(new Error("old native activation failed"));
      expect(await first).toBe(true);
    });
    await vi.waitFor(() => expect(newStarted).toBe(true));
    expect(api.activationFailed).toBe(false);
    expect(mocks.error).not.toHaveBeenCalled();
    await act(async () => {
      newNative.resolve();
      expect(await second).toBe(true);
    });
    expect(combos().at(-1)).toEqual(
      expect.arrayContaining([["KeyB"], ["KeyC"]]),
    );
    expect(api.activationFailed).toBe(false);
  } finally {
    oldNative.resolve();
    newNative.resolve();
    await act(async () => {
      await Promise.allSettled([first, second].filter(Boolean));
    });
    error.mockRestore();
  }
});

it("ignores an obsolete onboarding failure in the real native queue", async () => {
  const oldNative = deferred();
  const newNative = deferred();
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let oldStarted = false;
  let newStarted = false;
  try {
    await act(async () => {
      root.render(
        <IntlProvider locale="en">
          <Probe />
          <KeybindingsForm />
        </IntlProvider>,
      );
      await syncHotkeyCombosToNative(() => false);
    });
    mocks.invoke.mockImplementation((command: string, payload?: unknown) => {
      const keys = (payload as { combos?: string[][] })?.combos;
      if (
        command === "sync_hotkey_combos" &&
        keys?.some((k) => k.includes("KeyB"))
      ) {
        oldStarted = true;
        return oldNative.promise;
      }
      if (
        command === "sync_hotkey_combos" &&
        keys?.some((k) => k.includes("KeyC"))
      ) {
        newStarted = true;
        return newNative.promise;
      }
      return Promise.resolve();
    });
    const record = (key: string) => {
      const change = [...host.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Change hotkey",
      );
      if (!change) throw new Error("Missing onboarding recorder");
      act(() => change.click());
      act(() =>
        produceAppState((draft) => {
          draft.keysHeld = [key];
        }),
      );
      act(() =>
        produceAppState((draft) => {
          draft.keysHeld = [];
        }),
      );
    };
    record("KeyB");
    await vi.waitFor(() => expect(oldStarted).toBe(true));
    record("KeyC");
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    await act(async () => {
      oldNative.reject(new Error("obsolete native failure"));
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    });
    await vi.waitFor(() => expect(newStarted).toBe(true));
    expect(mocks.error).not.toHaveBeenCalled();
    await act(async () => {
      newNative.resolve();
      await syncHotkeyCombosToNative(() => false);
    });
    expect(getAppState().hotkeyById.primary.keys).toEqual(["KeyC"]);
    expect(combos().at(-1)).toContainEqual(["KeyC"]);
  } finally {
    oldNative.resolve();
    newNative.resolve();
    await drain();
    error.mockRestore();
  }
});

it("clears a reported warning when a different row activates the complete current map", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await addAgentShortcut();
    mocks.invoke.mockRejectedValueOnce(new Error("native failed"));
    await act(async () =>
      expect(await api.saveKey("primary", ["KeyB"])).toBe(true),
    );
    expect(api.activationFailed).toBe(true);
    await act(async () =>
      expect(await agentApi.saveKey("agent", ["KeyC"])).toBe(true),
    );
    expect(combos().at(-1)).toEqual(
      expect.arrayContaining([["KeyB"], ["KeyC"]]),
    );
    expect(api.activationFailed).toBe(false);
  } finally {
    error.mockRestore();
  }
});

it("removes the visible warning after another row activates the saved shortcuts", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await addAgentShortcut();
    await act(async () => {
      root.render(
        <IntlProvider locale="en">
          <Probe />
          <HotkeySetting
            title="Hold to dictate"
            description="Hold a key"
            actionName="dictate"
            requireLoaded
          />
        </IntlProvider>,
      );
      await syncHotkeyCombosToNative(() => false);
    });
    mocks.invoke.mockRejectedValueOnce(new Error("native failed"));
    const recorder = host.querySelector<HTMLElement>('[role="textbox"]');
    if (!recorder) throw new Error("Missing shortcut recorder");
    act(() => recorder.focus());
    act(() =>
      produceAppState((draft) => {
        draft.keysHeld = ["KeyB"];
      }),
    );
    await act(async () => {
      produceAppState((draft) => {
        draft.keysHeld = [];
      });
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      await syncHotkeyCombosToNative(() => false);
    });
    expect(host.textContent).toContain(
      "Could not activate the current hotkey. Please try again.",
    );
    await act(async () =>
      expect(await agentApi.saveKey("agent", ["KeyC"])).toBe(true),
    );
    expect(combos().at(-1)).toEqual(
      expect.arrayContaining([["KeyB"], ["KeyC"]]),
    );
    expect(host.textContent).not.toContain(
      "Could not activate the current hotkey. Please try again.",
    );
  } finally {
    error.mockRestore();
  }
});

it("reports a current activation failure even when an unrelated queued write fails", async () => {
  const native = deferred();
  const write = deferred();
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let saving: Promise<boolean> | undefined;
  let otherWrite: Promise<void> | undefined;
  try {
    mocks.invoke.mockReturnValueOnce(native.promise);
    act(() => {
      saving = api.saveKey("primary", ["KeyB"]);
    });
    await vi.waitFor(() => expect(combos().at(-1)).toContainEqual(["KeyB"]));
    otherWrite = enqueueHotkeyWrite(async () => {
      await write.promise;
      throw new Error("unrelated write failed before publication");
    });
    void otherWrite.catch(() => undefined);
    await act(async () => {
      native.reject(new Error("current native activation failed"));
      expect(await saving).toBe(true);
    });
    expect(api.activationFailed).toBe(true);
    await act(async () => {
      write.resolve();
      await expect(otherWrite).rejects.toThrow("unrelated write failed");
    });
    expect(api.activationFailed).toBe(true);
  } finally {
    native.resolve();
    write.resolve();
    await act(async () => {
      await Promise.allSettled([saving, otherWrite].filter(Boolean));
    });
    error.mockRestore();
  }
});

it.each(["loaded", "failed refresh"] as const)(
  "clears a row warning after the automatic %s activation succeeds",
  async (kind) => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      mocks.invoke.mockRejectedValueOnce(new Error("native failed"));
      await act(async () =>
        expect(await api.saveKey("primary", ["KeyB"])).toBe(true),
      );
      expect(api.activationFailed).toBe(true);
      if (kind === "loaded") {
        mocks.list.mockResolvedValueOnce([
          { id: "primary", actionName: "dictate", keys: ["KeyB"] },
        ]);
      } else {
        mocks.list.mockRejectedValueOnce(new Error("refresh failed"));
      }
      await act(async () => {
        expect(await loadHotkeys()).toBe(kind === "loaded");
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
        await syncHotkeyCombosToNative(() => false);
      });
      expect(combos().at(-1)).toContainEqual(["KeyB"]);
      expect(api.activationFailed).toBe(false);
      expect(getAppState().settings.hotkeysStatus).toBe(
        kind === "loaded" ? "success" : "error",
      );
    } finally {
      error.mockRestore();
    }
  },
);

it("retains a newer retry failure after an earlier queued activation succeeds", async () => {
  const earlier = deferred();
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let first: Promise<boolean> | undefined;
  let retry: Promise<void> | undefined;
  let attempts = 0;
  try {
    mocks.invoke.mockRejectedValueOnce(new Error("initial failure"));
    await act(async () =>
      expect(await api.saveKey("primary", ["KeyB"])).toBe(true),
    );
    expect(api.activationFailed).toBe(true);
    mocks.invoke.mockImplementation((command: string) => {
      if (command !== "sync_hotkey_combos") return Promise.resolve();
      attempts += 1;
      return attempts === 1
        ? earlier.promise
        : Promise.reject(new Error("retry failed"));
    });
    act(() => {
      first = syncHotkeyCombosToNative();
    });
    await vi.waitFor(() => expect(attempts).toBe(1));
    act(() => {
      retry = api.retryActivation();
    });
    expect(api.isActivating).toBe(true);
    await act(async () => {
      earlier.resolve();
      expect(await first).toBe(true);
      await retry;
    });
    expect(attempts).toBe(2);
    expect(api.activationFailed).toBe(true);
    expect(api.isActivating).toBe(false);
  } finally {
    earlier.resolve();
    await act(async () => {
      await Promise.allSettled([first, retry].filter(Boolean));
    });
    error.mockRestore();
  }
});

it("keeps a warning when an older successful IPC no longer matches the current shortcut", async () => {
  const oldNative = deferred();
  const newNative = deferred();
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let retry: Promise<void> | undefined;
  let saving: Promise<boolean> | undefined;
  let oldStarted = false;
  let newStarted = false;
  try {
    await addAgentShortcut();
    mocks.invoke.mockRejectedValueOnce(new Error("initial failure"));
    await act(async () =>
      expect(await api.saveKey("primary", ["KeyB"])).toBe(true),
    );
    expect(api.activationFailed).toBe(true);
    mocks.invoke.mockImplementation((command: string, payload?: unknown) => {
      const keys = (payload as { combos?: string[][] })?.combos;
      if (
        command === "sync_hotkey_combos" &&
        keys?.some((k) => k.includes("KeyB"))
      ) {
        if (keys.some((k) => k.includes("KeyC"))) {
          newStarted = true;
          return newNative.promise;
        }
        oldStarted = true;
        return oldNative.promise;
      }
      return Promise.resolve();
    });
    act(() => {
      retry = api.retryActivation();
    });
    await vi.waitFor(() => expect(oldStarted).toBe(true));
    act(() => {
      saving = agentApi.saveKey("agent", ["KeyC"]);
    });
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    await act(async () => {
      oldNative.resolve();
      await retry;
    });
    await vi.waitFor(() => expect(newStarted).toBe(true));
    expect(api.activationFailed).toBe(true);
    await act(async () => {
      newNative.resolve();
      expect(await saving).toBe(true);
    });
    expect(api.activationFailed).toBe(false);
  } finally {
    oldNative.resolve();
    newNative.resolve();
    await act(async () => {
      await Promise.allSettled([retry, saving].filter(Boolean));
    });
    error.mockRestore();
  }
});

it("invalidates the warning at clear and ignores a late pre-clear activation failure", async () => {
  const native = deferred();
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let saving: Promise<boolean> | undefined;
  let releaseClear: (() => void) | undefined;
  try {
    mocks.invoke.mockRejectedValueOnce(new Error("initial failure"));
    await act(async () =>
      expect(await api.saveKey("primary", ["KeyB"])).toBe(true),
    );
    expect(api.activationFailed).toBe(true);
    mocks.error.mockClear();
    mocks.invoke.mockReturnValueOnce(native.promise);
    act(() => {
      saving = api.saveKey("primary", ["KeyC"]);
    });
    await vi.waitFor(() => expect(combos().at(-1)).toContainEqual(["KeyC"]));
    await act(async () => {
      releaseClear = await beginLocalDataClear();
    });
    expect(api.activationFailed).toBe(false);
    await act(async () => {
      native.reject(new Error("late failure"));
      expect(await saving).toBe(true);
    });
    expect(api.activationFailed).toBe(false);
    expect(mocks.error).not.toHaveBeenCalled();
  } finally {
    native.resolve();
    await act(async () => {
      await Promise.allSettled([saving].filter(Boolean));
    });
    if (releaseClear) {
      window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
    error.mockRestore();
  }
});

it("does not retain a hook warning after its editor unmounts during activation", async () => {
  const native = deferred();
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let saving: Promise<boolean> | undefined;
  try {
    mocks.invoke.mockReturnValueOnce(native.promise);
    act(() => {
      saving = api.saveKey("primary", ["KeyB"]);
    });
    await vi.waitFor(() => expect(combos().at(-1)).toContainEqual(["KeyB"]));
    act(() =>
      root.render(
        <IntlProvider locale="en">
          <Probe showEditors={false} />
        </IntlProvider>,
      ),
    );
    await act(async () => {
      native.reject(new Error("native failed after unmount"));
      expect(await saving).toBe(true);
    });
    expect(mocks.error).toHaveBeenCalledOnce();
    await act(async () => {
      await syncHotkeyCombosToNative();
      root.render(
        <IntlProvider locale="en">
          <Probe />
        </IntlProvider>,
      );
    });
    expect(api.activationFailed).toBe(false);
    expect(error.mock.calls.map(([message]) => String(message))).not.toEqual(
      expect.arrayContaining([expect.stringContaining("unmounted component")]),
    );
  } finally {
    native.resolve();
    await act(async () => {
      await Promise.allSettled([saving].filter(Boolean));
    });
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

it.each([
  ["succeeds", "before"],
  ["succeeds", "after"],
  ["fails", "before"],
  ["fails", "after"],
] as const)(
  "keeps native bridge bindings current when a save %s and the refresh fails %s it settles",
  async (outcome, when) => {
    const native = deferred();
    const write = deferred();
    const refreshRead = deferred();
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const applied: Record<string, unknown> = {};
    let blocked = false;
    let database = [{ id: "primary", actionName: "dictate", keys: ["KeyB"] }];
    mocks.list.mockImplementationOnce(async () => structuredClone(database));
    if (when === "before") mocks.list.mockReturnValueOnce(refreshRead.promise);
    else mocks.list.mockRejectedValueOnce(new Error("refresh failed"));
    mocks.save.mockImplementationOnce(async (hotkey) => {
      await write.promise;
      database = [structuredClone(hotkey)];
    });
    mocks.invoke.mockImplementation(
      async (command: string, payload: unknown) => {
        const combos = (payload as { combos?: string[][] }).combos;
        if (
          !blocked &&
          command === "sync_hotkey_combos" &&
          combos?.some((keys) => keys.includes("KeyB"))
        ) {
          blocked = true;
          await native.promise;
        }
        applied[command] = payload;
      },
    );
    const currentBinding = () =>
      (
        applied.sync_compositor_hotkeys as {
          bindings: Array<{ actionName: string; keys: string[] }>;
        }
      )?.bindings.find((item) => item.actionName === "dictate")?.keys;
    try {
      await act(async () => {
        produceAppState((draft) => {
          draft.hotkeyStrategy = "bridge";
        });
      });
      await drain();
      expect(currentBinding()).toEqual(["KeyA"]);
      await act(async () => {
        await loadHotkeys();
      });
      await vi.waitFor(() => expect(blocked).toBe(true));

      let saving!: Promise<boolean>;
      let refresh!: Promise<boolean>;
      if (when === "before") {
        act(() => {
          refresh = loadHotkeys();
        });
        await vi.waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
      }
      act(() => {
        saving = api.saveKey("primary", ["KeyC"]);
        if (when === "after") refresh = loadHotkeys();
      });
      await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
      native.resolve();
      await drain();
      expect(currentBinding()).toEqual(["KeyA"]);
      expect(getAppState().settings.hotkeysStatus).toBe("loading");
      if (when === "before") {
        await act(async () => {
          refreshRead.reject(new Error("refresh failed"));
          expect(await refresh).toBe(false);
        });
        await drain();
        expect(currentBinding()).toEqual(["KeyA"]);
      }

      await act(async () => {
        if (outcome === "succeeds") write.resolve();
        else write.reject(new Error("save failed"));
        expect(await saving).toBe(outcome === "succeeds");
        expect(await refresh).toBe(false);
      });
      await drain();
      expect(getAppState().settings.hotkeysStatus).toBe("error");
      expect(getAppState().hotkeyById.primary.keys).toEqual(
        outcome === "succeeds" ? ["KeyC"] : ["KeyB"],
      );
      const expected = outcome === "succeeds" ? ["KeyC"] : ["KeyB"];
      expect(currentBinding()).toEqual(expected);
      expect(
        (applied.sync_hotkey_combos as { combos: string[][] }).combos,
      ).toContainEqual(expected);
    } finally {
      native.resolve();
      write.resolve();
      refreshRead.resolve();
      error.mockRestore();
    }
  },
);

it.each(["resolves", "rejects"] as const)(
  "retries the settled save when a recovery IPC %s after the edit begins",
  async (ipcOutcome) => {
    const native = deferred();
    const write = deferred();
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    let applied: { actionName: string; keys: string[] }[] = [];
    try {
      await act(async () => {
        produceAppState((draft) => {
          draft.hotkeyStrategy = "bridge";
        });
      });
      await drain();
      mocks.list.mockResolvedValueOnce([
        { id: "primary", actionName: "dictate", keys: ["KeyB"] },
      ]);
      await act(async () => {
        await loadHotkeys();
      });
      await drain();
      const initialCompositor = mocks.invoke.mock.calls
        .filter(([command]) => command === "sync_compositor_hotkeys")
        .at(-1)?.[1] as { bindings: typeof applied } | undefined;
      if (!initialCompositor)
        throw new Error("Expected initial compositor sync");
      applied = initialCompositor.bindings;
      let blocked = false;
      mocks.invoke.mockImplementation(
        async (command: string, payload: unknown) => {
          if (!blocked && command === "sync_hotkey_combos") {
            blocked = true;
            await native.promise;
          }
          if (command === "sync_compositor_hotkeys") {
            applied = (payload as { bindings: typeof applied }).bindings;
          }
        },
      );
      mocks.list.mockRejectedValueOnce(new Error("refresh failed"));
      mocks.save.mockReturnValueOnce(write.promise);
      await act(async () => {
        expect(await loadHotkeys()).toBe(false);
      });
      await vi.waitFor(() => expect(blocked).toBe(true));
      let saving!: Promise<boolean>;
      act(() => {
        saving = api.saveKey("primary", ["KeyC"]);
      });
      await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
      if (ipcOutcome === "resolves") native.resolve();
      else native.reject(new Error("old native request failed"));
      await drain();
      expect(applied).toContainEqual({ actionName: "dictate", keys: ["KeyB"] });
      await act(async () => {
        write.resolve();
        expect(await saving).toBe(true);
      });
      await vi.waitFor(() =>
        expect(applied).toContainEqual({
          actionName: "dictate",
          keys: ["KeyC"],
        }),
      );
      expect(getAppState().settings.hotkeysStatus).toBe("error");
    } finally {
      native.resolve();
      write.resolve();
      error.mockRestore();
    }
  },
);

it("reports a later automatic failure after a saved shortcut successfully activates", async () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    mocks.invoke.mockRejectedValueOnce(new Error("native unavailable"));
    await act(async () => {
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
      });
    });
    await drain();
    expect(mocks.error).toHaveBeenCalledTimes(1);
    await act(async () => {
      expect(await api.saveKey("primary", ["KeyB"])).toBe(true);
    });
    await drain();
    mocks.invoke.mockRejectedValueOnce(new Error("native unavailable again"));
    await act(async () => {
      produceAppState((draft) => {
        draft.activeRecordingMode = "dictate";
      });
    });
    await drain();
    expect(mocks.error).toHaveBeenCalledTimes(2);
  } finally {
    warning.mockRestore();
  }
});

it("stops the listener after a durable save while its real native sync queue is stalled", async () => {
  const native = deferred();
  let saving: Promise<boolean> | undefined;
  let clearing: Promise<() => void> | undefined;
  let stopping: Promise<void> | undefined;
  let releaseClear: (() => void) | undefined;
  try {
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
      }),
    );
    await drain();
    mocks.invoke.mockClear();
    let held = false;
    mocks.invoke.mockImplementation((command: string, payload?: unknown) => {
      const bindings = (payload as { bindings?: { keys: string[] }[] })
        ?.bindings;
      if (
        command === "sync_compositor_hotkeys" &&
        bindings?.some(({ keys }) => keys.includes("KeyB")) &&
        !held
      ) {
        held = true;
        return native.promise;
      }
      return Promise.resolve();
    });
    act(() => {
      saving = api.saveKey("primary", ["KeyB"]);
    });
    await vi.waitFor(() => expect(held).toBe(true));
    expect(mocks.save).toHaveBeenCalledOnce();
    clearing = beginLocalDataClear();
    stopping = clearing.then(async (release) => {
      releaseClear = release;
      await stopLocalDataSubsystems();
    });
    await vi.waitFor(() =>
      expect(
        mocks.invoke.mock.calls.some(
          ([command]) => command === "stop_key_listener",
        ),
      ).toBe(true),
    );
    // The pending push remains ahead of empty cleanup, but it does not retain
    // the completed write lease or prevent capture teardown from beginning.
    expect(
      mocks.invoke.mock.calls.some(
        ([command, payload]) =>
          command === "sync_compositor_hotkeys" &&
          (payload as { bindings: unknown[] }).bindings.length === 0,
      ),
    ).toBe(false);
    native.resolve();
    await act(async () => {
      await saving;
      await stopping;
    });
    const payloads = mocks.invoke.mock.calls
      .filter(([command]) => command === "sync_compositor_hotkeys")
      .map(([, payload]) => payload);
    expect(payloads.at(-1)).toEqual({ bindings: [] });
  } finally {
    native.resolve();
    await act(async () => {
      await Promise.allSettled([saving, stopping].filter(Boolean));
    });
    if (clearing && !releaseClear) releaseClear = await clearing;
    if (releaseClear) {
      window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
  }
});

it("reactivates a saved shortcut under a fresh generation after a clear is cancelled", async () => {
  const native = deferred();
  let saving: Promise<boolean> | undefined;
  let releaseClear: (() => void) | undefined;
  try {
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = "bridge";
      }),
    );
    await drain();
    mocks.invoke.mockClear();
    let held = false;
    mocks.invoke.mockImplementation((command: string, payload?: unknown) => {
      const bindings = (payload as { bindings?: { keys: string[] }[] })
        ?.bindings;
      if (
        command === "sync_compositor_hotkeys" &&
        bindings?.some(({ keys }) => keys.includes("KeyB")) &&
        !held
      ) {
        held = true;
        return native.promise;
      }
      return Promise.resolve();
    });
    act(() => {
      saving = api.saveKey("primary", ["KeyB"]);
    });
    await vi.waitFor(() => expect(held).toBe(true));
    releaseClear = await beginLocalDataClear();
    window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    releaseClear();
    releaseClear = undefined;

    // A failed account deletion reloads the untouched database. Its new
    // activation must queue behind the old IPC and use the new clear epoch.
    mocks.list.mockResolvedValueOnce([
      { id: "primary", actionName: "dictate", keys: ["KeyB"] },
    ]);
    await act(async () => expect(await loadHotkeys()).toBe(true));
    native.resolve();
    await act(async () => {
      await saving;
      await syncHotkeyCombosToNative(() => false);
    });
    const bindings = mocks.invoke.mock.calls
      .filter(([command]) => command === "sync_compositor_hotkeys")
      .map(([, payload]) => payload as { bindings: { keys: string[] }[] });
    expect(bindings).toHaveLength(2);
    expect(bindings.at(-1)?.bindings).toContainEqual({
      actionName: "dictate",
      keys: ["KeyB"],
    });
    expect(getAppState().settings.hotkeysLoadedGeneration).toBe(
      getLocalDataClearGeneration(),
    );
  } finally {
    native.resolve();
    await act(async () => {
      await Promise.allSettled([saving].filter(Boolean));
    });
    if (releaseClear) {
      window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
  }
});
