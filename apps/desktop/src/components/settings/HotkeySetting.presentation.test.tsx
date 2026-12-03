// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { beforeEach, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import {
  getDefaultHotkeyCombosForAction,
  getHotkeyCombosForAction,
} from "../../utils/keyboard.utils";
import en from "../../i18n/locales/en.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { HotkeySetting } from "./HotkeySetting";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  remove: vi.fn(),
  sync: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({
    saveHotkey: mocks.save,
    deleteHotkey: mocks.remove,
  }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../../utils/keyboard.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/keyboard.utils")>()),
  syncHotkeyCombosToNative: mocks.sync,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

beforeEach(() => {
  mocks.save.mockReset().mockImplementation(() => Promise.resolve());
  mocks.remove.mockReset().mockImplementation(() => Promise.resolve());
  mocks.sync.mockReset().mockImplementation(() => Promise.resolve());
  mocks.error.mockReset();
});

const renderSetting = (actionName: string) => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      createElement(
        IntlProvider,
        { locale: "en", messages: en },
        createElement(HotkeySetting, {
          title: "Hold to dictate",
          description: "Hold a key",
          actionName,
        }),
      ),
    ),
  );
  return {
    host,
    cleanup: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
};

it("marks the platform default combo as Default when nothing is configured", () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    expect(host.textContent).toContain("Default");
  } finally {
    cleanup();
  }
});

it("does not mark a custom combo as Default", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
  };
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    expect(host.textContent).not.toContain("Default");
  } finally {
    cleanup();
  }
});

it("shows the additional binding ordinal as a visible label", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary", "extra"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
    extra: { id: "extra", actionName: "dictate", keys: ["KeyB"] },
  };
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    const label = [...host.querySelectorAll("span")].find((node) =>
      node.textContent?.includes("Additional shortcut 1"),
    );
    expect(label).toBeTruthy();
    expect(label?.hasAttribute("hidden")).toBe(false);
  } finally {
    cleanup();
  }
});

it("names the conflicting action in the overlap warning", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["dictate", "cancel"];
  state.hotkeyById = {
    dictate: {
      id: "dictate",
      actionName: "dictate",
      keys: ["ControlLeft", "KeyA"],
    },
    cancel: {
      id: "cancel",
      actionName: "cancel-transcription",
      keys: ["ControlLeft"],
    },
  };
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    expect(host.textContent).toContain("Overlaps with");
    expect(host.textContent).toContain("Cancel transcription");
    expect(host.textContent).toContain(
      "One press may trigger more than one action.",
    );
  } finally {
    cleanup();
  }
});

it("opens an unsaved recorder for Add another without clearing the platform default", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    expect(add).toBeDefined();
    act(() => add?.click());
    // A second recorder is on screen for the user to record into.
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(2);
    expect(host.textContent).toContain("Additional shortcut 1");
    // Nothing was written: an empty saved binding would read as an explicit
    // clear and switch off a default the user never touched.
    expect(Object.keys(getAppState().hotkeyById)).toEqual([]);
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toEqual(
      getDefaultHotkeyCombosForAction("dictate"),
    );
  } finally {
    cleanup();
  }
});

it("drops an unsaved additional recorder without writing anything", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    const remove = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Delete hotkey",
    );
    expect(remove).toBeDefined();
    act(() => remove?.click());
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(1);
    expect(Object.keys(getAppState().hotkeyById)).toEqual([]);
  } finally {
    cleanup();
  }
});

it("keeps the inherited default when the first additional chord is recorded", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const defaults = getDefaultHotkeyCombosForAction("dictate");
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const draft = recorders[recorders.length - 1] as HTMLElement;
    act(() => draft.focus());
    // The recorder reads the keys the native listener reports held, so the
    // chord is driven through that same seam rather than a synthetic DOM event.
    act(() =>
      produceAppState((state) => {
        state.keysHeld = ["KeyE"];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      // Keeping the default and saving the chord are one ordered step, so the
      // assertions have to wait for both writes to settle.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // The default the primary row was showing must survive as a real binding;
    // the first saved record otherwise ends the action's inheritance of it.
    const combos = getHotkeyCombosForAction(getAppState(), "dictate");
    expect(combos).toContainEqual(defaults[0]);
    expect(combos.length).toBeGreaterThan(1);
  } finally {
    cleanup();
  }
});

it("does not save the chord when keeping the inherited default fails", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  mocks.save.mockImplementation(() => Promise.reject(new Error("disk full")));
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const draft = recorders[recorders.length - 1] as HTMLElement;
    act(() => draft.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = ["KeyE"];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Only one write was attempted: the chord must not land on its own, or it
    // would become the sole binding and retire the default it was added beside.
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.hotkeyIds).toEqual([]);
    // The recorder is still there holding the chord for a retry.
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(2);
  } finally {
    cleanup();
  }
});
