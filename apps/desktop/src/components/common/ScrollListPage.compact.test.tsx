// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { ScrollListPage } from "./ScrollListPage";
ensureUiHarness();

it("starts the settled empty message on the row start line", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <ScrollListPage
          title="Styling"
          items={[]}
          renderItem={() => null}
          emptyState={<div data-empty-state-copy="">How it works</div>}
        />,
      ),
    );

    const emptyStateCopy = host.querySelector("[data-empty-state-copy]");
    const content = emptyStateCopy?.closest(".MuiContainer-root");
    if (!content) throw new Error("Expected the empty-state content container");
    const scroller = content.parentElement;
    if (!scroller) throw new Error("Expected the empty-state scroll region");

    // Rows and their skeleton start under the header, so the settled message
    // does too. Auto margins would recenter it and move it off that line.
    const style = getComputedStyle(content);
    expect(style.marginTop).not.toBe("auto");
    expect(style.marginBottom).not.toBe("auto");
    expect(getComputedStyle(scroller).alignItems).toBe("flex-start");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("emits the short-window scroll and header rules", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <ScrollListPage
          title="List"
          items={[1]}
          renderItem={() => <button>Item</button>}
          emptyState={<div>Empty</div>}
        />,
      ),
    );
    // jsdom cannot evaluate a viewport media query. Check that both rules are
    // emitted together; real-browser checks cover focus and geometry.
    const media = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .filter(
        (rule): rule is CSSMediaRule =>
          rule instanceof CSSMediaRule &&
          rule.conditionText === "(max-height: 420px)",
      );
    const innerRules = media
      .flatMap((rule) => [...rule.cssRules])
      .map((rule) => rule.cssText);
    expect(
      innerRules.some(
        (rule) =>
          /--p:\s*0\s*!important/.test(rule) &&
          // The inset keeps its 80px ceiling and gains the floating tip
          // stack's published height, so a focused row also parks above a
          // live tip card.
          /scroll-padding-bottom:\s*calc\(min\(80px,\s*50%\)\s*\+\s*var\(--tip-stack-inset,\s*0px\)\)/.test(
            rule,
          ),
      ),
    ).toBe(true);
    expect(innerRules.some((rule) => /position:\s*relative/.test(rule))).toBe(
      true,
    );
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
