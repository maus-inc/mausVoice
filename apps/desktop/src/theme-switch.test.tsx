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
  it("gives the unchecked light thumb the ink color DESIGN.md specifies", () => {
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
      expect(paint("--app-solid-fill").light).toBe(inkSolid.base);
      expect(paint("--app-solid-fill").dark).toBe(chalkSolid.base);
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

const MUI_SWITCH_FOCUS_SELECTOR = ".MuiSwitch-switchBase.Mui-focusVisible";

describe("switch theme focus", () => {
  // A switch is a keyboard control and its input is transparent: before this
  // rule a person tabbing through settings had no way to see which switch they
  // were on. Read from the rendered sheet rather than from the source text.
  it("draws a focus ring on the track when the switch has keyboard focus", () => {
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
      const sheets = [...document.querySelectorAll("style")]
        .map((style) => style.textContent ?? "")
        .join("\n");
      // jsdom resolves no descendant-plus-sibling selector, so this reads the
      // generated rule rather than the computed style. The browser check that
      // the ring actually paints is the screenshot in the pull request.
      expect(sheets).toContain(MUI_SWITCH_FOCUS_SELECTOR);
      const rule = sheets
        .split("}")
        .find((part) => part.includes("Mui-focusVisible+.MuiSwitch-track"));
      expect(rule).toBeDefined();
      expect(rule).toContain("outline:2px solid");
      expect(rule).toContain("outline-offset:2px");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
