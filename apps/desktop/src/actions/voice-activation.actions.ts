import { invoke } from "@tauri-apps/api/core";
import type { VoiceActivationSensitivity } from "@maus-inc/types";

import { getIntl } from "../i18n";
import { getAppState } from "../store";
import { getLocalTranscriptionSidecarManager } from "../sidecars";
import { DEFAULT_LOCAL_WHISPER_MODEL } from "../utils/local-transcription.utils";
import { getLogger } from "../utils/log.utils";
import { getMyUserPreferences } from "../utils/user.utils";
import { validateVoiceActivationPhrases } from "../utils/voice-activation.utils";
import { updateUserPreferences } from "./user-actions-core";

const saveError = (): string =>
  getIntl().formatMessage({
    defaultMessage:
      "Failed to save voice activation settings. Please try again.",
  });

const voiceActivationPreferences = () => getMyUserPreferences(getAppState());

const isVoiceActivationEnabled = (): boolean =>
  voiceActivationPreferences()?.voiceActivationEnabled === true;

type ActivationConfig = {
  startPhrase: string;
  stopPhrase: string;
  sensitivity: VoiceActivationSensitivity;
};

/**
 * The config to arm the worker with, or null when activation is off or the
 * phrases are invalid. Start and restart share this gate so a bad edit never
 * stops a working worker.
 */
const resolveActivationConfig = (): ActivationConfig | null => {
  if (!isVoiceActivationEnabled()) return null;
  const preferences = voiceActivationPreferences();
  const startPhrase = preferences?.voiceActivationStartPhrase?.trim() ?? "";
  const stopPhrase = preferences?.voiceActivationStopPhrase?.trim() ?? "";
  if (validateVoiceActivationPhrases(startPhrase, stopPhrase)) return null;
  return {
    startPhrase,
    stopPhrase,
    sensitivity: preferences?.voiceActivationSensitivity ?? "balanced",
  };
};

/**
 * Restart the worker so it picks up a new phrase or sensitivity. The worker
 * reads these at startup, so persisting alone leaves the running one stale.
 * Skip when the new phrases are invalid so a bad edit does not stop a working
 * worker.
 */
const restartVoiceActivationIfEnabled = async (): Promise<void> => {
  if (!resolveActivationConfig()) return;
  await stopVoiceActivation();
  await startVoiceActivation();
};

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
  await restartVoiceActivationIfEnabled();
};

export const setVoiceActivationStopPhrase = async (
  phrase: string,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationStopPhrase = phrase.trim() || null;
  }, saveError());
  await restartVoiceActivationIfEnabled();
};

export const setVoiceActivationSensitivity = async (
  sensitivity: VoiceActivationSensitivity,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationSensitivity = sensitivity;
  }, saveError());
  await restartVoiceActivationIfEnabled();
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

const startVoiceActivation = async (): Promise<void> => {
  const config = resolveActivationConfig();
  if (!config) return;
  const sidecar = getLocalTranscriptionSidecarManager();
  const sidecarUrl = await sidecar.getBaseUrl();
  const modelStatus = await sidecar.getModelStatus({
    model: DEFAULT_LOCAL_WHISPER_MODEL,
    preferGpu: false,
  });
  if (!modelStatus.downloaded || !modelStatus.valid) {
    try {
      await sidecar.downloadModel({
        model: DEFAULT_LOCAL_WHISPER_MODEL,
        preferGpu: false,
      });
    } catch (error) {
      getLogger().warning(
        `Voice activation could not prepare the ${DEFAULT_LOCAL_WHISPER_MODEL} model: ${error}`,
      );
      return;
    }
  }
  // A disable may land while the sidecar URL resolves, so re-check before start
  // to avoid recognition beginning after the user turned it off.
  if (!isVoiceActivationEnabled()) return;
  await invoke("voice_activation_start", {
    args: {
      sidecarUrl,
      model: DEFAULT_LOCAL_WHISPER_MODEL,
      startPhrase: config.startPhrase,
      stopPhrase: config.stopPhrase,
      sensitivity: config.sensitivity,
    },
  });
};

const stopVoiceActivation = async (): Promise<void> => {
  await invoke("voice_activation_stop");
};
