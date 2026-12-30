// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pendingHistoryRevealDelayMs } from "../../styles/motion";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import { mountWithTheme } from "../../../test/helpers/render";
import {
  PendingHistoryAnnouncer,
  PendingHistoryRow,
} from "./PendingHistoryRow";

const status = (container: HTMLElement) =>
  container.querySelector('[role="status"]');

const pendingRow = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-testid="pending-history-row"]');

describe("PendingHistoryAnnouncer", () => {
  it("keeps a polite status region mounted and silent before a save", () => {
    const { container, unmount } = mountWithTheme(
      createElement(PendingHistoryAnnouncer, { active: false }),
    );

    expect(status(container)).not.toBeNull();
    expect(status(container)?.getAttribute("aria-busy")).toBe("false");
    expect(status(container)?.textContent).toBe("");

    unmount();
  });

  it("announces the save while an entry is pending", () => {
    const { container, unmount } = mountWithTheme(
      createElement(PendingHistoryAnnouncer, { active: true }),
    );

    expect(status(container)?.textContent).toBe(
      "Saving transcription to History",
    );
    expect(status(container)?.getAttribute("aria-busy")).toBe("true");

    unmount();
  });
});

describe("PendingHistoryRow", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is decoration: hidden from assistive tech and not interactive", () => {
    const { container, unmount } = mountWithTheme(
      createElement(PendingHistoryRow),
    );
    const row = pendingRow(container);

    expect(row).not.toBeNull();
    expect(row?.getAttribute("aria-hidden")).toBe("true");
    expect(
      row?.querySelectorAll("a, button, input, select, textarea, [tabindex]"),
    ).toHaveLength(0);
    expect(getComputedStyle(row as HTMLElement).pointerEvents).toBe("none");

    unmount();
  });

  it("waits a beat before painting so a fast save never flashes a skeleton", () => {
    vi.useFakeTimers();
    const { container, unmount } = mountWithTheme(
      createElement(PendingHistoryRow),
    );
    const row = pendingRow(container) as HTMLElement;

    expect(getComputedStyle(row).opacity).toBe("0");
    // An opacity fade only; the shared baseline collapses it under reduced
    // motion, and nothing here moves.
    expect(getComputedStyle(row).transition).toContain("opacity");

    act(() => {
      vi.advanceTimersByTime(pendingHistoryRevealDelayMs - 1);
    });
    expect(getComputedStyle(row).opacity).toBe("0");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(getComputedStyle(row).opacity).toBe("1");

    unmount();
  });
});
