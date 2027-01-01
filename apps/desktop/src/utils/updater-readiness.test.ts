import { describe, expect, it } from "vitest";
import { INITIAL_APP_STATE, type AppState } from "../state/app.state";
import { createAgentRunState } from "../state/agent.state";
import { isSafeToRestartApp } from "./updater-readiness";

const idle = (): AppState => structuredClone(INITIAL_APP_STATE);

describe("isSafeToRestartApp", () => {
  it("lets an idle app restart", () => {
    expect(isSafeToRestartApp(idle())).toBe(true);
  });

  it.each([
    [
      "a take in progress",
      (state: AppState) => {
        state.activeRecordingMode = "dictate";
      },
    ],
    [
      "an agent take in progress",
      (state: AppState) => {
        state.activeRecordingMode = "agent";
      },
    ],
    [
      "the pill still showing the recording phase",
      (state: AppState) => {
        state.overlayPhase = "recording";
      },
    ],
    [
      "post-processing still running",
      (state: AppState) => {
        state.overlayPhase = "loading";
      },
    ],
    [
      "a History row the database has not acknowledged",
      (state: AppState) => {
        state.transcriptions.pendingHistoryEntries = [
          { id: "pending-1", createdAt: "2027-01-01T00:00:00.000Z" },
        ];
      },
    ],
    [
      "a retranscription still running",
      (state: AppState) => {
        state.transcriptions.retranscribingIds = ["transcription-1"];
      },
    ],
    [
      "a transcript parked for review",
      (state: AppState) => {
        state.pendingPillReview = { id: "review-1", text: "Review me" };
      },
    ],
    [
      "a backup being created",
      (state: AppState) => {
        state.settings.backupDialogs.create.busy = true;
      },
    ],
    [
      "a backup being restored",
      (state: AppState) => {
        state.settings.backupDialogs.restore.restoring = true;
      },
    ],
    [
      "a Voquill import running",
      (state: AppState) => {
        state.voquillMigration.status = "loading";
      },
    ],
    [
      "a typed chat response still streaming",
      (state: AppState) => {
        state.streamingMessageById["message-1"] = {
          toolCalls: [],
          reasoning: "",
          isStreaming: true,
        };
      },
    ],
    [
      "an agent run waiting on the model",
      (state: AppState) => {
        state.agentStateByConversationId["conversation-1"] = {
          ...createAgentRunState("assistant"),
          status: "calling-llm",
        };
      },
    ],
    [
      "an agent run working through its tools",
      (state: AppState) => {
        state.agentStateByConversationId["conversation-1"] = {
          ...createAgentRunState("assistant"),
          status: "processing-tools",
        };
      },
    ],
  ])("refuses to restart during %s", (_label, mutate) => {
    const state = idle();
    mutate(state);
    expect(isSafeToRestartApp(state)).toBe(false);
  });

  it("lets a finished chat run restart", () => {
    const state = idle();
    state.streamingMessageById["message-1"] = {
      toolCalls: [],
      reasoning: "",
      isStreaming: false,
    };
    state.agentStateByConversationId["conversation-1"] = {
      ...createAgentRunState("assistant"),
      status: "done",
    };

    expect(isSafeToRestartApp(state)).toBe(true);
  });

  it("becomes safe again once the work finishes", () => {
    const state = idle();
    state.activeRecordingMode = "dictate";
    state.overlayPhase = "loading";
    expect(isSafeToRestartApp(state)).toBe(false);

    state.activeRecordingMode = null;
    state.overlayPhase = "idle";

    expect(isSafeToRestartApp(state)).toBe(true);
  });
});
