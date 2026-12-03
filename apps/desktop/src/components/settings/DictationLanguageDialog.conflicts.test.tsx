// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import en from "../../i18n/locales/en.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";
import { DictationLanguageDialog } from "./DictationLanguageDialog";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

const renderDialog = () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      createElement(
        IntlProvider,
        { locale: "en", messages: en },
        createElement(DictationLanguageDialog),
      ),
    ),
  );
  return {
    text: () => document.body.textContent ?? "",
    cleanup: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
};

it("labels the primary row and the additional group", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.dictationLanguageDialogOpen = true;
  setAppState(state, true);
  const { text, cleanup } = renderDialog();
  try {
    expect(text()).toContain("Primary language");
    const add = requireElement(
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Add language",
      ),
      "add language",
    );
    act(() => add.click());
    expect(text()).toContain("Additional languages");
  } finally {
    cleanup();
  }
});

it("names the counterpart when a language hotkey overlaps the primary key", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.dictationLanguageDialogOpen = true;
  setAppState(state, true);
  produceAppState((draft) => {
    draft.hotkeyById["primary"] = {
      id: "primary",
      actionName: "dictate",
      keys: ["KeyA"],
    };
    draft.hotkeyById["es"] = {
      id: "es",
      actionName: "additional-language:es",
      keys: ["KeyA"],
    };
  });
  const { text, cleanup } = renderDialog();
  try {
    expect(text()).toContain("Overlaps with");
    expect(text()).toContain("Hold to dictate");
    // The counterpart reads the language's render-safe menu label, the same
    // name the row's own selector shows.
    expect(text()).toContain("Español");
    expect(text()).not.toContain("Some hotkeys share overlapping keys");
  } finally {
    cleanup();
  }
});

it("names the primary key when a language row overlaps its hidden second binding", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.dictationLanguageDialogOpen = true;
  setAppState(state, true);
  produceAppState((draft) => {
    // The dialog displays only the first dictate binding. The second was added
    // through "Add another" in Keyboard shortcuts and a language save keeps it,
    // so a row on that key must still name the counterpart.
    draft.hotkeyById["primary"] = {
      id: "primary",
      actionName: "dictate",
      keys: ["KeyA"],
    };
    draft.hotkeyById["primary-second"] = {
      id: "primary-second",
      actionName: "dictate",
      keys: ["KeyB"],
    };
    draft.hotkeyById["es"] = {
      id: "es",
      actionName: "additional-language:es",
      keys: ["KeyB"],
    };
  });
  const { text, cleanup } = renderDialog();
  try {
    expect(text()).toContain("Overlaps with");
    expect(text()).toContain("Hold to dictate");
  } finally {
    cleanup();
  }
});

it("does not name a row's own action when its edit overlaps the binding it replaces", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.dictationLanguageDialogOpen = true;
  setAppState(state, true);
  produceAppState((draft) => {
    draft.hotkeyById["primary"] = {
      id: "primary",
      actionName: "dictate",
      keys: ["ControlLeft", "KeyA"],
    };
    draft.hotkeyById["es"] = {
      id: "es",
      actionName: "additional-language:es",
      keys: ["ControlLeft"],
    };
  });
  const { text, cleanup } = renderDialog();
  try {
    // The Spanish row is a subset of the primary key, so it names the primary;
    // the primary row must not name itself for the binding it is about to keep.
    expect(text()).toContain("Español");
    expect(text()).not.toContain("Hold to dictate, Hold to dictate");
  } finally {
    cleanup();
  }
});
