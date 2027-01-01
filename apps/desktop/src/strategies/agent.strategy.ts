import type { Nullable } from "@maus-inc/types";
import { createConversation, sendChatMessage } from "../actions/chat.actions";
import { showToast } from "../actions/toast.actions";
import { getIntl } from "../i18n";
import { getAppState, produceAppState } from "../store";
import type { OverlayPhase } from "../types/overlay.types";
import type {
  HandleTranscriptParams,
  HandleTranscriptResult,
  StrategyValidationError,
} from "../types/strategy.types";
import { getIsAssistantModeEnabled } from "../utils/assistant-mode.utils";
import { createId } from "../utils/id.utils";
import { getLogger } from "../utils/log.utils";
import { sendPillPhase, sendPillStageText } from "../utils/overlay.utils";
import { filterKnownSilenceHallucinations } from "../utils/hallucination.utils";
import { getMyDictationLanguage } from "../utils/user.utils";
import { BaseStrategy } from "./base.strategy";

export class AgentStrategy extends BaseStrategy {
  private conversationId: string | null = null;
  private generation = 0;

  shouldStoreTranscript(): boolean {
    return false;
  }

  validateAvailability(): Nullable<StrategyValidationError> {
    const state = getAppState();

    if (!getIsAssistantModeEnabled(state)) {
      return {
        title: getIntl().formatMessage({
          defaultMessage: "Agent mode disabled",
        }),
        body: getIntl().formatMessage({
          defaultMessage: "Enable agent mode in settings to use this feature.",
        }),
        action: "open_agent_settings",
      };
    }

    // The mausVoice Cloud word-limit check was removed with the cloud
    // offering in 0.1.6.
    return null;
  }

  async onBeforeStart(): Promise<void> {
    if (!this.conversationId) {
      const generation = this.generation;
      const now = new Date().toISOString();
      await createConversation(
        {
          id: createId(),
          title: getIntl().formatMessage({
            defaultMessage: "New conversation",
          }),
          createdAt: now,
          updatedAt: now,
        },
        undefined,
        {
          isCurrent: () => generation === this.generation,
          onRegister: (draft, conversation) => {
            this.conversationId = conversation.id;
            draft.pillConversationId = conversation.id;
          },
        },
      );
    }
  }

  async setPhase(phase: OverlayPhase): Promise<void> {
    await sendPillPhase(phase);
  }

  async handleTranscript({
    rawTranscript,
  }: HandleTranscriptParams): Promise<HandleTranscriptResult> {
    if (!this.conversationId) {
      return {
        shouldContinue: false,
        transcript: null,
        sanitizedTranscript: null,
        postProcessMetadata: {},
        postProcessWarnings: [],
        deliveryWarnings: [],
      };
    }

    try {
      const sanitizedTranscript =
        getAppState().userPrefs?.hallucinationFilterEnabled === false
          ? rawTranscript
          : filterKnownSilenceHallucinations(
              rawTranscript,
              getMyDictationLanguage(getAppState()),
            );
      if (!sanitizedTranscript.trim()) {
        getLogger().info(
          "Skipping empty chat message after hallucination filtering",
        );
        return {
          shouldContinue: false,
          transcript: null,
          sanitizedTranscript: null,
          postProcessMetadata: {},
          postProcessWarnings: [],
          deliveryWarnings: [],
        };
      }
      getLogger().info(
        `Sending chat message (${sanitizedTranscript.length} chars)`,
      );
      // The label covers only the short window before the draft is saved.
      // It is cleared at that point, so the rest of the agent run shows the
      // loading bar rather than a stale "Sending".
      sendPillStageText(getIntl().formatMessage({ defaultMessage: "Sending" }));
      // The label is cleared when the draft is saved, or when it is skipped
      // because the conversation was deleted. Either way no run continues
      // under "Sending".
      const clearSending = () => sendPillStageText(null);
      await sendChatMessage(
        this.conversationId,
        sanitizedTranscript,
        clearSending,
        clearSending,
      );

      return {
        shouldContinue: true,
        transcript: null,
        sanitizedTranscript: null,
        postProcessMetadata: {},
        postProcessWarnings: [],
        deliveryWarnings: [],
      };
    } catch (error) {
      // "Sending" is cleared only once the draft is saved. A failed save never
      // gets there, so clear the label here or it stays on the pill.
      sendPillStageText(null);
      getLogger().error(`Chat message failed: ${error}`);
      await showToast({
        message: getIntl().formatMessage({
          defaultMessage: "Chat request failed",
        }),
        toastType: "error",
      });
      return {
        shouldContinue: true,
        transcript: null,
        sanitizedTranscript: null,
        postProcessMetadata: {},
        postProcessWarnings: [],
        deliveryWarnings: [],
      };
    }
  }

  async cleanup(): Promise<void> {
    getLogger().verbose("Cleaning up agent strategy");
    this.generation += 1;
    this.conversationId = null;
    produceAppState((draft) => {
      draft.pillConversationId = null;
    });
  }
}
