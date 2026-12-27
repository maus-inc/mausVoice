import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

/** Width of the reserved scrollbar lane; wider than the old 10px webkit bar so the thumb has room. */
export const SCROLLBAR_LANE_WIDTH = 12;
export const SCROLLBAR_THUMB_WIDTH = 6;
/** A thumb shorter than this is hard to grab, so it never shrinks past it. */
export const SCROLLBAR_MIN_THUMB_HEIGHT = 28;
/** Idle time before a revealed scrollbar fades out again. */
const SCROLLBAR_HIDE_DELAY_MS = 1000;
/** Delay before content mutations are re-measured, so streaming does not thrash layout. */
const CONTENT_RECHECK_MS = 120;

export type ThumbGeometry = {
  height: number;
  offset: number;
};

/**
 * Maps the viewport's scroll position to the thumb's height and vertical
 * offset inside a track. Pure, so the mapping is testable without layout.
 *
 * `trackHeight` is the visible scroll area (the lane's client height). The
 * thumb keeps the viewport-to-content ratio, floors at `minThumb`, and its
 * offset sweeps the leftover track so the thumb never leaves the lane.
 */
export const computeThumbGeometry = ({
  scrollTop,
  scrollHeight,
  clientHeight,
  trackHeight,
  minThumb = SCROLLBAR_MIN_THUMB_HEIGHT,
}: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  trackHeight: number;
  minThumb?: number;
}): ThumbGeometry => {
  if (clientHeight <= 0 || trackHeight <= 0 || scrollHeight <= clientHeight) {
    return { height: 0, offset: 0 };
  }
  const ratio = clientHeight / scrollHeight;
  const thumbHeight = Math.min(
    trackHeight,
    Math.max(minThumb, trackHeight * ratio),
  );
  const maxScroll = scrollHeight - clientHeight;
  const maxOffset = trackHeight - thumbHeight;
  const progress = maxScroll > 0 ? scrollTop / maxScroll : 0;
  const clamped = Math.min(1, Math.max(0, progress));
  return {
    height: Math.round(thumbHeight),
    offset: Math.round(clamped * maxOffset),
  };
};

const now = (): number =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

const scheduleFrame = (callback: () => void): number => {
  if (typeof requestAnimationFrame === "function") {
    return requestAnimationFrame(callback);
  }
  return setTimeout(callback, 16) as unknown as number;
};

const cancelFrame = (handle: number): void => {
  if (typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(handle);
    return;
  }
  clearTimeout(handle);
};

type OverlayScrollbarOptions = {
  rootRef: RefObject<HTMLDivElement | null>;
  viewportRef: RefObject<HTMLDivElement | null>;
  laneRef: RefObject<HTMLDivElement | null>;
  thumbRef: RefObject<HTMLDivElement | null>;
  hideDelay?: number;
};

/**
 * Drives one page-level scrollbar: hides the native bar, paints an overlay
 * thumb, and runs the reveal/hover/drag state machine. The viewport keeps
 * native scrolling (wheel, keys, touch); this only draws and maps the thumb.
 *
 * Visibility and hover are written to `data-*` attributes on the root rather
 * than React state, so scrolling never re-renders. The one piece of state is
 * `scrollable`, which reserves the lane only while the content overflows.
 *
 * Returns `scrollable` so the caller can size the reserved lane. A lane that
 * collapsed to zero when the content fits keeps a short page from carrying an
 * empty gutter, and because content can only grow into overflow, the value
 * cannot oscillate.
 */
export const useOverlayScrollbar = ({
  rootRef,
  viewportRef,
  laneRef,
  thumbRef,
  hideDelay = SCROLLBAR_HIDE_DELAY_MS,
}: OverlayScrollbarOptions): { scrollable: boolean } => {
  // Start with no lane reserved. The layout effect below runs before paint, so
  // an overflowing page gets its lane without a visible shift, while a page
  // that fits never shows one. Starting reserved made the first measure run
  // against content already narrowed by the lane width, which could keep the
  // lane for content that only overflows because of it (#539).
  const [scrollable, setScrollable] = useState(false);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const lane = laneRef.current;
    if (!viewport || !lane) return;
    setScrollable(
      viewport.scrollHeight > viewport.clientHeight + 1 &&
        lane.clientHeight > 0,
    );
  }, [laneRef, viewportRef]);

  useEffect(() => {
    const root = rootRef.current;
    const viewport = viewportRef.current;
    const lane = laneRef.current;
    const thumb = thumbRef.current;
    if (!root || !viewport || !lane || !thumb) {
      return;
    }

    let hideTimer: number | undefined;
    let frame: number | undefined;
    let hovering = false;
    let dragging = false;
    let lastScrollAt = 0;

    const setVisible = (visible: boolean) => {
      root.dataset.scrollbarVisible = visible ? "true" : "false";
    };

    const measure = (): boolean => {
      const { scrollTop, scrollHeight, clientHeight } = viewport;
      const trackHeight = lane.clientHeight;
      const overflowing = scrollHeight > clientHeight + 1 && trackHeight > 0;
      setScrollable((current) =>
        current === overflowing ? current : overflowing,
      );
      if (!overflowing) {
        thumb.style.height = "0px";
        setVisible(false);
        return false;
      }
      const geometry = computeThumbGeometry({
        scrollTop,
        scrollHeight,
        clientHeight,
        trackHeight,
      });
      thumb.style.height = `${geometry.height}px`;
      thumb.style.transform = `translateY(${geometry.offset}px)`;
      return true;
    };

    const hide = () => {
      if (hovering || dragging) return;
      setVisible(false);
    };

    const armHide = () => {
      if (hideTimer !== undefined) window.clearTimeout(hideTimer);
      if (hovering || dragging) return;
      hideTimer = window.setTimeout(hide, hideDelay);
    };

    const reveal = () => {
      if (!measure()) return;
      lastScrollAt = now();
      setVisible(true);
      armHide();
    };

    const onScroll = () => {
      // A scroll that lands in the same frame as the last one keeps the thumb
      // following without queueing extra frames.
      if (frame !== undefined) return;
      frame = scheduleFrame(() => {
        frame = undefined;
        if (measure()) setVisible(true);
        lastScrollAt = now();
        armHide();
      });
    };

    const onLaneEnter = () => {
      hovering = true;
      root.dataset.scrollbarHover = "true";
      reveal();
    };

    const onLaneLeave = () => {
      hovering = false;
      root.dataset.scrollbarHover = "false";
      armHide();
    };

    const onLanePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (!measure()) return;
      setVisible(true);
      // A press on the thumb itself is handled by the thumb's own handler.
      if (event.target !== lane) return;
      event.preventDefault();
      const rect = lane.getBoundingClientRect();
      const pointerY = event.clientY - rect.top;
      const { height, offset } = computeThumbGeometry({
        scrollTop: viewport.scrollTop,
        scrollHeight: viewport.scrollHeight,
        clientHeight: viewport.clientHeight,
        trackHeight: lane.clientHeight,
      });
      const page = viewport.clientHeight;
      if (pointerY < offset) {
        viewport.scrollTop -= page;
      } else if (pointerY > offset + height) {
        viewport.scrollTop += page;
      }
      armHide();
    };

    const onThumbPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (!measure()) return;
      dragging = true;
      root.dataset.scrollbarHover = "true";
      setVisible(true);
      thumb.setPointerCapture(event.pointerId);

      const startY = event.clientY;
      const startScroll = viewport.scrollTop;

      const onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== event.pointerId) return;
        const delta = moveEvent.clientY - startY;
        // Re-read the range each move so content that grows mid-drag stays
        // reachable; with a stable range this is the same mapping as at start.
        const { height } = computeThumbGeometry({
          scrollTop: viewport.scrollTop,
          scrollHeight: viewport.scrollHeight,
          clientHeight: viewport.clientHeight,
          trackHeight: lane.clientHeight,
        });
        const maxOffset = lane.clientHeight - height;
        const maxScroll = viewport.scrollHeight - viewport.clientHeight;
        const ratio = maxOffset > 0 ? delta / maxOffset : 0;
        const next = startScroll + ratio * maxScroll;
        viewport.scrollTop = Math.min(maxScroll, Math.max(0, next));
      };

      const finish = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== event.pointerId) return;
        dragging = false;
        thumb.removeEventListener("pointermove", onMove);
        thumb.removeEventListener("pointerup", finish);
        thumb.removeEventListener("pointercancel", finish);
        if (thumb.hasPointerCapture(event.pointerId)) {
          thumb.releasePointerCapture(event.pointerId);
        }
        armHide();
      };

      thumb.addEventListener("pointermove", onMove);
      thumb.addEventListener("pointerup", finish);
      thumb.addEventListener("pointercancel", finish);
    };

    const onLaneWheel = (event: WheelEvent) => {
      const page = viewport.clientHeight;
      // Wheel deltaMode: 1 is lines, 2 is pages, anything else is pixels.
      let delta = event.deltaY;
      if (event.deltaMode === 1) delta = event.deltaY * 16;
      else if (event.deltaMode === 2) delta = event.deltaY * page;
      if (delta === 0) return;
      event.preventDefault();
      viewport.scrollTop += delta;
    };

    viewport.addEventListener("scroll", onScroll, { passive: true });
    lane.addEventListener("wheel", onLaneWheel, { passive: false });
    lane.addEventListener("pointerenter", onLaneEnter);
    lane.addEventListener("pointerleave", onLaneLeave);
    lane.addEventListener("pointerdown", onLanePointerDown);
    thumb.addEventListener("pointerdown", onThumbPointerDown);

    let resizeObserver: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        if (!measure()) return;
        if (lastScrollAt > 0 && now() - lastScrollAt < hideDelay) {
          setVisible(true);
          armHide();
        }
      });
      resizeObserver.observe(viewport);
      const content = viewport.firstElementChild;
      if (content) resizeObserver.observe(content);
    }

    // Content that grows inside a later child does not resize the observed
    // first child, so re-measure on DOM changes, debounced so a streaming pane
    // does not force a layout read on every token.
    let mutationTimer: number | undefined;
    let mutationObserver: MutationObserver | undefined;
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        if (mutationTimer !== undefined) return;
        mutationTimer = window.setTimeout(() => {
          mutationTimer = undefined;
          if (!measure()) return;
          if (lastScrollAt > 0 && now() - lastScrollAt < hideDelay) {
            setVisible(true);
            armHide();
          }
        }, CONTENT_RECHECK_MS);
      });
      mutationObserver.observe(viewport, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    }

    const initialFrame = scheduleFrame(() => {
      measure();
    });

    return () => {
      cancelFrame(initialFrame);
      if (frame !== undefined) cancelFrame(frame);
      if (hideTimer !== undefined) window.clearTimeout(hideTimer);
      if (mutationTimer !== undefined) window.clearTimeout(mutationTimer);
      viewport.removeEventListener("scroll", onScroll);
      lane.removeEventListener("pointerenter", onLaneEnter);
      lane.removeEventListener("pointerleave", onLaneLeave);
      lane.removeEventListener("pointerdown", onLanePointerDown);
      lane.removeEventListener("wheel", onLaneWheel);
      thumb.removeEventListener("pointerdown", onThumbPointerDown);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [hideDelay, laneRef, rootRef, thumbRef, viewportRef]);

  return { scrollable };
};
