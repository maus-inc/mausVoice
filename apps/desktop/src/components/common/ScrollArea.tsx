import { Box, type SxProps, type Theme } from "@mui/material";
import { useReducedMotion } from "framer-motion";
import {
  useCallback,
  useRef,
  type ReactNode,
  type Ref,
  type UIEventHandler,
} from "react";
import { cssTransition } from "../../styles/motion";
import {
  SCROLLBAR_LANE_WIDTH,
  SCROLLBAR_THUMB_WIDTH,
  useOverlayScrollbar,
} from "./overlayScrollbar";

/**
 * A translucent thumb tone derived from the scheme's text colour, so the thumb
 * reads as ink on the light canvas and as a light chip on the dark one without
 * branching on the frozen `palette.mode`. `color-mix` resolves against the
 * `--mui-palette-text-primary` variable, which flips with the colour scheme.
 */
const thumbTone = (theme: Theme, percent: number): string => {
  const primary =
    theme.vars?.palette.text?.primary ?? theme.palette.text.primary;
  return `color-mix(in srgb, ${primary} ${percent}%, transparent)`;
};

export type ScrollAreaProps = {
  children: ReactNode;
  /** Layout for the outer row: flex growth, height, and so on. */
  sx?: SxProps<Theme>;
  /** Padding and flex rules for the scrolling viewport itself. */
  viewportSx?: SxProps<Theme>;
  /** Receives the scrolling element, which is the element that scrolls. */
  viewportRef?: Ref<HTMLDivElement>;
  onScroll?: UIEventHandler<HTMLDivElement>;
  /** Extra string data attributes for the viewport (tests, markers). */
  viewportProps?: Record<string, string>;
  laneWidth?: number;
  hideDelay?: number;
};

/**
 * A page-level scroll container with a quiet, auto-hiding scrollbar.
 *
 * The viewport keeps native scrolling (wheel, keys, touch). The native bar is
 * hidden and a thumb is drawn in a reserved lane beside the content, so the
 * scrollbar never sits on top of the content and the content never reflows
 * when the thumb fades. The lane is reserved only while the content actually
 * overflows, so a short page carries no empty gutter.
 *
 * Interaction follows the desktop convention. The thumb reveals on scroll, on
 * pointer proximity to the lane, and while dragging, and hides after a short
 * idle. The thumb brightens when the pointer enters the lane and again over the
 * thumb.
 */
export const ScrollArea = ({
  children,
  sx,
  viewportSx,
  viewportRef,
  onScroll,
  viewportProps,
  laneWidth = SCROLLBAR_LANE_WIDTH,
  hideDelay,
}: ScrollAreaProps) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const innerViewportRef = useRef<HTMLDivElement>(null);
  const laneRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotion();
  const { scrollable } = useOverlayScrollbar({
    rootRef,
    viewportRef: innerViewportRef,
    laneRef,
    thumbRef,
    hideDelay,
  });

  const setViewportRef = useCallback(
    (node: HTMLDivElement | null) => {
      innerViewportRef.current = node;
      if (typeof viewportRef === "function") {
        viewportRef(node);
      } else if (viewportRef) {
        (viewportRef as { current: HTMLDivElement | null }).current = node;
      }
    },
    [viewportRef],
  );

  return (
    <Box
      ref={rootRef}
      data-maus-scroll-area=""
      data-scrollbar-visible="false"
      data-scrollbar-hover="false"
      data-scrollbar-scrollable={scrollable ? "true" : "false"}
      sx={[
        {
          position: "relative",
          display: "flex",
          flexDirection: "row",
          minWidth: 0,
          minHeight: 0,
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box
        ref={setViewportRef}
        onScroll={onScroll}
        data-maus-scroll-viewport=""
        {...viewportProps}
        sx={[
          {
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            overflowY: "auto",
            overflowX: "hidden",
            scrollbarWidth: "none",
            "&::-webkit-scrollbar": { display: "none", width: 0, height: 0 },
          },
          ...(Array.isArray(viewportSx) ? viewportSx : [viewportSx]),
        ]}
      >
        {children}
      </Box>
      <Box
        ref={laneRef}
        data-maus-scroll-lane=""
        sx={{
          flexShrink: 0,
          alignSelf: "stretch",
          position: "relative",
          overflow: "hidden",
          width: scrollable ? laneWidth : 0,
        }}
      >
        <Box
          ref={thumbRef}
          data-maus-scroll-thumb=""
          sx={(theme) => {
            // The revealed thumb carries the scroll position, so it meets the
            // 3:1 non-text contrast floor. A single mix clears it in both
            // schemes because the panel behind the lane is near-black in dark
            // and near-white in light (measured 4.85:1 and 3.20:1).
            const visible = 50;
            return {
              position: "absolute",
              top: 0,
              left: (laneWidth - SCROLLBAR_THUMB_WIDTH) / 2,
              width: SCROLLBAR_THUMB_WIDTH,
              borderRadius: SCROLLBAR_THUMB_WIDTH / 2,
              backgroundColor: thumbTone(theme, visible),
              opacity: 0,
              pointerEvents: "auto",
              touchAction: "none",
              willChange: "opacity, transform",
              transition: reduceMotion
                ? "none"
                : `${cssTransition("opacity")}, ${cssTransition("background-color")}`,
              '[data-maus-scroll-area][data-scrollbar-visible="true"] &': {
                opacity: 1,
              },
              '[data-maus-scroll-area][data-scrollbar-hover="true"] &': {
                backgroundColor: thumbTone(theme, visible + 12),
              },
              "&:hover": {
                backgroundColor: thumbTone(theme, visible + 18),
              },
            };
          }}
        />
      </Box>
    </Box>
  );
};
