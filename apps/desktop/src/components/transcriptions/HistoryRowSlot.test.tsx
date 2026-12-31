// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material/styles";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { THEME_PROVIDER_CONFIG, theme } from "../../theme";
import { pendingHistoryRevealDelayMs, rowResolveMs } from "../../styles/motion";
import { setMatchMedia } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("./TranscriptRow", () => ({
  TranscriptionRow: ({ id }: { id: string }) =>
    createElement("div", { "data-testid": `row-${id}` }, id),
}));

import { HistoryRowSlot, type HistoryRowSlotProps } from "./HistoryRowSlot";

const mountSlot = (props: HistoryRowSlotProps) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (next: HistoryRowSlotProps) =>
    act(() =>
      root.render(
        createElement(
          ThemeProvider,
          { theme, ...THEME_PROVIDER_CONFIG },
          createElement(HistoryRowSlot, next),
        ),
      ),
    );
  render(props);
  return {
    container,
    render,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
};

const pendingRow = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-testid="pending-history-row"]');

const resolveOverlay = (container: HTMLElement) =>
  container.querySelector('[data-testid="pending-history-resolve"]');

const row = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-testid="row-${id}"]`);

const settle = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });

describe("HistoryRowSlot", () => {
  afterEach(() => {
    setMatchMedia(false);
  });

  it("keeps the placeholder hidden until the reveal delay passes", async () => {
    const { container, unmount } = mountSlot({ id: "saving", pending: true });

    const placeholder = pendingRow(container) as HTMLElement;
    expect(getComputedStyle(placeholder).opacity).toBe("0");
    expect(getComputedStyle(placeholder).transition).toContain("opacity");

    await act(async () => {
      await settle(pendingHistoryRevealDelayMs + 40);
    });
    expect(getComputedStyle(placeholder).opacity).toBe("1");
    expect(resolveOverlay(container)).toBeNull();

    unmount();
  });

  it("resolves a revealed placeholder into its row instead of cutting", async () => {
    const { container, render, unmount } = mountSlot({
      id: "saving",
      pending: true,
    });
    const placeholder = pendingRow(container);

    await act(async () => {
      await settle(pendingHistoryRevealDelayMs + 40);
    });
    render({ id: "saving", pending: false });

    const resolved = row(container, "saving");
    expect(resolved).not.toBeNull();
    expect(pendingRow(container)).toBeNull();
    expect(resolveOverlay(container)).not.toBeNull();
    const cardLayer = resolved?.parentElement as HTMLElement;
    expect(getComputedStyle(cardLayer).animation).not.toBe("none");
    // The card's enter runs on its own layer. If it sat on the slot, its
    // opacity would hide the exiting bars and they would flash instead of fade.
    expect(cardLayer.contains(resolveOverlay(container))).toBe(false);
    expect(
      getComputedStyle(resolveOverlay(container) as HTMLElement).animation,
    ).not.toBe("none");

    await act(async () => {
      await settle(rowResolveMs + 40);
    });
    expect(resolveOverlay(container)).toBeNull();
    // The row keeps its node across the settle, so it is not remounted and the
    // state it owns survives the placeholder finishing its exit.
    expect(row(container, "saving")).toBe(resolved);
    expect(placeholder?.isConnected).toBe(false);

    unmount();
  });

  it("takes the slot directly when the save settles before the placeholder paints", () => {
    const { container, render, unmount } = mountSlot({
      id: "quick",
      pending: true,
    });
    render({ id: "quick", pending: false });

    expect(row(container, "quick")).not.toBeNull();
    expect(resolveOverlay(container)).toBeNull();

    unmount();
  });

  it("skips the blur under reduced motion", async () => {
    setMatchMedia(true);
    const { container, render, unmount } = mountSlot({
      id: "calm",
      pending: true,
    });

    await act(async () => {
      await settle(pendingHistoryRevealDelayMs + 40);
    });
    render({ id: "calm", pending: false });

    expect(row(container, "calm")).not.toBeNull();
    expect(resolveOverlay(container)).toBeNull();

    unmount();
  });
});
