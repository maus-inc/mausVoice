// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { INITIAL_APP_STATE } from "../../state/app.state";
import en from "../../i18n/locales/en.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { shortcutActionLabel } from "./shortcut-action-label";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

const renderLabel = (node: ReactNode): string => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(IntlProvider, { locale: "en", messages: en }, node),
      ),
    );
    return host.textContent ?? "";
  } finally {
    act(() => root.unmount());
    host.remove();
  }
};

it("names a built-in action with its centralized title", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  expect(renderLabel(shortcutActionLabel(state, "dictate"))).toBe(
    "Hold to dictate",
  );
  expect(renderLabel(shortcutActionLabel(state, "cancel-transcription"))).toBe(
    "Cancel transcription",
  );
});

it("names a style hotkey with its style name", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.toneById["tone-1"] = {
    id: "tone-1",
    name: "Meeting notes",
    promptTemplate: "",
    isSystem: false,
    createdAt: 1,
    sortOrder: 0,
  };
  expect(
    renderLabel(shortcutActionLabel(state, "switch-to-style:tone-1")),
  ).toBe("Meeting notes");
});

it("names a language hotkey with its menu label", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  expect(
    renderLabel(shortcutActionLabel(state, "additional-language:en")),
  ).toBe("English");
});

it("falls back to a generic phrase for an unknown action", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  expect(renderLabel(shortcutActionLabel(state, "switch-to-style:gone"))).toBe(
    "another shortcut",
  );
  expect(renderLabel(shortcutActionLabel(state, "mystery-action"))).toBe(
    "another shortcut",
  );
});
