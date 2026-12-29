import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { setMaximizeHitRect } from "../../actions/window-chrome.actions";
import type { MaximizeHitRect } from "../../repos/window-chrome.repo";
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
  // Hover and the button state are tracked apart because a press survives the
  // pointer leaving the cell. The cell reads as pressed only while both are
  // true, so dragging off it un-presses and dragging back re-presses, which is
  // what the platform caption does with a held mouse button.
  const [hovered, setHovered] = useState(false);
  const [active, setActive] = useState(false);
  // The listener closes over the first render's callback otherwise, and
  // `onActivate` is rebuilt whenever the optimistic maximize state changes.
  const activateRef = useRef(onActivate);
  activateRef.current = onActivate;

  useEffect(() => {
    if (!enabled || !hasNativeWindow()) {
      setHovered(false);
      setActive(false);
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
    bind(CAPTION_MAXIMIZE_HOVER_EVENT, setHovered);
    // Only a release or a lost capture ends a press. Hover alone cannot end
    // one, or a release outside the cell would leave the cell stuck pressed.
    bind(CAPTION_MAXIMIZE_PRESS_EVENT, setActive);
    bind(CAPTION_MAXIMIZE_CLICK_EVENT, () => activateRef.current());

    return () => {
      canceled = true;
      for (const unlisten of unlisteners.splice(0)) unlisten();
    };
  }, [enabled]);

  if (active) return hovered ? "pressed" : REST;
  return hovered ? "hover" : REST;
};

const ROUND = (value: number): number => Math.round(value);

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
    // `wanted` is the newest key this effect asked for, settled or not, so a
    // repeat is dropped and a return to an earlier rectangle is not.
    let wanted: string | null = null;
    // The newest rectangle asked for but not yet handed to the queue. A resize
    // drag reports on every tick and the backend answers one at a time, so the
    // intermediate rectangles are replaced rather than replayed: only the last
    // one describes where the overlay belongs.
    let pending: { target: MaximizeHitRect | null; key: string } | null = null;
    // The rectangle the backend most recently accepted, so a pending report
    // that matches it needs no command at all.
    let accepted: string | null = null;
    let sending = false;
    // Set on the way out, so nothing this effect still holds reaches the
    // overlay after the clear that replaces it.
    let disposed = false;
    // Whether the backend holds a rectangle for this window, which decides
    // whether unmount has anything to clear.
    let placed = false;
    const send = () => {
      if (disposed || sending || pending === null) return;
      if (pending.key === accepted) {
        pending = null;
        return;
      }
      const { target, key } = pending;
      pending = null;
      sending = true;
      // A window that closed under the command is not an error worth surfacing:
      // the overlay it would have moved is gone with it. A report the backend
      // never applied is forgotten, so the next identical one is sent again
      // instead of being deduped into silence.
      void setMaximizeHitRect(target)
        .then(() => {
          placed = target !== null;
          accepted = key;
        })
        .catch(() => {
          if (wanted === key) wanted = null;
        })
        .finally(() => {
          sending = false;
          send();
        });
    };
    const report = (rect: DOMRect | null) => {
      // A zero-sized cell is one that has not been laid out yet, and an overlay
      // sized to it would be an invisible window that still swallows clicks.
      const sized = rect !== null && rect.width > 0 && rect.height > 0;
      const target = sized
        ? {
            x: ROUND(rect.x),
            y: ROUND(rect.y),
            width: ROUND(rect.width),
            height: ROUND(rect.height),
          }
        : null;
      const key = JSON.stringify(target);
      if (key === wanted) return;
      wanted = key;
      pending = { target, key };
      send();
    };
    report(cell.getBoundingClientRect());
    const observer = new ResizeObserver(() => {
      report(cell.getBoundingClientRect());
    });
    observer.observe(bar);
    return () => {
      disposed = true;
      observer.disconnect();
      // A coalesced rectangle describes a bar that is going away, so it is
      // dropped rather than sent behind the clear. The clear itself goes into
      // the shared queue here and now: deferring it would let a replacement
      // mount place its rectangle first and lose the overlay to this clear.
      // `placed` decides whether there is an overlay to clear, because a
      // rejected report leaves `wanted` empty while an earlier rectangle is
      // still on screen.
      pending = null;
      if (placed || wanted !== null) {
        wanted = null;
        void setMaximizeHitRect(null).catch(() => undefined);
      }
    };
  }, [enabled, barRef, cellRef]);
};
