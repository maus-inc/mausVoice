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
});
