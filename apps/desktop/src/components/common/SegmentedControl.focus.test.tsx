// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { theme } from "../../theme";
import { SegmentedControl } from "./SegmentedControl";

ensureUiHarness();

/**
 * A tab is a keyboard control, and MUI's own tab rule outranks the theme's
 * single-class `:focus-visible` rule, so before this a person tabbing to a
 * segmented control saw no ring at all. The ring is a pseudo-element because
 * the track clips its children: an outward outline survived only as two
 * crescents, and an inset one was painted under the selected tab's indicator.
 */
describe("segmented control focus", () => {
  it("draws a ring on the focused tab, above the active indicator", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            ThemeProvider,
            { theme },
            createElement(SegmentedControl<"a" | "b">, {
              value: "a",
              onChange: () => {},
              ariaLabel: "A control",
              options: [
                { value: "a", label: "First" },
                { value: "b", label: "Second" },
              ],
            }),
          ),
        ),
      );
      const sheet = [...document.querySelectorAll("style")]
        .map((style) => style.textContent ?? "")
        .join("\n");
      const rule = sheet
        .split("}")
        .find((part) => part.includes(":focus-visible::after"));
      expect(rule).toBeDefined();
      expect(rule).toContain("border:2px solid");
      // Above the selected tab's indicator (1) and the tab's own label (0).
      expect(rule).toMatch(/z-index:[2-9]/);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
