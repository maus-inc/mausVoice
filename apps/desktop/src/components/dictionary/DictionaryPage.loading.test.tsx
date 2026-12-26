// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Term } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  listTerms: vi.fn<() => Promise<Term[]>>(),
  error: vi.fn(),
}));

vi.mock("../../repos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../repos")>();
  return {
    ...actual,
    getTermRepo: () => ({
      ...actual.getTermRepo(),
      listTerms: mocks.listTerms,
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

import DictionaryPage from "./DictionaryPage";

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

describe("DictionaryPage loading, empty, and error states", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    mocks.listTerms.mockReset();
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
      root?.render(createElement(DictionaryPage));
    });
  };

  it("renders the skeleton during initial hydration before settling to empty", async () => {
    const firstLoad = deferred<Term[]>();
    mocks.listTerms.mockReturnValueOnce(firstLoad.promise);

    await mountPage();

    expect(
      container.querySelector('[data-testid="dictionary-list-skeleton"]'),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("No dictionary terms yet");

    await act(async () => {
      firstLoad.resolve([]);
      await firstLoad.promise;
    });

    expect(
      container.querySelector('[data-testid="dictionary-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("Teach mausVoice your vocabulary");
    expect(container.textContent).toContain(
      "Add names and terms it may mishear",
    );
    expect(container.textContent).not.toContain("It's quiet in here");
    expect(
      container
        .querySelector("[data-dictionary-empty-illustration]")
        ?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(
      container.querySelectorAll("button[data-dictionary-add]"),
    ).toHaveLength(1);
    expect(
      container.querySelector<HTMLButtonElement>("button[data-dictionary-add]")
        ?.textContent,
    ).toContain("Add term");

    expect(getAppState().dictionary.status).toBe("success");

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>("button[data-dictionary-add]")
        ?.click();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("opens the add-term dialog from the empty state", async () => {
    mocks.listTerms.mockResolvedValueOnce([]);

    await mountPage();
    await act(async () => {
      await Promise.resolve();
    });

    const addTerm = container.querySelector<HTMLButtonElement>(
      "button[data-dictionary-add]",
    );
    expect(addTerm?.textContent?.trim()).toBe("Add term");
    expect(addTerm).toBeDefined();

    await act(async () => {
      addTerm?.click();
    });

    expect(document.body.textContent).toContain("Add term");
  });

  it("renders error copy with a retry button when listTerms rejects", async () => {
    mocks.listTerms.mockRejectedValueOnce(new Error("sqlite busy"));

    await mountPage();

    expect(
      container.querySelector('[data-testid="dictionary-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("Couldn't load your dictionary.");
    expect(container.textContent).not.toContain("No dictionary terms yet");

    const retryLoad = deferred<Term[]>();
    mocks.listTerms.mockReturnValueOnce(retryLoad.promise);

    const retryButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Try again",
    );
    expect(retryButton).toBeDefined();

    await act(async () => {
      retryButton?.click();
    });

    expect(
      container.querySelector('[data-testid="dictionary-list-skeleton"]'),
    ).not.toBeNull();

    await act(async () => {
      retryLoad.resolve([]);
      await retryLoad.promise;
    });

    expect(container.textContent).toContain("Teach mausVoice your vocabulary");
    expect(container.textContent).not.toContain("It's quiet in here");
  });
});
