// @vitest-environment jsdom
import { Switch, ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { ensureUiHarness } from "../test/helpers/jsdom-ui-harness";
import { chalkSolid, darkSwitchThumbInk, inkSolid } from "./styles/palette";
import { schemePaintVariables } from "./styles/scheme-paint";
import { theme } from "./theme";

/**
 * jsdom does not resolve `var()`, so a switch test reads the declaration and
 * then the registered value. The pair is the contract: the declaration must be
 * a variable so the flip fades, and the variable must carry the colour
 * DESIGN.md specifies for each scheme.
 */
const paint = (name: string) => {
  const entry = schemePaintVariables.find((value) => value.name === name);
  if (!entry) throw new Error(`${name} is not a registered scheme paint`);
  return entry;
};

ensureUiHarness();

describe("switch theme", () => {
  it("gives the unchecked light thumb its ink color and draws a focus outline on the track", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            ThemeProvider,
            { theme },
            createElement(Switch, { checked: false, onChange: () => {} }),
          ),
        ),
      );
      const base = container.querySelector<HTMLElement>(
        ".MuiSwitch-switchBase",
      );
      const track = container.querySelector<HTMLElement>(".MuiSwitch-track");
      const input = container.querySelector<HTMLInputElement>("input");
      if (!base || !track || !input) throw new Error("Switch was not rendered");
      expect(getComputedStyle(base).color).toBe("var(--app-solid-fill)");
      expect(paint("--app-solid-fill").light).toBe(inkSolid.base);
      expect(paint("--app-solid-fill").dark).toBe(chalkSolid.base);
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
      expect(getComputedStyle(base).color).toBe(
        "var(--app-switch-thumb-checked)",
      );
      expect(getComputedStyle(track).backgroundColor).toBe(
        "var(--app-solid-fill)",
      );
      expect(paint("--app-switch-thumb-checked").light).toBe(chalkSolid.base);
      expect(paint("--app-switch-thumb-checked").dark).toBe(darkSwitchThumbInk);
    } finally {
      delete document.documentElement.dataset.muiColorScheme;
      act(() => root.unmount());
      container.remove();
    }
  });

  it("gives the unchecked dark thumb the chalk color DESIGN.md specifies", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            ThemeProvider,
            { theme },
            createElement(Switch, { checked: false, onChange: () => {} }),
          ),
        ),
      );
      const base = container.querySelector<HTMLElement>(
        ".MuiSwitch-switchBase",
      );
      if (!base) throw new Error("Switch was not rendered");
      expect(getComputedStyle(base).color).toBe("var(--app-solid-fill)");
      expect(paint("--app-solid-fill").dark).toBe(chalkSolid.base);
    } finally {
      delete document.documentElement.dataset.muiColorScheme;
      act(() => root.unmount());
      container.remove();
    }
  });
});
