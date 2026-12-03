import {
  type AgentMode,
  Nullable,
  type UserPreferences,
} from "@maus-inc/types";
import type { AppState } from "../state/app.state";
import { getAppState, produceAppState } from "../store";
import type {
  LocalStyleProfileOverrides,
  LocalStyleProfilesConfig,
} from "../utils/local-style/local-style.types";
import { applyLocalProfileTones } from "../utils/local-style/local-profile-tones.utils";
import { localProfileToneId } from "../utils/local-style/local-style.ids";
import { normalizeLocalStyleProfilesConfig } from "../utils/local-style/profiles.utils";
import {
  type PostProcessingMode,
  type TranscriptionMode,
} from "../types/ai.types";
import {
  isGpuPreferredTranscriptionDevice,
  normalizeLocalWhisperModel,
  normalizeTranscriptionDevice,
} from "../utils/local-transcription.utils";
import { clearDeletedToneAssignments } from "./app-target.actions";
import { updateUserPreferences } from "./user-actions-core";

/**
 * Apply the settings-slice update first, then persist the matching preference
 * write. The two stores move together in this order everywhere below; only the
 * field-specific mutations differ per setter.
 */
const persistAiPreference = (
  updateSettings: (draft: AppState) => void,
  applyToPreferences: (preferences: UserPreferences) => void,
): Promise<void> => {
  produceAppState(updateSettings);
  return updateUserPreferences(applyToPreferences);
};

export const setPreferredTranscriptionMode = (
  mode: TranscriptionMode,
): Promise<void> =>
  persistAiPreference(
    (draft) => {
      draft.settings.aiTranscription.mode = mode;
    },
    (preferences) => {
      preferences.transcriptionMode = mode;
    },
  );

export const setPreferredTranscriptionApiKeyId = (
  id: Nullable<string>,
): Promise<void> =>
  persistAiPreference(
    (draft) => {
      draft.settings.aiTranscription.selectedApiKeyId = id;
    },
    (preferences) => {
      preferences.transcriptionApiKeyId = id;
    },
  );

export const setPreferredTranscriptionDevice = async (
  device: string,
): Promise<void> => {
  const normalizedDevice = normalizeTranscriptionDevice(device);
  const gpuEnumerationEnabled =
    isGpuPreferredTranscriptionDevice(normalizedDevice);

  await persistAiPreference(
    (draft) => {
      draft.settings.aiTranscription.device = normalizedDevice;
      draft.settings.aiTranscription.gpuEnumerationEnabled =
        gpuEnumerationEnabled;
    },
    (preferences) => {
      preferences.transcriptionDevice = normalizedDevice;
      preferences.gpuEnumerationEnabled = gpuEnumerationEnabled;
    },
  );
};

export const setPreferredTranscriptionModelSize = (
  modelSize: string,
): Promise<void> => {
  const normalizedModelSize = normalizeLocalWhisperModel(modelSize);
  return persistAiPreference(
    (draft) => {
      draft.settings.aiTranscription.modelSize = normalizedModelSize;
    },
    (preferences) => {
      preferences.transcriptionModelSize = normalizedModelSize;
    },
  );
};

export const setPreferredPostProcessingMode = (
  mode: PostProcessingMode,
): Promise<void> =>
  persistAiPreference(
    (draft) => {
      draft.settings.aiPostProcessing.mode = mode;
    },
    (preferences) => {
      preferences.postProcessingMode = mode;
    },
  );

/**
 * Persist the whole local profile config and resynthesize the tones the style
 * picker reads. A local profile has no prompt, so it is never sent to a
 * provider; it only exists in this preference.
 */
export const setLocalStyleProfiles = (
  config: LocalStyleProfilesConfig,
): Promise<void> => {
  const normalized = normalizeLocalStyleProfilesConfig(config);
  const removedToneIds = new Set(
    getAppState()
      .settings.localStyleProfiles.custom.filter(
        (profile) => !normalized.custom.some((next) => next.id === profile.id),
      )
      .map((profile) => localProfileToneId(profile.id)),
  );

  return persistAiPreference(
    (draft) => {
      draft.settings.localStyleProfiles = normalized;
      applyLocalProfileTones(draft);
      if (
        draft.userPrefs?.activeToneId &&
        removedToneIds.has(draft.userPrefs.activeToneId)
      ) {
        draft.userPrefs.activeToneId = null;
      }
      if (
        draft.tones.selectedToneId &&
        removedToneIds.has(draft.tones.selectedToneId)
      ) {
        draft.tones.selectedToneId = null;
      }
    },
    (preferences) => {
      preferences.localStyleProfiles = JSON.stringify(normalized);
      if (
        preferences.activeToneId &&
        removedToneIds.has(preferences.activeToneId)
      ) {
        preferences.activeToneId = null;
      }
    },
  ).then(async () => {
    await clearDeletedToneAssignments(removedToneIds);
  });
};

export const setLocalStyleProfileOverrides = (
  toneId: string,
  overrides: LocalStyleProfileOverrides,
): Promise<void> => {
  const current = getAppState().settings.localStyleProfiles;
  if (Object.keys(overrides).length === 0) {
    const builtIn = Object.fromEntries(
      Object.entries(current.builtIn).filter(([key]) => key !== toneId),
    );
    return setLocalStyleProfiles({ ...current, builtIn });
  }
  return setLocalStyleProfiles({
    ...current,
    builtIn: { ...current.builtIn, [toneId]: overrides },
  });
};

export const setPreferredPostProcessingApiKeyId = (
  id: Nullable<string>,
): Promise<void> =>
  persistAiPreference(
    (draft) => {
      draft.settings.aiPostProcessing.selectedApiKeyId = id;
    },
    (preferences) => {
      preferences.postProcessingApiKeyId = id;
    },
  );

export const setPreferredAgentMode = (mode: AgentMode): Promise<void> =>
  persistAiPreference(
    (draft) => {
      draft.settings.agentMode.mode = mode;
    },
    (preferences) => {
      preferences.agentMode = mode;
    },
  );

export const setPreferredAgentModeApiKeyId = (
  id: Nullable<string>,
): Promise<void> =>
  persistAiPreference(
    (draft) => {
      draft.settings.agentMode.selectedApiKeyId = id;
    },
    (preferences) => {
      preferences.agentModeApiKeyId = id;
    },
  );
