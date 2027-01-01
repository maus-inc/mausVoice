// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";
import { HEADER_EDGE_HEIGHT, HEADER_EDGE_VAR } from "./collapsingHeader";
import { CollapsingHeaderPage } from "./CollapsingHeaderPage";

ensureUiHarness();

/**
 * jsdom lays nothing out, so the clones measure as zero-height and the shell
 * never emits a geometry rule. These heights stand in for a measured h4 title
 * with a subtitle (122px expanded), its h5 collapse (48px), and the two title
 * line boxes, which is the shape every adopter has.
 */
const stubHeaderGeometry = () =>
  vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const isContainer = this.classList.contains("MuiContainer-root");
      const height = isContainer
        ? this.querySelector(".MuiTypography-h4")
          ? 122
          : 48
        : this.classList.contains("MuiTypography-h4")
          ? 42
          : 32;
      return {
        height,
        width: 0,
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    });

// Only the rules this render uses. Emotion keeps every rule ever inserted in
// the document, so a test that asserts on a value an earlier test also
// rendered would pass on that earlier rule. Every styled element carries the
// generated class its rule was inserted under, so the rules are selected by
// the classes present in the container under test.
const emittedRules = (scope: HTMLElement): string[] => {
  const classes = new Set<string>();
  for (const element of scope.querySelectorAll("*")) {
    for (const name of element.classList) {
      if (name.startsWith("css-")) classes.add(name);
    }
  }
  return (
    Array.from(document.styleSheets)
      .flatMap((sheet) => Array.from(sheet.cssRules))
      .flatMap((rule) =>
        rule instanceof CSSMediaRule
          ? Array.from(rule.cssRules, (inner) => inner.cssText)
          : [rule.cssText],
      )
      .filter((text) => {
        const open = text.indexOf("{");
        const selector = open === -1 ? text : text.slice(0, open);
        return [...classes].some((name) => selector.includes(`.${name}`));
      })
      // Selector text is left as the browser serialised it: the space of a
      // descendant combinator is what some of these rules are tested on, and
      // stripping whitespace would let a compound selector pass for it.
      .map((text) => {
        const open = text.indexOf("{");
        return open === -1
          ? text
          : text.slice(0, open) + text.slice(open).replace(/\s+/g, "");
      })
  );
};

const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

describe("CollapsingHeaderPage", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (props: Record<string, unknown> = {}) => {
    act(() => {
      root.render(
        <CollapsingHeaderPage
          title="Appearance"
          subtitle="How the pill looks."
          {...props}
        >
          <p>Page body</p>
        </CollapsingHeaderPage>,
      );
    });
  };

  const scroller = () =>
    requireElement(
      container.querySelector("[data-collapsing-header-scroller]"),
      "the pane scroller",
    );

  // Emotion inserts one rule per styled element, keyed by the generated class
  // the element carries. The band and the spacer set their own
  // `overflow-anchor`, so a rule has to be matched to the scroller's class to
  // say anything about the pane.
  const scrollerRules = () => {
    const name = [...scroller().classList].find((entry) =>
      entry.startsWith("css-"),
    );
    if (!name) {
      throw new Error("the pane scroller carries no generated class");
    }
    return emittedRules(container).filter((rule) =>
      rule.slice(0, rule.indexOf("{")).includes(`.${name}`),
    );
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("gives the page one heading and keeps the measure clones out of the tree", () => {
    render();

    const headings = container.querySelectorAll("h1,h2,h3,h4,h5,h6");
    expect(headings).toHaveLength(1);
    const heading = requireElement(container.querySelector("h1"), "the title");
    expect(heading.textContent).toBe("Appearance");
    expect(heading.closest('[aria-hidden="true"]')).toBeNull();

    // The clones render the title twice more at the two sizes it is measured
    // at. They are spans, so a screen reader never hears the page named three
    // times, and nothing in them can take a heading slot.
    const cloneRoot = requireElement(
      container.querySelector("[data-header-measure]"),
      "the measure clones",
    );
    expect(cloneRoot.getAttribute("aria-hidden")).toBe("true");
    expect(cloneRoot.querySelectorAll("h1,h2,h3,h4,h5,h6")).toHaveLength(0);
    expect(cloneRoot.querySelectorAll(".MuiTypography-h4")).toHaveLength(1);
    expect(cloneRoot.querySelectorAll(".MuiTypography-h5")).toHaveLength(1);
    expect(
      cloneRoot.querySelectorAll("[data-header-collapse-anim]"),
    ).toHaveLength(0);
    expect(scroller().contains(cloneRoot)).toBe(false);
  });

  it("opts the live header and both measurement headers into the same container layout", () => {
    render({ wrapHeaderAction: true, action: <button>Actions</button> });
    const containers = [
      ...container.querySelectorAll<HTMLElement>(".MuiContainer-root"),
    ];
    const headerContainers = containers.filter((node) =>
      node.querySelector("button"),
    );
    expect(headerContainers).toHaveLength(3);
    for (const header of headerContainers) {
      expect(getComputedStyle(header).containerType).toBe("inline-size");
    }
    expect(document.querySelectorAll("h1")).toHaveLength(1);
  });

  it("offsets the scroller inset for focus targets inside the sticky header only", () => {
    stubHeaderGeometry();
    render({ action: <button>Header action</button> });
    const rules = emittedRules(container).join("\n");
    expect(rules).toContain(
      ":is(button, input, select, textarea, a[href], [tabindex])",
    );
    expect(rules).toContain("scroll-margin-top:calc(0px-calc(");
    expect(rules).toContain("scroll-margin-top:0px");
  });

  it("passes root attributes through to the page root", () => {
    render({ "data-scroll-list-page": "" });

    const page = requireElement(
      container.querySelector("[data-collapsing-header-page]"),
      "the page root",
    );
    expect(page.hasAttribute("data-scroll-list-page")).toBe(true);
    expect(page.contains(scroller())).toBe(true);
  });

  it("pads the scroller by the floating tip stack's published inset", () => {
    render();

    // The padding must sit on the scroller itself: any descendant rule with
    // the same declaration would leave the pane's own end unpadded.
    expect(
      scrollerRules().some((rule) =>
        /padding-bottom:var\(--tip-stack-inset,\s*0px\)/.test(rule),
      ),
    ).toBe(true);
  });

  it("drives the band, the spacer and the scroll inset from the measured clones", () => {
    stubHeaderGeometry();
    render();

    const rules = emittedRules(container);
    const heightExpr = "calc(48px+74px*(1-var(--p,0)))";
    expect(rules.some((rule) => rule.includes(`height:${heightExpr}`))).toBe(
      true,
    );
    // The scroll inset is the band plus the soft edge, so a focused row parks
    // below the treatment instead of inside it.
    expect(
      rules.some((rule) =>
        rule.includes(
          `scroll-padding-top:calc(48px+74px*(1-var(--p,0))+${HEADER_EDGE_HEIGHT}px)`,
        ),
      ),
    ).toBe(true);
    expect(
      rules.some((rule) => rule.includes("height:calc(74px*var(--p,0))")),
    ).toBe(true);
    expect(
      rules.some((rule) =>
        rule.includes("transform:scale(calc(1+0.3125*(1-var(--p,0))))"),
      ),
    ).toBe(true);
  });

  it("keeps scroll anchoring off for as long as the band can collapse", () => {
    stubHeaderGeometry();
    render();

    // The band's height follows the pane's scroll offset, so anchoring reads
    // its shrink as a content shift and drags the pane back to the top. Left
    // on, the first step out of the top is absorbed and the pane never
    // scrolls.
    expect(
      scrollerRules().some((rule) => rule.includes("overflow-anchor:none")),
    ).toBe(true);
  });

  it("leaves scroll anchoring alone when the band has no height to give", () => {
    // Expanded and collapsed measure the same: nothing moves with the scroll,
    // so the pane is an ordinary list and keeps the browser's anchoring.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return {
          height: this.classList.contains("MuiContainer-root") ? 48 : 32,
          width: 0,
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      },
    );
    render();

    expect(
      scrollerRules().some((rule) => rule.includes("overflow-anchor:none")),
    ).toBe(false);
  });

  it("paints the soft edge inside the sticky band and out of the pointer's reach", () => {
    stubHeaderGeometry();
    render();

    const layers = scroller().querySelectorAll("[data-header-edge]");
    expect(layers).toHaveLength(1);
    const edge = requireElement(layers[0], "the soft edge");
    // One sticky owner: the edge is the band's own last child, so it follows
    // the band's geometry and cannot outlive it.
    expect(edge.parentElement).toBe(scroller().firstElementChild);
    expect(edge.getAttribute("aria-hidden")).toBe("true");
    expect(getComputedStyle(edge).pointerEvents).toBe("none");

    const rules = emittedRules(container);
    expect(rules.some((rule) => rule.includes("top:100%"))).toBe(true);
    expect(
      rules.some((rule) => rule.includes(`height:${HEADER_EDGE_HEIGHT}px`)),
    ).toBe(true);
    // Opacity is the engine's scroll ramp, with a zero fallback so a band
    // whose engine has not written yet paints no treatment at all.
    expect(
      rules.some((rule) => rule.includes(`opacity:var(${HEADER_EDGE_VAR},0)`)),
    ).toBe(true);
    // The prefixed mask reaches the sheet, which matters because the packaged
    // engines are WebKit on macOS and Linux. jsdom discards the prefixed
    // `backdrop-filter` while inserting the rule, so that declaration is
    // checked against the serializer output in the review record instead.
    const edgeRule = rules.find((rule) => rule.includes("backdrop-filter"));
    expect(edgeRule).toContain("-webkit-mask-image");
  });

  it("declares the edge clear so the first paint carries no treatment", () => {
    render();

    expect(
      emittedRules(container).some((rule) =>
        rule.includes(`${HEADER_EDGE_VAR}:0`),
      ),
    ).toBe(true);
  });

  it("hides the edge when the platform forces its own colours", () => {
    stubHeaderGeometry();
    render();

    const edge = requireElement(
      scroller().querySelector("[data-header-edge]"),
      "the soft edge",
    );
    const className = [...edge.classList].find((name) =>
      name.startsWith("css-"),
    );
    expect(className).toBeDefined();

    const forcedColourRules = Array.from(document.styleSheets)
      .flatMap((sheet) => Array.from(sheet.cssRules))
      .filter(
        (rule): rule is CSSMediaRule =>
          rule instanceof CSSMediaRule &&
          rule.conditionText.includes("forced-colors"),
      );

    // Forced colours replace the surface variable, so a fade of it would paint
    // a system colour over the first line under the band. The treatment is
    // decoration, so the platform's own boundary replaces it.
    expect(
      forcedColourRules.some((rule) =>
        [...rule.cssRules].some(
          (inner) =>
            inner.cssText.includes(`.${className}`) &&
            /display:\s*none/.test(inner.cssText),
        ),
      ),
    ).toBe(true);
  });

  it("reads a wrapped expanded title per line, from the clones' line heights", () => {
    // A narrow pane with a long title: the h4 clone wraps to two lines of
    // 42px where the h5 fits on one of 32px, and the expanded band is 175px
    // for it. jsdom reports a unitless line-height, so the px read the
    // engine relies on stands in for the engine's computed value.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const isContainer = this.classList.contains("MuiContainer-root");
        const height = isContainer
          ? this.querySelector(".MuiTypography-h4")
            ? 175
            : 48
          : this.classList.contains("MuiTypography-h4")
            ? 84
            : 32;
        return {
          height,
          width: 0,
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      },
    );
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = computed(element);
      Object.defineProperty(style, "lineHeight", {
        value: element.classList.contains("MuiTypography-h4") ? "42px" : "32px",
        configurable: true,
      });
      return style;
    });
    render();

    const rules = emittedRules(container);
    // The scale is the line ratio, not two lines over one, and the band's
    // expanded height leaves out the line only the clone wrapped to.
    expect(
      rules.some((rule) =>
        rule.includes("transform:scale(calc(1+0.3125*(1-var(--p,0))))"),
      ),
    ).toBe(true);
    expect(
      rules.some((rule) =>
        rule.includes("height:calc(48px+85px*(1-var(--p,0)))"),
      ),
    ).toBe(true);
    expect(
      rules.some((rule) =>
        rule.includes("height:calc(32px+10px*(1-var(--p,0)))"),
      ),
    ).toBe(true);
  });

  it("keeps subtitle contrast until it is hidden and removes it from pointer reach", () => {
    render();

    // The subtitle stays opaque until the engine marks it hidden. At that
    // threshold the scroller hides it and removes it from pointer reach; the
    // title and action stay live at every collapse state.
    // A descendant combinator written as a space in one sx key is dropped on
    // the way through emotion, which would leave a compound match on the
    // scroller that never fires. The rule is checked in its serialised form.
    const rule = emittedRules(container).find(
      (text) =>
        text.includes("pointer-events:none") &&
        text.includes("[data-subtitle]"),
    );
    expect(rule).toBeDefined();
    // The browser serialises the rule as
    // `.cls[data-subtitle-hidden] *[data-subtitle], .cls[data-subtitle-hidden] *[data-subtitle] *`:
    // a space before the `*` is the descendant combinator. Written as one sx
    // key, emotion drops that space and the attributes compound onto the
    // scroller, which carries no `data-subtitle`, so the rule never fires.
    // Each part is matched on its own so a compound form fails.
    const selectorText = rule?.split("{")[0] ?? "";
    const parts = selectorText.split(",").map((part) => part.trim());
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatch(/\[data-subtitle-hidden\] \*\[data-subtitle\]$/);
    expect(parts[1]).toMatch(
      /\[data-subtitle-hidden\] \*\[data-subtitle\] \*$/,
    );

    const hiddenRule = emittedRules(container).find(
      (text) => text.includes("opacity:0") && text.includes("[data-subtitle]"),
    );
    expect(hiddenRule).toBeDefined();
    expect(hiddenRule?.split("{")[0]).toMatch(
      /\[data-subtitle-hidden\] \*\[data-subtitle\]\s*$/,
    );
  });

  it("takes a subtitle mounted while collapsed out of the tab order", async () => {
    stubHeaderGeometry();
    render();

    const subtitle = () =>
      scroller().querySelector<HTMLElement>("[data-subtitle]");
    // The engine writes on the frame after the scroll event, as it does in
    // a browser, so each scroll here is followed by one real frame.
    const scrollTo = async (top: number) => {
      await act(async () => {
        scroller().scrollTop = top;
        scroller().dispatchEvent(new window.Event("scroll"));
        await nextFrame();
      });
    };
    const rerenderWith = (next?: string) => {
      act(() => {
        root.render(
          <CollapsingHeaderPage title="Appearance" subtitle={next}>
            <p>Page body</p>
          </CollapsingHeaderPage>,
        );
      });
    };

    const first = requireElement(subtitle(), "the first subtitle");
    await scrollTo(80);
    expect(scroller().hasAttribute("data-subtitle-hidden")).toBe(true);
    expect(first.inert).toBe(true);

    // Settings drops its description for the results view and mounts a new
    // one when the query clears, which can happen with the band collapsed and
    // no scroll to follow. The fresh node enters a state already written.
    rerenderWith();
    expect(subtitle()).toBeNull();
    rerenderWith("A new description.");
    const second = requireElement(subtitle(), "the replacement subtitle");
    expect(second).not.toBe(first);
    expect(second.inert).toBe(true);

    await scrollTo(0);
    expect(second.inert).toBe(false);
    expect(scroller().hasAttribute("data-subtitle-hidden")).toBe(false);
  });

  it("counts an empty subtitle as none, so text arriving later is synced", async () => {
    stubHeaderGeometry();
    render({ subtitle: "" });

    const subtitle = () =>
      scroller().querySelector<HTMLElement>("[data-subtitle]");
    expect(subtitle()).toBeNull();
    await act(async () => {
      scroller().scrollTop = 80;
      scroller().dispatchEvent(new window.Event("scroll"));
      await nextFrame();
    });
    expect(scroller().hasAttribute("data-subtitle-hidden")).toBe(true);

    // The empty string rendered nothing, so this is a mount, not a change,
    // and the hook must see it the same way the JSX does.
    act(() => {
      root.render(
        <CollapsingHeaderPage title="Appearance" subtitle="Now there is one.">
          <p>Page body</p>
        </CollapsingHeaderPage>,
      );
    });
    expect(requireElement(subtitle(), "the late subtitle").inert).toBe(true);
  });

  it("keeps the clones from painting even when a descendant sets itself visible", () => {
    render();

    const cloneRoot = requireElement(
      container.querySelector("[data-header-measure]"),
      "the measure clones",
    );
    expect(cloneRoot.getAttribute("aria-hidden")).toBe("true");
    // Visibility is inherited, so a descendant can undo it: a 3D keycap
    // legend does, and one showed through the clone over the page below the
    // band. Opacity groups the subtree, and nothing inside can lift that.
    expect(getComputedStyle(cloneRoot).visibility).toBe("hidden");
    expect(getComputedStyle(cloneRoot).opacity).toBe("0");
    expect(getComputedStyle(cloneRoot).pointerEvents).toBe("none");
  });

  describe("resetKey", () => {
    it("returns the pane to the top when the key changes", () => {
      render({ resetKey: "appearance" });
      scroller().scrollTop = 300;

      render({ resetKey: "account" });

      expect(scroller().scrollTop).toBe(0);
    });

    it("leaves the scroll alone while the key is null, then honours its return", () => {
      render({ resetKey: "dictation" });
      scroller().scrollTop = 300;

      // The shape a shell with anchors produces: the pathname while a page is
      // open, null for every anchor navigation on it, then the next page.
      render({ resetKey: null });
      expect(scroller().scrollTop).toBe(300);

      render({ resetKey: null });
      expect(scroller().scrollTop).toBe(300);

      render({ resetKey: "account" });
      expect(scroller().scrollTop).toBe(0);
    });

    it("leaves the scroll alone when the key does not change", () => {
      render({ resetKey: "appearance" });
      scroller().scrollTop = 300;

      render({ resetKey: "appearance" });

      expect(scroller().scrollTop).toBe(300);
    });
  });
});
