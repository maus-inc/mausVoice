import { useEffect, useRef } from "react";

/**
 * Runs `refresh` when the window regains focus or becomes visible again.
 *
 * Both signals are needed. A window restored from the dock fires `focus`, while
 * a window that only becomes visible, because another window moved off it or
 * the desktop switched back to it, fires `visibilitychange` and keeps whatever
 * focus it had. The callback is held in a ref so a caller can pass a fresh
 * closure on every render without re-subscribing the listeners, and so the
 * subscription order of two adjacent effects cannot drop a signal.
 */
export const useWindowFocusRefresh = (refresh: () => void): void => {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });

  useEffect(() => {
    const run = () => latest.current();

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") run();
    };

    window.addEventListener("focus", run);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("focus", run);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);
};
