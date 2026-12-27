import { afterEach, describe, expect, it } from "vitest";
import {
  COLLAPSING_ATTR,
  HEADER_EDGE_HEIGHT,
  HEADER_EDGE_VAR,
  SUBTITLE_HIDDEN_ATTR,
  attachCollapsingHeader,
  collapseProgress,
  collapseSpacerExpr,
  collapseSpacerPx,
  headerEdgeVisibility,
  headerHeightExpr,
  headerHeightPx,
  measureHeaderMetrics,
  sameHeaderMetrics,
  titleHeightExpr,
  titleScaleRange,
  type CollapseMediaQuery,
  type CollapseScroller,
  type InertTarget,
  type HeaderMetrics,
} from "./collapsingHeader";

const SAMPLE_RECTS = {
  expandedHeader: 140,
  collapsedHeader: 60,
  expandedTitle: 40,
  collapsedTitle: 28,
};

const sampleMetrics = () => measureHeaderMetrics(SAMPLE_RECTS);

describe("collapseProgress", () => {
  it("is 1 when there is no distance to collapse", () => {
    expect(collapseProgress(0, 0)).toBe(1);
    expect(collapseProgress(40, 0)).toBe(1);
    expect(collapseProgress(40, -10)).toBe(1);
  });

  it("is monotonic and clamped to [0, 1]", () => {
    expect(collapseProgress(-8, 80)).toBe(0);
    expect(collapseProgress(0, 80)).toBe(0);
    expect(collapseProgress(20, 80)).toBe(0.25);
    expect(collapseProgress(40, 80)).toBe(0.5);
    expect(collapseProgress(80, 80)).toBe(1);
    expect(collapseProgress(240, 80)).toBe(1);
  });

  it("is 0 at any scroll position while the band must not collapse", () => {
    expect(collapseProgress(0, 80, false, true)).toBe(0);
    expect(collapseProgress(40, 80, false, true)).toBe(0);
    expect(collapseProgress(80, 80, false, true)).toBe(0);
    expect(collapseProgress(80, 80, true, true)).toBe(0);
    // Even with nothing to collapse, which otherwise reads as fully collapsed.
    expect(collapseProgress(40, 0, false, true)).toBe(0);
  });

  it("snaps for prefers-reduced-motion", () => {
    expect(collapseProgress(0, 80, true)).toBe(0);
    expect(collapseProgress(1, 80, true)).toBe(1);
    expect(collapseProgress(40, 80, true)).toBe(1);
  });
});

describe("headerEdgeVisibility", () => {
  it("is clear at the top and ramps over one edge height", () => {
    expect(headerEdgeVisibility(0)).toBe(0);
    expect(headerEdgeVisibility(HEADER_EDGE_HEIGHT / 2)).toBe(0.5);
    expect(headerEdgeVisibility(HEADER_EDGE_HEIGHT)).toBe(1);
    // Content a full edge under the band is fully inside the treatment, and
    // further scrolling does not strengthen it.
    expect(headerEdgeVisibility(HEADER_EDGE_HEIGHT * 4)).toBe(1);
  });

  it("treats an overscroll bounce as the top", () => {
    expect(headerEdgeVisibility(-12)).toBe(0);
  });

  it("snaps for prefers-reduced-motion", () => {
    expect(headerEdgeVisibility(0, true)).toBe(0);
    expect(headerEdgeVisibility(1, true)).toBe(1);
    expect(headerEdgeVisibility(HEADER_EDGE_HEIGHT / 2, true)).toBe(1);
  });

  it("stays clear whenever the band must not stick", () => {
    // Below the short-window threshold the band scrolls away with the page,
    // so a treatment pinned to its lower edge would paint over the body.
    expect(headerEdgeVisibility(0, false, true)).toBe(0);
    expect(headerEdgeVisibility(HEADER_EDGE_HEIGHT, false, true)).toBe(0);
    expect(headerEdgeVisibility(HEADER_EDGE_HEIGHT, true, true)).toBe(0);
  });
});

describe("header geometry", () => {
  it("derives collapse distance and an up-scale from expanded/collapsed rects", () => {
    const metrics = sampleMetrics();
    expect(metrics.collapsedHeight).toBe(60);
    expect(metrics.collapseDistance).toBe(80);
    expect(metrics.collapsedTitleHeight).toBe(28);
    expect(metrics.titleHeightDelta).toBe(12);
    expect(metrics.titleScale).toBeCloseTo(40 / 28);
    expect(titleScaleRange(metrics.titleScale)).toBeCloseTo(40 / 28 - 1);
  });

  // A narrow pane with a long title: the h4 clone wraps to two lines where
  // the h5 fits on one. Measured in the app: 84 and 32.
  const wrappedExpanded = {
    expandedHeader: 175,
    collapsedHeader: 48,
    expandedTitle: 84,
    collapsedTitle: 32,
    expandedTitleLineHeight: 42,
    collapsedTitleLineHeight: 32,
  };

  it("reads a wrapped expanded title as another line, not a bigger size", () => {
    const metrics = measureHeaderMetrics(wrappedExpanded);
    // The visible title is the h5, which fits on one line here: it must be
    // painted at the h4 line height, not at two of them.
    expect(metrics.titleScale).toBe(1.3125);
    expect(metrics.titleHeightDelta).toBe(10);
    // The band's expanded height is the one it has when the title fits: no
    // gap is kept for a line the visible title never shows.
    expect(metrics.collapseDistance).toBe(85);
    expect(headerHeightPx(metrics, 0)).toBe(133);
    expect(titleHeightExpr(metrics)).toBe(
      "calc(32px + 10px * (1 - var(--p, 0)))",
    );
  });

  it("keeps the lines the collapsed title itself wraps to", () => {
    const metrics = measureHeaderMetrics({
      ...wrappedExpanded,
      expandedHeader: 217,
      collapsedHeader: 80,
      expandedTitle: 126,
      collapsedTitle: 64,
    });
    expect(metrics.titleScale).toBe(1.3125);
    expect(metrics.collapsedTitleHeight).toBe(64);
    expect(metrics.titleHeightDelta).toBe(20);
    expect(metrics.collapseDistance).toBe(95);
  });

  it("counts a line box taller than its line height as one line", () => {
    // A title can set a word in the display font, which lifts the h4 line
    // box to 43.6px against a 42px line height: measured in the app.
    // Rounding reads that as the one line it is; a ceiling would halve the
    // scale and shrink the title as the band expands.
    const metrics = measureHeaderMetrics({
      ...wrappedExpanded,
      expandedHeader: 176.6,
      expandedTitle: 43.6,
    });
    expect(metrics.titleScale).toBeCloseTo(43.6 / 32);
    expect(metrics.titleHeightDelta).toBeCloseTo(11.6);
  });

  it("compares plain heights when no line height is given", () => {
    const {
      expandedTitleLineHeight: _e,
      collapsedTitleLineHeight: _c,
      ...rects
    } = wrappedExpanded;
    expect(measureHeaderMetrics(rects).titleScale).toBe(84 / 32);
    expect(
      measureHeaderMetrics({
        ...wrappedExpanded,
        expandedTitleLineHeight: Number.NaN,
        collapsedTitleLineHeight: 0,
      }).titleScale,
    ).toBe(84 / 32);
  });

  it("clamps inverted or degenerate title scales", () => {
    expect(
      measureHeaderMetrics({
        ...SAMPLE_RECTS,
        collapsedTitle: 0,
      }).titleScale,
    ).toBe(1);
    expect(titleScaleRange(0.5)).toBe(0);
    expect(titleScaleRange(Number.NaN)).toBe(0);
    expect(titleScaleRange(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("keeps header + spacer equal to the expanded height at every progress", () => {
    const metrics = sampleMetrics();
    const expanded = metrics.collapsedHeight + metrics.collapseDistance;
    for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
      expect(
        headerHeightPx(metrics, progress) + collapseSpacerPx(metrics, progress),
      ).toBeCloseTo(expanded);
    }
  });

  it("emits CSS that is driven only by --p", () => {
    const metrics = sampleMetrics();
    expect(headerHeightExpr(metrics)).toBe(
      "calc(60px + 80px * (1 - var(--p, 0)))",
    );
    expect(titleHeightExpr(metrics)).toBe(
      "calc(28px + 12px * (1 - var(--p, 0)))",
    );
    expect(collapseSpacerExpr(metrics.collapseDistance)).toBe(
      "calc(80px * var(--p, 0))",
    );
    expect(
      headerHeightExpr({ ...metrics, collapsedHeight: 0, collapseDistance: 0 }),
    ).toBeUndefined();
    expect(collapseSpacerExpr(0)).toBeUndefined();
  });

  it("extends the band's height by an inset when one is asked for", () => {
    const metrics = sampleMetrics();
    // The scroll inset is the band's own expression plus the soft edge, so a
    // focused row stops below the treatment rather than inside it.
    expect(headerHeightExpr(metrics, 32)).toBe(
      "calc(60px + 80px * (1 - var(--p, 0)) + 32px)",
    );
    expect(headerHeightExpr(metrics, 0)).toBe(headerHeightExpr(metrics));
    // No geometry means no band, so there is nothing to inset from.
    expect(
      headerHeightExpr(
        { ...metrics, collapsedHeight: 0, collapseDistance: 0 },
        32,
      ),
    ).toBeUndefined();
  });

  it("treats identical metrics as unchanged so React can bail out", () => {
    const metrics = sampleMetrics();
    expect(sameHeaderMetrics(metrics, { ...metrics })).toBe(true);
    expect(
      sameHeaderMetrics(metrics, { ...metrics, collapseDistance: 81 }),
    ).toBe(false);
  });
});

type MockScroller = CollapseScroller & {
  emitScroll: () => void;
  getProperty: (name: string) => string | undefined;
  getAttribute: (name: string) => string | undefined;
  listenerCount: () => number;
  propertyWrites: () => number;
  isCollapsing: () => boolean;
};

const createScroller = (scrollTop = 0): MockScroller => {
  const listeners = new Set<() => void>();
  const props = new Map<string, string>();
  const attrs = new Map<string, string>();
  let writes = 0;

  return {
    scrollTop,
    style: {
      setProperty: (name, value) => {
        writes += 1;
        props.set(name, value);
      },
    },
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
    setAttribute: (name, value) => {
      attrs.set(name, value);
    },
    removeAttribute: (name) => {
      attrs.delete(name);
    },
    emitScroll: () => {
      for (const listener of listeners) {
        listener();
      }
    },
    getProperty: (name) => props.get(name),
    propertyWrites: () => writes,
    getAttribute: (name) => attrs.get(name),
    listenerCount: () => listeners.size,
    isCollapsing: () => attrs.get(COLLAPSING_ATTR) === "true",
  };
};

class MockResizeObserver {
  static constructed = 0;
  static live = 0;
  static instances: MockResizeObserver[] = [];

  observed = new Set<Element>();
  disconnected = false;
  readonly callback: () => void;

  constructor(callback: () => void) {
    this.callback = callback;
    MockResizeObserver.constructed += 1;
    MockResizeObserver.live += 1;
    MockResizeObserver.instances.push(this);
  }

  observe(target: Element) {
    this.observed.add(target);
  }

  disconnect() {
    if (!this.disconnected) {
      this.disconnected = true;
      this.observed.clear();
      MockResizeObserver.live -= 1;
    }
  }

  trigger() {
    this.callback();
  }
}

const resetObservers = () => {
  MockResizeObserver.constructed = 0;
  MockResizeObserver.live = 0;
  MockResizeObserver.instances = [];
};

const createMediaQuery = (matches = false) => {
  const listeners = new Set<() => void>();
  const mediaQuery: CollapseMediaQuery & {
    setMatches: (next: boolean) => void;
    listenerCount: () => number;
  } = {
    matches,
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
    setMatches: (next) => {
      mediaQuery.matches = next;
      for (const listener of listeners) {
        listener();
      }
    },
    listenerCount: () => listeners.size,
  };
  return mediaQuery;
};

const syncFrame = (callback: FrameRequestCallback) => {
  callback(0);
  return 1;
};

const attach = ({
  scroller,
  readSubtitle,
  metrics = sampleMetrics(),
  measureElements = [{}, {}] as unknown as Element[],
  mediaQuery = null,
  disabledQuery = null,
  prefersReducedMotion,
  onMetrics = () => undefined,
}: {
  scroller: CollapseScroller;
  readSubtitle?: () => InertTarget | null;
  metrics?: HeaderMetrics;
  measureElements?: Element[];
  mediaQuery?: CollapseMediaQuery | null;
  disabledQuery?: CollapseMediaQuery | null;
  prefersReducedMotion?: () => boolean;
  onMetrics?: (metrics: HeaderMetrics) => void;
}) =>
  attachCollapsingHeader({
    scroller,
    readSubtitle,
    measureElements,
    readMetrics: () => metrics,
    onMetrics,
    mediaQuery,
    disabledQuery,
    prefersReducedMotion,
    resizeObserver: MockResizeObserver,
    requestFrame: syncFrame,
    cancelFrame: () => undefined,
  });

afterEach(() => {
  resetObservers();
});

describe("attachCollapsingHeader", () => {
  it("marks the subtitle hidden once its fade has finished, and only then", () => {
    const scroller = createScroller(0);
    attach({ scroller });

    // The fade is clamp(0, 1 - 2p, 1): at a quarter of the collapse the
    // subtitle is still half visible, so nothing in it may be taken away yet.
    expect(scroller.getAttribute(SUBTITLE_HIDDEN_ATTR)).toBeUndefined();
    scroller.scrollTop = 20;
    scroller.emitScroll();
    expect(scroller.getProperty("--p")).toBe("0.25");
    expect(scroller.getAttribute(SUBTITLE_HIDDEN_ATTR)).toBeUndefined();

    scroller.scrollTop = 40;
    scroller.emitScroll();
    expect(scroller.getProperty("--p")).toBe("0.5");
    expect(scroller.getAttribute(SUBTITLE_HIDDEN_ATTR)).toBe("true");

    // Past the collapse the band is static, and the subtitle stays hidden.
    scroller.scrollTop = 400;
    scroller.emitScroll();
    expect(scroller.getAttribute(COLLAPSING_ATTR)).toBeUndefined();
    expect(scroller.getAttribute(SUBTITLE_HIDDEN_ATTR)).toBe("true");

    scroller.scrollTop = 30;
    scroller.emitScroll();
    expect(scroller.getAttribute(SUBTITLE_HIDDEN_ATTR)).toBeUndefined();
  });

  it("marks the visible subtitle inert in step with the hidden attribute", () => {
    const scroller = createScroller(0);
    const subtitle: InertTarget = { inert: false };
    attach({ scroller, readSubtitle: () => subtitle });

    expect(subtitle.inert).toBe(false);
    scroller.scrollTop = 40;
    scroller.emitScroll();
    expect(subtitle.inert).toBe(true);
    scroller.scrollTop = 0;
    scroller.emitScroll();
    expect(subtitle.inert).toBe(false);
  });

  it("takes a replacement subtitle out of reach under the state it mounts into", () => {
    const scroller = createScroller(0);
    const first: InertTarget = { inert: false };
    let current: InertTarget | null = first;
    attach({ scroller, readSubtitle: () => current });

    scroller.scrollTop = 40;
    scroller.emitScroll();
    expect(first.inert).toBe(true);
    expect(scroller.getAttribute(SUBTITLE_HIDDEN_ATTR)).toBe("true");

    // The description leaves for the results view and comes back as a new
    // node while the band is still collapsed: nothing writes the hidden state
    // again, so the fresh node has to inherit it from the getter.
    const second: InertTarget = { inert: false };
    current = second;
    scroller.emitScroll();
    expect(second.inert).toBe(true);

    scroller.scrollTop = 0;
    scroller.emitScroll();
    expect(second.inert).toBe(false);
    expect(scroller.getAttribute(SUBTITLE_HIDDEN_ATTR)).toBeUndefined();
  });

  it("applies the hidden state to a replacement subtitle with no scroll to follow", () => {
    const scroller = createScroller(0);
    let current: InertTarget | null = null;
    const handle = attach({ scroller, readSubtitle: () => current });

    scroller.scrollTop = 40;
    scroller.emitScroll();
    const late: InertTarget = { inert: false };
    current = late;
    handle.syncSubtitle();
    expect(late.inert).toBe(true);
  });

  it("writes a clamped --p from scrollTop and marks mid-transition as collapsing", () => {
    const scroller = createScroller(40);
    const cleanup = attach({ scroller });

    expect(scroller.getProperty("--p")).toBe("0.5");
    expect(scroller.getAttribute(COLLAPSING_ATTR)).toBe("true");
    expect(scroller.isCollapsing()).toBe(true);

    scroller.scrollTop = 400;
    scroller.emitScroll();
    expect(scroller.getProperty("--p")).toBe("1");
    expect(scroller.getAttribute(COLLAPSING_ATTR)).toBeUndefined();
    expect(scroller.isCollapsing()).toBe(false);

    scroller.scrollTop = 0;
    scroller.emitScroll();
    expect(scroller.getProperty("--p")).toBe("0");
    expect(scroller.isCollapsing()).toBe(false);

    cleanup.disconnect();
  });

  it("ramps the edge from the scroll offset, not from the collapse progress", () => {
    // The band collapses over 80px here while the edge is one edge height
    // deep, so the two quantities diverge: the edge is full long before the
    // band has finished collapsing.
    const scroller = createScroller(0);
    const cleanup = attach({ scroller });

    expect(scroller.getProperty(HEADER_EDGE_VAR)).toBe("0");

    scroller.scrollTop = HEADER_EDGE_HEIGHT / 2;
    scroller.emitScroll();
    expect(scroller.getProperty(HEADER_EDGE_VAR)).toBe("0.5");

    scroller.scrollTop = HEADER_EDGE_HEIGHT;
    scroller.emitScroll();
    expect(scroller.getProperty(HEADER_EDGE_VAR)).toBe("1");
    expect(scroller.getProperty("--p")).toBe(String(HEADER_EDGE_HEIGHT / 80));

    // Scrolling on with the band already collapsed keeps the edge, and
    // returning to the top clears it.
    scroller.scrollTop = 400;
    scroller.emitScroll();
    expect(scroller.getProperty(HEADER_EDGE_VAR)).toBe("1");

    scroller.scrollTop = 0;
    scroller.emitScroll();
    expect(scroller.getProperty(HEADER_EDGE_VAR)).toBe("0");

    cleanup.disconnect();
  });

  it("snaps the edge for reduced motion and clears it when the band cannot stick", () => {
    const scroller = createScroller(1);
    const mediaQuery = createMediaQuery(false);
    const disabledQuery = createMediaQuery(false);
    const cleanup = attach({ scroller, mediaQuery, disabledQuery });

    expect(scroller.getProperty(HEADER_EDGE_VAR)).toBe(
      String(1 / HEADER_EDGE_HEIGHT),
    );
    mediaQuery.setMatches(true);
    expect(scroller.getProperty(HEADER_EDGE_VAR)).toBe("1");

    disabledQuery.setMatches(true);
    expect(scroller.getProperty(HEADER_EDGE_VAR)).toBe("0");
    expect(scroller.getProperty("--p")).toBe("0");

    cleanup.disconnect();
  });

  it("syncs progress and edge without re-measuring when the shell moves the pane", () => {
    const scroller = createScroller(40);
    let measurements = 0;
    const cleanup = attachCollapsingHeader({
      scroller,
      measureElements: [],
      readMetrics: () => {
        measurements += 1;
        return sampleMetrics();
      },
      onMetrics: () => undefined,
      resizeObserver: MockResizeObserver,
      requestFrame: syncFrame,
      cancelFrame: () => undefined,
    });
    const afterMeasure = measurements;

    expect(scroller.getProperty("--p")).not.toBe("0");
    expect(scroller.getProperty(HEADER_EDGE_VAR)).not.toBe("0");

    // A page change moves the pane itself: the scroll event for that move
    // lands a frame later, so the shell writes the state for where the pane
    // is now instead of leaving the previous page's collapse painted.
    scroller.scrollTop = 0;
    cleanup.syncScroll();

    expect(measurements).toBe(afterMeasure);
    expect(scroller.getProperty("--p")).toBe("0");
    expect(scroller.getProperty(HEADER_EDGE_VAR)).toBe("0");

    cleanup.disconnect();
  });

  it("observes only the measure clones and detaches listeners on cleanup", () => {
    const scroller = createScroller(0);
    const measureElements = [{ id: "a" }, { id: "b" }] as unknown as Element[];
    const mediaQuery = createMediaQuery();
    const disabledQuery = createMediaQuery();
    const cleanup = attach({
      scroller,
      measureElements,
      mediaQuery,
      disabledQuery,
    });

    expect(MockResizeObserver.instances).toHaveLength(1);
    const [observer] = MockResizeObserver.instances;
    expect([...observer.observed]).toEqual(measureElements);
    expect(scroller.listenerCount()).toBe(1);
    expect(mediaQuery.listenerCount()).toBe(1);
    expect(disabledQuery.listenerCount()).toBe(1);

    cleanup.disconnect();

    expect(observer.disconnected).toBe(true);
    expect(MockResizeObserver.live).toBe(0);
    expect(scroller.listenerCount()).toBe(0);
    expect(mediaQuery.listenerCount()).toBe(0);
    expect(disabledQuery.listenerCount()).toBe(0);
  });

  it("does not grow observers or listeners across remount and item-refresh cycles", () => {
    const scroller = createScroller(40);
    const measureElements = [{}, {}, {}, {}] as unknown as Element[];
    let latest: HeaderMetrics | null = null;

    for (let cycle = 0; cycle < 20; cycle += 1) {
      const cleanup = attach({
        scroller,
        measureElements,
        onMetrics: (metrics) => {
          latest = metrics;
        },
      });
      scroller.emitScroll();
      cleanup.disconnect();
    }

    expect(latest).toEqual(sampleMetrics());
    expect(scroller.getProperty("--p")).toBe("0.5");
    expect(scroller.listenerCount()).toBe(0);
    expect(MockResizeObserver.constructed).toBe(20);
    expect(MockResizeObserver.live).toBe(0);
  });

  it("keeps --p in [0, 1] when metrics are re-read mid-scroll", () => {
    const scroller = createScroller(40);
    let metrics = sampleMetrics();
    const recorded: string[] = [];
    const onMetrics = (next: HeaderMetrics) => {
      metrics = next;
    };

    const first = attachCollapsingHeader({
      scroller,
      measureElements: [],
      readMetrics: () => metrics,
      onMetrics,
      mediaQuery: null,
      resizeObserver: MockResizeObserver,
      requestFrame: syncFrame,
      cancelFrame: () => undefined,
    });
    recorded.push(scroller.getProperty("--p") ?? "");

    // Item-list mutation: same collapse geometry, new attach (what a careless
    // items.length effect would do). Progress must not reset or escape [0, 1].
    first.disconnect();
    const second = attachCollapsingHeader({
      scroller,
      measureElements: [],
      readMetrics: () => metrics,
      onMetrics,
      mediaQuery: null,
      resizeObserver: MockResizeObserver,
      requestFrame: syncFrame,
      cancelFrame: () => undefined,
    });
    recorded.push(scroller.getProperty("--p") ?? "");
    scroller.scrollTop = 40;
    scroller.emitScroll();
    recorded.push(scroller.getProperty("--p") ?? "");
    second.disconnect();

    expect(recorded.every((value) => value === "0.5")).toBe(true);
    const heightBefore = headerHeightPx(metrics, 0.5);
    const heightAfter = headerHeightPx(
      metrics,
      Number(scroller.getProperty("--p")),
    );
    expect(heightAfter).toBe(heightBefore);
  });

  it("snaps --p when the reduced-motion query flips", () => {
    const scroller = createScroller(40);
    const mediaQuery = createMediaQuery(false);
    const cleanup = attach({ scroller, mediaQuery });

    expect(scroller.getProperty("--p")).toBe("0.5");
    mediaQuery.setMatches(true);
    expect(scroller.getProperty("--p")).toBe("1");
    mediaQuery.setMatches(false);
    expect(scroller.getProperty("--p")).toBe("0.5");
    cleanup.disconnect();
  });

  it("writes --p once per value, and again when a query flips at the same value", () => {
    const scroller = createScroller(0);
    const mediaQuery = createMediaQuery(false);
    const cleanup = attach({ scroller, mediaQuery });

    expect(scroller.getProperty("--p")).toBe("0");
    const afterMeasure = scroller.propertyWrites();

    // Parked at the top, a scroll event has nothing new to write.
    scroller.emitScroll();
    expect(scroller.propertyWrites()).toBe(afterMeasure);

    // The same progress means a different band under a new query, so the
    // property is written again even though its value has not moved.
    mediaQuery.setMatches(true);
    expect(scroller.getProperty("--p")).toBe("0");
    expect(scroller.propertyWrites()).toBe(afterMeasure + 1);
    cleanup.disconnect();
  });

  it("keeps the band expanded and the subtitle live while the short-window query matches", () => {
    const scroller = createScroller(40);
    const subtitle: InertTarget = { inert: false };
    const disabledQuery = createMediaQuery(true);
    const cleanup = attach({
      scroller,
      readSubtitle: () => subtitle,
      disabledQuery,
    });

    expect(scroller.getProperty("--p")).toBe("0");
    expect(scroller.getAttribute(COLLAPSING_ATTR)).toBeUndefined();
    expect(scroller.getAttribute(SUBTITLE_HIDDEN_ATTR)).toBeUndefined();
    expect(subtitle.inert).toBe(false);

    scroller.scrollTop = 200;
    scroller.emitScroll();

    expect(scroller.getProperty("--p")).toBe("0");
    expect(scroller.getAttribute(COLLAPSING_ATTR)).toBeUndefined();
    expect(subtitle.inert).toBe(false);

    disabledQuery.setMatches(false);
    expect(scroller.getProperty("--p")).toBe("1");
    expect(subtitle.inert).toBe(true);
    cleanup.disconnect();
  });

  it("clears a finished collapse when the short-window query starts matching", () => {
    const scroller = createScroller(80);
    const subtitle: InertTarget = { inert: false };
    const disabledQuery = createMediaQuery(false);
    const cleanup = attach({
      scroller,
      readSubtitle: () => subtitle,
      disabledQuery,
    });

    expect(scroller.getProperty("--p")).toBe("1");
    expect(scroller.getAttribute(SUBTITLE_HIDDEN_ATTR)).toBe("true");
    expect(subtitle.inert).toBe(true);

    disabledQuery.setMatches(true);

    expect(scroller.getProperty("--p")).toBe("0");
    expect(scroller.getAttribute(COLLAPSING_ATTR)).toBeUndefined();
    expect(scroller.getAttribute(SUBTITLE_HIDDEN_ATTR)).toBeUndefined();
    expect(subtitle.inert).toBe(false);
    cleanup.disconnect();
  });

  it("re-measures through refresh when ResizeObserver is unavailable", () => {
    const scroller = createScroller(40);
    let metrics = sampleMetrics();
    const recorded: HeaderMetrics[] = [];
    const session = attachCollapsingHeader({
      scroller,
      measureElements: [],
      readMetrics: () => metrics,
      onMetrics: (next) => {
        recorded.push(next);
      },
      mediaQuery: null,
      resizeObserver: null,
      requestFrame: syncFrame,
      cancelFrame: () => undefined,
    });

    expect(scroller.getProperty("--p")).toBe("0.5");
    expect(recorded).toHaveLength(1);

    metrics = measureHeaderMetrics({
      ...SAMPLE_RECTS,
      expandedHeader: 180,
    });
    session.refresh();

    expect(recorded).toHaveLength(2);
    expect(recorded[1]?.collapseDistance).toBe(120);
    expect(Number(scroller.getProperty("--p"))).toBeCloseTo(40 / 120);
    expect(scroller.getAttribute(COLLAPSING_ATTR)).toBe("true");
    session.disconnect();
  });

  it("increments generation on each measure so a caller can skip a redundant refresh", () => {
    const scroller = createScroller(0);
    const session = attach({ scroller });

    expect(session.generation).toBe(1);
    session.refresh();
    expect(session.generation).toBe(2);
    session.disconnect();
  });
});
