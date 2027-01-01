// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";
import {
  collapsingHeaderDisabledQuery,
  reducedMotionQuery,
} from "../../styles/motion";
import {
  HEADER_EDGE_HEIGHT,
  HEADER_EDGE_VAR,
  headerEdgeVisibility,
} from "../common/collapsingHeader";
import { DashboardEntryLayout } from "./DashboardEntryLayout";

ensureUiHarness();

/**
 * The shell owns the scroller on this page, so the band finds it by the marker
 * `ScrollArea` puts on its viewport. The harness supplies that wrapper without
 * mounting the scrollbar machinery.
 */
const Harness = ({ header }: { header?: React.ReactNode }) => (
  <div data-maus-scroll-viewport="">
    <DashboardEntryLayout header={header}>
      <span>Body</span>
    </DashboardEntryLayout>
  </div>
);

const scrollerOf = (container: HTMLElement) =>
  requireElement(
    container.querySelector<HTMLElement>("[data-maus-scroll-viewport]"),
    "the shell scroller",
  );

const bandOf = (container: HTMLElement) =>
  requireElement(
    container.querySelector<HTMLElement>("[data-entry-header-band]"),
    "the header band",
  );

const edgeValue = (container: HTMLElement) =>
  bandOf(container).style.getPropertyValue(HEADER_EDGE_VAR);

const stubMatchMedia = (matching: string[]) => {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: matching.includes(query),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
};

describe("the Home header band", () => {
  let container: HTMLDivElement;
  let root: Root;

  const renderBand = (header: React.ReactNode = <span>Greeting</span>) => {
    act(() => root.render(<Harness header={header} />));
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders the shared grained edge beneath the band, out of the pointer's reach", () => {
    renderBand();

    const edge = requireElement(
      container.querySelector("[data-header-edge]"),
      "the soft edge",
    );
    expect(edge.getAttribute("aria-hidden")).toBe("true");
    expect(getComputedStyle(edge).pointerEvents).toBe("none");
    // The edge is the band's own last child, so it follows the band's geometry
    // and cannot outlive it.
    expect(edge.parentElement).toBe(bandOf(container));
  });

  it("ramps the edge with the scroller and holds it at full strength", () => {
    renderBand();
    const scroller = scrollerOf(container);

    expect(edgeValue(container)).toBe("0");

    act(() => {
      scroller.scrollTop = HEADER_EDGE_HEIGHT / 2;
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(edgeValue(container)).toBe("0.5");

    act(() => {
      scroller.scrollTop = HEADER_EDGE_HEIGHT * 4;
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(edgeValue(container)).toBe("1");

    act(() => {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(edgeValue(container)).toBe("0");
  });

  it("snaps the edge instead of ramping it when the user asks for less motion", () => {
    stubMatchMedia([reducedMotionQuery]);
    renderBand();
    const scroller = scrollerOf(container);

    act(() => {
      scroller.scrollTop = 1;
      scroller.dispatchEvent(new Event("scroll"));
    });

    expect(edgeValue(container)).toBe(
      String(headerEdgeVisibility(1, true, false)),
    );
    expect(edgeValue(container)).toBe("1");
  });

  it("paints no edge while a short window makes the band scroll away instead", () => {
    stubMatchMedia([collapsingHeaderDisabledQuery]);
    renderBand();
    const scroller = scrollerOf(container);

    act(() => {
      scroller.scrollTop = HEADER_EDGE_HEIGHT * 4;
      scroller.dispatchEvent(new Event("scroll"));
    });

    expect(edgeValue(container)).toBe("0");
  });

  it("stops a focused row below the band and the edge it dissolves into", () => {
    let measure: (() => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      function (this: void, callback: () => void) {
        measure = callback;
        return {
          observe: () => undefined,
          disconnect: () => {
            measure = null;
          },
        };
      },
    );
    renderBand();
    const scroller = scrollerOf(container);
    const band = bandOf(container);

    Object.defineProperty(band, "offsetHeight", {
      configurable: true,
      value: 119,
    });
    act(() => measure?.());

    expect(scroller.style.scrollPaddingTop).toBe(
      `${119 + HEADER_EDGE_HEIGHT}px`,
    );

    act(() => root.unmount());

    // The inset belongs to the page that owns the band. A pane that follows
    // must not inherit it.
    expect(scroller.style.scrollPaddingTop).toBe("");
    expect(band.style.getPropertyValue(HEADER_EDGE_VAR)).toBe("");

    root = createRoot(container);
  });

  it("draws no band when a page passes no header", () => {
    act(() => root.render(<Harness />));

    expect(container.querySelector("[data-entry-header-band]")).toBeNull();
    expect(container.querySelector("[data-header-edge]")).toBeNull();
  });
});
