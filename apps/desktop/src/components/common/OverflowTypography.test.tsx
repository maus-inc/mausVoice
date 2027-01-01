// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { theme } from "../../theme";
import { ListTile } from "./ListTile";
import { OverflowTypography } from "./OverflowTypography";

ensureUiHarness();
afterEach(() => vi.unstubAllGlobals());

it("makes clipped standalone text focusable without nesting a tab stop in a row", async () => {
  const observers: ResizeObserverCallback[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <ThemeProvider theme={theme}>
          <OverflowTypography>Long standalone text</OverflowTypography>
          <ListTile title="Long row text" onClick={() => undefined} />
          <ListTile title="Long non-action row text" />
        </ThemeProvider>,
      );
    });
    expect(host.firstElementChild?.getAttribute("tabindex")).toBeNull();
    const paragraphs = [...host.querySelectorAll("p")];
    for (const paragraph of paragraphs)
      Object.defineProperty(paragraph, "offsetWidth", {
        configurable: true,
        value: 300,
      });
    await act(async () => {
      for (const observer of observers) observer([], {} as ResizeObserver);
    });
    const standalone = host.querySelector<HTMLElement>('[tabindex="0"]')!;
    const row = host.querySelector<HTMLElement>('[role="button"]')!;
    expect(standalone.textContent).toContain("Long standalone text");
    expect(row.querySelector('[tabindex="0"]')).toBeNull();
    const nonActionRow = host.lastElementChild as HTMLElement;
    expect(nonActionRow.querySelector('[tabindex="0"]')?.textContent).toContain(
      "Long non-action row text",
    );
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
      );
      standalone.focus();
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    act(() => {
      standalone.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      standalone.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(
      document.querySelector<HTMLElement>('[role="tooltip"] > div')?.style
        .opacity,
    ).toBe("1");
    act(() => standalone.blur());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await act(async () => {
      row.focus();
    });
    expect(document.activeElement).toBe(row);
    const rowTooltip = [...document.querySelectorAll('[role="tooltip"]')].find(
      (tooltip) => tooltip.textContent === "Long row text",
    );
    expect(rowTooltip).toBeDefined();
    const clippedTitle = row.querySelector<HTMLElement>(
      '[data-mui-internal-clone-element="true"]',
    )!;
    act(() => {
      clippedTitle.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true }),
      );
      clippedTitle.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(
      (rowTooltip?.firstElementChild as HTMLElement | undefined)?.style.opacity,
    ).toBe("1");
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    act(() => row.blur());
    act(() => {
      clippedTitle.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      "Long row text",
    );
    act(() => {
      clippedTitle.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    const hoverTooltip = document.querySelector('[role="tooltip"]');
    expect(
      hoverTooltip === null ||
        (hoverTooltip.firstElementChild as HTMLElement).style.opacity === "0",
    ).toBe(true);
    for (const paragraph of paragraphs)
      Object.defineProperty(paragraph, "offsetWidth", {
        configurable: true,
        value: 0,
      });
    await act(async () => {
      for (const observer of observers) observer([], {} as ResizeObserver);
    });
    expect(host.firstElementChild?.getAttribute("tabindex")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("does not reopen the tooltip when overflow returns without a new hover", async () => {
  const observers: ResizeObserverCallback[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const measure = async (width: number) => {
    // jsdom reports every offset as 0, so the container needs a width of its
    // own before text narrower than it reads as not overflowing.
    for (const box of host.querySelectorAll("div"))
      Object.defineProperty(box, "offsetWidth", {
        configurable: true,
        value: 200,
      });
    for (const paragraph of host.querySelectorAll("p"))
      Object.defineProperty(paragraph, "offsetWidth", {
        configurable: true,
        value: width,
      });
    await act(async () => {
      for (const observer of observers) observer([], {} as ResizeObserver);
    });
  };
  try {
    await act(async () => {
      root.render(
        <ThemeProvider theme={theme}>
          <OverflowTypography>Long standalone text</OverflowTypography>
        </ThemeProvider>,
      );
    });
    await measure(300);
    const trigger = host.querySelector<HTMLElement>('[tabindex="0"]')!;
    vi.useFakeTimers();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();

    // The text stops overflowing, then overflows again with no new hover.
    await measure(10);
    await measure(300);
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  } finally {
    vi.useRealTimers();
    act(() => root.unmount());
    host.remove();
  }
});
