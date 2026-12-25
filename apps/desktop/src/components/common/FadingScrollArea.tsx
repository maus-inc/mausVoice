import { Box, type SxProps, type Theme } from "@mui/material";
import {
  type ReactNode,
  type Ref,
  type UIEventHandler,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { cssTransition } from "../../styles/motion";

type FadingScrollAreaProps = {
  fadeHeight?: number;
  children: ReactNode;
  sx?: SxProps<Theme>;
  viewportRef?: Ref<HTMLDivElement>;
  onScroll?: UIEventHandler<HTMLDivElement>;
};

/**
 * A scroll viewport whose top and bottom edges fade in proportion to how far
 * the content has scrolled past them.
 *
 * The fade is written straight to the two overlay nodes inside one animation
 * frame, never through React state. A state update per scroll event re-rendered
 * the viewport and its overlays at the browser's scroll rate, which is exactly
 * the continuous work a scroll handler must not do. The overlays keep their
 * CSS opacity transition, so the direct write still eases.
 */
export const FadingScrollArea = ({
  fadeHeight = 24,
  children,
  sx,
  viewportRef,
  onScroll,
}: FadingScrollAreaProps) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentNodeRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const topFadeRef = useRef<HTMLDivElement | null>(null);
  const bottomFadeRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<number | null>(null);

  const applyFade = useCallback(() => {
    frameRef.current = null;
    const el = scrollRef.current;
    if (!el) return;

    const { scrollTop, scrollHeight, clientHeight } = el;
    const maxScroll = scrollHeight - clientHeight;

    const top = maxScroll <= 0 ? 0 : Math.min(scrollTop / fadeHeight, 1);
    const bottom =
      maxScroll <= 0 ? 0 : Math.min((maxScroll - scrollTop) / fadeHeight, 1);

    if (topFadeRef.current) topFadeRef.current.style.opacity = String(top);
    if (bottomFadeRef.current) {
      bottomFadeRef.current.style.opacity = String(bottom);
    }
  }, [fadeHeight]);

  const scheduleFade = useCallback(() => {
    if (frameRef.current !== null) return;
    if (typeof requestAnimationFrame === "undefined") {
      applyFade();
      return;
    }
    frameRef.current = requestAnimationFrame(applyFade);
  }, [applyFade]);

  const reconnectObserver = useCallback(() => {
    observerRef.current?.disconnect();
    observerRef.current = null;

    if (typeof ResizeObserver === "undefined") return;

    const viewportNode = scrollRef.current;
    const contentNode = contentNodeRef.current;
    if (!viewportNode || !contentNode) return;

    const observer = new ResizeObserver(scheduleFade);
    observer.observe(viewportNode);
    observer.observe(contentNode);
    observerRef.current = observer;
    scheduleFade();
  }, [scheduleFade]);

  const viewportRefCallback = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node;
      if (typeof viewportRef === "function") {
        viewportRef(node);
      } else if (viewportRef) {
        (viewportRef as { current: HTMLDivElement | null }).current = node;
      }
      reconnectObserver();
    },
    [reconnectObserver, viewportRef],
  );

  const contentRefCallback = useCallback(
    (node: HTMLDivElement | null) => {
      contentNodeRef.current = node;
      reconnectObserver();
    },
    [reconnectObserver],
  );

  const handleScroll = useCallback<UIEventHandler<HTMLDivElement>>(
    (event) => {
      scheduleFade();
      onScroll?.(event);
    },
    [onScroll, scheduleFade],
  );

  useEffect(() => {
    return () => {
      observerRef.current?.disconnect();
      if (frameRef.current !== null) {
        if (typeof cancelAnimationFrame !== "undefined") {
          cancelAnimationFrame(frameRef.current);
        }
        frameRef.current = null;
      }
    };
  }, []);

  const fadeSx = {
    position: "absolute",
    left: 0,
    right: 0,
    height: fadeHeight,
    zIndex: 1,
    pointerEvents: "none",
    opacity: 0,
    transition: cssTransition("opacity"),
  } as const;

  return (
    <Box sx={{ flexGrow: 1, position: "relative", overflow: "hidden" }}>
      <Box
        ref={topFadeRef}
        data-testid="fading-scroll-top"
        sx={{
          ...fadeSx,
          top: 0,
          background: (theme) =>
            `linear-gradient(${theme.vars?.palette.level1}, transparent)`,
        }}
      />
      <Box
        ref={viewportRefCallback}
        data-testid="fading-scroll-viewport"
        onScroll={handleScroll}
        sx={{ height: "100%", overflowY: "auto", ...sx }}
      >
        <Box ref={contentRefCallback} sx={{ minHeight: "100%" }}>
          {children}
        </Box>
      </Box>
      <Box
        ref={bottomFadeRef}
        data-testid="fading-scroll-bottom"
        sx={{
          ...fadeSx,
          bottom: 0,
          background: (theme) =>
            `linear-gradient(transparent, ${theme.vars?.palette.level1})`,
        }}
      />
    </Box>
  );
};
