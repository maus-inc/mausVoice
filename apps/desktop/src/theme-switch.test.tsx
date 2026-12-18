// @vitest-environment jsdom
import { Switch, ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { ensureUiHarness } from "../test/helpers/jsdom-ui-harness";
import { theme } from "./theme";

ensureUiHarness();

describe("switch theme", () => {
  it("draws a keyboard focus outline around the track", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(ThemeProvider, { theme }, createElement(Switch)),
        ),
      );
      const base = container.querySelector<HTMLElement>(
        ".MuiSwitch-switchBase",
      )!;
      const track = container.querySelector<HTMLElement>(".MuiSwitch-track")!;
      const input = container.querySelector<HTMLInputElement>("input")!;
      base.classList.add("Mui-focusVisible");
      expect(getComputedStyle(track).outline).toContain("2px solid");
      expect(getComputedStyle(track).outlineOffset).toBe("2px");
      expect(getComputedStyle(input).outline).toBe("none");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it("gives the checked thumb a contrasting color to its track", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            ThemeProvider,
            { theme },
            createElement(Switch, { checked: true, onChange: () => {} }),
          ),
        ),
      );
      const base = container.querySelector<HTMLElement>(
        ".MuiSwitch-switchBase",
      );
      const track = container.querySelector<HTMLElement>(".MuiSwitch-track");
      if (!base || !track) throw new Error("Switch was not rendered");
      expect(getComputedStyle(base).color).toBe("rgb(255, 255, 255)");
      expect(getComputedStyle(track).backgroundColor).toBe("rgb(28, 29, 32)");
      document.documentElement.dataset.muiColorScheme = "dark";
      expect(getComputedStyle(base).color).toBe("rgb(26, 23, 18)");
      expect(getComputedStyle(track).backgroundColor).toBe(
        "rgb(255, 255, 255)",
      );
    } finally {
      delete document.documentElement.dataset.muiColorScheme;
      act(() => root.unmount());
      container.remove();
    }
  });
});
