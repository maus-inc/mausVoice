// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  sync: vi.fn(),
  error: vi.fn(),
  load: vi.fn(),
}));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({ replaceStyleHotkeys: mocks.replace }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../../actions/hotkey.actions", () => ({
  loadHotkeys: mocks.load,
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
import { requireElement } from "../../../test/helpers/dom";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { StyleHotkeysDialog } from "./StyleHotkeysDialog";

ensureUiHarness();
it("locks style shortcut edits and dismissals while replacing, then allows a failed save to be retried", async () => {
  let reject!: (error: Error) => void;
  mocks.replace.mockReset().mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  mocks.replace.mockResolvedValue([]);
  mocks.sync.mockReset().mockResolvedValue(true);
  mocks.error.mockReset();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const button = (text: string) =>
    requireElement(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === text,
      ),
      text,
    );
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(StyleHotkeysDialog),
        ),
      ),
    );
    const hotkey = requireElement(
      document.querySelector<HTMLElement>(
        '.MuiDialogContent-root div[tabindex="0"]',
      ),
      "hotkey",
    );
    expect(hotkey.getAttribute("role")).toBe("textbox");
    expect(hotkey.getAttribute("aria-label")).toBe("Shortcut for Concise");
    expect(
      document.getElementById(hotkey.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBeTruthy();
    act(() => hotkey.focus());
    expect(getAppState().isRecordingHotkey).toBe(true);
    await act(async () => {
      button("Save").click();
      button("Save").click();
      button("Cancel").click();
      await Promise.resolve();
    });
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
    expect(hotkey.getAttribute("aria-disabled")).toBe("true");
    expect(hotkey.tabIndex).toBe(-1);
    expect(button("Save").getAttribute("aria-busy")).toBe("true");
    expect(button("Save").querySelector('[role="progressbar"]')).not.toBeNull();
    expect(getAppState().isRecordingHotkey).toBe(false);
    await act(async () => {
      reject(new Error("failed"));
    });
    expect(mocks.error).toHaveBeenCalledTimes(1);
    expect(hotkey.getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      button("Save").click();
    });
    expect(mocks.replace).toHaveBeenCalledTimes(2);
    expect(mocks.sync).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    );
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(false);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it.each(["rejected", "skipped"])(
  "retries %s activation against the group already committed to disk",
  async (failure) => {
    mocks.replace.mockReset().mockResolvedValue([]);
    mocks.sync.mockReset();
    if (failure === "rejected") {
      mocks.sync.mockRejectedValueOnce(new Error("native activation failed"));
    } else {
      mocks.sync.mockResolvedValueOnce(false);
    }
    mocks.sync.mockResolvedValueOnce(true);
    mocks.error.mockReset();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.styleHotkeysDialogOpen = true;
      draft.settings.hotkeysStatus = "success";
      draft.toneById.test = {
        id: "test",
        name: "Concise",
        sortOrder: 1,
        isDeprecated: false,
      } as (typeof draft.toneById)[string];
      draft.hotkeyById.existing = {
        id: "existing",
        actionName: "switch-to-style:test",
        keys: ["KeyA"],
      } as (typeof draft.hotkeyById)[string];
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const button = (text: string) =>
      requireElement(
        [...document.querySelectorAll("button")].find(
          (element) =>
            element.textContent?.trim() === text ||
            element.getAttribute("aria-label") === text,
        ),
        text,
      );
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(StyleHotkeysDialog),
          ),
        ),
      );
      act(() => button("Clear style hotkey").click());
      await act(async () => button("Save").click());
      expect(mocks.error).toHaveBeenCalledOnce();
      expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
      await act(async () => button("Save").click());
      expect(mocks.replace).toHaveBeenLastCalledWith(
        "switch-to-style:",
        [],
        expect.any(Object),
        [],
      );
      expect(getAppState().settings.styleHotkeysDialogOpen).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  },
);

it("does not overwrite a newer style shortcut when activation retry races another writer", async () => {
  const original = {
    id: "existing",
    actionName: "switch-to-style:test",
    keys: ["KeyA"],
  };
  const newer = { ...original, keys: ["KeyC"] };
  let database = [original];
  mocks.replace
    .mockReset()
    .mockImplementation(
      async (
        _prefix: string,
        next: typeof database,
        _lease: unknown,
        expected: typeof database,
      ) => {
        if (JSON.stringify(database) !== JSON.stringify(expected)) {
          throw new Error("STYLE_HOTKEYS_CHANGED");
        }
        database = structuredClone(next);
        return database;
      },
    );
  mocks.sync
    .mockReset()
    .mockRejectedValueOnce(new Error("native activation failed"))
    .mockResolvedValue(true);
  mocks.error.mockReset();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
    draft.hotkeyById.existing = original;
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const button = (text: string) =>
    requireElement(
      [...document.querySelectorAll("button")].find(
        (element) =>
          element.textContent?.trim() === text ||
          element.getAttribute("aria-label") === text,
      ),
      text,
    );
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(StyleHotkeysDialog),
        ),
      ),
    );
    act(() => button("Clear style hotkey").click());
    await act(async () => button("Save").click());
    expect(database).toEqual([]);
    database = [newer];
    await act(async () => button("Save").click());
    expect(mocks.replace.mock.calls[1][3]).toEqual([]);
    expect(database).toEqual([newer]);
    expect(document.body.textContent).toContain("Shortcuts changed elsewhere.");
    expect(button("Save").disabled).toBe(true);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("sends the style group it opened with, and resyncs when another window changed it", async () => {
  mocks.replace.mockReset();
  mocks.replace
    .mockRejectedValueOnce(
      new Error("error returned from database: STYLE_HOTKEYS_CHANGED"),
    )
    .mockResolvedValueOnce([]);
  mocks.sync.mockReset().mockResolvedValue(true);
  mocks.error.mockReset();
  mocks.load.mockReset().mockImplementation(async () => {
    produceAppState((draft) => {
      draft.hotkeyById.existing.keys = ["Cmd", "2"];
      draft.hotkeyById.unrelated = {
        id: "unrelated",
        actionName: "toggle-recording",
        keys: ["Cmd", "3"],
      } as (typeof draft.hotkeyById)[string];
    });
    return true;
  });
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
    draft.hotkeyById.existing = {
      id: "existing",
      actionName: "switch-to-style:other",
      keys: ["Cmd", "1"],
    } as (typeof draft.hotkeyById)[string];
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const button = (text: string) =>
    requireElement(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === text,
      ),
      text,
    );
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(StyleHotkeysDialog),
        ),
      ),
    );
    await act(async () => {
      button("Save").click();
    });
    // The group the dialog rendered with travels with the replacement, so
    // native can refuse to delete a shortcut another window just saved.
    expect(mocks.replace).toHaveBeenCalledWith(
      "switch-to-style:",
      expect.any(Array),
      expect.any(Object),
      [
        {
          id: "existing",
          actionName: "switch-to-style:other",
          keys: ["Cmd", "1"],
        },
      ],
    );
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
    expect(button("Save").disabled).toBe(true);
    await act(async () => {
      button("Reload shortcuts").click();
    });
    expect(mocks.load).toHaveBeenCalledOnce();
    await act(async () => {
      button("Save").click();
    });
    expect(mocks.replace).toHaveBeenLastCalledWith(
      "switch-to-style:",
      expect.any(Array),
      expect.any(Object),
      [
        {
          id: "existing",
          actionName: "switch-to-style:other",
          keys: ["Cmd", "2"],
        },
      ],
    );
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(false);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
