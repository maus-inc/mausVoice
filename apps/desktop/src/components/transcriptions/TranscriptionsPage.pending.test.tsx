// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transcription } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { pendingHistoryRevealDelayMs, rowResolveMs } from "../../styles/motion";

const mocks = vi.hoisted(() => ({
  list: vi.fn<() => Promise<Transcription[]>>(),
  error: vi.fn(),
}));

vi.mock("../../repos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../repos")>();
  return {
    ...actual,
    getTranscriptionRepo: () => ({
      ...actual.getTranscriptionRepo(),
      listTranscriptions: mocks.list,
    }),
  };
});

vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));

vi.mock("./TranscriptRow", () => ({
  TranscriptionRow: ({ id }: { id: string }) =>
    createElement("div", { "data-testid": `row-${id}` }, id),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import TranscriptionsPage from "./TranscriptionsPage";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const hoursAgo = (hours: number): string =>
  new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

/** Noon on a day offset from today in the runner's own zone. */
const localNoon = (dayOffset: number): string => {
  const date = new Date();
  date.setDate(date.getDate() + dayOffset);
  date.setHours(12, 0, 0, 0);
  return date.toISOString();
};

const row = (id: string, createdAt: string): Transcription =>
  ({ id, createdAt, transcript: id }) as Transcription;

const pending = (id: string, createdAt: string) => ({ id, createdAt });

const pendingRows = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-testid="pending-history-row"]'));

describe("TranscriptionsPage incoming saves", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    localStorage.clear();
    mocks.list.mockReset();
    mocks.error.mockReset();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  const mountPage = async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: {} },
          createElement(
            MemoryRouter,
            { initialEntries: ["/dashboard/transcriptions"] },
            createElement(TranscriptionsPage),
          ),
        ),
      );
    });
  };

  it("puts an incoming save above the saved rows it will join", async () => {
    mocks.list.mockResolvedValueOnce([row("t1", hoursAgo(30))]);
    await mountPage();

    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.pendingHistoryEntries = [
          pending("saving", hoursAgo(0)),
        ];
      });
    });

    const [incoming] = pendingRows(container);
    const saved = container.querySelector('[data-testid="row-t1"]');
    expect(incoming).toBeDefined();
    expect(saved).not.toBeNull();
    expect(
      incoming.compareDocumentPosition(saved as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      container.querySelector('[data-testid="history-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).not.toContain("No transcriptions yet.");
  });

  it("leaves the empty state as soon as a save is in flight", async () => {
    mocks.list.mockResolvedValueOnce([]);
    await mountPage();
    expect(container.textContent).toContain("No transcriptions yet.");

    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.pendingHistoryEntries = [
          pending("saving", hoursAgo(0)),
        ];
      });
    });

    expect(pendingRows(container)).toHaveLength(1);
    expect(container.textContent).not.toContain("No transcriptions yet.");
    expect(
      container.querySelector('[data-testid="history-list-skeleton"]'),
    ).toBeNull();
  });

  it("groups the incoming row under the day the person spoke", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-30T12:00:00.000Z"));
    try {
      mocks.list.mockResolvedValueOnce([
        row("yesterday", localNoon(-1)),
        row("older", localNoon(-3)),
      ]);
      await mountPage();

      act(() => {
        produceAppState((draft) => {
          draft.transcriptions.pendingHistoryEntries = [
            pending("saving", localNoon(0)),
          ];
        });
      });

      expect(container.textContent).toContain("Today");
      expect(container.textContent).toContain("Yesterday");
      const [incoming] = pendingRows(container);
      expect(incoming).toBeDefined();
      expect(
        incoming.compareDocumentPosition(
          container.querySelector('[data-testid="row-yesterday"]') as Node,
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a slow older save below a row that already landed", async () => {
    mocks.list.mockResolvedValueOnce([row("newer", hoursAgo(1))]);
    await mountPage();

    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.pendingHistoryEntries = [
          pending("slow", hoursAgo(3)),
        ];
      });
    });

    const [incoming] = pendingRows(container);
    const newer = container.querySelector('[data-testid="row-newer"]');
    expect(incoming).toBeDefined();
    expect(
      (newer as Node).compareDocumentPosition(incoming) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps the header count at persisted records while a placeholder is in flight", async () => {
    mocks.list.mockResolvedValueOnce([row("t1", hoursAgo(30))]);
    await mountPage();
    expect(container.textContent).toContain("1 transcription");

    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.pendingHistoryEntries = [
          pending("saving", hoursAgo(0)),
        ];
      });
    });

    expect(pendingRows(container)).toHaveLength(1);
    expect(container.textContent).toContain("1 transcription");
    expect(container.textContent).not.toContain("2 transcriptions");
  });

  it("counts zero persisted records while only a placeholder is visible", async () => {
    mocks.list.mockResolvedValueOnce([]);
    await mountPage();

    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.pendingHistoryEntries = [
          pending("saving", hoursAgo(0)),
        ];
      });
    });

    expect(pendingRows(container)).toHaveLength(1);
    expect(container.textContent).toContain("0 transcriptions");
    expect(container.textContent).not.toContain("1 transcription");
  });

  it("counts the row once it is persisted, not when the placeholder appeared", async () => {
    mocks.list.mockResolvedValueOnce([]);
    await mountPage();

    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.pendingHistoryEntries = [
          pending("saving", hoursAgo(0)),
        ];
      });
    });
    expect(container.textContent).toContain("0 transcriptions");

    act(() => {
      produceAppState((draft) => {
        draft.transcriptionById.saving = row("saving", hoursAgo(0));
        draft.transcriptions.transcriptionIds = ["saving"];
        draft.transcriptions.pendingHistoryEntries = [];
      });
    });

    expect(pendingRows(container)).toHaveLength(0);
    expect(container.textContent).toContain("1 transcription");
  });

  it("keeps the incoming row when the person leaves History mid-save", async () => {
    mocks.list.mockResolvedValueOnce([row("t1", hoursAgo(30))]);
    await mountPage();

    const incomingEntry = pending("saving", hoursAgo(0));
    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.pendingHistoryEntries = [incomingEntry];
      });
    });

    act(() => {
      root?.unmount();
    });
    root = null;

    expect(getAppState().transcriptions.pendingHistoryEntries).toEqual([
      incomingEntry,
    ]);
    expect(getAppState().transcriptions.transcriptionIds).toEqual(["t1"]);
  });

  it("resolves a finished save into its card instead of cutting", async () => {
    mocks.list.mockResolvedValueOnce([]);
    await mountPage();

    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.pendingHistoryEntries = [
          pending("saving", hoursAgo(0)),
        ];
      });
    });
    await act(async () => {
      await new Promise((settle) =>
        setTimeout(settle, pendingHistoryRevealDelayMs + 40),
      );
    });

    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.pendingHistoryEntries = [];
        draft.transcriptions.transcriptionIds = ["saving"];
        draft.transcriptionById["saving"] = row("saving", hoursAgo(0));
      });
    });

    expect(
      container.querySelector('[data-testid="pending-history-resolve"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="row-saving"]'),
    ).not.toBeNull();
    // The header counts saved records, and the swap is the moment the record
    // exists, so the count moves once rather than twice.
    expect(container.textContent).toContain("1 transcription");

    await act(async () => {
      await new Promise((settle) => setTimeout(settle, rowResolveMs + 40));
    });
    expect(
      container.querySelector('[data-testid="pending-history-resolve"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="row-saving"]'),
    ).not.toBeNull();
  });
});
