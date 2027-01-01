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
  isToneRemovalProved,
  markLocalProfileCreationsPending,
  markLocalProfileDeletionsPending,
  settleLocalProfileCreations,
  settleLocalProfileDeletions,
} from "../utils/local-style/local-profile-tones.utils";
import { localProfileToneId } from "../utils/local-style/local-style.types";
import {
  normalizeLocalStyleProfilesConfig,
  readLocalStyleProfilesConfig,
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
 * The stored payload could not be read, so the write never started. Callers can
 * tell this apart from an uncertain native write, which may still commit.
 */
export const LOCAL_PROFILES_UNREADABLE_CODE = "local_profiles_unreadable";

const createLocalProfilesUnreadableError = (): Error =>
  Object.assign(
    new Error(
      "The stored local profiles could not be read completely because the list was truncated or held an invalid entry, so this change was not saved.",
    ),
    { code: LOCAL_PROFILES_UNREADABLE_CODE },
  );

export const isLocalProfilesUnreadable = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === LOCAL_PROFILES_UNREADABLE_CODE;

/**
 * Persist the whole local profile config and resynthesize the tones the style
 * picker reads. A local profile has no prompt, so it is never sent to a
 * provider; it only exists in this preference.
 */
export const setLocalStyleProfiles = (
  update: LocalStyleProfilesUpdate,
): Promise<void> => {
  if (!getAppState().settings.localStyleProfilesReadable) {
    return Promise.reject(createLocalProfilesUnreadableError());
  }
  const applyUpdate = (current: LocalStyleProfilesConfig) =>
    normalizeLocalStyleProfilesConfig(
      typeof update === "function" ? update(current) : update,
    ).config;

  // The settings slice moves now, so the controls answer the click, and the
  // tone ids this edit removed are read from what the person was looking at.
  const previous = getAppState().settings.localStyleProfiles;
  const next = applyUpdate(previous);
  const removed = removedLocalToneIds(previous, next);
  // A profile this edit adds is in the store before its save lands, so a
  // reload that holds the older payload can drop its tone. The sweep must not
  // read that gap as a deletion and clear the app assignment the person made.
  const added = next.custom
    .filter(
      (candidate) =>
        !previous.custom.some((profile) => profile.id === candidate.id),
    )
    .map((profile) => profile.id);
  // A cloud tone can hold a profile's id, and the sweep leaves that tone in
  // place, so only an id whose tone was ours, or absent already, is gone.
  const gone = new Set(
    [...removed].filter((id) => isToneRemovalProved(getAppState(), id)),
  );
  produceAppState((draft) => {
    markLocalProfileDeletionsPending(draft, gone);
    markLocalProfileCreationsPending(draft, added);
    draft.settings.localStyleProfiles = next;
    // The app assignment is cleared once the removal is stored, by the queued
    // clear below. Clearing it here let an unrelated app-target write copy the
    // empty value into the row before the save landed, and a failed save left
    // the app on the fallback style while the profile still existed.
    applyLocalProfileTones(draft, { clearAssignments: false });
    // The persisted default style stays until the removal is stored, because a
    // save queued behind this one reads the store and would copy a null into
    // its payload. A failed delete then restored the profile with the default
    // already cleared. The tone is gone from the registry, so the picker
    // already shows no selection.
    clearRemovedToneIds(draft.tones, gone);
  });

  // The ids this write may still clear, resolved inside the queue. A tone read
  // that lands between this edit and the write can register a user-defined
  // style under one of these ids, and that style is not ours to clear: the
  // synthesizer leaves it in place, so the saved selection still names a style
  // that exists.
  const goneAtWrite = new Set<string>();
  const writeRemovals = new Set<string>();

  // The value that gets saved is resolved again inside the queue, against the
  // config the save before it stored: a save that finishes while a second edit
  // waits must not leave the second edit out of the config the third extends.
  return updateUserPreferences(
    (preferences) => {
      // The ids this write removes are read from the config it replaces, not from
      // the optimistic store. Two overlapping deletes can leave the store without
      // a profile the stored row still holds, and the second save would then
      // neither clear the saved default nor ask for the app-target cleanup.
      const read = readLocalStyleProfilesConfig(preferences.localStyleProfiles);
      // A payload the reader could not understand is not a base to extend. Saving
      // over it would replace every stored profile with the one this edit names,
      // so the write stops and the row keeps the value a person can still repair
      // by hand. The caller reports the failed save.
      if (!read.readable) throw createLocalProfilesUnreadableError();
      const stored = read.config;
      const next = applyUpdate(stored);
      preferences.localStyleProfiles = JSON.stringify(next);
      goneAtWrite.clear();
      // The stored config catches a profile an earlier, failed delete already
      // dropped from the store; the optimistic set catches one the store knew
      // about before this payload did. Either way the ownership test decides.
      writeRemovals.clear();
      for (const id of removedLocalToneIds(stored, next)) writeRemovals.add(id);
      for (const id of new Set([...writeRemovals, ...gone])) {
        if (isToneRemovalProved(getAppState(), id)) {
          goneAtWrite.add(id);
        }
      }
      // A profile the store already dropped is proved only by the row it
      // replaces, so the optimistic mark above never covered it. Mark the write's
      // own set here, or a sweep that lands mid-write reads the missing profile as
      // committed and clears the assignment a failed save then cannot restore.
      if (goneAtWrite.size > 0) {
        produceAppState((draft) => {
          markLocalProfileDeletionsPending(draft, goneAtWrite);
        });
      }
      clearRemovedToneIds(preferences, goneAtWrite);
    },
    undefined,
    { showErrorToast: false },
  )
    .then(async () => {
      if (goneAtWrite.size === 0) return;
      // The helper shows its own error, and this line records which styles are
      // still assigned so a report can name them. The profile is already gone, so
      // the person cannot retry the same deletion; choosing a style on that
      // target again is the recovery.
      // The ownership test runs again inside the queue, because a tone read can
      // register a user-defined style under one of these ids after the recheck
      // above and before the clear executes.
      const cleared = await clearDeletedToneAssignments(goneAtWrite, (toneId) =>
        isToneRemovalProved(getAppState(), toneId),
      );
      if (!cleared) {
        console.error(
          `Deleted local styles still assigned to an app target: ${[...goneAtWrite].join(", ")}`,
        );
      }
    })
    .finally(() => {
      // The request settled at this layer, but a rejection does not prove the
      // native write could not commit later. The sweep uses the currently read
      // config; durable operation settlement and fencing are still required.
      produceAppState((draft) => {
        settleLocalProfileDeletions(draft, gone);
        settleLocalProfileDeletions(draft, goneAtWrite);
        settleLocalProfileCreations(draft, added);
        // A create that failed leaves its optimistic tone behind while the
        // marker holds it. With the marker gone the stored config decides, so
        // the tone is dropped and the picker cannot offer a style the engine
        // cannot resolve.
        applyLocalProfileTones(draft);
      });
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
