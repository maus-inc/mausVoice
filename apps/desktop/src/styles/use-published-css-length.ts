import { useEffect } from "react";

/**
 * Publishes an element's height, plus a fixed offset, into a CSS custom
 * property on the document root. A floating surface that must not cover
 * another one reads the property instead of measuring the element itself, so
 * the two never disagree after a reflow. The property returns to `0px` when
 * the element unmounts or the caller disables it, which is what keeps a stale
 * reservation from outliving the surface that asked for it.
 */
export const usePublishedCssLength = (
  cssVar: string,
  element: HTMLElement | null,
  offsetPx: number,
  enabled = true,
) => {
  useEffect(() => {
    const root = document.documentElement;
    const reset = () => root.style.setProperty(cssVar, "0px");
    if (!element || !enabled) {
      reset();
      return;
    }
    const publish = () =>
      root.style.setProperty(cssVar, `${element.offsetHeight + offsetPx}px`);
    publish();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(publish);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      reset();
    };
  }, [cssVar, element, offsetPx, enabled]);
};
