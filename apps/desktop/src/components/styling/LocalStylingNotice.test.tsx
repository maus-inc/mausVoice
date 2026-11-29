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
import de from "../../i18n/locales/de.json";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { theme } from "../../theme";
import { LocalStylingNotice } from "./LocalStylingNotice";

ensureUiHarness();

const makeTone = (id: string, name: string, sortOrder: number): Tone => ({
  id,
  name,
  promptTemplate: `${name} prompt`,
  isSystem: true,
  createdAt: 0,
  sortOrder,
});

describe("LocalStylingNotice", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (locale = "en", messages: Record<string, string> = en) =>
    act(() => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale, messages },
            createElement(LocalStylingNotice),
          ),
        ),
      );
    });

  const text = (): string => container.textContent ?? "";

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names the styles that still run and separates the ones that need a provider", () => {
    setAppState((state) => ({
      ...state,
      toneById: {
        default: makeTone("default", "Polished", 0),
        email: makeTone("email", "Email", 2),
        notes: makeTone("notes", "Notes", 7),
      },
    }));

    render();

    expect(text()).toContain("AI post-processing is off");
    expect(text()).toContain(
      "Built-in writing styles still apply on this device, with no network call: Polished, Email, and Notes",
    );
    expect(text()).toContain("Custom styles need AI post-processing.");
  });

  it("still explains the fallback before the style list has arrived", () => {
    // The names come from the store. An empty store must not render a dangling
    // list separator, and it must not drop the explanation either.
    render();

    expect(text()).toContain(
      "Built-in writing styles still apply, with no network call.",
    );
    expect(text()).not.toContain(":");
  });

  it("joins the names with the interface language, not the source text", () => {
    setAppState((state) => ({
      ...state,
      toneById: {
        default: makeTone("default", "Polished", 0),
        email: makeTone("email", "Email", 2),
        notes: makeTone("notes", "Notes", 7),
      },
    }));

    render("de", de);

    expect(text()).toContain("Polished, Email und Notes");
  });
});
