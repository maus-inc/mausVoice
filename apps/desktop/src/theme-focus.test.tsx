// @vitest-environment jsdom
import { Button, IconButton, Switch, ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { ensureUiHarness } from "../test/helpers/jsdom-ui-harness";
import { theme } from "./theme";

ensureUiHarness();

describe("button keyboard focus", () => {
  it.each([Button, IconButton])(
    "provides an outline on focus-visible",
    (Component) => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        act(() =>
          root.render(
            createElement(
              ThemeProvider,
              { theme },
              createElement(
                Component,
                { className: "Mui-focusVisible" },
                "Action",
              ),
            ),
          ),
        );
        const button = container.querySelector("button");
        expect(button).not.toBeNull();
        expect(getComputedStyle(button!).outline).toContain("2px solid");
        expect(getComputedStyle(button!).outlineOffset).toBe("2px");
      } finally {
        act(() => root.unmount());
        container.remove();
      }
    },
  );
});

describe("switch keyboard focus", () => {
  it("takes the same chrome accent ring as the surfaces beside it", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            ThemeProvider,
            { theme },
            // The ring targets the switchBase, not the root, so the class goes there.
            createElement(Switch, {
              slotProps: { switchBase: { className: "Mui-focusVisible" } },
            }),
          ),
        ),
      );
      const track = container.querySelector(".MuiSwitch-track");
      expect(track).not.toBeNull();
      const outline = getComputedStyle(track!).outline;
      expect(outline).toContain("2px solid");
      // The accent is the chrome tint every other ring uses, read through the
      // registered variable so it fades with the palette. A literal here passed
      // the colour checks below while being the one control in the app that
      // snapped on a scheme change, and `src/styles/scheme-paint.test.ts` fails
      // any scheme-conditional paint that is not a registered variable.
      expect(outline).toContain("var(--app-focus-ring)");
      expect(outline).not.toContain("rgb(0, 0, 0)");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
