// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platformState = vi.hoisted(() => ({ value: "win32" as string }));
const motionState = vi.hoisted(() => ({ reduced: false }));

vi.mock("./env.utils", () => ({
  getPlatform: () => platformState.value,
}));

import {
  changeThemeScheme,
  installThemeSchemeGuard,
  isThemeCrossfadeActive,
  THEME_CROSSFADE_ATTRIBUTE,
  THEME_CROSSFADE_DURATION_MS,
  THEME_CROSSFADE_PROPERTIES,
  THEME_SNAP_ATTRIBUTE,
} from "./theme-transition.utils";

const SCHEME_ATTRIBUTE = "data-mui-color-scheme";
const root = () => document.documentElement;

// jsdom has no View Transition API. Tests install a stub through this optional
// slot, which keeps the real `ViewTransition` type out of the fixtures.
type ViewTransitionDocument = { startViewTransition?: unknown };
const viewTransitionDocument = (): ViewTransitionDocument =>
  document as unknown as ViewTransitionDocument;

const stubMatchMedia = () => {
  window.matchMedia = ((query: string) => ({
    matches: motionState.reduced && query.includes("reduce"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
};

const stubViewTransition = (
  readyRejects: boolean,
): ReturnType<typeof vi.fn> => {
  const startViewTransition = vi.fn((update: () => void) => {
    update();
    return {
      ready: readyRejects
        ? Promise.reject(new DOMException("skipped", "AbortError"))
        : Promise.resolve(),
      finished: Promise.resolve(),
      updateCallbackDone: Promise.resolve(),
    };
  });
  viewTransitionDocument().startViewTransition = startViewTransition;
  return startViewTransition;
};

const clearViewTransition = () => {
  delete viewTransitionDocument().startViewTransition;
};

beforeEach(() => {
  vi.useFakeTimers();
  platformState.value = "win32";
  motionState.reduced = false;
  stubMatchMedia();
  clearViewTransition();
  // Module state (the open window) outlives a test. A non-animated change ends
  // any window a previous test left open, then the attributes are cleared.
  changeThemeScheme(() => {}, { animate: false });
  root().removeAttribute(THEME_SNAP_ATTRIBUTE);
});

afterEach(() => {
  vi.useRealTimers();
  clearViewTransition();
  vi.restoreAllMocks();
});

describe("changeThemeScheme", () => {
  it("snaps keyboard-invoked choices without opening a crossfade window", () => {
    const apply = vi.fn();

    changeThemeScheme(apply, { animate: false });

    expect(apply).toHaveBeenCalledTimes(1);
    expect(root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE)).toBe(false);
    expect(isThemeCrossfadeActive()).toBe(false);
  });

  it("opens the CSS crossfade window for a pointer choice and closes it after the duration", () => {
    const apply = vi.fn();

    changeThemeScheme(apply, { animate: true });

    expect(apply).toHaveBeenCalledTimes(1);
    expect(root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE)).toBe(true);
    expect(isThemeCrossfadeActive()).toBe(true);

    vi.advanceTimersByTime(THEME_CROSSFADE_DURATION_MS - 1);
    expect(root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE)).toBe(true);

    vi.advanceTimersByTime(1);
    expect(root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE)).toBe(false);
    expect(isThemeCrossfadeActive()).toBe(false);
  });

  it("keeps the newest window open when toggles repeat quickly", () => {
    changeThemeScheme(() => {}, { animate: true });
    vi.advanceTimersByTime(100);
    changeThemeScheme(() => {}, { animate: true });

    // The first window would have closed at the crossfade duration. It must not close the second.
    vi.advanceTimersByTime(THEME_CROSSFADE_DURATION_MS - 100);
    expect(root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE)).toBe(true);

    vi.advanceTimersByTime(100);
    expect(root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE)).toBe(false);
    expect(isThemeCrossfadeActive()).toBe(false);
  });

  it("ends an open crossfade when a keyboard choice arrives mid-window", () => {
    changeThemeScheme(() => {}, { animate: true });
    vi.advanceTimersByTime(50);

    changeThemeScheme(() => {}, { animate: false });

    expect(root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE)).toBe(false);
    expect(isThemeCrossfadeActive()).toBe(false);
  });

  it("snaps every choice when reduced motion is requested", () => {
    motionState.reduced = true;
    const apply = vi.fn();
    const startViewTransition = stubViewTransition(false);

    changeThemeScheme(apply, { animate: true });

    expect(apply).toHaveBeenCalledTimes(1);
    expect(startViewTransition).not.toHaveBeenCalled();
    expect(root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE)).toBe(false);
  });

  it("runs the update inside a view transition where the engine supports it", () => {
    const startViewTransition = stubViewTransition(false);
    const order: string[] = [];
    const apply = vi.fn(() => order.push("apply"));
    startViewTransition.mockImplementationOnce((update: () => void) => {
      order.push("start");
      update();
      return {
        ready: Promise.resolve(),
        finished: Promise.resolve(),
        updateCallbackDone: Promise.resolve(),
      };
    });

    changeThemeScheme(apply, { animate: true });

    expect(order).toEqual(["start", "apply"]);
    expect(root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE)).toBe(false);
  });

  it("handles a skipped view transition without an unhandled rejection", async () => {
    // The skip rejects `ready`. Vitest fails the run on an unhandled rejection,
    // so this test fails if the handler is removed.
    stubViewTransition(true);

    changeThemeScheme(() => {}, { animate: true });
    await Promise.resolve();
    await Promise.resolve();

    expect(isThemeCrossfadeActive()).toBe(false);
  });

  it("does not let a superseded view transition close the newer window", () => {
    const finished: Array<() => void> = [];
    viewTransitionDocument().startViewTransition = (update: () => void) => {
      update();
      return {
        ready: Promise.resolve(),
        finished: new Promise<void>((resolve) => finished.push(resolve)),
        updateCallbackDone: Promise.resolve(),
      };
    };

    changeThemeScheme(() => {}, { animate: true });
    changeThemeScheme(() => {}, { animate: true });

    // The first transition finishes after the second began. Its completion
    // must not end the second window.
    finished[0]();
    return Promise.resolve().then(() => {
      expect(isThemeCrossfadeActive()).toBe(true);
      finished[1]();
      return Promise.resolve().then(() => {
        expect(isThemeCrossfadeActive()).toBe(false);
      });
    });
  });

  it("does not let a superseded transition callback overwrite a newer choice", () => {
    platformState.value = "macos";
    const updates: Array<() => void> = [];
    viewTransitionDocument().startViewTransition = vi.fn(
      (update: () => void) => {
        updates.push(update);
        return {
          ready: Promise.resolve(),
          finished: new Promise<void>(() => {}),
          updateCallbackDone: Promise.resolve(),
          skipTransition: () => {},
        };
      },
    );
    const older = vi.fn();
    const newer = vi.fn();
    changeThemeScheme(older, { animate: true });
    changeThemeScheme(newer, { animate: false });

    updates[0]();

    expect(older).not.toHaveBeenCalled();
    expect(newer).toHaveBeenCalledTimes(1);
  });

  it("skips the native transition when a choice must snap", () => {
    platformState.value = "macos";
    const skipTransition = vi.fn();
    viewTransitionDocument().startViewTransition = vi.fn(() => ({
      ready: Promise.resolve(),
      finished: new Promise<void>(() => {}),
      updateCallbackDone: Promise.resolve(),
      skipTransition,
    }));
    changeThemeScheme(() => {}, { animate: true });

    changeThemeScheme(() => {}, { animate: false });

    expect(skipTransition).toHaveBeenCalledTimes(1);
  });

  it("ends a native transition on pointer movement, so the page takes input again", () => {
    // The snapshot overlay takes hit tests while it runs. Movement must end it.
    platformState.value = "macos";
    const skipTransition = vi.fn();
    viewTransitionDocument().startViewTransition = vi.fn(() => ({
      ready: Promise.resolve(),
      finished: new Promise<void>(() => {}),
      updateCallbackDone: Promise.resolve(),
      skipTransition,
    }));
    changeThemeScheme(() => {}, { animate: true });

    document.dispatchEvent(new Event("pointermove"));

    expect(skipTransition).toHaveBeenCalledTimes(1);
  });

  it("ends a native transition on a press, so a click reaches its target", () => {
    platformState.value = "macos";
    const skipTransition = vi.fn();
    viewTransitionDocument().startViewTransition = vi.fn(() => ({
      ready: Promise.resolve(),
      finished: new Promise<void>(() => {}),
      updateCallbackDone: Promise.resolve(),
      skipTransition,
    }));
    changeThemeScheme(() => {}, { animate: true });

    document.dispatchEvent(new Event("pointerdown"));

    expect(skipTransition).toHaveBeenCalledTimes(1);
  });

  it("never starts a view transition on Linux, where WebKitGTK can crash", () => {
    platformState.value = "linux";
    const startViewTransition = stubViewTransition(false);

    changeThemeScheme(() => {}, { animate: true });

    expect(startViewTransition).not.toHaveBeenCalled();
    expect(root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE)).toBe(true);
  });

  it("keeps the crossfade to palette paint and excludes layout, transform, and shadow", () => {
    expect([...THEME_CROSSFADE_PROPERTIES]).toEqual(
      expect.arrayContaining(["background-color", "color", "border-color"]),
    );
    expect(THEME_CROSSFADE_PROPERTIES).not.toContain("box-shadow");
    expect(THEME_CROSSFADE_PROPERTIES).not.toContain("transform");
    expect(THEME_CROSSFADE_PROPERTIES).not.toContain("all");
  });
});

describe("installThemeSchemeGuard", () => {
  it("snaps a scheme change that did not come from an explicit choice", async () => {
    const dispose = installThemeSchemeGuard(SCHEME_ATTRIBUTE);
    const events: string[] = [];
    const realSet = root().setAttribute.bind(root());
    vi.spyOn(root(), "setAttribute").mockImplementation((name, value) => {
      if (name === THEME_SNAP_ATTRIBUTE) events.push("snap-on");
      realSet(name, value);
    });
    vi.spyOn(root(), "removeAttribute").mockImplementation((name) => {
      if (name === THEME_SNAP_ATTRIBUTE) events.push("snap-off");
      HTMLElement.prototype.removeAttribute.call(root(), name);
    });
    let snapDuringFlush = false;
    const realStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      snapDuringFlush = root().hasAttribute(THEME_SNAP_ATTRIBUTE);
      return realStyle(el);
    });

    root().setAttribute(SCHEME_ATTRIBUTE, "dark");
    await Promise.resolve();

    expect(snapDuringFlush).toBe(true);
    expect(events).toEqual(["snap-on", "snap-off"]);
    expect(root().hasAttribute(THEME_SNAP_ATTRIBUTE)).toBe(false);
    dispose();
  });

  it("does not snap the record of an explicit choice in an open crossfade", async () => {
    const dispose = installThemeSchemeGuard(SCHEME_ATTRIBUTE);
    const flush = vi.spyOn(window, "getComputedStyle");
    changeThemeScheme(
      () => {
        root().setAttribute(SCHEME_ATTRIBUTE, "light");
      },
      { animate: true },
    );
    await Promise.resolve();

    expect(flush).toHaveBeenCalledTimes(2);
    expect(root().hasAttribute(THEME_SNAP_ATTRIBUTE)).toBe(false);
    dispose();
  });

  it("snaps an unrelated scheme change that lands inside an open crossfade", async () => {
    const dispose = installThemeSchemeGuard(SCHEME_ATTRIBUTE);
    changeThemeScheme(
      () => {
        root().setAttribute(SCHEME_ATTRIBUTE, "light");
      },
      { animate: true },
    );
    const flush = vi.spyOn(window, "getComputedStyle");

    root().setAttribute(SCHEME_ATTRIBUTE, "dark");
    await Promise.resolve();

    expect(flush).toHaveBeenCalled();
    expect(root().hasAttribute(THEME_SNAP_ATTRIBUTE)).toBe(false);
    dispose();
  });

  it("stops observing after it is disposed", async () => {
    const dispose = installThemeSchemeGuard(SCHEME_ATTRIBUTE);
    dispose();
    const flush = vi.spyOn(window, "getComputedStyle");

    root().setAttribute(SCHEME_ATTRIBUTE, "dark");
    await Promise.resolve();

    expect(flush).not.toHaveBeenCalled();
  });
});
