import { describe, expect, it } from "vitest";
import { theme } from "./theme";

/**
 * The overlay surfaces share one corner ladder: 7 for chips, 14 for anything
 * that holds a row of content (dialogs, popovers, inputs, cards), 28 for the
 * large chrome dialogs, 999 for pills.
 *
 * The trap these guard against is MUI's shape scale. A bare number written into
 * a themed `styleOverrides` slot is multiplied by `theme.shape.borderRadius`
 * when it is not 0-1, so `borderRadius: 1.5` on a paper rendered 21px and a
 * literal `14` would render 196px. A slot radius therefore has to be either
 * the shape token itself or an explicit pixel string. Both overlays below had
 * the bug at once: the theme slot and the menu's own override both asked for
 * 1.5, and the two layers agreed on the wrong value, which is why the menu
 * paper's corners were tighter than the 14px rows inside it.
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
    expect(radiusOf(theme.components?.MuiDialog)).toBe(
      theme.shape.borderRadius,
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
      // A number other than the token would be multiplied by the scale again.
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

  it("does not fall back to MUI's stock grey", () => {
    // `rgba(97, 97, 97, 0.92)` was the value in both schemes.
    expect(String(tooltip?.backgroundColor)).not.toContain("97, 97, 97");
    expect(tooltip?.backgroundColor).toBeTruthy();
  });

  it("draws its text from the palette rather than stock white", () => {
    expect(tooltip?.color).toBeTruthy();
    expect(String(tooltip?.color)).not.toBe("#fff");
  });

  it("keeps the arrow on the same ink as the bubble", () => {
    expect(override?.styleOverrides?.arrow?.({ theme })?.color).toBe(
      tooltip?.backgroundColor,
    );
  });
});
