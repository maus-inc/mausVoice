// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import { emittedBorderRadius } from "../../../test/helpers/css-cascade";
import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";
import { theme } from "../../theme";
import { FreeSoloModelAutocomplete } from "./FreeSoloModelAutocomplete";

ensureUiHarness();

/**
 * The overlay audit records the model picker's popup on the card rung, and the
 * radius arrives through MUI's own `Paper` default rather than any style this
 * app writes. Nothing pinned that, so an `MuiAutocomplete` radius override
 * would have moved the popup off the ladder without failing a test.
 */
describe("FreeSoloModelAutocomplete popup radius", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    setMatchMedia(false);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = "";
  });

  it("sits on the shape rung of the overlay ladder", async () => {
    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(FreeSoloModelAutocomplete, {
            models: ["gpt-4o", "gpt-4o-mini"],
            selectedModel: null,
            onModelSelect: () => undefined,
          }),
        ),
      );
    });

    const input = document.querySelector<HTMLInputElement>(
      'input[role="combobox"]',
    );
    expect(input).not.toBeNull();
    await act(async () => {
      input?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });

    const paper = document.querySelector<HTMLElement>(".MuiAutocomplete-paper");
    expect(paper).not.toBeNull();
    expect(theme.shape.borderRadius).toBe(14);
    expect(emittedBorderRadius(paper as HTMLElement)).toBe(
      `${theme.shape.borderRadius}px`,
    );
  });
});
