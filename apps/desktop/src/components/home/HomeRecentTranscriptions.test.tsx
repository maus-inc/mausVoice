// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  refreshVisible: vi.fn<() => Promise<void>>(),
  error: vi.fn(),
}));

vi.mock("../../utils/visible-transcriptions", () => ({
  refreshVisibleTranscriptions: mocks.refreshVisible,
}));

vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));

vi.mock("../transcriptions/TranscriptRow", () => ({
  TranscriptionRow: ({ id }: { id: string }) => (
    <div data-testid={`row-${id}`}>{id}</div>
  ),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import { HomeRecentTranscriptions } from "./HomeRecentTranscriptions";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("HomeRecentTranscriptions loading, empty, and error states", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    mocks.refreshVisible.mockReset().mockResolvedValue(undefined);
    mocks.error.mockReset();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  const mountComponent = async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(
          MemoryRouter,
          null,
          createElement(HomeRecentTranscriptions),
        ),
      );
    });
  };

  it("renders a 2-row skeleton during initial hydration before settling to empty", async () => {
    await mountComponent();

    const skeleton = container.querySelector(
      '[data-testid="history-list-skeleton"]',
    );
    expect(skeleton).not.toBeNull();
    expect(skeleton?.children.length).toBe(2);
    expect(container.textContent).not.toContain("No transcriptions yet.");

    act(() => {
      produceAppState((draft) => {
        draft.transcriptions.status = "success";
      });
    });

    expect(
      container.querySelector('[data-testid="history-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("No transcriptions yet.");
    expect(container.textContent).toContain(
      "Dictate something, and it will appear here.",
    );

    const emptyState = container.querySelector("[data-empty-state]");
    expect(emptyState?.getAttribute("data-density")).toBe("compact");
    expect(
      emptyState?.querySelector('[data-empty-art="history"]'),
    ).not.toBeNull();

    const openHistory = Array.from(container.querySelectorAll("*")).find(
      (node) => node.textContent?.trim() === "Open history",
    );
    expect(openHistory).toBeDefined();
  });

  it("renders error copy and retries refreshVisibleTranscriptions when status is error", async () => {
    produceAppState((draft) => {
      draft.transcriptions.status = "error";
    });

    await mountComponent();

    expect(container.textContent).toContain("Couldn't load your history.");
    expect(container.textContent).not.toContain("No transcriptions yet.");

    const errorState = container.querySelector(
      '[data-testid="list-load-error-state"]',
    );
    expect(errorState?.getAttribute("data-density")).toBe("compact");
    expect(errorState?.querySelector("[data-empty-art]")).toBeNull();

    const retryButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Try again",
    );
    expect(retryButton).toBeDefined();

    await act(async () => {
      retryButton?.click();
    });

    expect(mocks.refreshVisible).toHaveBeenCalledTimes(1);
  });

  it("keeps settled rows visible during background refreshes", async () => {
    produceAppState((draft) => {
      draft.transcriptions.transcriptionIds = ["t1", "t2", "t3"];
      draft.transcriptions.status = "loading";
    });

    await mountComponent();

    expect(
      container.querySelector('[data-testid="history-list-skeleton"]'),
    ).toBeNull();
    expect(container.querySelector('[data-testid="row-t1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="row-t2"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="row-t3"]')).toBeNull();
  });

  it("shows the incoming save above saved rows and keeps the two-slot limit", async () => {
    produceAppState((draft) => {
      draft.transcriptions.transcriptionIds = ["t1", "t2"];
      draft.transcriptions.status = "success";
      draft.transcriptions.pendingHistoryEntries = [
        { id: "saving", createdAt: "2026-12-30T09:00:00.000Z" },
      ];
    });

    await mountComponent();

    const pending = container.querySelector(
      '[data-testid="pending-history-row"]',
    );
    const firstSaved = container.querySelector('[data-testid="row-t1"]');
    expect(pending).not.toBeNull();
    expect(firstSaved).not.toBeNull();
    // Newest first: the row on its way in takes the top slot, and only the
    // remaining slot goes to a saved row.
    expect(
      (pending as Node).compareDocumentPosition(firstSaved as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(container.querySelector('[data-testid="row-t2"]')).toBeNull();
    expect(container.textContent).not.toContain("No transcriptions yet.");
  });

  it("keeps the empty state away while only a save is in flight", async () => {
    produceAppState((draft) => {
      draft.transcriptions.status = "success";
      draft.transcriptions.pendingHistoryEntries = [
        { id: "saving", createdAt: "2026-12-30T09:00:00.000Z" },
      ];
    });

    await mountComponent();

    expect(
      container.querySelector('[data-testid="pending-history-row"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="history-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).not.toContain("No transcriptions yet.");
  });

  it("draws every pending row and leaves the live region to the app root", async () => {
    produceAppState((draft) => {
      draft.transcriptions.pendingHistoryEntries = [
        { id: "one", createdAt: "2026-12-30T09:00:00.000Z" },
        { id: "two", createdAt: "2026-12-30T09:00:01.000Z" },
      ];
    });

    await mountComponent();

    // One status region sits above the routes, so a second save is announced
    // without this surface mounting another one. A region mounted here would
    // also announce nothing when the surface opened mid-save, which is the
    // reason it moved.
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(0);
    expect(
      container.querySelectorAll('[data-testid="pending-history-row"]'),
    ).toHaveLength(2);
  });
});
