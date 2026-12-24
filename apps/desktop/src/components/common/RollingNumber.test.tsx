// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";
import { RollingNumber } from "./RollingNumber";

ensureUiHarness();

const formatter = new Intl.NumberFormat("en");
const format = (value: number) => formatter.format(value);

describe("RollingNumber", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (from: number | null, to: number | null) => {
    act(() => {
      root.render(<RollingNumber from={from} to={to} format={format} />);
    });
  };

  const wheels = (state: string) =>
    Array.from(
      container.querySelectorAll<HTMLElement>(
        `[data-odometer-digit="${state}"]`,
      ),
    );

  beforeEach(() => {
    setMatchMedia(false);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the current value in stationary windows when nothing changed", () => {
    render(12_340, 12_340);

    expect(
      container.querySelector('[data-testid="rolling-number-accessible"]')
        ?.textContent,
    ).toBe("12,340");
    expect(wheels("static")).toHaveLength(5);
    expect(wheels("rolling")).toHaveLength(0);
    expect(wheels("entering")).toHaveLength(0);
    expect(wheels("leaving")).toHaveLength(0);
  });

  it("gives every digit the tall fading window, settled or rolling", () => {
    render(1_234, 1_236);

    const windows = container.querySelectorAll<HTMLElement>(
      "[data-odometer-window]",
    );
    expect(windows).toHaveLength(4);
    for (const window of windows) {
      expect(window.style.height).toBe("1.5em");
      expect(window.style.marginTop).toBe("-0.25em");
      expect(window.style.overflow).toBe("hidden");
      expect(window.style.maskImage).toContain("30%");
      expect(window.style.maskImage).toContain("70%");
    }
    // The rolling wrapper clips at its padding box; the 0.25em padding
    // puts that clip at the window bounds (where the mask is transparent)
    // and the negative margins cancel it in layout.
    for (const wheel of wheels("rolling")) {
      expect(wheel.style.overflow).toBe("hidden");
      expect(wheel.style.paddingTop).toBe("0.25em");
      expect(wheel.style.paddingBottom).toBe("0.25em");
      expect(wheel.style.marginTop).toBe("-0.25em");
      expect(wheel.style.marginBottom).toBe("-0.25em");
    }
  });

  it("shows a value that had no prior number in stationary windows", () => {
    render(null, 1_234);

    expect(wheels("static")).toHaveLength(4);
    expect(wheels("rolling")).toHaveLength(0);
    expect(wheels("entering")).toHaveLength(0);
    expect(
      container.querySelector('[data-testid="rolling-number-accessible"]')
        ?.textContent,
    ).toBe("1,234");
  });

  it("renders negative values as plain text without windows", () => {
    render(5, -3);

    expect(container.textContent).toBe("-3");
    expect(container.querySelector("[data-odometer-digit]")).toBeNull();
  });

  it("renders the placeholder when the metric is unavailable", () => {
    render(null, null);

    expect(container.textContent).toBe("--");
    expect(container.querySelector("[data-odometer-digit]")).toBeNull();
  });

  it("rolls only the digits that changed", () => {
    render(1_234, 1_236);

    expect(wheels("rolling")).toHaveLength(1);
    expect(wheels("static")).toHaveLength(3);
    expect(container.textContent).toContain(",");
  });

  it("rolls increasing digits upward", () => {
    render(8_599, 9_000);

    expect(wheels("rolling")).toHaveLength(4);
    for (const wheel of wheels("rolling")) {
      expect(wheel.getAttribute("data-direction")).toBe("up");
    }
  });

  it("rolls decreasing digits downward", () => {
    render(9_000, 8_599);

    for (const wheel of wheels("rolling")) {
      expect(wheel.getAttribute("data-direction")).toBe("down");
    }
  });

  it("keeps 9 to 0 travelling upward through the rollover", () => {
    render(19, 20);

    const rolling = wheels("rolling");
    const units = rolling[rolling.length - 1];
    expect(units.textContent).toBe("90");
  });

  it("keeps 0 to 9 travelling downward through the rollover", () => {
    render(20, 19);

    const rolling = wheels("rolling");
    const units = rolling[rolling.length - 1];
    expect(units.getAttribute("data-direction")).toBe("down");
    expect(units.textContent).toBe("90");
  });

  it("adds a leading digit and its separator without dropping the group", () => {
    render(999, 1_000);

    expect(wheels("entering")).toHaveLength(1);
    expect(container.textContent).toContain("1,000");
    expect(
      container.querySelector('[data-testid="rolling-number-accessible"]')
        ?.textContent,
    ).toBe("1,000");
  });

  it("removes a leading digit and its separator without shifting the rest", () => {
    render(1_000, 999);

    expect(wheels("leaving")).toHaveLength(1);
    expect(
      container.querySelector('[data-testid="rolling-number-accessible"]')
        ?.textContent,
    ).toBe("999");
  });

  it("renders zero", () => {
    render(1, 0);

    expect(
      container.querySelector('[data-testid="rolling-number-accessible"]')
        ?.textContent,
    ).toBe("0");
    expect(wheels("rolling")).toHaveLength(1);
  });

  it("exposes the settled value once and hides the wheels from assistive technology", () => {
    render(8_599, 9_000);

    const accessible = container.querySelector(
      '[data-testid="rolling-number-accessible"]',
    );
    expect(accessible?.textContent).toBe("9,000");
    expect(container.querySelector("[aria-live]")).toBeNull();
    const visible = container.querySelector('[aria-hidden="true"]');
    expect(visible?.textContent).not.toBe("");
  });
});
