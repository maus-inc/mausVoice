// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import { mountWithTheme } from "../../../test/helpers/render";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import {
  PendingHistoryAnnouncer,
  PendingHistoryRow,
} from "./PendingHistoryRow";

const status = (container: HTMLElement) =>
  container.querySelector('[role="status"]');

const pendingRow = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-testid="pending-history-row"]');

describe("PendingHistoryAnnouncer", () => {
  afterEach(() => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("keeps a polite status region mounted and silent before a save", () => {
    const { container, unmount } = mountWithTheme(
      createElement(PendingHistoryAnnouncer),
    );

    expect(status(container)).not.toBeNull();
    expect(status(container)?.getAttribute("aria-busy")).toBeNull();
    expect(status(container)?.textContent).toBe("");

    unmount();
  });

  it("announces a save that starts after the announcer is already mounted", () => {
    const { container, unmount } = mountWithTheme(
      createElement(PendingHistoryAnnouncer),
    );
    expect(status(container)?.textContent).toBe("");

    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.pendingHistoryEntries = [
          { id: "saving", createdAt: new Date().toISOString() },
        ];
      });
    });

    expect(status(container)?.textContent).toBe(
      "Saving transcription to History",
    );
    expect(status(container)?.getAttribute("aria-busy")).toBeNull();

    unmount();
  });
});

describe("PendingHistoryRow", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is decoration: hidden from assistive tech and not interactive", () => {
    const { container, unmount } = mountWithTheme(
      createElement(PendingHistoryRow, { revealed: true }),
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

  it("paints at the opacity the slot hands it", () => {
    const hidden = mountWithTheme(
      createElement(PendingHistoryRow, { revealed: false }),
    );
    const hiddenRow = pendingRow(hidden.container) as HTMLElement;
    expect(getComputedStyle(hiddenRow).opacity).toBe("0");
    // An opacity fade only; the shared baseline collapses it under reduced
    // motion, and nothing here moves.
    expect(getComputedStyle(hiddenRow).transition).toContain("opacity");
    hidden.unmount();

    const shown = mountWithTheme(
      createElement(PendingHistoryRow, { revealed: true }),
    );
    expect(
      getComputedStyle(pendingRow(shown.container) as HTMLElement).opacity,
    ).toBe("1");
    shown.unmount();
  });
});
