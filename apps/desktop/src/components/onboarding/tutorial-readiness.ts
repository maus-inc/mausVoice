import type { ApiKey } from "@maus-inc/types";
import type { ActionStatus } from "../../types/state.types";
import {
  isLocalTranscriptionModelSelectable,
  type SettingsState,
} from "../../state/settings.state";
import type { TranscriptionMode } from "../../types/ai.types";
import { isApiKeyUsable } from "../../utils/api-key.utils";
import { LOCAL_MODEL_OPTIONS } from "../../utils/local-transcription.utils";

export type TutorialReadiness =
  "checking" | "ready" | "not-configured" | "unavailable";

export const getTutorialReadiness = ({
  effectiveMode,
  transcription,
  apiKeyById,
  apiKeysStatus,
}: {
  effectiveMode: TranscriptionMode;
  transcription: SettingsState["aiTranscription"];
  apiKeyById: Record<string, ApiKey>;
  apiKeysStatus: ActionStatus;
}): TutorialReadiness => {
  if (effectiveMode === "local") {
    const management = transcription.localModelManagement;
    if (management.modelStatusesError) {
      return "unavailable";
    }
    if (!management.modelStatusesLoaded) {
      return "checking";
    }
    const hasReadyLocalModel = LOCAL_MODEL_OPTIONS.some((option) =>
      isLocalTranscriptionModelSelectable(transcription, option.value),
    );
    return hasReadyLocalModel ? "ready" : "not-configured";
  }

  if (apiKeysStatus === "idle" || apiKeysStatus === "loading") {
    return "checking";
  }
  if (apiKeysStatus === "error") {
    return "unavailable";
  }
  const selectedKeyId = transcription.selectedApiKeyId;
  if (!selectedKeyId) {
    return "not-configured";
  }
  return isApiKeyUsable(apiKeyById[selectedKeyId]) ? "ready" : "not-configured";
};
