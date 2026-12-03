// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import en from "../../i18n/locales/en.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { HotkeySetting } from "./HotkeySetting";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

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
