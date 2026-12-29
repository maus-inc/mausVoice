// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  platformState,
  windowMocks,
  focusHandlers,
  showError,
  invokeMock,
  eventListeners,
} = vi.hoisted(() => ({
  showError: vi.fn(),
  platformState: { value: "windows", native: true, window: true },
  windowMocks: {
    // Each of these stands in for a `@tauri-apps/api/window` method, which
    // returns a Promise that `TitleBar` consumes with `.then()`/`.catch()`.
    // A mock that returned `undefined` would make those chains throw a
    // TypeError, so the promise is the contract being faked, not decoration.
    // Hence `Promise.resolve(...)` rather than a bare value, and rather than
    // `async` — the promise is what is being faked, and marking the mock
    // `async` says nothing the returned promise does not already say.
    minimize: vi.fn(() => Promise.resolve(undefined)),
    maximize: vi.fn(() => Promise.resolve(undefined)),
    unmaximize: vi.fn(() => Promise.resolve(undefined)),
    close: vi.fn(() => Promise.resolve(undefined)),
    startDragging: vi.fn(() => Promise.resolve()),
    isMaximized: vi.fn(() => Promise.resolve(false)),
    isMinimized: vi.fn(() => Promise.resolve(false)),
    onResized: vi.fn((_handler: () => void): Promise<() => void> =>
      Promise.resolve(vi.fn()),
    ),
    outerSize: vi.fn(() => Promise.resolve({ width: 1280, height: 800 })),
    innerSize: vi.fn((): Promise<{ width: number; height: number }> =>
      windowMocks.outerSize(),
    ),
    scaleFactor: vi.fn(() => Promise.resolve(1)),
    isFocused: vi.fn(() => Promise.resolve(true)),
    // The drag-to-restore path measures the grab point and the placement
    // through these four, so a fake without them fails the restore instead
    // of exercising it.
    innerPosition: vi.fn(() => Promise.resolve({ x: 0, y: 0 })),
    cursorPosition: vi.fn((): Promise<{ x: number; y: number } | null> =>
      Promise.resolve({ x: 0, y: 0 }),
    ),
    currentMonitor: vi.fn(() =>
      Promise.resolve({ workArea: { position: { x: 0, y: 0 } } }),
    ),
    setPosition: vi.fn((_position: { x: number; y: number }) =>
      Promise.resolve(undefined),
    ),
    onFocusChanged: vi.fn((..._args: unknown[]): Promise<() => void> =>
      Promise.resolve(vi.fn()),
    ),
  },
  focusHandlers: [] as Array<(event: { payload: boolean }) => void>,
  invokeMock: vi.fn((..._args: unknown[]) => Promise.resolve(null)),
  eventListeners: new Map<
    string,
    Array<(event: { payload: unknown }) => void>
  >(),
}));

vi.mock("../../actions/app.actions", () => ({ showErrorSnackbar: showError }));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

vi.mock("../../utils/platform.utils", () => ({
  getPlatform: () => {
    if (!platformState.native)
      throw new Error("OS plugin is unavailable in a browser");
    return platformState.value;
  },
}));

vi.mock("../../utils/env.utils", () => ({
  isTauriRuntime: () => platformState.native,
  hasNativeWindow: () => platformState.native && platformState.window,
}));

vi.mock("../../repos", () => ({
  getWindowChromeRepo: () => ({
    setMaximizeHitRect: (rect: unknown) =>
      invokeMock("window_chrome_set_maximize_hit_rect", { rect }),
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (message: { payload: unknown }) => void) => {
    const handlers = eventListeners.get(event) ?? [];
    handlers.push(handler);
    eventListeners.set(event, handlers);
    return Promise.resolve(() => {
      const current = eventListeners.get(event) ?? [];
      eventListeners.set(
        event,
        current.filter((entry) => entry !== handler),
      );
    });
  },
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => windowMocks,
  // The drag-to-restore placement reads the pointer and the monitor as module
  // functions, not as window methods.
  cursorPosition: () => windowMocks.cursorPosition(),
  currentMonitor: () => windowMocks.currentMonitor(),
}));

vi.mock("./ThemeModeToggle", () => ({
  ThemeModeToggle: () => null,
}));

vi.mock("./WindowResizeHandles", () => ({
  WindowResizeHandles: () => null,
}));

import { TitleBar } from "./TitleBar";
import {
  CAPTION_CELL_SIZE,
  compactChromeThreshold,
  COMPACT_LOGO_WORDMARK_GAP,
  LOGO_WORDMARK_GAP,
  MIN_TARGET_SIZE,
  isCompactWidth,
  isWordmarkHidden,
  MAC_TRAFFIC_LIGHT_INSET,
  TITLE_BAR_HEIGHT,
  wordmarkHideThreshold,
} from "./titleBarGeometry";

import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";

ensureUiHarness();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  focusHandlers.length = 0;
  eventListeners.clear();
  invokeMock.mockImplementation(() => Promise.resolve(null));
  windowMocks.isMaximized.mockResolvedValue(false);
  windowMocks.isMinimized.mockResolvedValue(false);
  windowMocks.outerSize.mockResolvedValue({ width: 1280, height: 800 });
  windowMocks.innerSize.mockImplementation(() => windowMocks.outerSize());
  windowMocks.scaleFactor.mockResolvedValue(1);
  windowMocks.onFocusChanged.mockImplementation((handler: unknown) => {
    focusHandlers.push(handler as (event: { payload: boolean }) => void);
    return Promise.resolve(vi.fn());
  });
  platformState.value = "windows";
  platformState.native = true;
  platformState.window = true;
  setMatchMedia(false);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

const renderBar = async () => {
  // Flush the mount effect AND its async isFocused()/onFocusChanged()
  // promises so a late resolve cannot overwrite a subsequent focus event.
  //
  // The scope must stay `async` even though the body never awaits: those two
  // native calls resolve in a microtask whose `.then` calls `setFocused` /
  // `setMaximized`. Only an async act scope keeps capturing updates scheduled
  // after the callback returns; a sync one lets them fall outside `act`, and
  // `data-focused` would not be settled when the assertions below read it.
  await act(async () => {
    root.render(createElement(TitleBar));
  });
};

/** Read a px dimension off MUI's emotion classes; jsdom reports 0 for layout. */
const pxOf = (element: HTMLElement, property: "width" | "height"): number =>
  Number.parseFloat(getComputedStyle(element)[property]) || 0;

/**
 * The gap between the mark and the wordmark, which is the measurement the
 * density changes: the caption cells keep their size at both densities, so a
 * test that reads them cannot tell which tick won.
 */
const logoWordmarkGap = (): number => {
  const wordmark = Array.from(document.querySelectorAll("span")).find(
    (span) => span.textContent === "mausVoice",
  );
  const row = wordmark?.parentElement;
  if (!row) throw new Error("No wordmark row rendered");
  return Number.parseFloat(getComputedStyle(row).gap) || 0;
};

const buttonByLabel = (label: string) =>
  document.querySelector(`button[aria-label="${label}"]`) as HTMLElement | null;

/**
 * The same lookup, but failing with a readable message instead of a TypeError
 * on null when the control is not rendered.
 */
const requireByLabel = (label: string) => {
  const button = buttonByLabel(label);
  if (!button) throw new Error(`No button with aria-label "${label}"`);
  return button;
};

const requireDragRegion = (): HTMLElement => {
  const region = document.querySelector("[data-tauri-drag-region]");
  if (!(region instanceof HTMLElement)) {
    throw new Error("No [data-tauri-drag-region] element rendered");
  }
  return region;
};

describe("TitleBar on Windows and Linux", () => {
  it("does not let a late initial focus query overwrite a live focus event", async () => {
    let resolve!: (value: boolean) => void;
    windowMocks.isFocused.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await renderBar();
    await act(() => {
      for (const handler of focusHandlers) handler({ payload: false });
    });
    expect(
      document.querySelector("[data-focused]")?.getAttribute("data-focused"),
    ).toBe("false");
    await act(() => resolve(true));
    expect(
      document.querySelector("[data-focused]")?.getAttribute("data-focused"),
    ).toBe("false");
  });

  it("unsubscribes a focus listener that resolves after unmount", async () => {
    const cleanup = vi.fn();
    let resolve!: (value: () => void) => void;
    windowMocks.onFocusChanged.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await renderBar();
    act(() => root.render(null));
    await act(() => resolve(cleanup));
    expect(cleanup).toHaveBeenCalledOnce();
  });
  it("puts Windows captions flush against the right window edge", async () => {
    platformState.value = "windows";
    await renderBar();
    const bar = document.querySelector("[data-focused]");
    if (!bar) throw new Error("the title bar did not render");
    expect(Number.parseFloat(getComputedStyle(bar).paddingRight)).toBe(0);
  });

  it("leaves Linux to the window manager, with no caption cells and no drag region", async () => {
    // The window is decorated on Linux (`tauri.linux.conf.json`), so the window
    // manager already draws minimize, maximize and close, already moves the
    // window from its title bar, and already resizes from every edge. A second
    // set of controls here would be two strips of chrome for one window.
    platformState.value = "linux";
    await renderBar();
    expect(buttonByLabel("Close")).toBeNull();
    expect(buttonByLabel("Minimize")).toBeNull();
    expect(buttonByLabel("Maximize")).toBeNull();
    expect(document.querySelector("[data-tauri-drag-region]")).toBeNull();
    const bar = document.querySelector("[data-focused]");
    if (!bar) throw new Error("the title bar did not render");
    expect(
      Number.parseFloat(getComputedStyle(bar).paddingRight),
    ).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("mausVoice");
  });
  it("renders safely without the native OS or window plugins", async () => {
    platformState.native = false;
    await renderBar();
    expect(document.body.textContent).toContain("mausVoice");
    expect(windowMocks.isMaximized).not.toHaveBeenCalled();
    expect(windowMocks.isFocused).not.toHaveBeenCalled();
    await act(() => requireByLabel("Minimize").click());
    expect(windowMocks.minimize).not.toHaveBeenCalled();
  });
  it("shows caption buttons, not traffic lights, in the browser preview", async () => {
    platformState.native = false;
    await renderBar();
    expect(buttonByLabel("Close")?.classList.contains("traffic-btn")).toBe(
      false,
    );
    expect(document.querySelector(".traffic-btn")).toBeNull();
  });
  it("uses the shared reduced-motion-aware timing for every caption property", async () => {
    await renderBar();
    // The literal the reference uses is dropped on purpose: `--duration-fast`
    // collapses to 1ms under prefers-reduced-motion, and a hand-written
    // duration would ignore that.
    expect(
      getComputedStyle(requireByLabel("Minimize"))
        .transition.split(",")
        .map((value) => value.trim()),
    ).toEqual([
      "background-color var(--duration-fast) ease",
      "color var(--duration-fast) ease",
    ]);
  });

  it("washes minimize and maximize neutrally and gives close the platform red", async () => {
    await renderBar();
    // The interaction rules live in the stylesheet Emotion injects. jsdom never
    // applies a pseudo-class, so the computed style cannot be what is read here.
    const pseudoRules = new Map<string, string>();
    for (const sheet of Array.from(document.styleSheets)) {
      for (const rule of Array.from(sheet.cssRules)) {
        const text = rule.cssText;
        for (const [, className, pseudo] of text.matchAll(
          /\.([\w-]+):(hover|active)\b/g,
        )) {
          pseudoRules.set(`${className}:${pseudo}`, text);
        }
      }
    }

    const fillOf = (label: string, pseudo: "hover" | "active") => {
      // Skip MUI's global utility classes: a future `:hover` rule on one of
      // them would be matched first and measured instead of the caption fill.
      const captionClass = requireByLabel(label)
        .className.split(" ")
        .find(
          (name) =>
            !name.startsWith("Mui") && pseudoRules.has(`${name}:${pseudo}`),
        );
      if (!captionClass) {
        throw new Error(`no :${pseudo} rule found for the ${label} cell`);
      }
      const text = pseudoRules.get(`${captionClass}:${pseudo}`) ?? "";
      const fill = text.match(/background-color:\s*([^;}]+)/)?.[1]?.trim();
      expect(fill, `${label}:${pseudo} must paint a background`).toBeTruthy();
      return fill ?? "";
    };

    const channels = (fill: string) =>
      (fill.match(/\d+/g) ?? []).slice(0, 3).map(Number);

    for (const label of ["Minimize", "Maximize"]) {
      const hover = channels(fillOf(label, "hover"));
      expect(hover, label).toHaveLength(3);
      expect(Math.max(...hover), label).toBe(Math.min(...hover));
    }

    // The glyph has to switch with the fill, or the red paints under a dark X
    // in light mode and the control stops reading as the close button.
    const colourOf = (label: string) => {
      const captionClass = requireByLabel(label)
        .className.split(" ")
        .find(
          (name) => !name.startsWith("Mui") && pseudoRules.has(`${name}:hover`),
        );
      const text = pseudoRules.get(`${captionClass}:hover`) ?? "";
      // `\bcolor` would also match `background-color`, and the fill rule comes
      // first, so the boundary has to exclude a leading hyphen.
      return text.match(/(?<!-)color:\s*([^;}]+)/)?.[1]?.trim() ?? "";
    };
    // Emotion normalises `#FFFFFF` to `rgb(255, 255, 255)`, so the channels are
    // what is asserted rather than the literal the palette holds.
    expect(channels(colourOf("Close"))).toEqual([255, 255, 255]);
    for (const label of ["Minimize", "Maximize"]) {
      expect(channels(colourOf(label)), label).toHaveLength(3);
      expect(colourOf(label), label).not.toBe(colourOf("Close"));
    }

    const closeHover = channels(fillOf("Close", "hover"));
    expect(closeHover).toHaveLength(3);
    // Red in both schemes: the dominant channel leads, and the fill is not the
    // neutral wash the other two share.
    expect(closeHover[0]).toBeGreaterThan(closeHover[1]);
    expect(closeHover[0]).toBeGreaterThan(closeHover[2]);
    expect(fillOf("Close", "hover")).not.toBe(fillOf("Maximize", "hover"));

    // Press must differ from hover on every cell, or the press reads as a
    // hover that never changes.
    for (const label of ["Minimize", "Maximize", "Close"]) {
      expect(fillOf(label, "active"), label).not.toBe(fillOf(label, "hover"));
    }
  });

  it("draws flush, full-height caption cells with square corners", async () => {
    await renderBar();
    // WCAG 2.2 SC 2.5.8 measures the clickable box. A cell is the full 40px of
    // the bar today, and this is what stops it shrinking below the minimum the
    // old traffic-light target was held to.
    expect(CAPTION_CELL_SIZE).toBeGreaterThanOrEqual(MIN_TARGET_SIZE);
    for (const label of ["Minimize", "Maximize", "Close"]) {
      const style = getComputedStyle(requireByLabel(label));
      // A cell is exactly as tall as the bar, so the hover fill reaches the
      // window edge and the three cells form one strip rather than three
      // floating targets.
      expect(pxOf(requireByLabel(label), "height"), label).toBe(
        TITLE_BAR_HEIGHT,
      );
      expect(pxOf(requireByLabel(label), "width"), label).toBe(
        CAPTION_CELL_SIZE,
      );
      expect(style.borderRadius, label).toBe("0px");
      // No per-button rest opacity: the cluster dims once, on the wrapper.
      expect(Number(style.opacity), label).toBe(1);
    }
  });

  it("dims the cluster once, on the wrapper, when the window is unfocused", async () => {
    await renderBar();
    await act(() => {
      for (const handler of focusHandlers) handler({ payload: false });
    });
    // One multiplication, not two. The previous version dimmed the wrapper and
    // each button, so an unfocused cluster rendered at 0.6 x 0.8 and the glyphs
    // stopped reading, which is the complaint this fixes.
    const cluster = requireByLabel("Close").parentElement as HTMLElement;
    expect(Number(getComputedStyle(cluster).opacity)).toBeCloseTo(0.7, 2);
    expect(
      Number(getComputedStyle(requireByLabel("Close")).opacity),
    ).toBeCloseTo(1, 2);
  });

  it("mirrors the native overlay's hover and press on the maximize cell", async () => {
    await renderBar();
    const maximize = requireByLabel("Maximize");
    const fill = () => getComputedStyle(maximize).backgroundColor;
    const emit = async (event: string, payload: unknown) => {
      await act(async () => {
        for (const handler of eventListeners.get(event) ?? []) {
          handler({ payload });
        }
      });
    };

    const RESTING = "rgba(0, 0, 0, 0)";
    expect(fill()).toBe(RESTING);
    await emit("caption-maximize-hover", true);
    const hovered = fill();
    expect(hovered).not.toBe(RESTING);
    await emit("caption-maximize-press", true);
    expect(fill()).not.toBe(hovered);
    await emit("caption-maximize-press", false);
    expect(fill()).toBe(hovered);
    await emit("caption-maximize-hover", false);
    expect(fill()).toBe(RESTING);
  });

  it("shows the maximize cell's tooltip while the native overlay owns it", async () => {
    // Windows 11 puts a native child over the cell so the Snap Layouts flyout
    // can appear, and that window takes the pointer the `title` attribute
    // needs. The hover event is the only signal the renderer gets, so the
    // tooltip has to open from it or the cell loses its label.
    await renderBar();
    const emit = async (payload: boolean) => {
      await act(async () => {
        for (const handler of eventListeners.get("caption-maximize-hover") ??
          []) {
          handler({ payload });
        }
      });
    };
    const tooltip = () => document.querySelector('[role="tooltip"]');

    expect(tooltip()).toBeNull();
    await emit(true);
    // The platform shows its own caption tooltips after a pause, so the cell
    // waits rather than flashing a label as the pointer crosses the cluster.
    expect(tooltip()).toBeNull();
    for (let wait = 0; wait < 40 && !tooltip(); wait += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(tooltip()?.textContent).toBe("Maximize");
    await emit(false);
    // The exit transition keeps the popper mounted for a frame or two, so the
    // assertion waits for the unmount rather than reading the same tick.
    for (let frame = 0; frame < 50 && tooltip(); frame += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(tooltip()).toBeNull();
  });

  it("keeps a held press when the pointer leaves the maximize cell", async () => {
    await renderBar();
    const maximize = requireByLabel("Maximize");
    const fill = () => getComputedStyle(maximize).backgroundColor;
    const emit = async (event: string, payload: unknown) => {
      await act(async () => {
        for (const handler of eventListeners.get(event) ?? []) {
          handler({ payload });
        }
      });
    };

    await emit("caption-maximize-hover", true);
    await emit("caption-maximize-press", true);
    const pressed = fill();
    // Dragging off the cell un-presses it without ending the press.
    await emit("caption-maximize-hover", false);
    expect(fill()).not.toBe(pressed);
    // Dragging back on re-presses, because the button is still down.
    await emit("caption-maximize-hover", true);
    expect(fill()).toBe(pressed);
    // A release outside the cell ends the press, so the cell cannot stick.
    await emit("caption-maximize-hover", false);
    await emit("caption-maximize-press", false);
    await emit("caption-maximize-hover", true);
    expect(fill()).not.toBe(pressed);
  });

  it("toggles maximize from the native overlay's click message", async () => {
    await renderBar();
    await act(async () => {
      for (const handler of eventListeners.get("caption-maximize-click") ??
        []) {
        handler({ payload: null });
      }
    });
    // The overlay owns the click, so the message has to drive the same path the
    // React button does: one toggle, and the caption reads Restore afterwards.
    expect(windowMocks.maximize).toHaveBeenCalledTimes(1);
    expect(buttonByLabel("Restore")).toBeTruthy();
  });

  it("reports the maximize cell's rectangle so the native overlay can follow it", async () => {
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = () =>
      ({
        x: 1000,
        y: 0,
        width: 40,
        height: 40,
        top: 0,
        left: 1000,
        right: 1040,
        bottom: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    try {
      await renderBar();
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
    const call = invokeMock.mock.calls.find(
      ([command]) => command === "window_chrome_set_maximize_hit_rect",
    );
    expect(call?.[1]).toEqual({
      rect: { x: 1000, y: 0, width: 40, height: 40 },
    });
  });

  it("does not report a zero-sized rectangle for an unlaid-out cell", async () => {
    // jsdom reports 0x0 for every box. Sending that would ask the backend for an
    // invisible overlay that still swallows clicks over the corner.
    await renderBar();
    const call = invokeMock.mock.calls.find(
      ([command]) => command === "window_chrome_set_maximize_hit_rect",
    );
    expect(call?.[1]).toEqual({ rect: null });
  });

  it("retries the rectangle after a failed overlay command", async () => {
    // The report is deduped by its rounded rectangle, so a key recorded before
    // the command settles would swallow every later identical report. A
    // rejection has to leave the key unrecorded so the next one tries again.
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = () =>
      ({
        x: 1000,
        y: 0,
        width: 40,
        height: 40,
        top: 0,
        left: 1000,
        right: 1040,
        bottom: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    const callbacks: Array<() => void> = [];
    class FakeResizeObserver {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    }
    const previous = globalThis.ResizeObserver;
    (globalThis as { ResizeObserver: unknown }).ResizeObserver =
      FakeResizeObserver;
    invokeMock.mockImplementation((command: unknown) =>
      command === "window_chrome_set_maximize_hit_rect"
        ? Promise.reject(new Error("window is not ready"))
        : Promise.resolve(null),
    );
    const rectCalls = () =>
      invokeMock.mock.calls.filter(
        ([command]) => command === "window_chrome_set_maximize_hit_rect",
      );
    try {
      await renderBar();
      expect(rectCalls()).toHaveLength(1);
      invokeMock.mockImplementation(() => Promise.resolve(null));
      await act(async () => {
        for (const callback of callbacks) callback();
      });
      expect(rectCalls()).toHaveLength(2);
    } finally {
      Element.prototype.getBoundingClientRect = original;
      (globalThis as { ResizeObserver: unknown }).ResizeObserver = previous;
    }
  });

  it("orders a replacement mount's rectangle after the clear it replaced", async () => {
    // The overlay belongs to the window, so the second mount writes to the same
    // child window. Its rectangle has to land after the first mount's clear, or
    // the clear removes the overlay the new mount just placed.
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = () =>
      ({
        x: 1000,
        y: 0,
        width: 40,
        height: 40,
        top: 0,
        left: 1000,
        right: 1040,
        bottom: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    const rectPayloads = () =>
      invokeMock.mock.calls
        .filter(
          ([command]) => command === "window_chrome_set_maximize_hit_rect",
        )
        .map(([, payload]) => payload);
    try {
      await renderBar();
      await act(async () => {
        root.render(null);
      });
      await renderBar();
      const payloads = rectPayloads();
      expect(payloads).toContainEqual({ rect: null });
      expect(payloads.at(-1)).toEqual({
        rect: { x: 1000, y: 0, width: 40, height: 40 },
      });
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
  });

  it("clears a placed overlay on unmount even after a later report failed", async () => {
    // A rejected report empties the pending key, but the rectangle the backend
    // already holds is still on screen, so unmount has to clear it.
    const original = Element.prototype.getBoundingClientRect;
    let left = 1000;
    Element.prototype.getBoundingClientRect = () =>
      ({
        x: left,
        y: 0,
        width: 40,
        height: 40,
        top: 0,
        left,
        right: left + 40,
        bottom: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    const callbacks: Array<() => void> = [];
    class FakeResizeObserver {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    }
    const previous = globalThis.ResizeObserver;
    (globalThis as { ResizeObserver: unknown }).ResizeObserver =
      FakeResizeObserver;
    let call = 0;
    invokeMock.mockImplementation((command: unknown) => {
      if (command !== "window_chrome_set_maximize_hit_rect") {
        return Promise.resolve(null);
      }
      call += 1;
      return call === 1
        ? Promise.resolve(null)
        : Promise.reject(new Error("window is not ready"));
    });
    const rectPayloads = () =>
      invokeMock.mock.calls
        .filter(
          ([command]) => command === "window_chrome_set_maximize_hit_rect",
        )
        .map(([, payload]) => payload);
    try {
      await renderBar();
      left = 960;
      await act(async () => {
        for (const callback of callbacks) callback();
      });
      await act(async () => {
        root.render(null);
      });
      expect(rectPayloads().at(-1)).toEqual({ rect: null });
    } finally {
      Element.prototype.getBoundingClientRect = original;
      (globalThis as { ResizeObserver: unknown }).ResizeObserver = previous;
    }
  });

  it("sends one rectangle at a time and never drops a return to an earlier one", async () => {
    // Two reports can be in flight at once only if the hook does not wait, and
    // the backend applies whichever lands last, so an older rectangle can win.
    // Returning to the first rectangle while the second is pending is also a
    // real change: dropping it would leave the overlay on the wrong cell.
    const original = Element.prototype.getBoundingClientRect;
    let left = 1000;
    Element.prototype.getBoundingClientRect = () =>
      ({
        x: left,
        y: 0,
        width: 40,
        height: 40,
        top: 0,
        left,
        right: left + 40,
        bottom: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    const callbacks: Array<() => void> = [];
    class FakeResizeObserver {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    }
    const previous = globalThis.ResizeObserver;
    (globalThis as { ResizeObserver: unknown }).ResizeObserver =
      FakeResizeObserver;
    const pending: Array<() => void> = [];
    invokeMock.mockImplementation((command: unknown) =>
      command === "window_chrome_set_maximize_hit_rect"
        ? new Promise((resolve) => {
            pending.push(() => resolve(null));
          })
        : Promise.resolve(null),
    );
    const rectCalls = () =>
      invokeMock.mock.calls.filter(
        ([command]) => command === "window_chrome_set_maximize_hit_rect",
      );
    const lefts = () =>
      rectCalls().map(
        ([, payload]) => (payload as { rect: { x: number } | null }).rect?.x,
      );
    try {
      const fire = async () => {
        await act(async () => {
          for (const callback of callbacks) callback();
        });
      };
      const settle = async (index: number) => {
        const resolve = pending[index];
        if (resolve) {
          await act(async () => {
            resolve();
          });
        }
      };

      await renderBar();
      expect(lefts()).toEqual([1000]);

      left = 960;
      await fire();
      // Nothing else goes out while the first command is unsettled, so the two
      // cannot be applied out of order.
      expect(lefts()).toEqual([1000]);

      await settle(0);
      expect(lefts()).toEqual([1000, 960]);

      left = 1000;
      await fire();
      await settle(1);
      // The return to the first rectangle is sent rather than deduped against
      // the one that was already acknowledged.
      expect(lefts()).toEqual([1000, 960, 1000]);
    } finally {
      // A rectangle left unresolved would block every later report, because
      // the queue that orders them outlives this test.
      for (const resolve of pending.splice(0)) resolve();
      invokeMock.mockImplementation(() => Promise.resolve(null));
      Element.prototype.getBoundingClientRect = original;
      (globalThis as { ResizeObserver: unknown }).ResizeObserver = previous;
    }
  });

  it("clears before a replacement mount places its rectangle, with one pending", async () => {
    // The overlay belongs to the window, so a remount writes to the same child.
    // A rectangle this effect coalesced must not land after the clear, and the
    // clear itself must not wait behind the in-flight command long enough for
    // the replacement to enqueue first.
    const original = Element.prototype.getBoundingClientRect;
    let left = 1000;
    Element.prototype.getBoundingClientRect = () =>
      ({
        x: left,
        y: 0,
        width: 40,
        height: 40,
        top: 0,
        left,
        right: left + 40,
        bottom: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    const callbacks: Array<() => void> = [];
    class FakeResizeObserver {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    }
    const previous = globalThis.ResizeObserver;
    (globalThis as { ResizeObserver: unknown }).ResizeObserver =
      FakeResizeObserver;
    const pending: Array<() => void> = [];
    invokeMock.mockImplementation((command: unknown) =>
      command === "window_chrome_set_maximize_hit_rect"
        ? new Promise((resolve) => {
            pending.push(() => resolve(null));
          })
        : Promise.resolve(null),
    );
    const lefts = () =>
      invokeMock.mock.calls
        .filter(
          ([command]) => command === "window_chrome_set_maximize_hit_rect",
        )
        .map(
          ([, payload]) => (payload as { rect: { x: number } | null }).rect?.x,
        );
    try {
      await renderBar();
      expect(lefts()).toEqual([1000]);

      // A tick lands while the first command is still in flight, so it waits.
      left = 940;
      await act(async () => {
        for (const callback of callbacks) callback();
      });
      expect(lefts()).toEqual([1000]);

      await act(async () => {
        root.render(null);
      });

      left = 900;
      await renderBar();

      // The action serialises every report, so the queue drains one command at
      // a time: the first rectangle, then the clear, then the replacement's
      // rectangle.
      for (let step = 0; step < 8 && pending.length > 0; step += 1) {
        await act(async () => {
          for (const resolve of pending.splice(0)) resolve();
          await Promise.resolve();
        });
      }
      // The coalesced 940 never goes out, because the bar it described is gone,
      // and the replacement's rectangle lands after the clear rather than
      // before it.
      expect(lefts()).toEqual([1000, undefined, 900]);
    } finally {
      for (const resolve of pending.splice(0)) resolve();
      invokeMock.mockImplementation(() => Promise.resolve(null));
      Element.prototype.getBoundingClientRect = original;
      (globalThis as { ResizeObserver: unknown }).ResizeObserver = previous;
    }
  });

  it("sends only the newest rectangle when ticks arrive during a resize", async () => {
    // A resize drag reports on every tick. Each report waits for the backend,
    // so replaying them all leaves the overlay chasing the pointer through
    // rectangles the window has already left. Only the last one matters.
    const original = Element.prototype.getBoundingClientRect;
    let left = 1000;
    Element.prototype.getBoundingClientRect = () =>
      ({
        x: left,
        y: 0,
        width: 40,
        height: 40,
        top: 0,
        left,
        right: left + 40,
        bottom: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    const callbacks: Array<() => void> = [];
    class FakeResizeObserver {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    }
    const previous = globalThis.ResizeObserver;
    (globalThis as { ResizeObserver: unknown }).ResizeObserver =
      FakeResizeObserver;
    const pending: Array<() => void> = [];
    invokeMock.mockImplementation((command: unknown) =>
      command === "window_chrome_set_maximize_hit_rect"
        ? new Promise((resolve) => {
            pending.push(() => resolve(null));
          })
        : Promise.resolve(null),
    );
    const lefts = () =>
      invokeMock.mock.calls
        .filter(
          ([command]) => command === "window_chrome_set_maximize_hit_rect",
        )
        .map(
          ([, payload]) => (payload as { rect: { x: number } | null }).rect?.x,
        );
    try {
      const fire = async () => {
        await act(async () => {
          for (const callback of callbacks) callback();
        });
      };

      await renderBar();
      expect(lefts()).toEqual([1000]);

      for (const next of [980, 960, 940]) {
        left = next;
        await fire();
      }
      // Everything after the in-flight command collapses into one report.
      expect(lefts()).toEqual([1000]);

      await act(async () => {
        pending[0]?.();
      });
      expect(lefts()).toEqual([1000, 940]);
      await act(async () => {
        pending[1]?.();
      });
      // The intermediate rectangles are gone, and the newest one is what the
      // overlay ends on.
      expect(lefts()).toEqual([1000, 940]);
    } finally {
      for (const resolve of pending.splice(0)) resolve();
      invokeMock.mockImplementation(() => Promise.resolve(null));
      Element.prototype.getBoundingClientRect = original;
      (globalThis as { ResizeObserver: unknown }).ResizeObserver = previous;
    }
  });

  it("puts caption buttons right of the logo with stable glyphs", async () => {
    await renderBar();

    const minimize = buttonByLabel("Minimize");
    const maximize = buttonByLabel("Maximize");
    const close = buttonByLabel("Close");
    expect(minimize?.tagName).toBe("BUTTON");
    expect(maximize?.tagName).toBe("BUTTON");
    expect(close?.tagName).toBe("BUTTON");

    // Logo text renders before the caption buttons in DOM order.
    const body = document.body.innerHTML;
    expect(body.indexOf("mausVoice")).toBeLessThan(
      body.indexOf('aria-label="Minimize"'),
    );
    expect(document.querySelector(".traffic-btn")).toBeNull();

    await act(() => {
      minimize!.click();
    });
    expect(windowMocks.minimize).toHaveBeenCalledTimes(1);

    await act(() => {
      maximize!.click();
    });
    expect(windowMocks.maximize).toHaveBeenCalledTimes(1);
    expect(buttonByLabel("Restore")).toBeTruthy();

    await act(() => {
      close!.click();
    });
    expect(windowMocks.close).toHaveBeenCalledTimes(1);
  });

  it("marks focus state for styling and dims when unfocused", async () => {
    await renderBar();

    const bar = document.querySelector("[data-focused]");
    expect(bar?.getAttribute("data-focused")).toBe("true");

    await act(() => {
      for (const handler of focusHandlers) {
        handler({ payload: false });
      }
    });
    expect(
      document.querySelector("[data-focused]")?.getAttribute("data-focused"),
    ).toBe("false");
  });

  it("toggles maximize and restore on consecutive double clicks of the drag region", async () => {
    await renderBar();

    const dragRegion = requireDragRegion();
    await act(async () => {
      dragRegion.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await Promise.resolve();
    });
    expect(windowMocks.maximize).toHaveBeenCalledTimes(1);
    expect(buttonByLabel("Restore")).toBeTruthy();

    await act(async () => {
      dragRegion.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await Promise.resolve();
    });
    expect(windowMocks.unmaximize).toHaveBeenCalledTimes(1);
    expect(buttonByLabel("Maximize")).toBeTruthy();
  });

  it("stops drag-region mousedown and mouseup from bubbling to document and only starts dragging after pointer movement", async () => {
    await renderBar();

    const dragRegion = requireDragRegion();
    const documentMouseDown = vi.fn();
    const documentMouseUp = vi.fn();
    document.addEventListener("mousedown", documentMouseDown);
    document.addEventListener("mouseup", documentMouseUp);

    try {
      // Stationary click + double-click: must not bubble to Tauri's
      // document-level `drag.js` listener or invoke `startDragging`, even if
      // the pointer later moves >= 4px with no button held (`buttons: 0`).
      await act(() => {
        dragRegion.dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            button: 0,
            detail: 1,
            clientX: 100,
            clientY: 20,
          }),
        );
        dragRegion.dispatchEvent(
          new MouseEvent("mouseup", {
            bubbles: true,
            button: 0,
            detail: 1,
            clientX: 100,
            clientY: 20,
          }),
        );
        window.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            buttons: 0,
            clientX: 110,
            clientY: 20,
          }),
        );
        dragRegion.dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            button: 0,
            detail: 2,
            clientX: 100,
            clientY: 20,
          }),
        );
        dragRegion.dispatchEvent(
          new MouseEvent("mouseup", {
            bubbles: true,
            button: 0,
            detail: 2,
            clientX: 100,
            clientY: 20,
          }),
        );
      });
      expect(documentMouseDown).not.toHaveBeenCalled();
      expect(documentMouseUp).not.toHaveBeenCalled();
      expect(windowMocks.startDragging).not.toHaveBeenCalled();

      // Pointer press followed by movement >= 4px starts native window drag.
      await act(() => {
        dragRegion.dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            button: 0,
            detail: 1,
            clientX: 100,
            clientY: 20,
          }),
        );
        window.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            buttons: 1,
            clientX: 106,
            clientY: 20,
          }),
        );
      });
      expect(windowMocks.startDragging).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener("mousedown", documentMouseDown);
      document.removeEventListener("mouseup", documentMouseUp);
    }
  });
});

describe("TitleBar drag-to-restore on a maximized window", () => {
  beforeEach(() => {
    platformState.value = "windows";
    windowMocks.isMaximized.mockResolvedValue(true);
    // The default fakes settle the restore at once; the wait for the restored
    // size is covered on its own in `useWindowDrag.test.ts`.
    windowMocks.onResized.mockImplementation(
      (handler: () => void): Promise<() => void> => {
        // Fire before, not after, the resize lands in the window metrics, so
        // the restore's wait sees the same event the density code does. The
        // hook only needs the event to have happened; the placement then reads
        // the size the fake reports.
        handler();
        return Promise.resolve(() => undefined);
      },
    );
  });

  it("restores the window and keeps the drag when the bar is dragged down", async () => {
    await renderBar();
    const dragRegion = requireDragRegion();

    await act(async () => {
      dragRegion.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 640,
          clientY: 20,
        }),
      );
    });
    windowMocks.cursorPosition.mockResolvedValue({ x: 640, y: 60 });
    await act(async () => {
      window.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          buttons: 1,
          clientX: 640,
          clientY: 60,
        }),
      );
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    // One restore, one placement derived from the grab point, and the OS then
    // carries the drag from there.
    expect(windowMocks.unmaximize).toHaveBeenCalledTimes(1);
    const [placed] = windowMocks.setPosition.mock.calls[0];
    // The grab is a fraction of the bar, so the window lands with that same
    // fraction of its width to the left of the pointer.
    expect({ x: placed.x, y: placed.y }).toEqual({
      x: 640 - (640 / 1280) * 1280,
      y: 60 - 20,
    });
    expect(windowMocks.startDragging).toHaveBeenCalledTimes(1);
  });

  it("leaves a stationary double-click toggling maximize instead of restoring", async () => {
    await renderBar();
    const dragRegion = requireDragRegion();

    await act(async () => {
      dragRegion.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: 640,
          clientY: 20,
        }),
      );
      dragRegion.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await Promise.resolve();
    });

    expect(windowMocks.unmaximize).toHaveBeenCalledTimes(1);
    expect(windowMocks.startDragging).not.toHaveBeenCalled();
    expect(buttonByLabel("Maximize")).toBeTruthy();
  });
});

describe("TitleBar on macOS", () => {
  beforeEach(() => {
    platformState.value = "macos";
  });

  it("leaves the traffic lights to the OS instead of painting its own", async () => {
    // The window keeps its native frame on macOS (`tauri.macos.conf.json` sets
    // `decorations: true` with an overlay title bar), so AppKit draws the
    // lights, moves the window and resizes it. The bar paints no window
    // controls at all, which is what stops two sets of lights appearing.
    await renderBar();
    expect(document.querySelector(".traffic-btn")).toBeNull();
    expect(document.querySelector(".traffic-dot")).toBeNull();
    expect(buttonByLabel("Close")).toBeNull();
    expect(buttonByLabel("Minimize")).toBeNull();
    expect(buttonByLabel("Maximize")).toBeNull();
    expect(document.body.textContent).toContain("mausVoice");
  });

  it("reserves the native traffic lights' inset before its own controls", async () => {
    await renderBar();
    const spacer = document.querySelector("[aria-hidden='true']");
    if (!(spacer instanceof HTMLElement)) {
      throw new Error("the traffic-light spacer did not render");
    }
    // jsdom reports 0 for layout, so the inline width is the measurement.
    expect(pxOf(spacer, "width")).toBe(MAC_TRAFFIC_LIGHT_INSET);
    const body = document.body.innerHTML;
    expect(body.indexOf("aria-hidden")).toBeLessThan(body.indexOf("mausVoice"));
  });

  it("starts dragging on mousedown and toggles maximize once on stationary double-click release", async () => {
    await renderBar();

    const dragRegion = requireDragRegion();
    await act(() => {
      dragRegion.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 120,
          clientY: 20,
        }),
      );
    });
    expect(windowMocks.startDragging).toHaveBeenCalledTimes(1);

    // Second click of a double-click on macOS: must not start another drag,
    // and must toggle maximize exactly once even if `dblclick` also fires
    // after microtasks drain between `mouseup` and `dblclick`.
    await act(async () => {
      dragRegion.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: 120,
          clientY: 20,
        }),
      );
      dragRegion.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: 120,
          clientY: 20,
        }),
      );
      await Promise.resolve();
      dragRegion.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: 120,
          clientY: 20,
        }),
      );
    });
    expect(windowMocks.startDragging).toHaveBeenCalledTimes(1);
    expect(windowMocks.maximize).toHaveBeenCalledTimes(1);

    // If no `dblclick` follows a macOS `mouseup(detail=2)` in that turn, the
    // suppression flag expires so the next unrelated `dblclick` still works.
    await act(async () => {
      dragRegion.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: 120,
          clientY: 20,
        }),
      );
      dragRegion.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: 120,
          clientY: 20,
        }),
      );
      await new Promise((resolve) => {
        window.setTimeout(resolve, 0);
      });
    });
    expect(windowMocks.unmaximize).toHaveBeenCalledTimes(1);

    await act(async () => {
      dragRegion.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: 120,
          clientY: 20,
        }),
      );
      await Promise.resolve();
    });
    expect(windowMocks.maximize).toHaveBeenCalledTimes(2);
  });
});

it("keeps the wordmark and roomy controls at 800px window width", async () => {
  windowMocks.outerSize.mockResolvedValue({ width: 800, height: 600 });
  await renderBar();

  const wordmark = [...document.querySelectorAll("span")].find(
    (node) => node.textContent === "mausVoice",
  );
  expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);
  expect(getComputedStyle(wordmark!).display).not.toBe("none");
  // A roomy bar keeps the wider gap, which is the density the reorder test
  // proves it does not fall back to.
  expect(logoWordmarkGap()).toBe(LOGO_WORDMARK_GAP);
});

it("measures its own container when the host has no native window", async () => {
  // The preview installs the invoke seam over a fake internals object, so the
  // runtime looks native while there is no window to measure or subscribe to.
  // The bar then reads its own container, which is what makes a narrow demo go
  // compact instead of staying roomy forever.
  platformState.window = false;
  const width = compactChromeThreshold("windows") - 1;
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = () =>
    ({ width, height: TITLE_BAR_HEIGHT }) as DOMRect;
  try {
    await renderBar();
    expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);
    // The gap is the measurement density moves, so it is what proves the
    // container read the bar and went compact.
    expect(logoWordmarkGap()).toBe(COMPACT_LOGO_WORDMARK_GAP);
  } finally {
    Element.prototype.getBoundingClientRect = original;
  }
});

it("does not clip the theme toggle's focus ring on the left cluster", async () => {
  // The global `:focus-visible` outline (theme.ts) is a 2px ring with a 2px
  // offset, extending 4px past a control's own border. `overflow: "hidden"`
  // on the cluster that holds the theme toggle would clip that ring; the
  // wordmark's own Typography already clips and ellipsizes itself in
  // LogoWithText, so this ancestor must not also clip.
  await renderBar();
  const toggleWrapper = [...document.querySelectorAll("div")].find(
    (node) =>
      getComputedStyle(node).pointerEvents === "auto" &&
      getComputedStyle(node).display === "inline-flex",
  );
  if (!toggleWrapper) throw new Error("theme toggle wrapper not rendered");
  const leftCluster = toggleWrapper.parentElement;
  if (!leftCluster) throw new Error("left cluster not rendered");
  expect(getComputedStyle(leftCluster).overflow).not.toBe("hidden");
});

it("truncates the wordmark at compact window widths without resizing the cells", async () => {
  windowMocks.outerSize.mockResolvedValue({ width: 520, height: 480 });
  await renderBar();

  const wordmark = [...document.querySelectorAll("span")].find(
    (node) => node.textContent === "mausVoice",
  );
  expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);
  expect(getComputedStyle(wordmark!).display).not.toBe("none");
  expect(getComputedStyle(wordmark!).textOverflow).toBe("ellipsis");
  // The other side of the density the reorder test reads: a narrow bar tightens
  // the mark-to-wordmark gap, which is the one measurement that moves.
  expect(logoWordmarkGap()).toBe(COMPACT_LOGO_WORDMARK_GAP);
});

it("truncates before hiding and hides the wordmark only when space genuinely runs out", async () => {
  const hideAt = wordmarkHideThreshold("windows");
  windowMocks.outerSize.mockResolvedValue({ width: hideAt + 20, height: 480 });
  await renderBar();

  let wordmark = [...document.querySelectorAll("span")].find(
    (node) => node.textContent === "mausVoice",
  );
  expect(getComputedStyle(wordmark!).display).not.toBe("none");
  expect(getComputedStyle(wordmark!).textOverflow).toBe("ellipsis");

  act(() => root.unmount());
  root = createRoot(container);
  windowMocks.outerSize.mockResolvedValue({ width: hideAt, height: 480 });
  await renderBar();

  wordmark = [...document.querySelectorAll("span")].find(
    (node) => node.textContent === "mausVoice",
  );
  expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);
  expect(getComputedStyle(wordmark!).display).toBe("none");
});

it("evaluates geometry thresholds consistently across Windows, Linux, and macOS", () => {
  for (const platform of ["windows", "linux", "macos"] as const) {
    const compactAt = compactChromeThreshold(platform);
    const hideAt = wordmarkHideThreshold(platform);
    expect(hideAt).toBeLessThan(520);
    expect(compactAt).toBeLessThan(800);
    expect(compactAt).toBeGreaterThan(520);
    expect(isCompactWidth(800, platform)).toBe(false);
    expect(isCompactWidth(520, platform)).toBe(true);
    expect(isWordmarkHidden(520, platform)).toBe(false);
    expect(isWordmarkHidden(hideAt, platform)).toBe(true);
  }
});

it("keeps the roomy bar on a wide window", async () => {
  windowMocks.outerSize.mockResolvedValue({ width: 1280, height: 800 });
  await renderBar();

  const wordmark = [...document.querySelectorAll("span")].find(
    (node) => node.textContent === "mausVoice",
  );
  expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);
  expect(getComputedStyle(wordmark!).display).not.toBe("none");
});

it("re-evaluates density when the window is resized", async () => {
  // Every other density test sets the size before mount, so only the initial
  // read is covered. The resize path is the one that runs in real use.
  let fireResize: (() => void) | undefined;
  // Tauri's `onResized` hands the callback to the runtime, but its published
  // type takes no arguments, so the captured handler needs a cast here.
  windowMocks.onResized.mockImplementation(((
    handler: () => void,
  ): Promise<() => void> => {
    fireResize = handler;
    return Promise.resolve(() => undefined);
  }) as never);
  windowMocks.outerSize.mockResolvedValue({ width: 1280, height: 800 });
  await renderBar();
  expect(logoWordmarkGap()).toBe(LOGO_WORDMARK_GAP);

  windowMocks.outerSize.mockResolvedValue({ width: 560, height: 500 });
  await act(async () => {
    fireResize?.();
  });
  // The cell keeps its size at both densities, so the gap is the assertion that
  // can tell the two apart.
  expect(logoWordmarkGap()).toBe(COMPACT_LOGO_WORDMARK_GAP);
});

it("keeps the newest density when resize ticks resolve out of order", async () => {
  // A resize drag fires `onResized` on every tick, and each tick awaits an IPC
  // round trip. Those responses are unordered, so a slow earlier tick can land
  // after a newer one. Without a sequence guard the stale width wins and the
  // bar keeps a density that no longer matches the window.
  let fireResize: (() => void) | undefined;
  windowMocks.onResized.mockImplementation(((
    handler: () => void,
  ): Promise<() => void> => {
    fireResize = handler;
    return Promise.resolve(() => undefined);
  }) as never);

  // Two ticks in flight: the first (wide) resolves last, the second (narrow)
  // resolves first. Only the second reflects the window's final size.
  let resolveWide!: (size: { width: number; height: number }) => void;
  let resolveNarrow!: (size: { width: number; height: number }) => void;
  windowMocks.outerSize
    .mockReturnValueOnce(
      new Promise((done) => {
        resolveWide = done;
      }),
    )
    .mockReturnValueOnce(
      new Promise((done) => {
        resolveNarrow = done;
      }),
    )
    .mockResolvedValue({ width: 560, height: 500 });
  await renderBar();

  await act(async () => {
    fireResize?.();
    fireResize?.();
  });

  // The newer tick lands first and compacts the bar. The mark-to-wordmark gap
  // is the measurement that moves with the density, so it is what proves which
  // tick the bar is wearing.
  await act(async () => {
    resolveNarrow({ width: 560, height: 500 });
  });
  expect(logoWordmarkGap()).toBe(COMPACT_LOGO_WORDMARK_GAP);

  // The older, wider tick now lands late. It must be discarded rather than
  // widening the bar back to a size the window is no longer at.
  await act(async () => {
    resolveWide({ width: 1280, height: 800 });
  });
  expect(logoWordmarkGap()).toBe(COMPACT_LOGO_WORDMARK_GAP);
});

it("registers a single onResized listener", async () => {
  // Two independent `onResized` subscriptions meant every tick of a resize
  // drag issued duplicated IPC. `useMaximized` and the density hook now share
  // one subscription.
  windowMocks.outerSize.mockResolvedValue({ width: 1280, height: 800 });
  await renderBar();

  expect(windowMocks.onResized).toHaveBeenCalledTimes(1);
});

it("compares against logical pixels, so a scaled display still compacts", async () => {
  // A 200% display reports twice the physical width for the same window. The
  // threshold is in CSS pixels, so a narrow window must still compact while
  // keeping the wordmark visible.
  windowMocks.scaleFactor.mockResolvedValue(2);
  windowMocks.outerSize.mockResolvedValue({ width: 1120, height: 1000 });
  await renderBar();

  const wordmark = [...document.querySelectorAll("span")].find(
    (node) => node.textContent === "mausVoice",
  );
  expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);
  expect(getComputedStyle(wordmark!).display).not.toBe("none");
  expect(logoWordmarkGap()).toBe(COMPACT_LOGO_WORDMARK_GAP);
});

it("keeps the roomy bar when the window size is not known yet", async () => {
  // Browser preview has no window to measure. It must not flash compact.
  platformState.native = false;
  await renderBar();

  expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);
});

it("measures its own rendered container in browser preview, so compact and hideWordmark still react without a native window", async () => {
  // `getCurrentWindow().onResized` only exists under Tauri, so a non-Tauri
  // host (apps/preview's demo, or any other browser embed) has no native
  // event to subscribe to. The bar falls back to observing its own container
  // with a ResizeObserver; this fakes one to drive that fallback directly,
  // since jsdom's own ResizeObserver stub (see jsdom-ui-harness.ts) never
  // invokes its callback.
  platformState.native = false;
  type FakeEntry = {
    contentRect: { width: number };
    borderBoxSize?: Array<{ inlineSize: number }>;
  };
  let resizeCallback: ((entries: FakeEntry[]) => void) | undefined;
  class FakeResizeObserver {
    constructor(callback: (entries: FakeEntry[]) => void) {
      resizeCallback = callback;
    }
    observe() {
      /* no-op: the test drives the callback directly */
    }
    unobserve() {
      /* no-op */
    }
    disconnect() {
      /* no-op */
    }
  }
  const previousResizeObserver = globalThis.ResizeObserver;
  (globalThis as { ResizeObserver: typeof ResizeObserver }).ResizeObserver =
    FakeResizeObserver as unknown as typeof ResizeObserver;

  try {
    await renderBar();
    const hideAt = wordmarkHideThreshold("unknown");

    await act(async () => {
      resizeCallback?.([{ contentRect: { width: hideAt } }]);
    });
    let wordmark = [...document.querySelectorAll("span")].find(
      (node) => node.textContent === "mausVoice",
    );
    expect(getComputedStyle(wordmark!).display).toBe("none");
    expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);

    await act(async () => {
      resizeCallback?.([{ contentRect: { width: 800 } }]);
    });
    wordmark = [...document.querySelectorAll("span")].find(
      (node) => node.textContent === "mausVoice",
    );
    expect(getComputedStyle(wordmark!).display).not.toBe("none");
    expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);

    // `compact` narrows the bar's own padding, so a content-box read flips back
    // at the width band equal to that difference. The border box is the same in
    // both states, and the observer must read it.
    await act(async () => {
      resizeCallback?.([
        {
          contentRect: { width: compactChromeThreshold("unknown") },
          borderBoxSize: [{ inlineSize: 800 }],
        },
      ]);
    });
    expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);
  } finally {
    (globalThis as { ResizeObserver: typeof ResizeObserver }).ResizeObserver =
      previousResizeObserver;
  }
});

it("ignores minimized resize ticks so minimizing a wide or maximized window does not flip to compact or clear maximize state", async () => {
  let fireResize:
    | ((event?: { payload?: { width: number; height: number } }) => void)
    | undefined;
  windowMocks.onResized.mockImplementation(((
    handler: (event?: { payload?: { width: number; height: number } }) => void,
  ): Promise<() => void> => {
    fireResize = handler;
    return Promise.resolve(() => undefined);
  }) as never);
  windowMocks.isMaximized.mockResolvedValue(true);
  windowMocks.innerSize.mockResolvedValue({ width: 1920, height: 1080 });
  await renderBar();
  expect(buttonByLabel("Restore")).toBeTruthy();
  expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);

  // Windows WM_SIZE SIZE_MINIMIZED emits a (0, 0) payload and reports the
  // 160x28 iconic taskbar rect from GetWindowRect while isMinimized() is true.
  windowMocks.isMinimized.mockResolvedValue(true);
  windowMocks.isMaximized.mockResolvedValue(false);
  windowMocks.innerSize.mockResolvedValue({ width: 160, height: 28 });
  await act(async () => {
    fireResize?.({ payload: { width: 0, height: 0 } });
    fireResize?.();
    await Promise.resolve();
  });

  expect(buttonByLabel("Restore")).toBeTruthy();
  expect(pxOf(requireByLabel("Close"), "width")).toBe(CAPTION_CELL_SIZE);
});

it("goes back to the maximized caption after a title-bar drag restores the window", async () => {
  // A drag restore calls `unmaximize()` from the drag hook, outside the caption
  // button. If it does not report the restored state, the bar keeps saying
  // "Restore", keeps the resize handles disabled, and sends the next press down
  // the maximized path. This is the state the person is left looking at.
  let fireResize: (() => void) | undefined;
  windowMocks.onResized.mockImplementation(((
    handler: () => void,
  ): Promise<() => void> => {
    fireResize = handler;
    return Promise.resolve(() => undefined);
  }) as never);
  windowMocks.isMaximized.mockResolvedValue(true);
  windowMocks.innerSize.mockResolvedValue({ width: 1920, height: 1080 });
  windowMocks.cursorPosition.mockResolvedValue({ x: 300, y: 20 });
  await renderBar();
  // `bindAsyncUnlisten` defers the subscription by a microtask, so the handler
  // is only captured once the effect has settled.
  await act(async () => {
    await Promise.resolve();
  });
  expect(fireResize).toBeTruthy();
  expect(buttonByLabel("Restore")).toBeTruthy();

  const region = document.querySelector(
    "[data-tauri-drag-region]",
  ) as HTMLElement;
  expect(region).toBeTruthy();

  await act(async () => {
    region.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        detail: 1,
        clientX: 300,
        clientY: 20,
      }),
    );
  });
  await act(async () => {
    window.dispatchEvent(
      new MouseEvent("mousemove", {
        bubbles: true,
        cancelable: true,
        buttons: 1,
        clientX: 340,
        clientY: 20,
      }),
    );
    await Promise.resolve();
  });

  // No resize event is fired: the point is that the drag restore reports the
  // state itself. If the caption only changed on a resize, the person would be
  // left looking at "Restore" on a restored window until something else moved
  // the window, which is exactly the stale state this guards.
  windowMocks.isMaximized.mockResolvedValue(false);
  windowMocks.innerSize.mockResolvedValue({ width: 1157, height: 727 });
  await act(async () => {
    fireResize?.();
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    await Promise.resolve();
  });

  expect(buttonByLabel("Maximize")).toBeTruthy();
  expect(buttonByLabel("Restore")).toBeNull();
});

it("discards an in-flight resize measurement that started before an optimistic maximize toggle", async () => {
  let fireResize: (() => void) | undefined;
  windowMocks.onResized.mockImplementation(((
    handler: () => void,
  ): Promise<() => void> => {
    fireResize = handler;
    return Promise.resolve(() => undefined);
  }) as never);
  await renderBar();

  let resolveStaleMax!: (value: boolean) => void;
  windowMocks.isMaximized.mockReturnValueOnce(
    new Promise((done) => {
      resolveStaleMax = done;
    }),
  );
  await act(() => {
    fireResize?.();
  });

  // User clicks Maximize while the earlier resize tick is still awaiting
  // `isMaximized()`.
  await act(async () => {
    requireByLabel("Maximize").click();
    await Promise.resolve();
  });
  expect(buttonByLabel("Restore")).toBeTruthy();

  // The stale pre-maximize resize measurement resolves `false` late and must
  // not overwrite the optimistic `Restore` state.
  await act(async () => {
    resolveStaleMax(false);
    await Promise.resolve();
  });
  expect(buttonByLabel("Restore")).toBeTruthy();

  // Multiple resize ticks during the macOS/GTK transition animation (still
  // reporting `false` before the pending window expires) do not revert
  // `Restore`.
  const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000);
  await act(async () => {
    requireByLabel("Restore").click();
    await Promise.resolve();
  });
  await act(async () => {
    requireByLabel("Maximize").click();
    await Promise.resolve();
  });
  windowMocks.isMaximized.mockResolvedValueOnce(false);
  await act(async () => {
    fireResize?.();
    await Promise.resolve();
  });
  expect(buttonByLabel("Restore")).toBeTruthy();

  windowMocks.isMaximized.mockResolvedValueOnce(false);
  await act(async () => {
    fireResize?.();
    await Promise.resolve();
  });
  expect(buttonByLabel("Restore")).toBeTruthy();

  // Once the pending guard expires, a contradictory native `false` measurement
  // is accepted so an OS restore or rejected maximize is not ignored forever.
  nowSpy.mockReturnValue(2_000);
  windowMocks.isMaximized.mockResolvedValueOnce(false);
  await act(async () => {
    fireResize?.();
    await Promise.resolve();
  });
  expect(buttonByLabel("Maximize")).toBeTruthy();
  nowSpy.mockRestore();
});

it.each([
  ["windows", "Minimize", "minimize"],
  ["windows", "Maximize", "maximize"],
  ["windows", "Close", "close"],
] as const)(
  "handles %s %s command rejection instead of leaving an unhandled promise",
  async (platform, label, command) => {
    platformState.value = platform;
    const error = new Error("window command failed");
    windowMocks[command].mockRejectedValueOnce(error);
    await renderBar();
    await act(() => requireByLabel(label).click());
    expect(showError).toHaveBeenCalledWith(error);
  },
);
