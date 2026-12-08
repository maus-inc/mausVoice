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
    await act(async () => {
      row.focus();
    });
    expect(document.activeElement).toBe(row);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      "Long row text",
    );
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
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
