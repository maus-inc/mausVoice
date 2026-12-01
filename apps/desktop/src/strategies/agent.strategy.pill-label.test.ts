import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { setAppState } from "../store";
import type { HandleTranscriptParams } from "../types/strategy.types";

const mocks = vi.hoisted(() => ({
  sendChatMessage: vi.fn(),
  showToast: vi.fn(() => Promise.resolve()),
  sendPillStageText: vi.fn(),
}));

vi.mock("../actions/chat.actions", () => ({
  createConversation: vi.fn(),
  sendChatMessage: mocks.sendChatMessage,
}));
vi.mock("../actions/toast.actions", () => ({ showToast: mocks.showToast }));
vi.mock("../utils/overlay.utils", () => ({
  sendPillStageText: mocks.sendPillStageText,
}));
vi.mock("../utils/user.utils", () => ({
  getMyDictationLanguage: () => "en",
}));
vi.mock("../i18n", () => ({
  getIntl: () => ({
    formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
      defaultMessage,
  }),
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ verbose: vi.fn(), info: vi.fn(), error: vi.fn() }),
}));

import { AgentStrategy } from "./agent.strategy";

/** The labels the pill was asked to show, in order. */
const stageLabels = () => mocks.sendPillStageText.mock.calls.map(([t]) => t);

const transcript = {
  rawTranscript: "please summarise the meeting",
} as HandleTranscriptParams;

const strategyWithConversation = () => {
  const strategy = new AgentStrategy();
  // The conversation is registered by onBeforeStart; set it directly so the
  // test reaches handleTranscript without the conversation-creation mocks.
  (strategy as unknown as { conversationId: string | null }).conversationId =
    "conversation-1";
  return strategy;
};

beforeEach(() => {
  vi.clearAllMocks();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

describe("agent pill stage label", () => {
  it("shows Sending, then clears it once the draft is saved", async () => {
    mocks.sendChatMessage.mockImplementation(
      async (_id: string, _text: string, onPersisted?: () => void) => {
        onPersisted?.();
      },
    );

    await strategyWithConversation().handleTranscript(transcript);

    expect(stageLabels()).toEqual(["Sending", null]);
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("clears Sending when the send is skipped, so no run continues under it", async () => {
    // A conversation deleted while the send was queued is skipped, not saved.
    mocks.sendChatMessage.mockImplementation(
      async (
        _id: string,
        _text: string,
        _onPersisted?: () => void,
        onSkipped?: () => void,
      ) => {
        onSkipped?.();
      },
    );

    await strategyWithConversation().handleTranscript(transcript);

    expect(stageLabels()).toEqual(["Sending", null]);
  });

  it("clears Sending when the save fails, so the label cannot outlive the send", async () => {
    // The real persist rejects before onPersisted is reached.
    mocks.sendChatMessage.mockRejectedValue(new Error("disk full"));

    const result =
      await strategyWithConversation().handleTranscript(transcript);

    expect(stageLabels()).toEqual(["Sending", null]);
    expect(mocks.showToast).toHaveBeenCalledTimes(1);
    expect(result.shouldContinue).toBe(true);
  });
});
