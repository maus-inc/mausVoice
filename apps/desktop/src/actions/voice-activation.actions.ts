import { invoke } from "@tauri-apps/api/core";
import type { VoiceActivationSensitivity } from "@maus-inc/types";

import { getIntl } from "../i18n";
import { getAppState } from "../store";
import { getLocalTranscriptionSidecarManager } from "../sidecars";
import { DEFAULT_LOCAL_WHISPER_MODEL } from "../utils/local-transcription.utils";
import { getMyUserPreferences } from "../utils/user.utils";
import { validateVoiceActivationPhrases } from "../utils/voice-activation.utils";
import { updateUserPreferences } from "./user-actions-core";

const saveError = (): string =>
  getIntl().formatMessage({
    defaultMessage:
      "Failed to save voice activation settings. Please try again.",
  });

export const setVoiceActivationEnabled = async (
  enabled: boolean,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationEnabled = enabled;
  }, saveError());
  if (enabled) {
    await startVoiceActivation();
  } else {
    await stopVoiceActivation();
  }
};

export const setVoiceActivationStartPhrase = async (
  phrase: string,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationStartPhrase = phrase.trim() || null;
  }, saveError());
};

export const setVoiceActivationStopPhrase = async (
  phrase: string,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationStopPhrase = phrase.trim() || null;
  }, saveError());
};

export const setVoiceActivationSensitivity = async (
  sensitivity: VoiceActivationSensitivity,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationSensitivity = sensitivity;
  }, saveError());
};

export const setVoiceActivationVisualFeedback = async (
  enabled: boolean,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationVisualFeedback = enabled;
  }, saveError());
};

export const setVoiceActivationAudibleFeedback = async (
  enabled: boolean,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationAudibleFeedback = enabled;
  }, saveError());
};

export const startVoiceActivation = async (): Promise<void> => {
  const preferences = getMyUserPreferences(getAppState());
  const startPhrase = preferences?.voiceActivationStartPhrase?.trim() ?? "";
  const stopPhrase = preferences?.voiceActivationStopPhrase?.trim() ?? "";
  if (validateVoiceActivationPhrases(startPhrase, stopPhrase)) {
    return;
  }
  const sidecarUrl = await getLocalTranscriptionSidecarManager().getBaseUrl();
  await invoke("voice_activation_start", {
    args: {
      sidecarUrl,
      model: DEFAULT_LOCAL_WHISPER_MODEL,
      startPhrase,
      stopPhrase,
      sensitivity: preferences?.voiceActivationSensitivity ?? "balanced",
    },
  });
};

export const stopVoiceActivation = async (): Promise<void> => {
  await invoke("voice_activation_stop");
};
