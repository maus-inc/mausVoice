// @vitest-environment jsdom
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../../utils/local-data-write-gate";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  delete: vi.fn(),
  sync: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main" }),
}));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({ saveHotkey: mocks.save, deleteHotkey: mocks.delete }),
}));
vi.mock("../../utils/keyboard.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/keyboard.utils")>()),
  syncHotkeyCombosToNative: mocks.sync,
}));
vi.mock("../../utils/analytics.utils", () => ({ trackButtonClick: vi.fn() }));
vi.mock("../../actions/onboarding.actions", () => ({
  goToOnboardingPage: vi.fn(),
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});
vi.mock("./OnboardingCommon", () => ({
  BackButton: () => null,
  DualPaneLayout: ({ left, right }: { left: ReactNode; right: ReactNode }) =>
    createElement("div", null, left, right),
  OnboardingFormLayout: ({ children }: { children: ReactNode }) =>
    createElement("div", null, children),
}));
vi.mock("../common/KeyPressSimulator", () => ({
  KeyPressSimulator: () => null,
}));
vi.mock("../common/HotkeyBadge", () => ({ HotkeyBadge: () => null }));
vi.mock("../common/HotKey", () => ({
  HotKey: ({ onChange }: { onChange: (keys: string[]) => void }) =>
    createElement("button", { onClick: () => onChange(["KeyB"]) }, "Set B"),
}));
import { KeybindingsForm } from "./KeybindingsForm";
import { HotkeySetting } from "../settings/HotkeySetting";
import { useHotkeyGrabSync } from "../root/useHotkeyGrabSync";

ensureUiHarness();
let container: HTMLDivElement;
let root: Root;
const held = (keys: string[]) =>
  act(() =>
    produceAppState((draft) => {
      draft.keysHeld = keys;
    }),
  );
const flushEffects = async (action?: () => void) => {
  await act(async () => {
    action?.();
    await Promise.resolve();
  });
};
const start = () => {
  const button = Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === "Change hotkey",
  );
  if (!button) throw new Error("Change hotkey button not found");
  act(() => button.click());
};
beforeEach(() => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.save.mockReset().mockImplementation(() => Promise.resolve());
  mocks.delete.mockReset().mockImplementation(() => Promise.resolve());
  mocks.sync.mockReset().mockResolvedValue(true);
  mocks.error.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      createElement(
        ThemeProvider,
        { theme: createTheme() },
        createElement(KeybindingsForm),
      ),
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("keeps an onboarding edit out of native synchronization until persistence settles", async () => {
  let fail!: (error: Error) => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
  );
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const Sync = () => {
    useHotkeyGrabSync(true);
    return null;
  };
  try {
    act(() => {
      produceAppState((draft) => {
        draft.hotkeyById.primary = {
          id: "primary",
          actionName: "dictate",
          keys: ["KeyA"],
        };
        draft.settings.hotkeyIds = ["primary"];
        draft.settings.hotkeysStatus = "success";
        draft.hotkeyStrategy = "listener";
      });
      root.render(
        createElement(
          ThemeProvider,
          { theme: createTheme() },
          createElement(KeybindingsForm),
          createElement(Sync),
        ),
      );
    });
    expect(mocks.sync).toHaveBeenCalledOnce();
    mocks.sync.mockClear();
    start();
    held(["KeyB"]);
    held([]);
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    expect(getAppState().hotkeyById.primary.keys).toEqual(["KeyB"]);
    expect(mocks.sync).not.toHaveBeenCalled();
    await flushEffects(() => fail(new Error("disk failed")));
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
    expect(getAppState().hotkeyById.primary.keys).toEqual(["KeyA"]);
    expect(mocks.sync.mock.calls[0][0]()).toBe(true);
  } finally {
    error.mockRestore();
  }
});

it("saves the complete chord once on release, not intermediate keys", async () => {
  start();
  held(["ControlLeft"]);
  held(["ControlLeft", "KeyK"]);
  expect(mocks.save).not.toHaveBeenCalled();
  held(["ControlLeft"]);
  await flushEffects();
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.save.mock.calls[0][0].keys).toEqual(["ControlLeft", "KeyK"]);
  expect(mocks.sync).toHaveBeenCalledTimes(1);
  expect(mocks.sync).toHaveBeenCalledWith(
    expect.any(Function),
    expect.any(Function),
    expect.any(Function),
  );
});

it("releases the recording guard when unmounted during capture", () => {
  start();
  expect(getAppState().isRecordingHotkey).toBe(true);
  act(() => root.unmount());
  expect(getAppState().isRecordingHotkey).toBe(false);
  root = createRoot(container);
});

it("cancels without saving when focus leaves during capture", () => {
  start();
  held(["KeyK"]);
  const panel = container.querySelector<HTMLElement>('[tabindex="0"]');
  if (!panel) throw new Error("Capture panel not found");
  act(() => panel.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(mocks.save).not.toHaveBeenCalled();
  expect(getAppState().isRecordingHotkey).toBe(false);
});

it("serializes successive recordings and keeps their persistent identity", async () => {
  let finishFirst!: () => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishFirst = resolve;
      }),
  );
  start();
  held(["KeyA"]);
  held([]);
  await flushEffects();
  start();
  held(["KeyB"]);
  held([]);
  await flushEffects();
  expect(mocks.save).toHaveBeenCalledTimes(1);
  await flushEffects(() => finishFirst());
  expect(mocks.save).toHaveBeenCalledTimes(2);
  const [first, second] = mocks.save.mock.calls.map(([hotkey]) => hotkey);
  expect(first.keys).toEqual(["KeyA"]);
  expect(second.keys).toEqual(["KeyB"]);
  expect(second.id).toBe(first.id);
  // The form's explicit sync runs after the last queued persistence result.
  expect(mocks.sync).toHaveBeenCalledTimes(1);
});

it("rejects modifier-only recordings for the bridge strategy", async () => {
  act(() =>
    produceAppState((draft) => {
      draft.hotkeyStrategy = "bridge";
    }),
  );
  start();
  held(["ShiftLeft"]);
  held([]);
  await flushEffects();
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.error).toHaveBeenCalledWith(
    expect.stringContaining("non-modifier"),
  );
  expect(getAppState().isRecordingHotkey).toBe(false);
});

it("cancels Escape without saving a shortcut", async () => {
  start();
  held(["Escape"]);
  held([]);
  await flushEffects();
  expect(mocks.save).not.toHaveBeenCalled();
  expect(getAppState().isRecordingHotkey).toBe(false);
});

it("continues the save queue after a failed write", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.save.mockRejectedValueOnce(new Error("disk error"));
  try {
    start();
    held(["KeyA"]);
    held([]);
    await flushEffects();
    expect(mocks.error).toHaveBeenCalledWith(
      "Failed to save hotkey. Please try again.",
    );
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    start();
    held(["KeyB"]);
    held([]);
    await flushEffects();
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.sync).toHaveBeenCalledTimes(2);
    expect(mocks.save.mock.calls[1][0].keys).toEqual(["KeyB"]);
  } finally {
    error.mockRestore();
  }
});

it("restores the previous persisted shortcut if a write fails", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  act(() =>
    produceAppState((draft) => {
      draft.hotkeyById.old = {
        id: "old",
        actionName: "dictate",
        keys: ["KeyX"],
      };
      draft.settings.hotkeyIds = ["old"];
    }),
  );
  mocks.save.mockRejectedValueOnce(new Error("disk error"));
  try {
    start();
    held(["KeyK"]);
    held([]);
    await flushEffects();
    expect(getAppState().hotkeyById.old.keys).toEqual(["KeyX"]);
  } finally {
    error.mockRestore();
  }
});

it("removes a newly created optimistic shortcut if its write fails", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.save.mockRejectedValueOnce(new Error("disk error"));
  try {
    start();
    held(["KeyK"]);
    held([]);
    await flushEffects();
    expect(getAppState().settings.hotkeyIds).toHaveLength(0);
    expect(
      Object.values(getAppState().hotkeyById).filter(
        (h) => h.actionName === "dictate",
      ),
    ).toHaveLength(0);
  } finally {
    error.mockRestore();
  }
});

it("cancels recording when the window loses focus", () => {
  start();
  held(["KeyK"]);
  act(() => window.dispatchEvent(new Event("blur")));
  expect(getAppState().isRecordingHotkey).toBe(false);
  held([]);
  expect(mocks.save).not.toHaveBeenCalled();
});

it("restores the last successful save after a newer queued save fails", async () => {
  let finishFirst!: () => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishFirst = resolve;
      }),
  );
  mocks.save.mockRejectedValueOnce(new Error("disk error"));
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    start();
    held(["KeyA"]);
    held([]);
    await flushEffects();
    start();
    held(["KeyB"]);
    held([]);
    await flushEffects();
    await flushEffects(() => finishFirst());
    const id = mocks.save.mock.calls[0][0].id;
    expect(getAppState().hotkeyById[id].keys).toEqual(["KeyA"]);
    expect(mocks.sync).toHaveBeenCalledTimes(1);
  } finally {
    error.mockRestore();
  }
});

it("does not roll back a newer external shortcut after a save fails", async () => {
  let fail!: (reason: Error) => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
  );
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    start();
    held(["KeyA"]);
    held([]);
    await flushEffects();
    const id = mocks.save.mock.calls[0][0].id;
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyById[id].keys = ["KeyZ"];
      }),
    );
    await flushEffects(() => fail(new Error("disk error")));
    expect(getAppState().hotkeyById[id].keys).toEqual(["KeyZ"]);
  } finally {
    error.mockRestore();
  }
});

it("keeps a saved shortcut if native synchronization fails", async () => {
  mocks.sync.mockRejectedValueOnce(new Error("native error"));
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    start();
    held(["KeyK"]);
    held([]);
    await flushEffects();
    const id = mocks.save.mock.calls[0][0].id;
    expect(getAppState().hotkeyById[id].keys).toEqual(["KeyK"]);
    expect(mocks.error).toHaveBeenCalledWith(
      expect.stringContaining("Could not activate the current hotkey"),
    );
  } finally {
    error.mockRestore();
  }
});

it("does not report an older native failure after a newer onboarding edit is saved", async () => {
  let failOld!: (error: Error) => void;
  let finishNew!: (activated: boolean) => void;
  const oldNative = new Promise<boolean>((_, reject) => {
    failOld = reject;
  });
  const newNative = new Promise<boolean>((resolve) => {
    finishNew = resolve;
  });
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyStrategy = "listener";
        draft.settings.hotkeysStatus = "success";
      }),
    );
    mocks.sync.mockReturnValueOnce(oldNative).mockReturnValueOnce(newNative);
    start();
    held(["KeyB"]);
    held([]);
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
    start();
    held(["KeyC"]);
    held([]);
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(2));
    await flushEffects(() => failOld(new Error("obsolete native failure")));
    expect(mocks.error).not.toHaveBeenCalled();
    await flushEffects(() => finishNew(true));
    const id = mocks.save.mock.calls[1][0].id;
    expect(getAppState().hotkeyById[id].keys).toEqual(["KeyC"]);
  } finally {
    finishNew(true);
    error.mockRestore();
  }
});

it("resynchronizes a rollback after an earlier native sync was already in flight", async () => {
  let finishSync!: () => void;
  mocks.sync.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        finishSync = () => resolve(true);
      }),
  );
  mocks.save
    .mockImplementationOnce(() => Promise.resolve())
    .mockRejectedValueOnce(new Error("disk error"));
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    start();
    held(["KeyA"]);
    held([]);
    await flushEffects();
    start();
    held(["KeyB"]);
    held([]);
    await flushEffects();
    // Disk writes no longer wait for native activation. The corrective push is
    // submitted to the native queue even while the earlier push is pending.
    expect(mocks.save).toHaveBeenCalledTimes(2);
    const id = mocks.save.mock.calls[0][0].id;
    expect(getAppState().hotkeyById[id].keys).toEqual(["KeyA"]);
    expect(mocks.sync).toHaveBeenCalledTimes(2);
    await flushEffects(() => finishSync());
  } finally {
    finishSync?.();
    error.mockRestore();
  }
});

it("rolls back the right binding when the primary changes during a queued save", async () => {
  let finishFirst!: () => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishFirst = resolve;
      }),
  );
  mocks.save.mockRejectedValueOnce(new Error("disk error"));
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    start();
    held(["KeyA"]);
    held([]);
    await flushEffects();
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyById.other = {
          id: "other",
          actionName: "dictate",
          keys: ["KeyX"],
        };
        draft.settings.hotkeyIds.unshift("other");
      }),
    );
    start();
    held(["KeyB"]);
    held([]);
    await flushEffects();
    await flushEffects(() => finishFirst());
    expect(getAppState().hotkeyById.other).toEqual({
      id: "other",
      actionName: "dictate",
      keys: ["KeyX"],
    });
  } finally {
    error.mockRestore();
  }
});

it("rolls back an older failed binding even when a different binding is queued", async () => {
  let failFirst!: (reason: Error) => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        failFirst = reject;
      }),
  );
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    start();
    held(["KeyA"]);
    held([]);
    await flushEffects();
    const firstId = mocks.save.mock.calls[0][0].id;
    act(() =>
      produceAppState((draft) => {
        draft.hotkeyById.other = {
          id: "other",
          actionName: "dictate",
          keys: ["KeyX"],
        };
        draft.settings.hotkeyIds.unshift("other");
      }),
    );
    start();
    held(["KeyB"]);
    held([]);
    await flushEffects();
    await flushEffects(() => failFirst(new Error("disk error")));
    expect(getAppState().hotkeyById[firstId]).toBeUndefined();
    expect(getAppState().hotkeyById.other.keys).toEqual(["KeyB"]);
  } finally {
    error.mockRestore();
  }
});

it("serializes a new recording after the form remounts during a pending save", async () => {
  let finishFirst!: () => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishFirst = resolve;
      }),
  );
  start();
  held(["KeyA"]);
  held([]);
  await flushEffects();
  act(() => root.unmount());
  root = createRoot(container);
  act(() =>
    root.render(
      createElement(
        ThemeProvider,
        { theme: createTheme() },
        createElement(KeybindingsForm),
      ),
    ),
  );
  start();
  held(["KeyB"]);
  held([]);
  await flushEffects();
  expect(mocks.save).toHaveBeenCalledTimes(1);
  await flushEffects(() => finishFirst());
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(mocks.save.mock.calls[1][0].keys).toEqual(["KeyB"]);
});

it("waits for a pending shortcut save before clearing local data", async () => {
  let finishSave!: () => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
  );
  start();
  held(["KeyA"]);
  held([]);
  await flushEffects();
  let drained = false;
  const clearing = beginLocalDataClear().then((release) => {
    drained = true;
    return release;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  start();
  held(["KeyB"]);
  held([]);
  await flushEffects();
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.error).toHaveBeenCalledWith(
    "Failed to save hotkey. Please try again.",
  );
  await flushEffects(() => finishSave());
  const release = await clearing;
  try {
    expect(drained).toBe(true);
    expect(mocks.sync).toHaveBeenCalledTimes(1);
  } finally {
    window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    release();
  }
});

it("ignores the activation key until every held key is released", async () => {
  held(["Return"]);
  start();
  held([]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(mocks.save).not.toHaveBeenCalled();
  held(["KeyK"]);
  held([]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.save.mock.calls[0][0].keys).toEqual(["KeyK"]);
});

it("orders onboarding and settings saves of the same shortcut", async () => {
  let finishFirst!: () => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishFirst = resolve;
      }),
  );
  act(() =>
    root.render(
      createElement(
        ThemeProvider,
        { theme: createTheme() },
        createElement(KeybindingsForm),
        createElement(HotkeySetting, {
          title: "Dictation",
          description: "",
          actionName: "dictate",
        }),
      ),
    ),
  );
  start();
  held(["KeyA"]);
  held([]);
  await act(async () => {
    await Promise.resolve();
  });
  const setB = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "Set B",
  );
  if (!setB) throw new Error("Settings shortcut recorder not found");
  act(() => setB.click());
  await act(async () => {
    await Promise.resolve();
  });
  expect(mocks.save).toHaveBeenCalledTimes(1);
  await act(async () => {
    finishFirst();
    await Promise.resolve();
  });
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(mocks.save.mock.calls[1][0].keys).toEqual(["KeyB"]);
});

it("keeps a newer onboarding edit when an older settings write fails", async () => {
  let failFirst!: (error: Error) => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        failFirst = reject;
      }),
  );
  mocks.save.mockResolvedValueOnce(undefined);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    act(() => {
      produceAppState((draft) => {
        draft.hotkeyById.primary = {
          id: "primary",
          actionName: "dictate",
          keys: ["KeyA"],
        };
        draft.settings.hotkeyIds = ["primary"];
        draft.settings.hotkeysStatus = "success";
        draft.hotkeyStrategy = "listener";
      });
      root.render(
        createElement(
          ThemeProvider,
          { theme: createTheme() },
          createElement(KeybindingsForm),
          createElement(HotkeySetting, {
            title: "Dictation",
            description: "",
            actionName: "dictate",
          }),
        ),
      );
    });
    const setB = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Set B",
    );
    if (!setB) throw new Error("Settings shortcut recorder not found");
    act(() => setB.click());
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    start();
    held(["KeyC"]);
    held([]);
    await flushEffects(() => failFirst(new Error("first write failed")));
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    await flushEffects();
    expect(getAppState().hotkeyById.primary.keys).toEqual(["KeyC"]);
  } finally {
    error.mockRestore();
  }
});

it("restores the last durable shortcut when overlapping onboarding and settings saves both fail", async () => {
  let failFirst!: (error: Error) => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        failFirst = reject;
      }),
  );
  mocks.save.mockRejectedValueOnce(new Error("second write failed"));
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    act(() => {
      produceAppState((draft) => {
        draft.hotkeyById.primary = {
          id: "primary",
          actionName: "dictate",
          keys: ["KeyA"],
        };
        draft.settings.hotkeyIds = ["primary"];
        draft.settings.hotkeysStatus = "success";
        draft.hotkeyStrategy = "listener";
      });
      root.render(
        createElement(
          ThemeProvider,
          { theme: createTheme() },
          createElement(KeybindingsForm),
          createElement(HotkeySetting, {
            title: "Dictation",
            description: "",
            actionName: "dictate",
          }),
        ),
      );
    });
    start();
    held(["KeyC"]);
    held([]);
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    const setB = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Set B",
    );
    if (!setB) throw new Error("Settings shortcut recorder not found");
    act(() => setB.click());
    await flushEffects(() => failFirst(new Error("first write failed")));
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    await flushEffects();
    expect(getAppState().hotkeyById.primary.keys).toEqual(["KeyA"]);
  } finally {
    error.mockRestore();
  }
});

it("does not roll back a later settings save of the same shortcut value", async () => {
  let failFirst!: (error: Error) => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        failFirst = reject;
      }),
  );
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    act(() =>
      root.render(
        createElement(
          ThemeProvider,
          { theme: createTheme() },
          createElement(KeybindingsForm),
          createElement(HotkeySetting, {
            title: "Dictation",
            description: "",
            actionName: "dictate",
          }),
        ),
      ),
    );
    start();
    held(["KeyB"]);
    held([]);
    await act(async () => {
      await Promise.resolve();
    });
    const id = mocks.save.mock.calls[0][0].id;
    const setB = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Set B",
    );
    if (!setB) throw new Error("Settings shortcut recorder not found");
    act(() => setB.click());
    await act(async () => {
      failFirst(new Error("disk error"));
      await Promise.resolve();
    });
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(getAppState().hotkeyById[id].keys).toEqual(["KeyB"]);
    expect(getAppState().settings.hotkeyIds).toContain(id);
  } finally {
    error.mockRestore();
  }
});

it("rolls back to an intervening settings save if a later onboarding save fails", async () => {
  let finishFirst!: () => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishFirst = resolve;
      }),
  );
  mocks.save
    .mockImplementationOnce(() => Promise.resolve())
    .mockRejectedValueOnce(new Error("disk error"));
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    act(() =>
      root.render(
        createElement(
          ThemeProvider,
          { theme: createTheme() },
          createElement(KeybindingsForm),
          createElement(HotkeySetting, {
            title: "Dictation",
            description: "",
            actionName: "dictate",
          }),
        ),
      ),
    );
    start();
    held(["KeyA"]);
    held([]);
    await act(async () => {
      await Promise.resolve();
    });
    const id = mocks.save.mock.calls[0][0].id;
    const setB = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Set B",
    );
    if (!setB) throw new Error("Settings shortcut recorder not found");
    act(() => setB.click());
    start();
    held(["KeyC"]);
    held([]);
    await act(async () => {
      finishFirst();
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(3));
    await act(async () => {
      await Promise.resolve();
    });
    expect(getAppState().hotkeyById[id].keys).toEqual(["KeyB"]);
  } finally {
    error.mockRestore();
  }
});

it.each(["save", "delete"] as const)(
  "reports a native activation failure separately after a successful %s",
  async (operation) => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      act(() =>
        produceAppState((draft) => {
          draft.hotkeyById.custom = {
            id: "custom",
            actionName: "custom",
            keys: ["KeyA"],
          };
          draft.settings.hotkeyIds = ["custom"];
        }),
      );
      act(() =>
        root.render(
          createElement(
            ThemeProvider,
            { theme: createTheme() },
            createElement(HotkeySetting, {
              title: "Custom",
              description: "",
              actionName: "custom",
            }),
          ),
        ),
      );
      mocks.sync.mockRejectedValueOnce(new Error("native unavailable"));
      const button =
        operation === "save"
          ? Array.from(container.querySelectorAll("button")).find(
              (item) => item.textContent === "Set B",
            )
          : container.querySelector<HTMLButtonElement>(
              'button[aria-label="Delete hotkey"]',
            );
      if (!button) throw new Error("Shortcut control not found");
      await act(async () => {
        button.click();
        await Promise.resolve();
      });
      await vi.waitFor(() => expect(mocks.error).toHaveBeenCalled());
      expect(mocks.error).toHaveBeenCalledTimes(1);
      expect(mocks.error).toHaveBeenCalledWith(
        "Could not activate the current hotkey. Please try again.",
      );
      expect(
        operation === "save" ? mocks.save : mocks.delete,
      ).toHaveBeenCalledTimes(1);
      if (operation === "save")
        expect(getAppState().hotkeyById.custom.keys).toEqual(["KeyB"]);
      else expect(getAppState().hotkeyById.custom).toBeUndefined();
    } finally {
      error.mockRestore();
    }
  },
);

it("drains onboarding disk writes without waiting for an earlier native activation", async () => {
  let finishNative!: (value: boolean) => void;
  let finishDisk!: () => void;
  const native = new Promise<boolean>((resolve) => {
    finishNative = resolve;
  });
  const disk = new Promise<void>((resolve) => {
    finishDisk = resolve;
  });
  mocks.sync.mockReturnValue(native);
  mocks.save.mockResolvedValueOnce(undefined).mockReturnValueOnce(disk);
  let clear: Promise<() => void> | undefined;
  let clearReady = false;
  try {
    start();
    held(["KeyA"]);
    held([]);
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
    start();
    held(["KeyB"]);
    held([]);
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    clear = beginLocalDataClear().then((release) => {
      clearReady = true;
      return release;
    });
    await Promise.resolve();
    expect(clearReady).toBe(false);
    await flushEffects(() => finishDisk());
    await vi.waitFor(() => expect(clearReady).toBe(true));
  } finally {
    finishDisk();
    await flushEffects(() => finishNative(true));
    if (clear) {
      const release = await clear;
      window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      release();
    }
  }
});
