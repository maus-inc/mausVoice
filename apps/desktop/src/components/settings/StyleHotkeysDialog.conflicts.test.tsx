// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import type { Tone } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import { getSwitchToStyleActionName } from "../../utils/keyboard.utils";
import en from "../../i18n/locales/en.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { StyleHotkeysDialog } from "./StyleHotkeysDialog";

vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({ replaceStyleHotkeys: vi.fn().mockResolvedValue([]) }),
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

const tone = (id: string, name: string, sortOrder: number): Tone => ({
  id,
  name,
  promptTemplate: "",
  isSystem: false,
  createdAt: 1,
  sortOrder,
});

const openDialog = () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.styleHotkeysDialogOpen = true;
  state.settings.hotkeysStatus = "success";
  state.tones.status = "success";
  setAppState(state, true);
};

const renderDialog = () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      createElement(
        IntlProvider,
        { locale: "en", messages: en },
        createElement(StyleHotkeysDialog),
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

it("names the conflicting style on each overlapping row", () => {
  openDialog();
  produceAppState((draft) => {
    draft.toneById["t1"] = tone("t1", "Meeting notes", 0);
    draft.toneById["t2"] = tone("t2", "Casual", 1);
    draft.hotkeyById["h1"] = {
      id: "h1",
      actionName: getSwitchToStyleActionName("t1"),
      keys: ["KeyA"],
    };
    draft.hotkeyById["h2"] = {
      id: "h2",
      actionName: getSwitchToStyleActionName("t2"),
      keys: ["KeyA"],
    };
  });
  const { text, cleanup } = renderDialog();
  try {
    expect(text()).toContain("Overlaps with");
    expect(text()).toContain("Meeting notes");
    expect(text()).toContain("Casual");
    expect(text()).not.toContain("Some style shortcuts overlap");
  } finally {
    cleanup();
  }
});

it("shows an empty state when there are no writing styles", () => {
  openDialog();
  const { text, cleanup } = renderDialog();
  try {
    expect(text()).toContain("No writing styles yet.");
  } finally {
    cleanup();
  }
});

it("does not warn about a style binding the save will replace", () => {
  openDialog();
  produceAppState((draft) => {
    draft.toneById["t1"] = tone("t1", "Meeting notes", 0);
    draft.toneById["t2"] = tone("t2", "Casual", 1);
    draft.hotkeyById["h1"] = {
      id: "h1",
      actionName: getSwitchToStyleActionName("t1"),
      keys: ["KeyA"],
    };
    // The row shows only the first binding of the other style. The style save
    // replaces every switch-to-style row, so this second one is deleted on
    // commit and is not a conflict the user needs to resolve.
    draft.hotkeyById["h2"] = {
      id: "h2",
      actionName: getSwitchToStyleActionName("t2"),
      keys: ["KeyC"],
    };
    draft.hotkeyById["h2-second"] = {
      id: "h2-second",
      actionName: getSwitchToStyleActionName("t2"),
      keys: ["KeyA"],
    };
  });
  const { text, cleanup } = renderDialog();
  try {
    expect(text()).not.toContain("Overlaps with");
  } finally {
    cleanup();
  }
});
