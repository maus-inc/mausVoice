// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireElement } from "../../../test/helpers/dom";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { mountWithTheme } from "../../../test/helpers/render";
import { ScrollArea } from "./ScrollArea";

vi.mock("framer-motion", () => ({ useReducedMotion: () => false }));

ensureUiHarness();

type Mounted = ReturnType<typeof mountWithTheme>;

const pointerEvent = (
  type: string,
  init: MouseEventInit & { pointerId?: number },
) => {
  const { pointerId = 1, ...mouseInit } = init;
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    ...mouseInit,
  });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
};

let mounted: Mounted | undefined;

const mount = () => {
  mounted = mountWithTheme(
    <ScrollArea>
      <div>rows</div>
    </ScrollArea>,
  );
  const container = mounted.container;
  const root = requireElement(
    container.querySelector<HTMLElement>("[data-maus-scroll-area]"),
    "scroll area root",
  );
  const viewport = requireElement(
    container.querySelector<HTMLElement>("[data-maus-scroll-viewport]"),
    "scroll viewport",
  );
  const lane = requireElement(
    container.querySelector<HTMLElement>("[data-maus-scroll-lane]"),
    "scroll lane",
  );
  const thumb = requireElement(
    container.querySelector<HTMLElement>("[data-maus-scroll-thumb]"),
    "scroll thumb",
  );
  return { root, viewport, lane, thumb };
};

const stubLayout = (
  viewport: HTMLElement,
  lane: HTMLElement,
  {
    scrollHeight,
    clientHeight,
    trackHeight = clientHeight,
    scrollTop = 0,
  }: {
    scrollHeight: number;
    clientHeight: number;
    trackHeight?: number;
    scrollTop?: number;
  },
) => {
  let top = scrollTop;
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    get: () => clientHeight,
  });
  Object.defineProperty(viewport, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value;
    },
  });
  Object.defineProperty(lane, "clientHeight", {
    configurable: true,
    get: () => trackHeight,
  });
  return {
    getTop: () => top,
    setTop: (value: number) => {
      top = value;
    },
  };
};

const flush = () =>
  act(() => {
    vi.advanceTimersByTime(20);
  });

beforeEach(() => {
  vi.useFakeTimers();
  // Force the hook's setTimeout fallback so fake timers control the frame.
  vi.stubGlobal("requestAnimationFrame", undefined);
  vi.stubGlobal("cancelAnimationFrame", undefined);
});

afterEach(() => {
  act(() => mounted?.unmount());
  mounted = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("ScrollArea", () => {
  it("hides the thumb until the content overflows and a scroll happens", () => {
    const { root, viewport, lane, thumb } = mount();
    stubLayout(viewport, lane, { scrollHeight: 1000, clientHeight: 500 });
    flush();

    expect(root.dataset.scrollbarScrollable).toBe("true");
    expect(root.dataset.scrollbarVisible).toBe("false");
    expect(thumb.style.height).toBe("250px");
    expect(thumb.style.transform).toBe("translateY(0px)");

    act(() => {
      viewport.dispatchEvent(new Event("scroll"));
    });
    flush();
    expect(root.dataset.scrollbarVisible).toBe("true");
  });

  it("fades out after the idle delay", () => {
    const { root, viewport, lane } = mount();
    stubLayout(viewport, lane, { scrollHeight: 1000, clientHeight: 500 });
    flush();

    act(() => {
      viewport.dispatchEvent(new Event("scroll"));
    });
    flush();
    expect(root.dataset.scrollbarVisible).toBe("true");

    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(root.dataset.scrollbarVisible).toBe("false");
  });

  it("reveals on proximity and marks hover while the pointer is in the lane", () => {
    const { root, viewport, lane } = mount();
    stubLayout(viewport, lane, { scrollHeight: 1000, clientHeight: 500 });
    flush();

    act(() => {
      lane.dispatchEvent(new Event("pointerenter"));
    });
    expect(root.dataset.scrollbarHover).toBe("true");
    expect(root.dataset.scrollbarVisible).toBe("true");

    act(() => {
      lane.dispatchEvent(new Event("pointerleave"));
    });
    expect(root.dataset.scrollbarHover).toBe("false");
  });

  it("collapses the lane when the content fits", () => {
    const { root, viewport, lane, thumb } = mount();
    stubLayout(viewport, lane, { scrollHeight: 400, clientHeight: 500 });
    flush();

    expect(root.dataset.scrollbarScrollable).toBe("false");
    expect(thumb.style.height).toBe("0px");
  });

  it("pages the viewport when the track is pressed below the thumb", () => {
    const { viewport, lane } = mount();
    const layout = stubLayout(viewport, lane, {
      scrollHeight: 1000,
      clientHeight: 500,
    });
    flush();

    act(() => {
      lane.dispatchEvent(
        pointerEvent("pointerdown", { button: 0, clientY: 480 }),
      );
    });
    expect(layout.getTop()).toBe(500);
  });

  it("ignores a non-primary press on the track", () => {
    const { viewport, lane } = mount();
    const layout = stubLayout(viewport, lane, {
      scrollHeight: 1000,
      clientHeight: 500,
    });
    flush();

    act(() => {
      lane.dispatchEvent(
        pointerEvent("pointerdown", { button: 2, clientY: 480 }),
      );
    });
    expect(layout.getTop()).toBe(0);
  });

  it("forwards wheel input over the lane to the viewport", () => {
    const { viewport, lane } = mount();
    const layout = stubLayout(viewport, lane, {
      scrollHeight: 1000,
      clientHeight: 500,
    });
    flush();

    act(() => {
      lane.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: 120,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(layout.getTop()).toBe(120);
  });

  it("drags the thumb to move the viewport proportionally", () => {
    const { viewport, lane, thumb } = mount();
    const layout = stubLayout(viewport, lane, {
      scrollHeight: 1000,
      clientHeight: 500,
    });
    flush();

    Object.defineProperty(thumb, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(thumb, "hasPointerCapture", {
      configurable: true,
      value: () => false,
    });

    act(() => {
      thumb.dispatchEvent(
        pointerEvent("pointerdown", { button: 0, clientY: 100 }),
      );
    });
    act(() => {
      thumb.dispatchEvent(pointerEvent("pointermove", { clientY: 150 }));
    });
    act(() => {
      thumb.dispatchEvent(pointerEvent("pointerup", { clientY: 150 }));
    });

    expect(layout.getTop()).toBe(100);
  });

  it("re-measures when content grows inside a later child", async () => {
    const { root, viewport, lane } = mount();
    stubLayout(viewport, lane, { scrollHeight: 400, clientHeight: 500 });
    flush();
    expect(root.dataset.scrollbarScrollable).toBe("false");

    // A later child growing does not resize the first child the observer watches.
    await act(async () => {
      stubLayout(viewport, lane, { scrollHeight: 1000, clientHeight: 500 });
      viewport.firstElementChild?.appendChild(document.createElement("div"));
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(root.dataset.scrollbarScrollable).toBe("true");
  });

  it("measures before paint so a short page never paints then collapses the lane", () => {
    const { root } = mount();
    // The layout effect reads the viewport before the browser paints. In jsdom
    // there is no layout, so it reports the lane as not needed straight away
    // rather than defaulting to a reserved lane and collapsing on the next frame.
    expect(root.dataset.scrollbarScrollable).toBe("false");
  });
});
