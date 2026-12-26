// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Conversation } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  listConversations: vi.fn<() => Promise<Conversation[]>>(),
  error: vi.fn(),
}));

vi.mock("../../repos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../repos")>();
  return {
    ...actual,
    getConversationRepo: () => ({
      ...actual.getConversationRepo(),
      listConversations: mocks.listConversations,
    }),
  };
});

vi.mock("../../utils/log.utils", () => ({
  getLogger: () => ({
    verbose: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    error: mocks.error,
  }),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import { ChatsSideEffects } from "./ChatsSideEffects";
import { ConversationListLayout } from "./ConversationListLayout";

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

describe("ConversationListLayout and ChatsSideEffects loading, empty, error, and revisit states", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    mocks.listConversations.mockReset();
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

  const mountSidebar = async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(
          "div",
          null,
          createElement(ChatsSideEffects),
          createElement(ConversationListLayout, {
            selectedId: null,
            onSelect: () => undefined,
            onNewChat: () => undefined,
            onDelete: () => undefined,
          }),
        ),
      );
    });
  };

  it("renders the skeleton during initial hydration and preserves settled empty state on revisit", async () => {
    const firstLoad = deferred<Conversation[]>();
    mocks.listConversations.mockReturnValueOnce(firstLoad.promise);

    await mountSidebar();

    expect(
      container.querySelector('[data-testid="conversation-list-skeleton"]'),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("No conversations yet");

    await act(async () => {
      firstLoad.resolve([]);
      await firstLoad.promise;
    });

    expect(
      container.querySelector('[data-testid="conversation-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("No conversations yet");
    expect(container.textContent).toContain("Start one with New Thread above.");
    expect(getAppState().chat.status).toBe("success");

    // The rail is 232px wide, so its settled state uses the compact density of
    // the shared frame rather than the page heading.
    const frame = container.querySelector('[data-state-message=""]');
    expect(frame?.getAttribute("data-density")).toBe("compact");
    expect(frame?.querySelector("h2")).toBeNull();
    expect(frame?.querySelector("p")?.textContent).toBe("No conversations yet");

    // Unmount and remount: settled empty state must remain visible without
    // flashing the initial skeleton again.
    act(() => {
      root?.unmount();
    });
    root = null;
    expect(getAppState().chat.status).toBe("success");

    const revisitLoad = deferred<Conversation[]>();
    mocks.listConversations.mockReturnValueOnce(revisitLoad.promise);

    await mountSidebar();

    expect(
      container.querySelector('[data-testid="conversation-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("No conversations yet");

    await act(async () => {
      revisitLoad.resolve([]);
      await revisitLoad.promise;
    });
  });

  it("renders error copy with a retry button when listConversations fails", async () => {
    mocks.listConversations.mockRejectedValueOnce(new Error("db locked"));

    await mountSidebar();

    expect(
      container.querySelector('[data-testid="conversation-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain(
      "Couldn't load your conversations.",
    );
    expect(container.textContent).not.toContain("No conversations yet");

    const retryLoad = deferred<Conversation[]>();
    mocks.listConversations.mockReturnValueOnce(retryLoad.promise);

    const retryButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Try again",
    );
    expect(retryButton).toBeDefined();

    await act(async () => {
      retryButton?.click();
    });

    expect(
      container.querySelector('[data-testid="conversation-list-skeleton"]'),
    ).not.toBeNull();

    await act(async () => {
      retryLoad.resolve([]);
      await retryLoad.promise;
    });

    expect(container.textContent).toContain("No conversations yet");
  });

  it("clears the search from the no-results state", async () => {
    mocks.listConversations.mockResolvedValueOnce([
      {
        id: "one",
        title: "Quarterly plan",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]);

    await mountSidebar();
    await act(async () => {
      await Promise.resolve();
    });

    const search = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search chats"]',
    );
    expect(search).not.toBeNull();

    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setValue?.call(search, "zzz");
      search?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(container.textContent).toContain("No threads found");

    const clearSearch = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Clear search",
    );
    expect(clearSearch).toBeDefined();

    await act(async () => {
      clearSearch?.click();
    });

    expect(container.textContent).not.toContain("No threads found");
    expect(search?.value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(container.textContent).toContain("Quarterly plan");
  });
});
