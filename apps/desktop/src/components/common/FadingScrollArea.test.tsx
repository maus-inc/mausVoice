// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { FadingScrollArea } from "./FadingScrollArea";

ensureUiHarness();

let frames: FrameRequestCallback[] = [];

const flushFrames = () => {
  const pending = frames;
  frames = [];
  act(() => {
    for (const callback of pending) callback(0);
  });
};

const mount = (element: React.ReactElement) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(element));
  return {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
};

const setGeometry = (
  viewport: HTMLElement,
  geometry: { scrollHeight: number; clientHeight: number; scrollTop: number },
) => {
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: geometry.scrollHeight,
  });
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    value: geometry.clientHeight,
  });
  Object.defineProperty(viewport, "scrollTop", {
    configurable: true,
    writable: true,
    value: geometry.scrollTop,
  });
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FadingScrollArea", () => {
  it("writes both fade opacities from one frame and coalesces scroll bursts", () => {
    const onScroll = vi.fn();
    const { host, unmount } = mount(
      <FadingScrollArea onScroll={onScroll}>content</FadingScrollArea>,
    );
    try {
      const viewport = host.querySelector<HTMLElement>(
        '[data-testid="fading-scroll-viewport"]',
      );
      const top = host.querySelector<HTMLElement>(
        '[data-testid="fading-scroll-top"]',
      );
      const bottom = host.querySelector<HTMLElement>(
        '[data-testid="fading-scroll-bottom"]',
      );
      expect(viewport).not.toBeNull();
      expect(top).not.toBeNull();
      expect(bottom).not.toBeNull();
      if (!viewport || !top || !bottom) return;

      setGeometry(viewport, {
        scrollHeight: 1000,
        clientHeight: 200,
        scrollTop: 0,
      });

      // The mount schedules one frame; it reads geometry at flush time.
      flushFrames();
      expect(top.style.opacity).toBe("0");
      expect(bottom.style.opacity).toBe("1");

      // A burst of scroll events in one frame must produce one scheduled frame.
      frames = [];
      viewport.scrollTop = 400;
      act(() => {
        for (let index = 0; index < 3; index += 1) {
          viewport.dispatchEvent(new Event("scroll", { bubbles: true }));
        }
      });
      expect(onScroll).toHaveBeenCalledTimes(3);
      expect(frames).toHaveLength(1);

      flushFrames();
      expect(top.style.opacity).toBe("1");
      expect(bottom.style.opacity).toBe("1");
    } finally {
      unmount();
    }
  });

  it("keeps both fades hidden when the content does not overflow", () => {
    const { host, unmount } = mount(
      <FadingScrollArea>content</FadingScrollArea>,
    );
    try {
      const viewport = host.querySelector<HTMLElement>(
        '[data-testid="fading-scroll-viewport"]',
      );
      const top = host.querySelector<HTMLElement>(
        '[data-testid="fading-scroll-top"]',
      );
      const bottom = host.querySelector<HTMLElement>(
        '[data-testid="fading-scroll-bottom"]',
      );
      if (!viewport || !top || !bottom) throw new Error("missing nodes");

      setGeometry(viewport, {
        scrollHeight: 200,
        clientHeight: 200,
        scrollTop: 0,
      });
      flushFrames();

      expect(top.style.opacity).toBe("0");
      expect(bottom.style.opacity).toBe("0");
    } finally {
      unmount();
    }
  });
});
