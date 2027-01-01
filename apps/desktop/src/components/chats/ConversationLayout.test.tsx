// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import de from "../../i18n/locales/de.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  loadMessages: vi.fn(),
  error: vi.fn(),
  showError: vi.fn(),
}));
vi.mock("../../actions/chat.actions", () => ({
  sendChatMessage: mocks.send,
  loadChatMessages: mocks.loadMessages,
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.showError,
}));
vi.mock("../../utils/log.utils", () => ({
  getLogger: () => ({ error: mocks.error }),
}));
vi.mock("./ChatPromptBox", () => ({ ChatPromptBox: () => null }));
vi.mock("./ChatMessageBubble", () => ({ ChatMessageBubble: () => null }));
vi.mock("./ToolPermissionCard", () => ({ ToolPermissionCard: () => null }));
vi.mock("../common/FadingScrollArea", () => ({
  FadingScrollArea: ({ children }: { children: ReactNode }) => children,
}));
// Supply build-time IDs while exercising real Intl formatting/catalogs.
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
import { TIP_STACK_LIFT_VAR } from "../../styles/tip-stack-inset";
import { ConversationLayout } from "./ConversationLayout";
import { ToolResultPart, ToolStepPart } from "./ChatMessageParts";
ensureUiHarness();
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.send.mockResolvedValue(undefined);
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = (child: ReactNode, messages: Record<string, string> = de) =>
  act(async () => {
    root.render(
      <IntlProvider locale="de" messages={messages}>
        {child}
      </IntlProvider>,
    );
  });
it.each([
  ["polish_my_last_dictation", "Mein letztes Diktat überarbeiten"],
  ["fix_the_grammar", "Korrigiere die Grammatik in meinem letzten Diktat."],
  ["summarize_it_briefly", "Fasse mein letztes Diktat kurz zusammen."],
])(
  "sends a localized starter for %s, not just a localized chip",
  async (label, prompt) => {
    await render(<ConversationLayout conversationId="chat" />);
    const catalog: Record<string, string> = de;
    const chip = Array.from(container.querySelectorAll('[role="button"]')).find(
      (node) => node.textContent === catalog[label],
    );
    expect(chip).toBeTruthy();
    await act(async () => (chip as HTMLElement).click());
    expect(mocks.send).toHaveBeenCalledWith("chat", prompt);
  },
);
it.each(["tool", "tool-result"] as const)(
  "uses the locale's reason wrapper for %s without altering the reason",
  async (kind) => {
    const common = {
      toolCallId: "call",
      toolName: "paste",
      reason: "User-provided reason",
    };
    const part =
      kind === "tool" ? (
        <ToolStepPart part={{ ...common, kind, status: "complete" }} />
      ) : (
        <ToolResultPart part={{ ...common, kind }} />
      );
    await render(part, { ...de, reason: "(Grund: {reason})" });
    expect(container.textContent).toContain(" (Grund: User-provided reason)");
  },
);
it("frames the empty conversation with the shared state heading and keeps the starters", async () => {
  await render(<ConversationLayout conversationId="chat" />);
  const frame = container.querySelector("[data-state-message]");
  expect(frame).not.toBeNull();
  // The catalog is German here, so the heading proves the shared frame keeps
  // the translated copy rather than the raw default message.
  expect(frame?.querySelector("h2")?.textContent).toBe(de.no_messages_yet);
  // The starters are the only way out of the empty pane, so they stay.
  expect(frame?.querySelectorAll('[role="button"]').length).toBe(3);
});

it("reports a failed starter without copying its private error payload to logs", async () => {
  const error = new Error("private transcript / response / credential");
  mocks.send.mockRejectedValueOnce(error);
  await render(<ConversationLayout conversationId="chat" />);
  await act(async () =>
    (container.querySelector('[role="button"]') as HTMLElement).click(),
  );
  expect(mocks.error.mock.calls).toEqual([["Failed to send message"]]);
  expect(mocks.showError).toHaveBeenCalledWith(error);
});

it("renders a message skeleton while loading and a retryable error state when loading fails", async () => {
  mocks.loadMessages.mockResolvedValue(undefined);
  const loadingState = structuredClone(INITIAL_APP_STATE);
  loadingState.chat.messageLoadStatusByConversationId = { chat: "loading" };
  setAppState(loadingState, true);

  await render(<ConversationLayout conversationId="chat" />);
  expect(
    container.querySelector('[data-testid="conversation-messages-skeleton"]'),
  ).not.toBeNull();
  expect(container.querySelector('[role="button"]')).toBeNull();

  act(() => {
    const errorState = structuredClone(INITIAL_APP_STATE);
    errorState.chat.messageLoadStatusByConversationId = { chat: "error" };
    setAppState(errorState, true);
  });

  expect(
    container.querySelector('[data-testid="list-load-error-state"]'),
  ).not.toBeNull();
  const retryButton = container.querySelector("button");
  expect(retryButton).not.toBeNull();
  await act(async () => {
    retryButton?.click();
  });
  expect(mocks.loadMessages).toHaveBeenCalledWith("chat");
});

it("publishes the composer bar's height so the tip stack lifts above it", async () => {
  // The bar owns the composer's bottom padding, so its height plus the gap is
  // what the stack must clear. jsdom lays nothing out, so the height is stubbed.
  const height = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockReturnValue(120);
  try {
    await render(<ConversationLayout conversationId="chat" />);

    expect(
      document.documentElement.style.getPropertyValue(TIP_STACK_LIFT_VAR),
    ).toBe("128px");
  } finally {
    height.mockRestore();
  }

  act(() => root.unmount());
  root = createRoot(container);

  expect(
    document.documentElement.style.getPropertyValue(TIP_STACK_LIFT_VAR),
  ).toBe("0px");
});
