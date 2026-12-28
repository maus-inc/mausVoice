import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { hasNativeWindow } from "../../utils/env.utils";

/**
 * Bridge to the native maximize-cell overlay.
 *
 * Windows 11 draws the Snap Layouts flyout for whatever window answers
 * `HTMAXBUTTON` in `WM_NCHITTEST`. A WebView2 host cannot answer for a piece of
 * its own document, so `platform::window_chrome` parents a transparent native
 * child window over the maximize cell. That child owns the pointer while it is
 * over the cell, so the webview never sees a hover or a click there. These
 * events are how the cell still looks and behaves like the other two.
 */
const CAPTION_MAXIMIZE_HOVER_EVENT = "caption-maximize-hover";
const CAPTION_MAXIMIZE_PRESS_EVENT = "caption-maximize-press";
const CAPTION_MAXIMIZE_CLICK_EVENT = "caption-maximize-click";

/** Command that tells the native overlay where the maximize cell is. */
const SET_MAXIMIZE_HIT_RECT_COMMAND = "window_chrome_set_maximize_hit_rect";

export type CaptionCellState = "rest" | "hover" | "pressed";

const REST: CaptionCellState = "rest";

/**
 * Hover and press state for the maximize cell, reported by the native overlay.
 *
 * The listeners are bound once per enablement change and released on the way
 * out, including a `listen` that resolves after the effect has already been
 * torn down, which is the case a `useEffect` cleanup cannot see on its own.
 */
export const useNativeMaximizeButton = ({
  enabled,
  onActivate,
}: {
  enabled: boolean;
  onActivate: () => void;
}): CaptionCellState => {
  const [state, setState] = useState<CaptionCellState>(REST);
  // The listener closes over the first render's callback otherwise, and
  // `onActivate` is rebuilt whenever the optimistic maximize state changes.
  const activateRef = useRef(onActivate);
  activateRef.current = onActivate;

  useEffect(() => {
    if (!enabled || !hasNativeWindow()) {
      setState(REST);
      return;
    }
    let canceled = false;
    const unlisteners: Array<() => void> = [];
    const bind = (event: string, apply: (payload: boolean) => void) => {
      listen<boolean>(event, ({ payload }) => {
        if (!canceled) apply(payload);
      })
        .then((unlisten) => {
          if (canceled) unlisten();
          else unlisteners.push(unlisten);
        })
        .catch(() => undefined);
    };
    bind(CAPTION_MAXIMIZE_HOVER_EVENT, (hover) =>
      setState((current) => {
        if (!hover) return REST;
        return current === "pressed" ? current : "hover";
      }),
    );
    bind(CAPTION_MAXIMIZE_PRESS_EVENT, (pressed) =>
      setState((current) =>
        pressed ? "pressed" : current === "pressed" ? "hover" : current,
      ),
    );
    bind(CAPTION_MAXIMIZE_CLICK_EVENT, () => activateRef.current());

    return () => {
      canceled = true;
      for (const unlisten of unlisteners.splice(0)) unlisten();
    };
  }, [enabled]);

  return state;
};

const ROUND = (value: number): number => Math.round(value);

/**
 * Reports the maximize cell's position to the native overlay.
 *
 * The overlay is a real window, so it has to be moved whenever the cell moves,
 * and the cell is anchored to the bar's right edge, so it moves exactly when the
 * bar changes width. One `ResizeObserver` on the bar covers a resize drag, the
 * density change and the wordmark hiding in one place, and the rect is compared
 * before it is sent so a drag does not stream a message per tick.
 */
export const useMaximizeHitRect = ({
  enabled,
  barRef,
  cellRef,
}: {
  enabled: boolean;
  barRef: React.RefObject<HTMLElement | null>;
  cellRef: React.RefObject<HTMLElement | null>;
}): void => {
  useEffect(() => {
    if (!enabled || !hasNativeWindow()) return;
    const bar = barRef.current;
    const cell = cellRef.current;
    if (!bar || !cell) return;
    let lastSent = "";
    let inFlight: string | null = null;
    const report = (rect: DOMRect | null) => {
      // A zero-sized cell is one that has not been laid out yet, and an overlay
      // sized to it would be an invisible window that still swallows clicks.
      const sized = rect !== null && rect.width > 0 && rect.height > 0;
      const payload = sized
        ? {
            rect: {
              x: ROUND(rect.x),
              y: ROUND(rect.y),
              width: ROUND(rect.width),
              height: ROUND(rect.height),
            },
          }
        : { rect: null };
      const key = JSON.stringify(payload);
      // A key is recorded only once the command settles, so a rectangle the
      // backend never received is reported again by the next identical one
      // instead of being deduped into silence.
      if (key === lastSent || key === inFlight) return;
      inFlight = key;
      // A window that closed under the command is not an error worth surfacing:
      // the overlay it would have moved is gone with it.
      void invoke(SET_MAXIMIZE_HIT_RECT_COMMAND, payload)
        .then(() => {
          lastSent = key;
        })
        .catch(() => undefined)
        .finally(() => {
          if (inFlight === key) inFlight = null;
        });
    };
    report(cell.getBoundingClientRect());
    const observer = new ResizeObserver(() => {
      report(cell.getBoundingClientRect());
    });
    observer.observe(bar);
    return () => {
      observer.disconnect();
      // A rectangle still in flight may yet build an overlay, so the clear is
      // sent for it too.
      if (lastSent || inFlight) report(null);
    };
  }, [enabled, barRef, cellRef]);
};
