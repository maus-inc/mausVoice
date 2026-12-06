import { describe, expect, it } from "vitest";
import { theme } from "./theme";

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
