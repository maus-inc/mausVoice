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
import {
  applyLocalProfileTones,
  isLocalProfileTone,
} from "../utils/local-style/local-profile-tones.utils";
import { localProfileToneId } from "../utils/local-style/local-style.ids";
import {
  normalizeLocalStyleProfilesConfig,
  parseLocalStyleProfilesConfig,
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
  const applyUpdate = (current: LocalStyleProfilesConfig) =>
    normalizeLocalStyleProfilesConfig(
      typeof update === "function" ? update(current) : update,
    );

  // The settings slice moves now, so the controls answer the click, and the
  // tone ids this edit removed are read from what the person was looking at.
  const previous = getAppState().settings.localStyleProfiles;
  const next = applyUpdate(previous);
  const removed = removedLocalToneIds(previous, next);
  // A cloud tone can hold a profile's id, and the sweep leaves that tone in
  // place, so only an id whose tone was ours, or absent already, is gone.
  const gone = new Set(
    [...removed].filter((id) => {
      const tone = getAppState().toneById[id];
      return tone === undefined || isLocalProfileTone(tone);
    }),
  );
  // What this edit clears, so a save that never lands can put it back. The
  // profile is still there when the write fails, and the app it was assigned to
  // would otherwise keep the fallback style with nothing on screen to explain it.
  const clearedTargets = Object.values(getAppState().appTargetById ?? {})
    .filter((target) => target.toneId != null && gone.has(target.toneId))
    .map((target) => ({ id: target.id, toneId: target.toneId as string }));

  produceAppState((draft) => {
    draft.settings.localStyleProfiles = next;
    applyLocalProfileTones(draft);
    if (draft.userPrefs) clearRemovedToneIds(draft.userPrefs, gone);
    clearRemovedToneIds(draft.tones, gone);
  });

  // The value that gets saved is resolved again inside the queue, against the
  // config the save before it stored: a save that finishes while a second edit
  // waits must not leave the second edit out of the config the third extends.
  return updateUserPreferences((preferences) => {
    const next = applyUpdate(
      parseLocalStyleProfilesConfig(preferences.localStyleProfiles),
    );
    preferences.localStyleProfiles = JSON.stringify(next);
    clearRemovedToneIds(preferences, gone);
  })
    .catch((error: unknown) => {
      // Only a pointer that is still empty is restored, so an assignment the
      // person made while the save was failing wins over this rollback.
      if (clearedTargets.length > 0) {
        produceAppState((draft) => {
          for (const cleared of clearedTargets) {
            const target = draft.appTargetById?.[cleared.id];
            if (target !== undefined && target.toneId == null) {
              target.toneId = cleared.toneId;
            }
          }
        });
      }
      throw error;
    })
    .then(async () => {
      if (gone.size === 0) return;
      // The helper shows its own error, and this line records which styles are
      // still assigned so a report can name them. The profile is already gone, so
      // the person cannot retry the same deletion; choosing a style on that
      // target again is the recovery, and the in-memory pointer is already null.
      const cleared = await clearDeletedToneAssignments(gone);
      if (!cleared) {
        console.error(
          `Deleted local styles still assigned to an app target: ${[...gone].join(", ")}`,
        );
      }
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
