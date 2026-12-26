// @vitest-environment jsdom
import { Box, Dialog, ThemeProvider, createTheme } from "@mui/material";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { theme } from "./theme";
import { emittedBorderRadius } from "../test/helpers/css-cascade";

/**
 * The overlay surfaces share one corner ladder: 7 for chips, 14 for anything
 * that holds a row of content (dialogs, popovers, inputs, cards), 28 for the
 * large chrome dialogs, 999 for pills.
 *
 * Two different paths can go wrong here. MUI multiplies a numeric `borderRadius`
 * in the `sx` prop by `theme.shape.borderRadius` (14 here), so
 * `sx={{ borderRadius: 1.5 }}` renders 21px; that is what the menu paper and the
 * context menu did. A `styleOverrides` slot is NOT multiplied, so a bare number
 * there is taken at face value: `18` was simply a rung the ladder does not have,
 * and `14` was a duplicate of the shape token that could drift from it. Both
 * slots therefore have to resolve to the token, which is what these assert.
 */
type Slot = (props: { theme: typeof theme }) => { borderRadius?: unknown };

const radiusOf = (component: unknown): unknown => {
  const override = component as {
    styleOverrides?: { paper?: Slot };
  };
  const slot = override?.styleOverrides?.paper;
  return slot?.({ theme })?.borderRadius;
};

describe("overlay surface corners", () => {
  it("puts dialog paper on the shared shape token", () => {
    // The shared helper is also used as `sx`, where a numeric length would
    // be multiplied by MUI's shape scale. It intentionally emits CSS pixels.
    expect(radiusOf(theme.components?.MuiDialog)).toBe(
      `${theme.shape.borderRadius}px`,
    );
  });

  it("puts popover paper on the shared shape token", () => {
    expect(radiusOf(theme.components?.MuiPopover)).toBe(
      theme.shape.borderRadius,
    );
  });

  it("never leaves a scale-multiplied literal on an overlay paper", () => {
    for (const component of [
      theme.components?.MuiDialog,
      theme.components?.MuiPopover,
    ]) {
      const radius = radiusOf(component);
      // A different number would introduce a nonstandard corner radius.
      if (typeof radius === "number") {
        expect(radius).toBe(theme.shape.borderRadius);
      }
    }
  });
});

describe("tooltip surface", () => {
  const override = theme.components?.MuiTooltip as {
    styleOverrides?: {
      tooltip?: (props: { theme: typeof theme }) => {
        backgroundColor?: unknown;
        color?: unknown;
      };
      arrow?: (props: { theme: typeof theme }) => { color?: unknown };
    };
  };
  const tooltip = override?.styleOverrides?.tooltip?.({ theme });

  it("takes its background from the palette's ink, not MUI's stock grey", () => {
    // Both the rejection and the identity are asserted: `transparent` would
    // satisfy a not-equal check while leaving no chip at all.
    expect(String(tooltip?.backgroundColor)).not.toContain("97, 97, 97");
    expect(tooltip?.backgroundColor).toBe(
      theme.vars?.palette.text.primary ?? theme.palette.text.primary,
    );
  });

  it("draws its text from the scheme's paper, not stock white", () => {
    expect(tooltip?.color).toBe(
      theme.vars?.palette.background.paper ?? theme.palette.background.paper,
    );
    // The two must be different surfaces, or the text would be invisible.
    expect(tooltip?.color).not.toBe(tooltip?.backgroundColor);
  });

  it("keeps the arrow on the same ink as the bubble", () => {
    expect(override?.styleOverrides?.arrow?.({ theme })?.color).toBe(
      tooltip?.backgroundColor,
    );
  });
});

/**
 * The `196px` claim, settled at the CSS level rather than argued.
 *
 * Review reported twice that a numeric `styleOverrides.paper.borderRadius` is
 * multiplied by `theme.shape.borderRadius`, turning `18` into `252` and `14`
 * into `196`. The callback-level assertions above cannot refute that on their
 * own, because they read the number the override returns rather than what MUI
 * emits for it. This renders a dialog and reads the rule back.
 *
 * The result is `18px`: `styleOverrides` is applied verbatim. The multiplication
 * lives in the `sx` path, which is where the two real bugs were.
 */
describe("the shape-scale mechanism, measured", () => {
  const renderPaperRadius = (styleOverridesRadius: number): string => {
    const themed = createTheme({
      shape: { borderRadius: 14 },
      components: {
        MuiDialog: {
          styleOverrides: { paper: { borderRadius: styleOverridesRadius } },
        },
      },
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      // `createElement` rather than JSX: this suite is a `.ts` file, which the
      // TypeScript config does not put through the JSX transform.
      act(() =>
        root.render(
          createElement(
            ThemeProvider,
            { theme: themed },
            createElement(Dialog, { open: true }, "x"),
          ),
        ),
      );
      const paper = document.querySelector<HTMLElement>(
        ".MuiDialog-paper",
      ) as HTMLElement;
      return String(emittedBorderRadius(paper));
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  };

  it("applies a styleOverrides radius verbatim, not times the shape scale", () => {
    expect(renderPaperRadius(18)).toBe("18px");
    // The specific number review reported. 14 x 14 would be 196.
    expect(renderPaperRadius(14)).toBe("14px");
  });

  it("still multiplies the sx path, which is where the real bugs were", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() =>
        root.render(
          createElement(
            ThemeProvider,
            { theme: createTheme({ shape: { borderRadius: 14 } }) },
            createElement(Box, { sx: { borderRadius: 1.5 } }),
          ),
        ),
      );
      const box = host.firstElementChild as HTMLElement;
      expect(emittedBorderRadius(box)).toBe("21px");
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
