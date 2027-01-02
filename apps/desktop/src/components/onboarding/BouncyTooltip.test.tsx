// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";
import { theme } from "../../theme";
import { BouncyTooltip } from "./BouncyTooltip";

ensureUiHarness();

/** Emotion-injected rules, whole page (emission tags carry data-emotion). */
const styleText = () =>
  [...document.querySelectorAll("style[data-emotion]")]
    .map((el) => el.textContent ?? "")
    .join("\n");

const escapeRe = (value: string) =>
  value.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");

/** Rules that belong to the classes worn by `element` (and its subtree). */
const cssForSubtree = (element: Element) => {
  const css = styleText();
  const rules: string[] = [];
  for (const el of [element, ...element.querySelectorAll("*")]) {
    for (const cls of (el.className as string).split(/\s+/)) {
      if (!cls.startsWith("css-")) continue;
      // [^{]* covers variant selectors like [data-mui-color-scheme=dark] .css-x
      const re = new RegExp(`\\.${escapeRe(cls)}[^{]*\\{[^}]*\\}`, "g");
      const matches = css.match(re);
      if (matches) rules.push(matches.join("\n"));
    }
  }
  return rules.join("\n");
};

describe("BouncyTooltip", () => {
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
    setMatchMedia(false);
    container.remove();
  });

  const renderTooltip = async (visible: boolean) => {
    await act(async () => {
      root.render(
        <ThemeProvider theme={theme}>
          <BouncyTooltip visible={visible}>
            <span>Press your hotkey</span>
          </BouncyTooltip>
        </ThemeProvider>,
      );
    });
    const wrapper = container.querySelector("[class*='css-']");
    if (!wrapper) throw new Error("Tooltip did not render");
    return wrapper;
  };

  it("exposes only visible guidance to assistive technology", async () => {
    const wrapper = await renderTooltip(false);
    expect(wrapper.getAttribute("aria-hidden")).toBe("true");
    await renderTooltip(true);
    expect(wrapper.getAttribute("aria-hidden")).toBe("false");
    await renderTooltip(false);
    expect(wrapper.getAttribute("aria-hidden")).toBe("true");
  });

  it("wears the tooltip paint in both schemes, never MUI's primary/contrastText inversion", async () => {
    const wrapper = await renderTooltip(true);
    const css = cssForSubtree(wrapper);

    // The face comes from the `tooltipBg` / `tooltipFg` pair, the same paint
    // the MUI tooltips and the slider value bubble wear. It is a palette token
    // rather than a computed pair because the schemes need opposite answers:
    // light inverts to ink, because white is the top of its ladder and the card
    // underneath is already white, while dark climbs to `level3`. The old
    // primary.main/contrastText inversion must stay gone: it fought both
    // schemes by taking its text from a role that does not flip with the body.
    expect(css).toContain("background-color:var(--app-palette-tooltipBg)");
    expect(css).toContain("color:var(--app-palette-tooltipFg)");
    expect(css).toContain(
      "border-bottom:8px solid var(--app-palette-tooltipBg)",
    );
    expect(css).not.toContain("primary-contrastText");
    // The hairline ring and the two-stop lift come from the tooltip token, so
    // every layer reads a registered colour and the bubble fades with the
    // palette. Asserting the variable, not a literal, is the contract: a
    // literal here is the snap this token exists to remove.
    expect(css).toContain(
      "box-shadow:inset 0px 0px 0px 1px var(--app-shadow-tooltip-surface-1)",
    );
    expect(css).toContain("0px 8px 20px var(--app-shadow-tooltip-surface-3)");
    // Bubble radius rides the theme's shape scale (one step = 14px), the
    // same rounding every Paper chip in the app gets.
    expect(css).toContain("border-radius:var(--app-shape-borderRadius)");
  });

  it("settles after two nudges instead of bouncing forever", async () => {
    const wrapper = await renderTooltip(true);
    const css = cssForSubtree(wrapper);

    expect(css).not.toContain("infinite");
    expect(css).toContain("0.25s ease-out");
    // Nudge: springy ease, finite iteration count of two.
    expect(css).toMatch(
      /animation:[^;]*cubic-bezier\(0\.34,\s*1\.4,\s*0\.64,\s*1\)[^;]*\b2\b/,
    );
  });

  it("keeps only the calm entrance under reduced motion", async () => {
    setMatchMedia(true);
    const wrapper = await renderTooltip(true);
    const css = cssForSubtree(wrapper);

    expect(css).toContain("0.25s ease-out");
    expect(css).not.toContain("1.6s");
  });

  it("fades down and out when dismissed after having been shown", async () => {
    const wrapper = await renderTooltip(true);
    await act(async () => {
      root.render(
        <ThemeProvider theme={theme}>
          <BouncyTooltip visible={false}>
            <span>Press your hotkey</span>
          </BouncyTooltip>
        </ThemeProvider>,
      );
    });
    const css = cssForSubtree(wrapper);

    expect(css).toContain("0.2s ease-in forwards");
  });
});
