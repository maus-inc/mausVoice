// @vitest-environment jsdom
import type { AppTarget, Tone } from "@maus-inc/types";
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

vi.mock("../../actions/tone.actions", () => ({
  loadTones: vi.fn(async () => {}),
  setActiveTone: vi.fn(async () => {}),
}));

vi.mock("../../actions/app-target.actions", () => ({
  loadAppTargets: vi.fn(async () => {}),
  setAppTargetTone: vi.fn(async () => {}),
  setAppTargetPasteKeybind: vi.fn(async () => {}),
}));

import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { SWITCH_WRITING_STYLE_FORWARD_HOTKEY } from "../../utils/keyboard.utils";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { theme } from "../../theme";
import { AppStylingLayout } from "./AppStylingLayout";
import { AppStylingRow } from "./AppStylingRow";
import { ManualStylingLayout } from "./ManualStylingLayout";

ensureUiHarness();

const makeTone = (id: string, name: string, sortOrder: number): Tone => ({
  id,
  name,
  promptTemplate: `${name} prompt`,
  isSystem: true,
  createdAt: 0,
  sortOrder,
});

const TARGET: AppTarget = {
  id: "target-slack",
  name: "Slack",
  createdAt: "2026-01-01T00:00:00.000Z",
  toneId: null,
  iconPath: null,
  pasteKeybind: null,
  insertionMethod: null,
  typingSpeedMs: null,
};

const withTones = () => {
  setAppState((state) => ({
    ...state,
    toneById: {
      default: makeTone("default", "Polished", 0),
      email: makeTone("email", "Email", 2),
    },
    appTargetById: { [TARGET.id]: TARGET },
  }));
};

const setPostProcessing = (mode: "none" | "api") => {
  setAppState((state) => ({
    ...state,
    settings: {
      ...state.settings,
      aiPostProcessing: { ...state.settings.aiPostProcessing, mode },
    },
  }));
};

describe("application styling with AI post-processing off", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (element: ReturnType<typeof createElement>) =>
    act(() => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(IntlProvider, { locale: "en", messages: en }, element),
        ),
      );
    });

  const comboboxes = (): HTMLElement[] => [
    ...container.querySelectorAll<HTMLElement>('[role="combobox"]'),
  ];

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    withTones();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("keeps the default style picker usable and explains what still applies", () => {
    setPostProcessing("none");
    render(createElement(AppStylingLayout));

    const [picker] = comboboxes();
    // Built-in styles still run here, so the picker is a working control. The
    // previous disabled state said the opposite and left the explanation in a
    // tooltip that contradicted the engine.
    expect(picker).toBeDefined();
    expect(picker?.classList.contains("Mui-disabled")).toBe(false);
    const labelId = picker?.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    expect(document.getElementById(labelId!)?.textContent).toBe(
      "Default style",
    );
    expect(container.textContent).toContain("AI post-processing is off");
    expect(container.textContent).toContain(
      "Built-in styles still run on this device, with no network call. Custom styles need AI.",
    );
  });

  it("exposes the per-app style management menu with its target-specific name", () => {
    setAppState((state) => ({
      ...state,
      toneById: {
        ...state.toneById,
        custom: {
          ...makeTone("custom", "Custom style", 3),
          isSystem: false,
        },
      },
    }));
    render(createElement(AppStylingRow, { id: TARGET.id }));

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="menu"]',
    )!;
    const labelledBy = trigger.getAttribute("aria-labelledby")!.split(" ");
    expect(
      labelledBy.map((id) => document.getElementById(id)?.textContent),
    ).toEqual(["Manage styles", "Writing style for Slack"]);
    act(() => trigger.click());

    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.getAttribute("aria-labelledby")).toBe(
      trigger.getAttribute("aria-labelledby"),
    );
    const items = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ];
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain("New style");
    expect(items[1].textContent).toContain("Custom style");
  });

  it("keeps a per-app style picker usable while the app has a style row", () => {
    setPostProcessing("none");
    render(createElement(AppStylingRow, { id: TARGET.id }));

    const [picker] = comboboxes();
    expect(picker).toBeDefined();
    expect(picker?.classList.contains("Mui-disabled")).toBe(false);
    expect(
      document.getElementById(picker?.getAttribute("aria-labelledby") ?? "")
        ?.textContent,
    ).toBe("Writing style for Slack");
  });

  it("distinguishes per-app pickers and names a missing target without an empty placeholder", () => {
    setAppState((state) => ({
      ...state,
      appTargetById: {
        ...state.appTargetById,
        second: { ...TARGET, id: "second", name: "Notion" },
      },
    }));
    render(
      createElement(
        "div",
        null,
        createElement(AppStylingRow, { id: TARGET.id }),
        createElement(AppStylingRow, { id: "second" }),
        createElement(AppStylingRow, { id: "missing" }),
      ),
    );
    expect(
      comboboxes().map(
        (picker) =>
          document.getElementById(picker.getAttribute("aria-labelledby") ?? "")
            ?.textContent,
      ),
    ).toEqual([
      "Writing style for Slack",
      "Writing style for Notion",
      "Writing style",
    ]);
    expect(comboboxes()[2]?.getAttribute("aria-disabled")).toBe("true");
  });

  it("explains the off state on the manual style list as well", () => {
    setPostProcessing("none");
    // Without a binding the page renders its inline link, whose chunks array
    // trips a React key warning that has nothing to do with this change.
    setAppState((state) => ({
      ...state,
      hotkeyById: {
        "style-forward": {
          id: "style-forward",
          actionName: SWITCH_WRITING_STYLE_FORWARD_HOTKEY,
          keys: ["ctrl", "."],
        },
      },
    }));
    render(createElement(ManualStylingLayout));

    // Manual mode lists built-in and custom styles together. Without the note,
    // the only way to learn that half of them need a provider is a dictation
    // that comes back untouched.
    expect(container.textContent).toContain("AI post-processing is off");
    expect(container.textContent).toContain(
      "Built-in styles still run on this device, with no network call. Custom styles need AI.",
    );
  });

  it("still disables the per-app picker for a target that no longer exists", () => {
    setPostProcessing("none");
    render(createElement(AppStylingRow, { id: "target-deleted" }));

    const [picker] = comboboxes();
    // The negative control for the two cases above: `Mui-disabled` is what the
    // check reads, so it has to be produced by a real disabled state.
    expect(picker?.classList.contains("Mui-disabled")).toBe(true);
  });
});
