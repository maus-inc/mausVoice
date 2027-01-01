import {
  Box,
  Container,
  Stack,
  Typography,
  type BoxProps,
  type ContainerProps,
  type SxProps,
  type Theme,
} from "@mui/material";
import type { SystemStyleObject } from "@mui/system";
import headerEdgeGrain from "../../assets/header-edge-grain.png";
import { collapsingHeaderDisabledQuery } from "../../styles/motion";
import {
  tipStackInset,
  tipStackInsetPadding,
} from "../../styles/tip-stack-inset";
import { containerQuery } from "../../styles/viewport";
import { ScrollArea } from "./ScrollArea";
import { SCROLLBAR_LANE_WIDTH } from "./overlayScrollbar";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  COLLAPSE_ANIM_ATTR,
  COLLAPSING_ATTR,
  HEADER_EDGE_HEIGHT,
  HEADER_EDGE_VAR,
  SUBTITLE_HIDDEN_ATTR,
  INITIAL_HEADER_METRICS,
  attachCollapsingHeader,
  collapseSpacerExpr,
  headerHeightExpr,
  measureHeaderMetrics,
  sameHeaderMetrics,
  titleHeightExpr,
  titleScaleRange,
  type CollapsingHeaderHandle,
  type HeaderMetrics,
} from "./collapsingHeader";

type BandContainerProps = Omit<ContainerProps, "children" | "sx"> & {
  sx?: SystemStyleObject<Theme>;
};

export type CollapsingHeaderPageProps = Omit<
  BoxProps,
  "title" | "children" | "sx"
> & {
  /** The page name: an `h1` at `h4` expanded, shrunk to `h5` once collapsed. */
  title: ReactNode;
  /**
   * A line under the title. Fades and scales away as the header collapses.
   * Pass no subtitle rather than an element that renders nothing: the band
   * is measured with whatever it is given, and an empty node still counts.
   * The hidden measure clone mounts it a second time, so keep it to text.
   */
  subtitle?: ReactNode;
  /** A control on the title row that stays put while the header collapses. */
  action?: ReactNode;
  /** Stack the action below the title when the header container is narrow. */
  wrapHeaderAction?: boolean;
  subtitleSx?: SystemStyleObject<Theme>;
  /** Props for the band's inner container. The measure clones share them. */
  headerContainerProps?: BandContainerProps;
  /**
   * The pane returns to its top whenever this value changes to a non-null
   * value. A persistent shell that swaps its page in place passes the page
   * identity, and `null` while an anchor owns the scroll destination.
   */
  resetKey?: string | null;
  /** The page body, scrolled under the band. Callers own its width and gutters. */
  children: ReactNode;
};

const rootSx: SxProps<Theme> = {
  position: "relative",
  flexGrow: 1,
  display: "flex",
  flexDirection: "column",
  height: "100%",
  overflow: "hidden",
};

const titleRowSx: SxProps<Theme> = {
  alignItems: "flex-start",
  justifyContent: "space-between",
};

const titleTypographySx: SxProps<Theme> = {
  fontWeight: 700,
  display: "block",
};

/**
 * The page surface. The band and the soft edge under it both take it from
 * here, so the edge can never read as a differently tinted strip glued to the
 * band.
 */
const bandSurface = (theme: Theme): string =>
  theme.vars?.palette.level0 ?? theme.palette.background.default;

/**
 * The band's own contents stay clipped to the measured band, and the soft edge
 * paints outside it, so the clip lives on this box rather than on the sticky
 * band. `height: 100%` against the band's measured height clips; against the
 * band's first-paint `auto` height it stays content-sized, so the header is
 * never hidden before the clones have been measured.
 */
const bandClipSx: SxProps<Theme> = {
  height: "100%",
  overflow: "hidden",
  overflowAnchor: "none",
};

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
  const surface = bandSurface(theme);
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

const measureRootSx: SxProps<Theme> = {
  position: "absolute",
  top: 0,
  left: 0,
  // Match the scrolling viewport: full width while the content fits, and
  // narrower by the reserved lane only while it overflows, so a title near a
  // wrap boundary measures the same number of lines the visible header shows.
  width: "100%",
  [`[data-maus-scroll-area][data-scrollbar-scrollable="true"] ~ &`]: {
    width: `calc(100% - ${SCROLLBAR_LANE_WIDTH}px)`,
  },
  // Visibility keeps the clones out of the tab order and hit testing, but a
  // descendant may set itself visible again, as the 3D keycap legend does.
  // Opacity groups the whole subtree at nothing, so nothing in here paints.
  visibility: "hidden",
  opacity: 0,
  pointerEvents: "none",
  overflow: "hidden",
};

const expandedBandPadding: SystemStyleObject<Theme> = { pt: 1, pb: 4 };
const collapsedBandPadding: SystemStyleObject<Theme> = { pt: 1, pb: 1 };
/**
 * A clone's line height in px, so a wrapped title can be read per line. A
 * computed line height is px in every engine that draws the band; anything
 * else, such as `normal` or a bare multiplier, is not a length to divide by.
 */
const lineHeightOf = (element: HTMLElement): number | undefined => {
  const lineHeight = getComputedStyle(element).lineHeight;
  return lineHeight.endsWith("px") ? Number.parseFloat(lineHeight) : undefined;
};

/**
 * A page whose caption title shrinks and sticks to the top as the page
 * scrolls under it, so the page keeps its name in view without spending the
 * whole header on it.
 *
 * The page owns its scroll. A scroller that also carries other routes cannot
 * host the band, because the band must be the first thing in the scrollport
 * and the only sticky thing in it. The body is the caller's: list pages wrap
 * their rows, Settings has no gutter.
 *
 * The visible title is the collapsed `h5`, scaled up to the `h4` size. The two
 * header sizes come from hidden clones of the band, measured once and on
 * resize, so the collapse never measures the element it is animating.
 *
 * The scroller's `scroll-padding-top` tracks the band, which keeps keyboard
 * focus and `scrollIntoView` from parking a row underneath it.
 *
 * See `collapsingHeader.ts` for the scroll-to-progress mapping.
 */

/**
 * Attaches the collapse engine to the scroller and keeps the measured band
 * sizes in state. `resetKey` returns the pane to its top when it changes;
 * `hasSubtitle` tells it when the subtitle mounts or leaves, so the engine
 * can apply the hidden state to the node that is there now. Returns the refs
 * the measure clones and the scroller take and the metrics the band's
 * `calc()` rules are built from.
 */
const useCollapsingHeader = ({
  resetKey,
  hasSubtitle,
}: {
  resetKey: string | null | undefined;
  hasSubtitle: boolean;
}) => {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const subtitleRef = useRef<HTMLDivElement>(null);
  const expandedHeaderMeasureRef = useRef<HTMLDivElement>(null);
  const collapsedHeaderMeasureRef = useRef<HTMLDivElement>(null);
  const expandedTitleMeasureRef = useRef<HTMLSpanElement>(null);
  const collapsedTitleMeasureRef = useRef<HTMLSpanElement>(null);
  const [headerMetrics, setHeaderMetrics] = useState<HeaderMetrics>(
    INITIAL_HEADER_METRICS,
  );
  const collapseRef = useRef<CollapsingHeaderHandle | null>(null);
  const lastMeasureGenerationRef = useRef(0);
  const previousResetKeyRef = useRef(resetKey);
  const hasResizeObserver = typeof ResizeObserver !== "undefined";

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const expandedHeader = expandedHeaderMeasureRef.current;
    const collapsedHeader = collapsedHeaderMeasureRef.current;
    const expandedTitle = expandedTitleMeasureRef.current;
    const collapsedTitle = collapsedTitleMeasureRef.current;
    if (
      !scroller ||
      !expandedHeader ||
      !collapsedHeader ||
      !expandedTitle ||
      !collapsedTitle
    ) {
      return;
    }

    const handle = attachCollapsingHeader({
      scroller,
      readSubtitle: () => subtitleRef.current,
      measureElements: [
        expandedHeader,
        collapsedHeader,
        expandedTitle,
        collapsedTitle,
      ],
      readMetrics: () =>
        measureHeaderMetrics({
          expandedHeader: expandedHeader.getBoundingClientRect().height,
          collapsedHeader: collapsedHeader.getBoundingClientRect().height,
          expandedTitle: expandedTitle.getBoundingClientRect().height,
          collapsedTitle: collapsedTitle.getBoundingClientRect().height,
          expandedTitleLineHeight: lineHeightOf(expandedTitle),
          collapsedTitleLineHeight: lineHeightOf(collapsedTitle),
        }),
      onMetrics: (next) => {
        setHeaderMetrics((current) =>
          sameHeaderMetrics(current, next) ? current : next,
        );
      },
    });
    collapseRef.current = handle;
    return () => {
      handle.disconnect();
      if (collapseRef.current === handle) {
        collapseRef.current = null;
      }
    };
  }, []);

  // No ResizeObserver: re-measure after commits that attach did not already
  // measure (prop/content changes). Skip if attach or a window-resize
  // listener just ran measure — otherwise mount and resize double-read.
  useLayoutEffect(() => {
    if (hasResizeObserver) {
      return;
    }
    const handle = collapseRef.current;
    if (!handle) {
      return;
    }
    if (handle.generation === lastMeasureGenerationRef.current) {
      handle.refresh();
    }
    lastMeasureGenerationRef.current = handle.generation;
  });

  // The subtitle is rendered conditionally, so a commit can mount or replace
  // it while the band is collapsed, with no scroll to follow and let the
  // engine see the new node. Re-apply the state it mounts into.
  useLayoutEffect(() => {
    collapseRef.current?.syncSubtitle();
  }, [hasSubtitle]);

  useLayoutEffect(() => {
    const previous = previousResetKeyRef.current;
    previousResetKeyRef.current = resetKey;
    if (resetKey === null || resetKey === previous) {
      return;
    }
    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = 0;
    }
    // The scroll event for that move lands on the next frame, so write the
    // state for the position the pane is at now. Otherwise the first painted
    // frame of a new page keeps the old page's collapse and edge.
    collapseRef.current?.syncScroll();
  }, [resetKey]);

  return {
    refs: {
      scroller: scrollerRef,
      subtitle: subtitleRef,
      expandedHeader: expandedHeaderMeasureRef,
      collapsedHeader: collapsedHeaderMeasureRef,
      expandedTitle: expandedTitleMeasureRef,
      collapsedTitle: collapsedTitleMeasureRef,
    },
    metrics: headerMetrics,
  };
};

export function CollapsingHeaderPage({
  title,
  subtitle,
  action,
  wrapHeaderAction = false,
  subtitleSx,
  headerContainerProps,
  resetKey,
  children,
  ...rootProps
}: CollapsingHeaderPageProps) {
  // One rule for whether a subtitle is mounted, read by the hook that syncs
  // it and by the two places that render it, so they can never disagree.
  const hasSubtitle = Boolean(subtitle);
  const { refs, metrics } = useCollapsingHeader({ resetKey, hasSubtitle });

  const scaleRange = titleScaleRange(metrics.titleScale);
  const headerHeight = headerHeightExpr(metrics);
  const scrollInset = headerHeightExpr(metrics, HEADER_EDGE_HEIGHT);
  const titleHeight = titleHeightExpr(metrics);
  const collapseSpacer = collapseSpacerExpr(metrics.collapseDistance);
  // MUI's Container defaults to `lg`; the list pages this shell came from
  // centre their header at `sm`, so that stays the default.
  const { sx: headerContainerSx, ...headerContainerRest } =
    headerContainerProps ?? {};
  const bandContainerProps: Omit<ContainerProps, "children" | "sx"> = {
    maxWidth: "sm",
    ...headerContainerRest,
  };
  const containerSx = wrapHeaderAction
    ? { containerType: "inline-size" as const }
    : {};
  const expandedBandSx = {
    ...expandedBandPadding,
    ...headerContainerSx,
    ...containerSx,
  };
  const collapsedBandSx = {
    ...collapsedBandPadding,
    ...headerContainerSx,
    ...containerSx,
  };
  const rowSx: SxProps<Theme> = wrapHeaderAction
    ? {
        ...titleRowSx,
        [containerQuery(460)]: {
          flexDirection: "column",
          "& > :first-of-type": { flex: "none", width: "100%" },
        },
      }
    : titleRowSx;

  return (
    <Box {...rootProps} data-collapsing-header-page="" sx={rootSx}>
      <ScrollArea
        sx={{ flex: 1 }}
        viewportRef={refs.scroller}
        viewportProps={{ "data-collapsing-header-scroller": "" }}
        viewportSx={{
          "--p": 0,
          [HEADER_EDGE_VAR]: 0,
          ...tipStackInsetPadding(),
          // A tall expanded header can cover every focused row in a short
          // window. In that case, let it scroll away instead of shrinking
          // and sticking over the page.
          [`@media ${collapsingHeaderDisabledQuery}`]: {
            "--p": "0 !important",
            scrollPaddingTop: 0,
            // A fixed inset can exceed the scrollport when a tip is shown.
            scrollPaddingBottom: `calc(min(80px, 50%) + ${tipStackInset})`,
          },
          flex: 1,
          overflowY: "auto",
          overflowX: "hidden",
          overscrollBehavior: "contain",
          // Focus scrolling and scrollIntoView stop below the band at every
          // collapse state, the same expression the band's height uses, plus
          // the soft edge: a row parked at the band's own edge would sit
          // inside the treatment with its focus ring washed out.
          scrollPaddingTop: scrollInset,
          // The band's height is a function of this pane's scroll offset, so
          // scroll anchoring has nothing stable to hold: it reads the band's
          // own shrink as a content shift and drags the pane back to the top,
          // which makes the pane unscrollable. It stays off for the whole
          // range the band can collapse through, not only while it is
          // mid-collapse, because the first step out of either end is the one
          // that gets absorbed.
          ...(metrics.collapseDistance > 0 ? { overflowAnchor: "none" } : {}),
          [`&[${COLLAPSING_ATTR}] [${COLLAPSE_ANIM_ATTR}]`]: {
            willChange: "transform, opacity",
          },
          // Clipped and transparent is not the same as gone: the engine marks
          // the subtitle inert at the same threshold, and this takes it out
          // of the pointer, so nothing invisible can be clicked. The
          // descendant combinator survives only in the universal form here.
          [`&[${SUBTITLE_HIDDEN_ATTR}] *`]: {
            "&[data-subtitle]": {
              opacity: 0,
            },
            "&[data-subtitle], &[data-subtitle] *": {
              pointerEvents: "none",
            },
          },
        }}
      >
        <Box
          sx={(theme) => ({
            // The page canvas is `level0`, so the sticky band must sit on the
            // same tier or it reads as an off-colour seam over the page.
            backgroundColor: bandSurface(theme),
            position: "sticky",
            [`@media ${collapsingHeaderDisabledQuery}`]: {
              position: "relative",
            },
            top: 0,
            zIndex: theme.zIndex.appBar,
            height: headerHeight,
            // Deliberately not `overflow: hidden`. The band's own contents are
            // clipped by `bandClipSx`, which leaves the soft edge below the
            // band free to paint over the body it is dissolving.
            overflowAnchor: "none",
            // The scroller reserves the sticky band for list rows. Cancel
            // that inset only for controls in the band itself: restoring
            // focus there must not scroll the page back to its beginning.
            "& :is(button, input, select, textarea, a[href], [tabindex])": {
              scrollMarginTop: `calc(0px - ${scrollInset})`,
              [`@media ${collapsingHeaderDisabledQuery}`]: {
                scrollMarginTop: 0,
              },
            },
          })}
        >
          <Box sx={bandClipSx}>
            <Container {...bandContainerProps} sx={expandedBandSx}>
              <Stack spacing={1.5}>
                <Stack
                  direction="row"
                  spacing={2}
                  useFlexGap={wrapHeaderAction}
                  sx={rowSx}
                >
                  <Box sx={{ height: titleHeight, flex: 1, minWidth: 0 }}>
                    <Typography
                      component="h1"
                      variant="h5"
                      {...{ [COLLAPSE_ANIM_ATTR]: "" }}
                      sx={{
                        ...titleTypographySx,
                        transformOrigin: "top left",
                        transform: `scale(calc(1 + ${scaleRange} * (1 - var(--p, 0))))`,
                      }}
                    >
                      {title}
                    </Typography>
                  </Box>
                  {action}
                </Stack>
                {hasSubtitle ? (
                  <Typography
                    ref={refs.subtitle}
                    data-subtitle=""
                    variant="subtitle1"
                    component="div"
                    {...{ [COLLAPSE_ANIM_ATTR]: "" }}
                    sx={{
                      color: "text.secondary",
                      ...subtitleSx,
                      opacity: "clamp(0, calc(1 - var(--p, 0) * 2), 1)",
                      transformOrigin: "top left",
                      transform:
                        "scale(calc(1 - 0.1 * var(--p, 0))) translateY(calc(-4px * var(--p, 0)))",
                    }}
                  >
                    {subtitle}
                  </Typography>
                ) : null}
              </Stack>
            </Container>
          </Box>
          <Box aria-hidden data-header-edge="" sx={headerEdgeSx}>
            <Box sx={headerEdgeGrainSx} />
          </Box>
        </Box>
        {children}
        {collapseSpacer ? (
          <Box
            aria-hidden
            // Grows by the same amount the sticky header shrinks so
            // scrollHeight stays constant. Without this, mid-collapse
            // scrollTop is re-clamped and --p oscillates.
            sx={{
              height: collapseSpacer,
              flexShrink: 0,
              pointerEvents: "none",
              overflowAnchor: "none",
            }}
          />
        ) : null}
      </ScrollArea>
      <Box aria-hidden data-header-measure="" sx={measureRootSx}>
        <Container
          {...bandContainerProps}
          ref={refs.expandedHeader}
          sx={expandedBandSx}
        >
          <Stack spacing={1.5}>
            <Stack
              direction="row"
              spacing={2}
              useFlexGap={wrapHeaderAction}
              sx={rowSx}
            >
              <Typography
                component="span"
                ref={refs.expandedTitle}
                variant="h4"
                sx={titleTypographySx}
              >
                {title}
              </Typography>
              {action}
            </Stack>
            {hasSubtitle ? (
              <Typography
                variant="subtitle1"
                component="div"
                sx={{ color: "text.secondary", ...subtitleSx }}
              >
                {subtitle}
              </Typography>
            ) : null}
          </Stack>
        </Container>
        <Container
          {...bandContainerProps}
          ref={refs.collapsedHeader}
          sx={collapsedBandSx}
        >
          <Stack
            direction="row"
            spacing={2}
            useFlexGap={wrapHeaderAction}
            sx={rowSx}
          >
            <Typography
              component="span"
              ref={refs.collapsedTitle}
              variant="h5"
              sx={titleTypographySx}
            >
              {title}
            </Typography>
            {action}
          </Stack>
        </Container>
      </Box>
    </Box>
  );
}
