import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./env.utils";
import { getLogger } from "./log.utils";

/**
 * Matches Rust `domain::keyboard::EVT_DESKTOP_RESUME` emitted on OS
 * sleep/wake, display power restoration, and workstation unlock.
 */
export const DESKTOP_RESUME_EVENT = "desktop_resume";

/**
 * Interval for the lightweight suspend-gap watchdog. Sixty seconds keeps timer
 * overhead negligible while bounding worst-case wake detection latency when
 * native OS resume events are unavailable.
 */
export const SUSPEND_HEARTBEAT_INTERVAL_MS = 60_000;

/**
 * Extra wall-clock jump beyond `SUSPEND_HEARTBEAT_INTERVAL_MS` required to
 * classify a timer wake as a genuine OS/WebView suspend rather than normal
 * background timer throttling, which browsers cap far below two minutes.
 */
export const SUSPEND_GAP_THRESHOLD_MS = 2 * 60_000;

/**
 * Minimum time the document must remain hidden before returning to `visible`
 * counts as an extended-inactivity resume. Five minutes excludes title-bar
 * drags and short focus switches while catching prolonged idle sessions.
 */
export const EXTENDED_INACTIVITY_RESUME_MS = 5 * 60_000;

export type DesktopResumeSource =
  "native" | "suspend-gap" | "inactivity" | "manual";

export type DesktopResumeListener = (source: DesktopResumeSource) => void;

const listeners = new Set<DesktopResumeListener>();

let watcherGeneration = 0;
let unlistenNativeResume: UnlistenFn | null = null;
let visibilityCleanup: (() => void) | null = null;
let suspendTimer: number | undefined;
let hiddenAtMs: number | null = null;
let lastTickAtMs: number | null = null;

const hasTauriEventInternals = (): boolean => {
  if (typeof window === "undefined") return false;
  const tauriWindow = window as typeof window & Record<string, unknown>;
  return "__TAURI_INTERNALS__" in tauriWindow || "__TAURI__" in tauriWindow;
};

const clearSuspendTimer = (): void => {
  if (suspendTimer !== undefined && typeof window !== "undefined") {
    window.clearTimeout(suspendTimer);
  }
  suspendTimer = undefined;
};

const scheduleSuspendCheck = (generation: number): void => {
  if (typeof window === "undefined") return;
  clearSuspendTimer();
  lastTickAtMs = Date.now();
  suspendTimer = window.setTimeout(() => {
    if (generation !== watcherGeneration || listeners.size === 0) {
      return;
    }
    const nowMs = Date.now();
    const elapsedMs = lastTickAtMs === null ? 0 : nowMs - lastTickAtMs;
    scheduleSuspendCheck(generation);
    if (elapsedMs >= SUSPEND_HEARTBEAT_INTERVAL_MS + SUSPEND_GAP_THRESHOLD_MS) {
      notifyDesktopResume("suspend-gap");
    }
  }, SUSPEND_HEARTBEAT_INTERVAL_MS);
};

const startLifecycleWatchers = (): void => {
  const generation = ++watcherGeneration;

  if (isTauriRuntime()) {
    void listen<void>(DESKTOP_RESUME_EVENT, () => {
      notifyDesktopResume("native");
    })
      .then((unlisten) => {
        if (generation !== watcherGeneration || listeners.size === 0) {
          unlisten();
        } else {
          unlistenNativeResume = unlisten;
        }
      })
      .catch((error: unknown) => {
        if (hasTauriEventInternals()) {
          getLogger().warning(
            `Failed to subscribe to ${DESKTOP_RESUME_EVENT}`,
            error,
          );
        }
      });
  }

  if (typeof document !== "undefined") {
    hiddenAtMs = document.visibilityState === "hidden" ? Date.now() : null;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        if (hiddenAtMs === null) {
          hiddenAtMs = Date.now();
        }
        return;
      }
      if (document.visibilityState === "visible" && hiddenAtMs !== null) {
        const hiddenDurationMs = Date.now() - hiddenAtMs;
        hiddenAtMs = null;
        if (hiddenDurationMs >= EXTENDED_INACTIVITY_RESUME_MS) {
          notifyDesktopResume("inactivity");
        }
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    visibilityCleanup = () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }

  scheduleSuspendCheck(generation);
};

const stopLifecycleWatchers = (): void => {
  watcherGeneration += 1;
  if (unlistenNativeResume) {
    unlistenNativeResume();
    unlistenNativeResume = null;
  }
  if (visibilityCleanup) {
    visibilityCleanup();
    visibilityCleanup = null;
  }
  clearSuspendTimer();
  hiddenAtMs = null;
  lastTickAtMs = null;
};

/**
 * Notify mounted desktop lifecycle consumers that the application resumed from
 * OS sleep, workstation unlock, or extended inactivity.
 */
export const notifyDesktopResume = (
  source: DesktopResumeSource = "manual",
): void => {
  if (listeners.size === 0) return;
  if (suspendTimer !== undefined) {
    scheduleSuspendCheck(watcherGeneration);
  }
  for (const listener of Array.from(listeners)) {
    try {
      listener(source);
    } catch (error) {
      getLogger().warning("Desktop resume listener failed", error);
    }
  }
};

/**
 * Subscribe to genuine application resume signals across native Tauri
 * `desktop_resume` events, OS/WebView suspend-gap detection, and extended
 * hidden-to-visible inactivity transitions. Ordinary focus changes and short
 * visibility transitions never fire this subscription.
 */
export const subscribeToDesktopResume = (
  listener: DesktopResumeListener,
): (() => void) => {
  const wasEmpty = listeners.size === 0;
  listeners.add(listener);
  if (wasEmpty) {
    startLifecycleWatchers();
  }

  return () => {
    if (!listeners.delete(listener)) return;
    if (listeners.size === 0) {
      stopLifecycleWatchers();
    }
  };
};
