// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { StatusTooltip } from "./StatusTooltip";

ensureUiHarness();
afterEach(() => vi.useRealTimers());

it("keeps a hover-open status available while the pointer crosses onto it", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <StatusTooltip label="Managed by your organization">i</StatusTooltip>,
      ),
    );
    const button = host.querySelector<HTMLButtonElement>("button")!;
    vi.useFakeTimers();
    act(() =>
      button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
    );
    await act(async () => vi.advanceTimersByTimeAsync(250));
    const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    if (tooltip === null) return;
    expect(tooltip.classList.contains("MuiTooltip-popperInteractive")).toBe(
      true,
    );
    act(() => {
      button.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: tooltip,
        }),
      );
      tooltip.dispatchEvent(
        new MouseEvent("mouseover", {
          bubbles: true,
          relatedTarget: button,
        }),
      );
    });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(document.querySelector('[role="tooltip"]')).toBe(tooltip);
    expect(tooltip.textContent).toBe("Managed by your organization");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps the status visible when the pointer leaves a focused button", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <StatusTooltip label="Managed by your organization">i</StatusTooltip>,
      ),
    );
    const button = host.querySelector<HTMLButtonElement>("button")!;
    vi.useFakeTimers();
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
      );
      button.focus();
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      "Managed by your organization",
    );
    act(() => {
      button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      button.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      "Managed by your organization",
    );
    expect(
      document.querySelector<HTMLElement>('[role="tooltip"] > div')?.style
        .opacity,
    ).toBe("1");
    act(() => button.blur());
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(
      document.querySelector<HTMLElement>('[role="tooltip"] > div')?.style
        .opacity,
    ).toBe("0");
    act(() =>
      button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
    );
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(
      document.querySelector<HTMLElement>('[role="tooltip"] > div')?.style
        .opacity,
    ).toBe("1");
    act(() =>
      button.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(300));
    const closedTooltip = document.querySelector('[role="tooltip"]');
    expect(
      closedTooltip === null ||
        (closedTooltip.firstElementChild as HTMLElement).style.opacity === "0",
    ).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
