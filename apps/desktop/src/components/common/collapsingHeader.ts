import {
  collapsingHeaderDisabledQuery,
  reducedMotionQuery,
} from "../../styles/motion";

export type HeaderMetrics = {
  collapsedHeight: number;
  collapseDistance: number;
  collapsedTitleHeight: number;
  titleHeightDelta: number;
  titleScale: number;
};

export const INITIAL_HEADER_METRICS: HeaderMetrics = {
  collapsedHeight: 0,
  collapseDistance: 0,
  collapsedTitleHeight: 0,
  titleHeightDelta: 0,
  titleScale: 1,
};

export const COLLAPSING_ATTR = "data-collapsing";
/**
 * Height of the soft edge the band's surface dissolves into, in px. The
 * treatment is drawn below the band, so the scroller's focus inset and the
 * edge's own visibility ramp both read it from here.
 */
export const HEADER_EDGE_HEIGHT = 32;
/**
 * The custom property the edge treatment's opacity reads. The engine writes
 * it beside `--p`; the shell also zeroes it when it returns the pane to the
 * top, so a page change cannot paint a stale edge over content that is no
 * longer under the band.
 */
export const HEADER_EDGE_VAR = "--header-edge";
/**
 * Set once the subtitle has faded out, at half the collapse. Anything in the
 * subtitle must leave the tab order and the pointer by then, since it is
 * clipped and invisible but still in the tree.
 */
export const SUBTITLE_HIDDEN_ATTR = "data-subtitle-hidden";
/** The collapse progress at which the subtitle's `clamp(0, 1 - 2p, 1)` reaches zero. */
const SUBTITLE_HIDDEN_AT = 0.5;
export const COLLAPSE_ANIM_ATTR = "data-header-collapse-anim";

/** The least the engine needs of the subtitle it takes out of reach. */
export type InertTarget = { inert: boolean };

export type CollapseScroller = {
  scrollTop: number;
  style: { setProperty: (property: string, value: string) => void };
  addEventListener: (
    type: "scroll",
    listener: () => void,
    options?: { passive?: boolean },
  ) => void;
  removeEventListener: (type: "scroll", listener: () => void) => void;
  setAttribute: (qualifiedName: string, value: string) => void;
  removeAttribute: (qualifiedName: string) => void;
};

export type CollapseMediaQuery = {
  matches: boolean;
  addEventListener: (type: "change", listener: () => void) => void;
  removeEventListener: (type: "change", listener: () => void) => void;
};

type ResizeObserverLike = {
  observe: (target: Element) => void;
  disconnect: () => void;
};

type ResizeObserverCtor = new (callback: () => void) => ResizeObserverLike;

export type AttachCollapsingHeaderOptions = {
  scroller: CollapseScroller;
  /**
   * Reads the visible subtitle, which is marked `inert` once it has faded
   * out so a control inside it never stays a tab stop while it is clipped
   * and invisible. Read on every write rather than taken once at attach: the
   * shell renders the subtitle conditionally, so the node can be replaced
   * while the band is collapsed, and the one there now is the one to mark.
   */
  readSubtitle?: () => InertTarget | null;
  measureElements: readonly (Element | null | undefined)[];
  readMetrics: () => HeaderMetrics;
  onMetrics: (metrics: HeaderMetrics) => void;
  prefersReducedMotion?: () => boolean;
  mediaQuery?: CollapseMediaQuery | null;
  /**
   * The window query under which the band must not collapse at all. Matches
   * the page shell's rule for the same breakpoint; the engine writes no
   * progress and no subtitle state while it matches.
   */
  disabledQuery?: CollapseMediaQuery | null;
  /** Pass `null` to skip ResizeObserver (tests / no-RO fallback). */
  resizeObserver?: ResizeObserverCtor | null;
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
};

export type CollapsingHeaderHandle = {
  disconnect: () => void;
  refresh: () => void;
  /**
   * Re-applies the subtitle's hidden state to the node the getter returns now.
   * The shell calls it after a commit that mounts or replaces the subtitle,
   * which can happen with no scroll to follow.
   */
  syncSubtitle: () => void;
  /**
   * Writes progress and the edge state for the scroll position the scroller
   * holds now, without re-measuring. The shell calls it after it moves the
   * pane itself, so the frame that paints a new page cannot show the previous
   * page's collapse or edge.
   */
  syncScroll: () => void;
  /** Increments on every measure so callers can skip a redundant refresh. */
  readonly generation: number;
};

/**
 * Maps scroll position to collapse progress in [0, 1].
 * Reduced-motion users snap: expanded only while parked at the top.
 * A band that must not collapse has no progress at any scroll position: it
 * scrolls away expanded instead, so its subtitle stays visible and live.
 */
export function collapseProgress(
  scrollTop: number,
  collapseDistance: number,
  reducedMotion = false,
  disabled = false,
): number {
  if (disabled) {
    return 0;
  }
  if (collapseDistance <= 0) {
    return 1;
  }
  if (reducedMotion) {
    return scrollTop > 0 ? 1 : 0;
  }
  return Math.min(Math.max(scrollTop, 0) / collapseDistance, 1);
}

/**
 * How much of the soft edge under the band is showing, in [0, 1].
 *
 * Driven by `scrollTop` rather than by the collapse progress, because the
 * quantity that matters is how far the body has sunk under the band's lower
 * edge, and that is `scrollTop` itself at every collapse state. The ramp is
 * one edge height long, so the treatment is at full strength once content has
 * moved a full edge under the band and does not wait for a tall band to finish
 * collapsing. A band that must not collapse shows no edge at all.
 */
export function headerEdgeVisibility(
  scrollTop: number,
  reducedMotion = false,
  disabled = false,
): number {
  if (disabled) {
    return 0;
  }
  if (reducedMotion) {
    return scrollTop > 0 ? 1 : 0;
  }
  return Math.min(Math.max(scrollTop, 0) / HEADER_EDGE_HEIGHT, 1);
}

/**
 * How many lines a title of `height` takes up at `lineHeight` each. Without a
 * usable line height the title counts as one line, which leaves the plain
 * height-for-height comparison.
 */
const lineCount = (height: number, lineHeight: number | undefined): number => {
  if (
    height <= 0 ||
    lineHeight === undefined ||
    !Number.isFinite(lineHeight) ||
    lineHeight <= 0
  ) {
    return 1;
  }
  return Math.max(1, Math.round(height / lineHeight));
};

export function measureHeaderMetrics(rects: {
  expandedHeader: number;
  collapsedHeader: number;
  expandedTitle: number;
  collapsedTitle: number;
  /** Each title clone's computed line height, when the caller can read it. */
  expandedTitleLineHeight?: number;
  collapsedTitleLineHeight?: number;
}): HeaderMetrics {
  const collapsedHeight = Math.max(rects.collapsedHeader, 0);
  const collapsedTitleHeight = Math.max(rects.collapsedTitle, 0);
  // The visible title is the collapsed size laid out at the band's full
  // width, so it wraps exactly as the collapsed clone does. The expanded
  // clone is wider per glyph and can wrap where the visible title will not.
  // That is another line, not a bigger size: both titles are compared per
  // line, and the expanded band leaves out the lines only the clone took, or
  // the scale paints a one-line title past the band and the band keeps a gap
  // for a line that never shows.
  const expandedLines = lineCount(
    rects.expandedTitle,
    rects.expandedTitleLineHeight,
  );
  const collapsedLines = lineCount(
    rects.collapsedTitle,
    rects.collapsedTitleLineHeight,
  );
  const expandedLineHeight = Math.max(rects.expandedTitle, 0) / expandedLines;
  const collapsedLineHeight = collapsedTitleHeight / collapsedLines;
  const spareLines = Math.max(expandedLines - collapsedLines, 0);
  const collapseDistance = Math.max(
    rects.expandedHeader -
      spareLines * expandedLineHeight -
      rects.collapsedHeader,
    0,
  );
  // Visible title is the collapsed (h5) size and scales UP to the expanded
  // (h4) size, so the ratio is expanded/collapsed — not the inverse.
  const rawScale =
    collapsedLineHeight > 0 ? expandedLineHeight / collapsedLineHeight : 1;
  const titleScale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
  // What the visible title grows by when it is painted at the expanded size:
  // as many lines as it wraps to, each at the expanded line height.
  const titleHeightDelta = Math.max(
    expandedLineHeight * collapsedLines - collapsedTitleHeight,
    0,
  );

  return {
    collapsedHeight,
    collapseDistance,
    collapsedTitleHeight,
    titleHeightDelta,
    titleScale,
  };
}

export function titleScaleRange(titleScale: number): number {
  if (!Number.isFinite(titleScale)) {
    return 0;
  }
  return Math.max(titleScale - 1, 0);
}

export function headerHeightPx(
  metrics: HeaderMetrics,
  progress: number,
): number {
  return metrics.collapsedHeight + metrics.collapseDistance * (1 - progress);
}

export function collapseSpacerPx(
  metrics: HeaderMetrics,
  progress: number,
): number {
  return metrics.collapseDistance * progress;
}

export function sameHeaderMetrics(
  left: HeaderMetrics,
  right: HeaderMetrics,
): boolean {
  return (
    left.collapsedHeight === right.collapsedHeight &&
    left.collapseDistance === right.collapseDistance &&
    left.collapsedTitleHeight === right.collapsedTitleHeight &&
    left.titleHeightDelta === right.titleHeightDelta &&
    left.titleScale === right.titleScale
  );
}

/**
 * The band's height at the current collapse state, optionally extended by an
 * inset below it. The scroller's focus inset passes the soft edge's height, so
 * a focused row stops below the treatment rather than inside it.
 */
export function headerHeightExpr(
  metrics: HeaderMetrics,
  insetPx = 0,
): string | undefined {
  if (metrics.collapseDistance <= 0 && metrics.collapsedHeight <= 0) {
    return undefined;
  }
  const inset = insetPx > 0 ? ` + ${insetPx}px` : "";
  return `calc(${metrics.collapsedHeight}px + ${metrics.collapseDistance}px * (1 - var(--p, 0))${inset})`;
}

export function titleHeightExpr(metrics: HeaderMetrics): string | undefined {
  if (metrics.titleHeightDelta <= 0 && metrics.collapsedTitleHeight <= 0) {
    return undefined;
  }
  return `calc(${metrics.collapsedTitleHeight}px + ${metrics.titleHeightDelta}px * (1 - var(--p, 0)))`;
}

export function collapseSpacerExpr(
  collapseDistance: number,
): string | undefined {
  if (collapseDistance <= 0) {
    return undefined;
  }
  return `calc(${collapseDistance}px * var(--p, 0))`;
}

function resolveMediaQuery(
  provided: CollapseMediaQuery | null | undefined,
  query: string,
): CollapseMediaQuery | null {
  if (provided !== undefined) {
    return provided;
  }
  if (typeof globalThis.matchMedia !== "function") {
    return null;
  }
  return globalThis.matchMedia(query);
}

/**
 * Holds one value the engine writes to the DOM, and writes it only when it
 * changes. `invalidate` forces the next `set` to write, for a case where the
 * same value means something new.
 */
const lastWritten = <T>(write: (value: T) => void) => {
  let last: { value: T } | null = null;
  return {
    get current(): T | null {
      return last?.value ?? null;
    },
    set(value: T) {
      if (last?.value === value) {
        return;
      }
      last = { value };
      write(value);
    },
    invalidate() {
      last = null;
    },
  };
};

function resolveResizeObserver(
  provided: ResizeObserverCtor | null | undefined,
): ResizeObserverCtor | undefined {
  if (provided === null) {
    return undefined;
  }
  if (provided) {
    return provided;
  }
  if (globalThis.ResizeObserver === undefined) {
    return undefined;
  }
  return globalThis.ResizeObserver;
}

/**
 * Single owner of `--p`. Measures geometry only from hidden clones (passed as
 * `measureElements`) and never observes the scroller, so header-height changes
 * cannot re-enter the measure path.
 */
export function attachCollapsingHeader({
  scroller,
  readSubtitle,
  measureElements,
  readMetrics,
  onMetrics,
  prefersReducedMotion: prefersReducedMotionOption,
  mediaQuery: mediaQueryOption,
  disabledQuery: disabledQueryOption,
  resizeObserver,
  requestFrame = globalThis.requestAnimationFrame.bind(globalThis),
  cancelFrame = globalThis.cancelAnimationFrame.bind(globalThis),
}: AttachCollapsingHeaderOptions): CollapsingHeaderHandle {
  const mediaQuery = resolveMediaQuery(mediaQueryOption, reducedMotionQuery);
  const disabledQuery = resolveMediaQuery(
    disabledQueryOption,
    collapsingHeaderDisabledQuery,
  );
  const prefersReducedMotion =
    prefersReducedMotionOption ?? (() => mediaQuery?.matches ?? false);

  let collapseDistance = 0;
  const progress = lastWritten<number>((value) => {
    scroller.style.setProperty("--p", `${value}`);
  });
  const edge = lastWritten<number>((value) => {
    scroller.style.setProperty(HEADER_EDGE_VAR, `${value}`);
  });
  const collapsing = lastWritten<boolean>((value) => {
    if (value) {
      scroller.setAttribute(COLLAPSING_ATTR, "true");
    } else {
      scroller.removeAttribute(COLLAPSING_ATTR);
    }
  });
  const subtitleHidden = lastWritten<boolean>((value) => {
    if (value) {
      scroller.setAttribute(SUBTITLE_HIDDEN_ATTR, "true");
    } else {
      scroller.removeAttribute(SUBTITLE_HIDDEN_ATTR);
    }
  });
  let lastSubtitle: InertTarget | null = null;
  let scrollFrame = 0;
  let measureFrame = 0;
  let hasScrollFrame = false;
  let hasMeasureFrame = false;
  let generation = 0;

  const syncSubtitle = () => {
    // Read on every call, not only when the hidden state flips: a subtitle
    // mounted while the band is collapsed enters a state that was already
    // written, and no later scroll need come to write it again.
    const currentSubtitle = readSubtitle?.() ?? null;
    if (currentSubtitle !== lastSubtitle) {
      if (lastSubtitle) {
        lastSubtitle.inert = false;
      }
      lastSubtitle = currentSubtitle;
    }
    if (currentSubtitle) {
      currentSubtitle.inert = subtitleHidden.current === true;
    }
  };

  const writeProgress = () => {
    const reducedMotion = prefersReducedMotion();
    const disabled = disabledQuery?.matches === true;
    const next = collapseProgress(
      scroller.scrollTop,
      collapseDistance,
      reducedMotion,
      disabled,
    );
    progress.set(next);
    edge.set(headerEdgeVisibility(scroller.scrollTop, reducedMotion, disabled));
    collapsing.set(next > 0 && next < 1);
    // Keep the subtitle at full opacity until it is removed at the midpoint;
    // a translucent state can make text fail contrast while the reader pauses
    // partway through scrolling. The same threshold that hides it takes it out
    // of reach, so nothing invisible is ever a tab stop.
    subtitleHidden.set(next >= SUBTITLE_HIDDEN_AT);
    syncSubtitle();
  };

  const measure = () => {
    generation += 1;
    const metrics = readMetrics();
    collapseDistance = metrics.collapseDistance;
    onMetrics(metrics);
    writeProgress();
  };

  const scheduleMeasure = () => {
    if (hasMeasureFrame) {
      return;
    }
    hasMeasureFrame = true;
    measureFrame = requestFrame(() => {
      hasMeasureFrame = false;
      measure();
    });
  };

  const handleScroll = () => {
    if (hasScrollFrame) {
      return;
    }
    hasScrollFrame = true;
    scrollFrame = requestFrame(() => {
      hasScrollFrame = false;
      writeProgress();
    });
  };

  const handleQueryChange = () => {
    // The same progress can mean a different band under a new query, so the
    // custom property is written again even if the value has not moved.
    progress.invalidate();
    writeProgress();
  };

  measure();

  scroller.addEventListener("scroll", handleScroll, { passive: true });
  mediaQuery?.addEventListener("change", handleQueryChange);
  disabledQuery?.addEventListener("change", handleQueryChange);

  const ResizeObserverImpl = resolveResizeObserver(resizeObserver);

  let observer: ResizeObserverLike | null = null;
  const removeWindowResize = (() => {
    if (ResizeObserverImpl) {
      observer = new ResizeObserverImpl(scheduleMeasure);
      for (const element of measureElements) {
        if (element) {
          observer.observe(element);
        }
      }
      return undefined;
    }
    if (typeof globalThis.addEventListener !== "function") {
      return undefined;
    }
    const onResize = () => scheduleMeasure();
    globalThis.addEventListener("resize", onResize);
    return () => globalThis.removeEventListener("resize", onResize);
  })();

  return {
    refresh: measure,
    syncSubtitle,
    syncScroll: writeProgress,
    get generation() {
      return generation;
    },
    disconnect: () => {
      scroller.removeEventListener("scroll", handleScroll);
      mediaQuery?.removeEventListener("change", handleQueryChange);
      disabledQuery?.removeEventListener("change", handleQueryChange);
      observer?.disconnect();
      removeWindowResize?.();
      if (hasScrollFrame) {
        cancelFrame(scrollFrame);
      }
      if (hasMeasureFrame) {
        cancelFrame(measureFrame);
      }
    },
  };
}
