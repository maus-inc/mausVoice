import { useLayoutEffect } from "react";

/**
 * Publishes the tallest of `elements`, plus a fixed offset, into a CSS custom
 * property on the document root. A floating surface that must not cover another
 * one reads the property instead of measuring the element itself, so the two
 * never disagree after a reflow. The property returns to `0px` when every
 * element unmounts or the caller disables it, which is what keeps a stale
 * reservation from outliving the surface that asked for it.
 *
 * The tallest element is the answer because the surfaces share one corner
 * column: two docks of different heights reserve the larger of the two. Callers
 * memoise `elements`, so the effect re-runs when a node appears or leaves, and
 * not on every render.
 */
export const usePublishedCssLength = (
  cssVar: string,
  elements: ReadonlyArray<HTMLElement | null>,
  offsetPx: number,
  enabled = true,
) => {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const reset = () => root.style.setProperty(cssVar, "0px");
    const present = elements.filter(
      (element): element is HTMLElement => element !== null,
    );
    if (present.length === 0 || !enabled) {
      reset();
      return;
    }
    const publish = () => {
      const tallest = present.reduce(
        (height, element) => Math.max(height, element.offsetHeight),
        0,
      );
      root.style.setProperty(cssVar, `${tallest + offsetPx}px`);
    };
    // Layout effect, not passive: the first paint must already carry the
    // reservation, or the surface is placed over the bar for one frame.
    publish();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(publish);
    present.forEach((element) => observer?.observe(element));
    return () => {
      observer?.disconnect();
      reset();
    };
  }, [cssVar, elements, offsetPx, enabled]);
};
