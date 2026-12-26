// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const motionState = vi.hoisted(() => ({ reduced: false }));

import {
  changeThemeScheme,
  installThemeCrossfadeProperties,
  installThemeSchemeGuard,
  THEME_ANIMATE_ATTRIBUTE,
  THEME_CROSSFADE_ATTRIBUTE,
  THEME_CROSSFADE_DURATION_MS,
  THEME_CROSSFADE_LITERAL_PROPERTIES,
  THEME_CROSSFADE_PROPERTY_LIST,
  THEME_CROSSFADE_VARIABLES,
  THEME_SNAP_ATTRIBUTE,
} from "./theme-transition.utils";

const SCHEME_ATTRIBUTE = "data-mui-color-scheme";
const root = () => document.documentElement;
const windowOpen = () => root().hasAttribute(THEME_CROSSFADE_ATTRIBUTE);

const stubMatchMedia = () => {
  window.matchMedia = ((query: string) => ({
    matches: motionState.reduced && query.includes("reduce"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
};

/** jsdom has no TransitionEvent constructor. The listener only reads the name. */
const runTransition = (propertyName: string) => {
  const event = new Event("transitionrun");
  Object.defineProperty(event, "propertyName", { value: propertyName });
  document.dispatchEvent(event);
};

const setAttributeSpy = () => {
  const events: string[] = [];
  const realSet = root().setAttribute.bind(root());
  vi.spyOn(root(), "setAttribute").mockImplementation((name, value) => {
    if (name === THEME_SNAP_ATTRIBUTE) events.push("snap-on");
    if (name === THEME_ANIMATE_ATTRIBUTE) events.push("animate-on");
    realSet(name, value);
  });
  vi.spyOn(root(), "removeAttribute").mockImplementation((name) => {
    if (name === THEME_SNAP_ATTRIBUTE) events.push("snap-off");
    if (name === THEME_ANIMATE_ATTRIBUTE) events.push("animate-off");
    HTMLElement.prototype.removeAttribute.call(root(), name);
  });
  return events;
};

beforeEach(() => {
  vi.useFakeTimers();
  motionState.reduced = false;
  stubMatchMedia();
  // Module state (an open window and its timers) outlives a test. A
  // non-animated change closes any window a previous test left open, then the
  // attributes are cleared.
  changeThemeScheme(() => {}, { animate: false });
  root().removeAttribute(THEME_SNAP_ATTRIBUTE);
  root().removeAttribute(THEME_ANIMATE_ATTRIBUTE);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("changeThemeScheme", () => {
  it("snaps keyboard-invoked choices without opening a crossfade window", () => {
    const events = setAttributeSpy();
    const apply = vi.fn();

    changeThemeScheme(apply, { animate: false });

    expect(apply).toHaveBeenCalledTimes(1);
    expect(windowOpen()).toBe(false);
    expect(events).toEqual(["animate-off", "snap-on", "snap-off"]);
    expect(root().hasAttribute(THEME_ANIMATE_ATTRIBUTE)).toBe(false);
  });

  it("arms the palette transition for a pointer choice and opens the literal window", () => {
    const events = setAttributeSpy();
    const apply = vi.fn();

    changeThemeScheme(apply, { animate: true });

    expect(apply).toHaveBeenCalledTimes(1);
    expect(windowOpen()).toBe(true);
    expect(root().hasAttribute(THEME_ANIMATE_ATTRIBUTE)).toBe(true);
    expect(events).toEqual(["animate-on"]);
  });

  it("closes the window after the duration plus its settle grace", () => {
    changeThemeScheme(() => {}, { animate: true });

    vi.advanceTimersByTime(THEME_CROSSFADE_DURATION_MS);
    expect(windowOpen()).toBe(true);

    vi.advanceTimersByTime(60);
    expect(windowOpen()).toBe(false);
  });

  it("keeps the window open while a border transition is still starting", () => {
    changeThemeScheme(() => {}, { animate: true });

    // The scheme re-render can delay the style pass that starts the border
    // transitions. The window must follow them, not the call that caused them.
    // `transitionrun` names the longhand that started, not the shorthand, so a
    // shorthand here would pass against a listener that never fires.
    vi.advanceTimersByTime(THEME_CROSSFADE_DURATION_MS - 10);
    runTransition("border-bottom-color");

    vi.advanceTimersByTime(THEME_CROSSFADE_DURATION_MS);
    expect(windowOpen()).toBe(true);

    vi.advanceTimersByTime(60);
    expect(windowOpen()).toBe(false);
  });

  it("keeps the window open while a shadow transition is still starting", () => {
    changeThemeScheme(() => {}, { animate: true });

    vi.advanceTimersByTime(THEME_CROSSFADE_DURATION_MS - 10);
    runTransition("box-shadow");

    vi.advanceTimersByTime(THEME_CROSSFADE_DURATION_MS);
    expect(windowOpen()).toBe(true);
  });

  it("ignores transitions the palette variables already drive", () => {
    changeThemeScheme(() => {}, { animate: true });

    vi.advanceTimersByTime(THEME_CROSSFADE_DURATION_MS - 10);
    runTransition("background-color");
    runTransition("color");

    vi.advanceTimersByTime(70);
    expect(windowOpen()).toBe(false);
  });

  it("caps the window even when transitions keep restarting", () => {
    changeThemeScheme(() => {}, { animate: true });

    for (let elapsed = 0; elapsed < 1900; elapsed += 100) {
      vi.advanceTimersByTime(100);
      runTransition("border-top-color");
    }

    vi.advanceTimersByTime(100);
    expect(windowOpen()).toBe(false);
  });

  it("keeps the newest window open when choices repeat quickly", () => {
    changeThemeScheme(() => {}, { animate: true });
    vi.advanceTimersByTime(100);
    changeThemeScheme(() => {}, { animate: true });

    // The first window would have closed at the crossfade duration. It must not
    // close the second one.
    vi.advanceTimersByTime(THEME_CROSSFADE_DURATION_MS);
    expect(windowOpen()).toBe(true);

    vi.advanceTimersByTime(60);
    expect(windowOpen()).toBe(false);
  });

  it("applies every repeated choice in order so the newest scheme wins", () => {
    const applied: string[] = [];

    changeThemeScheme(() => applied.push("dark"), { animate: true });
    changeThemeScheme(() => applied.push("light"), { animate: true });
    changeThemeScheme(() => applied.push("dark"), { animate: true });

    expect(applied).toEqual(["dark", "light", "dark"]);
    expect(windowOpen()).toBe(true);
  });

  it("never listens for pointer movement, so a moving cursor cannot cut the fade short", () => {
    const addListener = vi.spyOn(document, "addEventListener");

    changeThemeScheme(() => {}, { animate: true });

    const types = addListener.mock.calls.map(([type]) => type);
    expect(types).not.toContain("pointermove");
    expect(types).not.toContain("pointerdown");
    addListener.mockRestore();
  });

  it("leaves no snap or window attribute behind when the change throws", () => {
    const boom = () => {
      throw new Error("setMode failed");
    };

    expect(() => changeThemeScheme(boom, { animate: true })).toThrow(
      "setMode failed",
    );
    expect(windowOpen()).toBe(false);
    expect(root().hasAttribute(THEME_SNAP_ATTRIBUTE)).toBe(false);
    expect(root().hasAttribute(THEME_ANIMATE_ATTRIBUTE)).toBe(false);

    expect(() => changeThemeScheme(boom, { animate: false })).toThrow(
      "setMode failed",
    );
    expect(root().hasAttribute(THEME_SNAP_ATTRIBUTE)).toBe(false);
  });

  it("ends an open window when a keyboard choice arrives mid-window", () => {
    changeThemeScheme(() => {}, { animate: true });
    vi.advanceTimersByTime(50);

    changeThemeScheme(() => {}, { animate: false });

    expect(windowOpen()).toBe(false);
    expect(root().hasAttribute(THEME_ANIMATE_ATTRIBUTE)).toBe(false);
  });

  it("snaps every choice when reduced motion is requested", () => {
    motionState.reduced = true;
    const events = setAttributeSpy();
    const apply = vi.fn();

    changeThemeScheme(apply, { animate: true });

    expect(apply).toHaveBeenCalledTimes(1);
    expect(windowOpen()).toBe(false);
    expect(events).toEqual(["animate-off", "snap-on", "snap-off"]);
  });

  it("keeps the literal window off the animated palette paint", () => {
    expect([...THEME_CROSSFADE_LITERAL_PROPERTIES]).toEqual([
      "border-top-color",
      "border-right-color",
      "border-bottom-color",
      "border-left-color",
      "box-shadow",
    ]);
    expect(THEME_CROSSFADE_PROPERTY_LIST).toContain("--app-palette-level0");
    expect(THEME_CROSSFADE_PROPERTY_LIST).toContain(
      "--app-palette-text-primary",
    );
    expect(THEME_CROSSFADE_PROPERTY_LIST).toContain(
      "--app-palette-primary-contrastText",
    );
    expect(THEME_CROSSFADE_PROPERTY_LIST).toContain(
      "--app-palette-secondary-contrastText",
    );
    expect(THEME_CROSSFADE_PROPERTY_LIST).not.toContain("background-color");
    expect(THEME_CROSSFADE_PROPERTY_LIST).not.toContain("all");
  });
});

describe("installThemeCrossfadeProperties", () => {
  it("registers every animatable variable as an inherited color, once", () => {
    const target = document.implementation.createHTMLDocument("crossfade");

    installThemeCrossfadeProperties(target);
    installThemeCrossfadeProperties(target);

    const styles = target.querySelectorAll("#theme-crossfade-properties");
    expect(styles).toHaveLength(1);
    const text = styles[0]?.textContent ?? "";
    expect(text.match(/@property /g)).toHaveLength(
      THEME_CROSSFADE_VARIABLES.length,
    );
    for (const { name, initial } of THEME_CROSSFADE_VARIABLES) {
      expect(text).toContain(`@property ${name} {`);
      expect(text).toContain(`initial-value: ${initial};`);
    }
    expect(text).toContain('syntax: "<color>"');
    expect(text).toContain("inherits: true");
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
    // An OS change ends the explicit window instead of letting it run on.
    expect(windowOpen()).toBe(false);
    dispose();
  });

  it("disconnects the previous guard when a second install replaces it", () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const target = document.implementation.createHTMLDocument("guard");

    installThemeSchemeGuard(SCHEME_ATTRIBUTE, target.documentElement);
    expect(disconnect).not.toHaveBeenCalled();

    installThemeSchemeGuard(SCHEME_ATTRIBUTE, target.documentElement);
    expect(disconnect).toHaveBeenCalledTimes(1);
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
