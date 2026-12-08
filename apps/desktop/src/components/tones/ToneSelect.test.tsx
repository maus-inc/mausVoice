// @vitest-environment jsdom
import type { Tone } from "@maus-inc/types";
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { theme } from "../../theme";
import { ToneSelect } from "./ToneSelect";

ensureUiHarness();

const makeTone = (
  id: string,
  name: string,
  overrides: Partial<Tone> = {},
): Tone => ({
  id,
  name,
  promptTemplate: `${name} prompt`,
  isSystem: false,
  createdAt: 0,
  sortOrder: 0,
  ...overrides,
});

const BUILT_IN = makeTone("default", "Polished", {
  isSystem: true,
  sortOrder: 0,
});
const CUSTOM = makeTone("my-style", "Project update", { sortOrder: -1 });

describe("ToneSelect off-state labels", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (postProcessingOff: boolean) =>
    act(() => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(ToneSelect, {
              value: "default",
              onToneChange: () => {},
              postProcessingOff,
            }),
          ),
        ),
      );
    });

  const openMenu = () => {
    const combobox = container.querySelector('[role="combobox"]');
    if (!combobox) {
      throw new Error("Expected the style select to render");
    }
    act(() => {
      combobox.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0 }),
      );
    });
  };

  const option = (name: string): string | undefined => {
    const match = [...document.querySelectorAll('[role="option"]')].find(
      (element) => element.textContent?.startsWith(name),
    );
    return match?.textContent ?? undefined;
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    setAppState((state) => ({
      ...state,
      toneById: { default: BUILT_IN, "my-style": CUSTOM },
    }));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("labels a custom style as needing AI post-processing while it is off", () => {
    render(true);
    openMenu();

    // A custom style is a free-form prompt, so with no provider the app cannot
    // produce the text the option promises. Saying so in the menu is what keeps
    // the off state from presenting it as a local choice.
    expect(option("Project update")).toBe("Project updateNeeds AI");
    expect(option("Polished")).toBe("Polished");
  });

  it("shows the managed-style restriction as part of the option", () => {
    setAppState((state) => ({
      ...state,
      toneById: {
        ...state.toneById,
        "my-style": { ...CUSTOM, isGlobal: true },
      },
    }));
    render(false);
    openMenu();
    expect(option("Project update")).toContain(
      "This is a global style and cannot be edited",
    );
  });

  it("leaves every option unlabelled once post-processing is on", () => {
    render(false);
    openMenu();

    expect(option("Project update")).toBe("Project update");
    expect(option("Polished")).toBe("Polished");
  });
});
