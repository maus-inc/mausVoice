// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isTauri: false,
  listen: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

vi.mock("./env.utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./env.utils")>();
  return {
    ...actual,
    isTauriRuntime: () => mocks.isTauri,
  };
});

vi.mock("./log.utils", () => ({
  getLogger: () => ({ warning: mocks.warning }),
}));

import {
  DESKTOP_RESUME_EVENT,
  EXTENDED_INACTIVITY_RESUME_MS,
  SUSPEND_GAP_THRESHOLD_MS,
  SUSPEND_HEARTBEAT_INTERVAL_MS,
  VISIBLE_SUSPEND_GAP_THRESHOLD_MS,
  notifyDesktopResume,
  subscribeToDesktopResume,
} from "./desktop-lifecycle";

const setVisibilityState = (value: DocumentVisibilityState) => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value,
  });
};

describe("desktop-lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 8, 12, 0, 0));
    mocks.isTauri = false;
    mocks.listen.mockReset();
    mocks.warning.mockReset();
    setVisibilityState("visible");
  });

  afterEach(() => {
    vi.useRealTimers();
    setVisibilityState("visible");
  });

  it("bridges Tauri desktop_resume events to subscribers and tears down on unsubscribe", async () => {
    mocks.isTauri = true;
    let nativeHandler: (() => void) | null = null;
    const unlisten = vi.fn();
    mocks.listen.mockImplementation(
      async (event: string, handler: () => void) => {
        if (event === DESKTOP_RESUME_EVENT) {
          nativeHandler = handler;
        }
        return unlisten;
      },
    );

    const listener = vi.fn();
    const unsubscribe = subscribeToDesktopResume(listener);

    await Promise.resolve();
    expect(mocks.listen).toHaveBeenCalledTimes(1);
    expect(mocks.listen).toHaveBeenCalledWith(
      DESKTOP_RESUME_EVENT,
      expect.any(Function),
    );
    expect(nativeHandler).not.toBeNull();

    nativeHandler!();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith("native");

    unsubscribe();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("detects OS/WebView suspend gaps without firing on normal ticks or backwards clock jumps", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToDesktopResume(listener);

    // Normal heartbeat ticks (no suspend gap) must stay silent.
    vi.advanceTimersByTime(SUSPEND_HEARTBEAT_INTERVAL_MS);
    vi.advanceTimersByTime(SUSPEND_HEARTBEAT_INTERVAL_MS);
    expect(listener).not.toHaveBeenCalled();

    // Backwards wall-clock jump (NTP/manual edit) must not trigger a false resume.
    const currentMs = Date.now();
    vi.setSystemTime(currentMs - 10 * 60_000);
    vi.advanceTimersByTime(SUSPEND_HEARTBEAT_INTERVAL_MS);
    expect(listener).not.toHaveBeenCalled();

    // Forward wall-clock jump while visible catches short OS sleep on macOS/Linux.
    vi.setSystemTime(
      Date.now() +
        SUSPEND_HEARTBEAT_INTERVAL_MS +
        VISIBLE_SUSPEND_GAP_THRESHOLD_MS,
    );
    vi.advanceTimersByTime(SUSPEND_HEARTBEAT_INTERVAL_MS);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith("suspend-gap");

    // Background timer throttling while hidden stays below SUSPEND_GAP_THRESHOLD_MS.
    setVisibilityState("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    vi.setSystemTime(
      Date.now() +
        SUSPEND_HEARTBEAT_INTERVAL_MS +
        VISIBLE_SUSPEND_GAP_THRESHOLD_MS,
    );
    vi.advanceTimersByTime(SUSPEND_HEARTBEAT_INTERVAL_MS);
    expect(listener).toHaveBeenCalledTimes(1);

    // Full suspend gap while hidden still triggers suspend-gap resume.
    vi.setSystemTime(
      Date.now() + SUSPEND_HEARTBEAT_INTERVAL_MS + SUSPEND_GAP_THRESHOLD_MS,
    );
    vi.advanceTimersByTime(SUSPEND_HEARTBEAT_INTERVAL_MS);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith("suspend-gap");

    unsubscribe();
  });

  it("distinguishes extended hidden inactivity from short visibility transitions and focus", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToDesktopResume(listener);

    // Ordinary focus/blur and short visibility toggles stay silent.
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    setVisibilityState("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(EXTENDED_INACTIVITY_RESUME_MS - 1_000);
    setVisibilityState("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(listener).not.toHaveBeenCalled();

    // Remaining hidden past the extended-inactivity threshold emits resume.
    setVisibilityState("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    vi.setSystemTime(Date.now() + EXTENDED_INACTIVITY_RESUME_MS);
    setVisibilityState("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith("inactivity");

    unsubscribe();
  });

  it("isolates failing listeners and stops notifying after unsubscribe", () => {
    const broken = vi.fn(() => {
      throw new Error("boom");
    });
    const healthy = vi.fn();
    const unsubBroken = subscribeToDesktopResume(broken);
    const unsubHealthy = subscribeToDesktopResume(healthy);

    notifyDesktopResume("manual");
    expect(broken).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(mocks.warning).toHaveBeenCalledTimes(1);

    unsubBroken();
    unsubHealthy();

    notifyDesktopResume("manual");
    expect(healthy).toHaveBeenCalledTimes(1);
  });

  it("tracks duplicate callback subscriptions independently across unsubscribes", () => {
    const shared = vi.fn();
    const unsubFirst = subscribeToDesktopResume(shared);
    const unsubSecond = subscribeToDesktopResume(shared);

    notifyDesktopResume("manual");
    expect(shared).toHaveBeenCalledTimes(2);

    unsubFirst();
    unsubFirst();
    notifyDesktopResume("manual");
    expect(shared).toHaveBeenCalledTimes(3);

    unsubSecond();
    notifyDesktopResume("manual");
    expect(shared).toHaveBeenCalledTimes(3);
  });
});
