import { Box, type SxProps, type Theme } from "@mui/material";
import { useLayoutEffect, type RefObject } from "react";
import headerEdgeGrain from "../../assets/header-edge-grain.png";
import {
  collapsingHeaderDisabledQuery,
  reducedMotionQuery,
} from "../../styles/motion";
import {
  HEADER_EDGE_HEIGHT,
  HEADER_EDGE_VAR,
  headerEdgeVisibility,
} from "./collapsingHeader";

/**
 * The page surface. A sticky band and the soft edge under it both take it from
 * here, so the edge can never read as a differently tinted strip glued to the
 * band.
 */
export const headerBandSurface = (theme: Theme): string =>
  theme.vars?.palette.level0 ?? theme.palette.background.default;

/**
 * The soft edge: the band's own surface, progressively dissolved downward, over
 * a blurred backdrop of the body passing under it.
 *
 * Three parts make the dissolve:
 *
 * - The fill gives up opacity as it goes down, so the filtered backdrop reaches
 *   the screen through it instead of being painted over by a solid surface.
 * - The backdrop filter blurs the body that has sunk under the band.
 * - The mask fades the whole layer out at the bottom, blurred backdrop
 *   included, so the treatment melts into sharp content instead of ending on
 *   the edge of a blur.
 *
 * The fill is solid where it meets the band, because that pixel has to be the
 * band's own surface for the boundary to stop existing as a line.
 *
 * `opacity` is the engine's scroll ramp, not a transition: the scrollbar stays
 * the clock, and nothing here eases or lags.
 *
 * An engine that paints no backdrop filter still gets the dissolve from the
 * fading surface and the mask, over sharp content: never a rectangle, never a
 * fresh hard edge.
 */
const headerEdgeSx: SxProps<Theme> = (theme) => {
  const surface = headerBandSurface(theme);
  return {
    position: "absolute",
    top: "100%",
    left: 0,
    right: 0,
    height: HEADER_EDGE_HEIGHT,
    pointerEvents: "none",
    opacity: `var(${HEADER_EDGE_VAR}, 0)`,
    backgroundImage: `linear-gradient(to bottom, ${surface} 0%, color-mix(in srgb, ${surface} 55%, transparent) 100%)`,
    WebkitBackdropFilter: "blur(16px)",
    backdropFilter: "blur(16px)",
    // Declared prefixed first: WebKit engines take `-webkit-mask-image`, and the
    // standard property follows so a browser that knows both keeps the last one.
    WebkitMaskImage: "linear-gradient(to bottom, black 0%, transparent 100%)",
    maskImage: "linear-gradient(to bottom, black 0%, transparent 100%)",
    // Forced colours replace the surface variable, so the fade would paint a
    // system colour over the first line that passes under the band. The
    // treatment is decoration, and the platform's own boundary is the readable
    // one.
    "@media (forced-colors: active)": { display: "none" },
  };
};

/**
 * Static grain over the fade, so the dissolve carries texture instead of
 * reading as a flat wash. It ramps in and out inside the edge: a texture that
 * started at full strength on the band's lower edge would draw the very line
 * the treatment exists to remove. The tile carries its own calibrated
 * amplitude, so there is no opacity to tune here.
 */
const headerEdgeGrainSx: SxProps<Theme> = {
  position: "absolute",
  inset: 0,
  backgroundImage: `url(${headerEdgeGrain})`,
  backgroundRepeat: "repeat",
  WebkitMaskImage:
    "linear-gradient(to bottom, transparent 0%, black 45%, transparent 100%)",
  maskImage:
    "linear-gradient(to bottom, transparent 0%, black 45%, transparent 100%)",
};

/**
 * The one grain-blur treatment. A sticky band renders it as its last child, so
 * the edge follows the band's geometry and cannot outlive it.
 */
export const HeaderBandEdge = () => (
  <Box aria-hidden data-header-edge="" sx={headerEdgeSx}>
    <Box sx={headerEdgeGrainSx} />
  </Box>
);

const queryList = (query: string): MediaQueryList | null =>
  typeof globalThis.matchMedia === "function"
    ? globalThis.matchMedia(query)
    : null;

/**
 * Drives the edge for a band that the collapsing engine does not own.
 *
 * The Home page keeps the dashboard shell's content box as its scroller, so no
 * `attachCollapsingHeader` runs there. Two things are still needed for the
 * treatment to behave like the collapsing band's: the ramp, which the engine
 * otherwise writes, and the scroller's focus inset, which stops a focused row
 * from parking under the band or inside the edge.
 */
export const useHeaderBandEdge = (bandRef: RefObject<HTMLElement | null>) => {
  useLayoutEffect(() => {
    const band = bandRef.current;
    const scroller = band?.closest<HTMLElement>("[data-maus-scroll-viewport]");
    if (!band || !scroller) {
      return undefined;
    }

    const reducedMotion = queryList(reducedMotionQuery);
    const pinned = queryList(collapsingHeaderDisabledQuery);

    const paintEdge = () => {
      band.style.setProperty(
        HEADER_EDGE_VAR,
        String(
          headerEdgeVisibility(
            scroller.scrollTop,
            reducedMotion?.matches ?? false,
            pinned?.matches ?? false,
          ),
        ),
      );
    };

    const paintInset = () => {
      // The band goes relative in a short window, so it scrolls away and the
      // inset would only shrink the focus-scroll region for nothing.
      scroller.style.scrollPaddingTop =
        pinned?.matches === true
          ? "0px"
          : `${band.offsetHeight + HEADER_EDGE_HEIGHT}px`;
    };

    // A media query is not a scroll event. Reduced motion has to swap the ramp
    // for a flat edge, and the short-window query has to drop the inset, the
    // moment either one changes rather than at the next scroll.
    const onQueryChange = () => {
      paintEdge();
      paintInset();
    };

    const queries = [reducedMotion, pinned].filter(
      (query): query is MediaQueryList => query !== null,
    );

    paintEdge();
    paintInset();
    scroller.addEventListener("scroll", paintEdge, { passive: true });
    for (const query of queries) {
      query.addEventListener("change", onQueryChange);
    }

    const resizeObserver =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(paintInset)
        : null;
    resizeObserver?.observe(band);

    return () => {
      scroller.removeEventListener("scroll", paintEdge);
      for (const query of queries) {
        query.removeEventListener("change", onQueryChange);
      }
      resizeObserver?.disconnect();
      scroller.style.removeProperty("scroll-padding-top");
      band.style.removeProperty(HEADER_EDGE_VAR);
    };
  }, [bandRef]);
};
