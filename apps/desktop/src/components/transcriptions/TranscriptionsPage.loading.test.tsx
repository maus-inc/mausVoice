// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transcription } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";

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

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import TranscriptionsPage from "./TranscriptionsPage";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe("TranscriptionsPage loading, empty, error, and revisit states", () => {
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
    act(() => {
      root?.unmount();
    });
    root = null;
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  const mountPage = async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/dashboard/transcriptions"] },
          createElement(TranscriptionsPage),
        ),
      );
    });
  };

  it("renders the skeleton during initial hydration and keeps the settled empty state on route revisit", async () => {
    const firstLoad = deferred<Transcription[]>();
    mocks.list.mockReturnValueOnce(firstLoad.promise);

    await mountPage();

    const skeleton = container.querySelector(
      '[data-testid="history-list-skeleton"]',
    );
    expect(skeleton).not.toBeNull();
    const skeletonDivider =
      skeleton?.querySelector<HTMLElement>("hr.MuiDivider-root");
    expect(skeletonDivider).not.toBeNull();
    if (skeletonDivider) {
      expect(getComputedStyle(skeletonDivider).width).toBe("64%");
      expect(getComputedStyle(skeletonDivider).marginLeft).toBe("auto");
      expect(getComputedStyle(skeletonDivider).marginRight).toBe("auto");
    }
    expect(container.textContent).not.toContain("No transcriptions yet.");

    await act(async () => {
      firstLoad.resolve([]);
      await firstLoad.promise;
    });

    expect(
      container.querySelector('[data-testid="history-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("No transcriptions yet.");
    expect(getAppState().transcriptions.status).toBe("success");

    // Unmount (leaving History) and remount (revisiting History) while the
    // background refresh is still pending: the settled empty state must stay
    // visible without flashing the initial loading skeleton again.
    act(() => {
      root?.unmount();
    });
    root = null;
    expect(getAppState().transcriptions.status).toBe("success");

    const revisitLoad = deferred<Transcription[]>();
    mocks.list.mockReturnValueOnce(revisitLoad.promise);

    await mountPage();

    expect(
      container.querySelector('[data-testid="history-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("No transcriptions yet.");

    await act(async () => {
      revisitLoad.resolve([]);
      await revisitLoad.promise;
    });
  });

  it("leaves the import action to the header, so the empty state does not repeat it", async () => {
    mocks.list.mockResolvedValueOnce([]);

    await mountPage();

    const emptyState = container.querySelector("[data-empty-state]");
    expect(emptyState?.querySelector("button")).toBeNull();
    expect(
      emptyState?.querySelector('[data-empty-art="history"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("No transcriptions yet.");

    const headerImport = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Import audio",
    );
    expect(headerImport).toBeDefined();

    await act(async () => {
      headerImport?.click();
    });

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Import audio",
    );
  });

  it("renders the error state with a retry button when the repository fails", async () => {
    mocks.list.mockRejectedValueOnce(new Error("sqlite busy"));

    await mountPage();

    expect(
      container.querySelector('[data-testid="history-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("Couldn't load your history.");
    expect(container.textContent).not.toContain("No transcriptions yet.");

    const retryLoad = deferred<Transcription[]>();
    mocks.list.mockReturnValueOnce(retryLoad.promise);

    const retryButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Try again",
    );
    expect(retryButton).toBeDefined();

    await act(async () => {
      retryButton?.click();
    });

    expect(
      container.querySelector('[data-testid="history-list-skeleton"]'),
    ).not.toBeNull();

    await act(async () => {
      retryLoad.resolve([]);
      await retryLoad.promise;
    });

    expect(container.textContent).toContain("No transcriptions yet.");
  });
});
