import {
  type AgentMode,
  Nullable,
  type UserPreferences,
} from "@maus-inc/types";
import type { AppState } from "../state/app.state";
import { produceAppState } from "../store";
import type {
  LocalStyleProfileOverrides,
  LocalStyleProfilesConfig,
} from "../utils/local-style/local-style.types";
import { applyLocalProfileTones } from "../utils/local-style/local-profile-tones.utils";
import { localProfileToneId } from "../utils/local-style/local-style.ids";
import {
  emptyLocalStyleProfilesConfig,
  normalizeLocalStyleProfilesConfig,
} from "../utils/local-style/profiles.utils";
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

/** A whole config, or a function that receives the config the store holds now. */
export type LocalStyleProfilesUpdate =
  | LocalStyleProfilesConfig
  | ((current: LocalStyleProfilesConfig) => LocalStyleProfilesConfig);

/** The tone ids that pointed at a custom profile this edit no longer holds. */
const removedLocalToneIds = (
  previous: LocalStyleProfilesConfig,
  next: LocalStyleProfilesConfig,
): Set<string> =>
  new Set(
    previous.custom
      .filter(
        (profile) =>
          !next.custom.some((candidate) => candidate.id === profile.id),
      )
      .map((profile) => localProfileToneId(profile.id)),
  );

/**
 * Clear a stored tone id that selected a profile this edit removed. The holder
 * may carry either field; the helper touches only the ids it is given.
 */
const clearRemovedToneIds = (
  holder: {
    activeToneId?: string | null;
    selectedToneId?: string | null;
  },
  removed: ReadonlySet<string>,
): void => {
  if (holder.activeToneId && removed.has(holder.activeToneId)) {
    holder.activeToneId = null;
  }
  if (holder.selectedToneId && removed.has(holder.selectedToneId)) {
    holder.selectedToneId = null;
  }
};

/**
 * Persist the whole local profile config and resynthesize the tones the style
 * picker reads. A local profile has no prompt, so it is never sent to a
 * provider; it only exists in this preference.
 */
export const setLocalStyleProfiles = (
  update: LocalStyleProfilesUpdate,
): Promise<void> => {
  // The recipe below runs synchronously, so both callbacks and the cleanup read
  // the config this call resolved rather than the one it replaced.
  const resolved = {
    normalized: emptyLocalStyleProfilesConfig(),
    removedToneIds: new Set<string>(),
  };

  return persistAiPreference(
    (draft) => {
      // The update runs against the draft, so an edit computed from a render
      // that predates a sibling edit extends that edit instead of replacing it.
      resolved.normalized = normalizeLocalStyleProfilesConfig(
        typeof update === "function"
          ? update(draft.settings.localStyleProfiles)
          : update,
      );
      resolved.removedToneIds = removedLocalToneIds(
        draft.settings.localStyleProfiles,
        resolved.normalized,
      );
      draft.settings.localStyleProfiles = resolved.normalized;
      applyLocalProfileTones(draft);
      if (draft.userPrefs) {
        clearRemovedToneIds(draft.userPrefs, resolved.removedToneIds);
      }
      clearRemovedToneIds(draft.tones, resolved.removedToneIds);
    },
    (preferences) => {
      preferences.localStyleProfiles = JSON.stringify(resolved.normalized);
      clearRemovedToneIds(preferences, resolved.removedToneIds);
    },
  ).then(async () => {
    await clearDeletedToneAssignments(resolved.removedToneIds);
  });
};

/**
 * A whole overrides record for one tone, or a function that receives the record
 * the store holds now.
 */
export type LocalStyleProfileOverridesUpdate =
  | LocalStyleProfileOverrides
  | ((current: LocalStyleProfileOverrides) => LocalStyleProfileOverrides);

export const setLocalStyleProfileOverrides = (
  toneId: string,
  update: LocalStyleProfileOverridesUpdate,
): Promise<void> =>
  setLocalStyleProfiles((current) => {
    const overrides =
      typeof update === "function"
        ? update(current.builtIn[toneId] ?? {})
        : update;
    // An empty record means the tone is back to its built-in defaults, so the
    // key goes rather than storing an empty override.
    if (Object.keys(overrides).length === 0) {
      const builtIn = Object.fromEntries(
        Object.entries(current.builtIn).filter(([key]) => key !== toneId),
      );
      return { ...current, builtIn };
    }
    return {
      ...current,
      builtIn: { ...current.builtIn, [toneId]: overrides },
    };
  });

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
