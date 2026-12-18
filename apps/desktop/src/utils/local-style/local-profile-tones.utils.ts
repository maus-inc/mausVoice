import type { Tone } from "@maus-inc/types";
import { getIntl } from "../../i18n/intl";
import type { AppState } from "../../state/app.state";
import type { LocalStyleProfileDefinition } from "./local-style.types";
import {
  LOCAL_PROFILE_TONE_PREFIX,
  localProfileToneId,
  parseLocalProfileToneId,
} from "./local-style.types";

/**
 * A local profile is a real entry in the style picker, so Manual and Based on
 * app mode can select it exactly like a built-in style. It carries no prompt:
 * the engine reads the profile from preferences by `localProfileId`.
 */
const localProfileToTone = (
  definition: LocalStyleProfileDefinition,
  index: number,
): Tone => ({
  id: localProfileToneId(definition.id),
  name:
    definition.name.trim().length > 0
      ? definition.name.trim()
      : getIntl().formatMessage({ defaultMessage: "Custom style" }),
  description: getIntl().formatMessage({
    defaultMessage: "On device",
  }),
  promptTemplate: "",
  isSystem: false,
  createdAt: 0,
  sortOrder: 10_000 + index,
  localProfileId: definition.id,
});

/** Whether a tone was synthesized here for a local profile. */
const isLocalProfileTone = (tone: Tone | undefined): boolean =>
  tone !== undefined && tone.localProfileId !== undefined;

/**
 * Whether a saved reference to `toneId` is proved stale, so it may be cleared.
 * A tone this module synthesized is always ours to clear. A missing tone is
 * evidence only after a complete read: the user-tone query can fail and leave
 * the registry holding built-in styles alone, and a cloud style whose id
 * happens to start with the local prefix then looks deleted.
 */
export const isToneRemovalProved = (
  state: Pick<AppState, "toneById" | "tones">,
  toneId: string,
  { absenceProved = false }: { absenceProved?: boolean } = {},
): boolean => {
  const tone = state.toneById[toneId];
  if (tone !== undefined) return isLocalProfileTone(tone);
  // A write that removed the profile from the stored config proves the absence
  // itself. Every other absence is only evidence when the read completed.
  return absenceProved || state.tones.userTonesComplete !== false;
};

/**
 * Replace every synthesized local profile tone, leaving cloud tones alone.
 *
 * A cloud tone id is an unrestricted string, so one can start with the local
 * prefix. `localProfileId` is what marks a tone this module synthesized, and it
 * is the only safe test for deletion or replacement. Taking the prefix alone
 * would delete the user's own style, and writing a profile over the same id
 * would hide it just as well.
 */
export const applyLocalProfileTones = (
  draft: AppState,
  { clearAssignments = true }: { clearAssignments?: boolean } = {},
): void => {
  const pendingCreations = new Set(
    draft.tones.pendingLocalProfileCreations ?? [],
  );
  for (const [id, tone] of Object.entries(draft.toneById)) {
    if (
      !id.startsWith(LOCAL_PROFILE_TONE_PREFIX) ||
      !isLocalProfileTone(tone)
    ) {
      continue;
    }
    // A stored row written before a queued creation lands does not hold that
    // profile yet, so the tone stays until the save settles. Dropping it here
    // sent a take selected on that profile down the cloud route.
    if (
      tone.localProfileId !== undefined &&
      pendingCreations.has(tone.localProfileId)
    ) {
      continue;
    }
    delete draft.toneById[id];
  }
  draft.settings.localStyleProfiles.custom.forEach((definition, index) => {
    const id = localProfileToneId(definition.id);
    // A missing tone is a profile that has never been synthesized, so it is
    // created. Only an entry that exists and is not one of ours is a cloud tone
    // holding the same id, and that one stays as the user made it.
    const existing = draft.toneById[id];
    if (existing !== undefined && existing.localProfileId === undefined) return;
    draft.toneById[id] = localProfileToTone(definition, index);
  });
  // Two callers pass `clearAssignments: false`, and for the same reason: a
  // clear taken from a projection that can be behind is durable damage once an
  // unrelated app-target write copies the empty value into the row.
  //
  // The delete action clears the stored row after the preference write commits,
  // through the app-target queue. A save response never clears, because it
  // echoes the payload this session built and so cannot discover a style
  // removed elsewhere. A reload does clear, because it is the only path that
  // sees a removal made on another device.
  if (!clearAssignments) return;
  sweepDanglingLocalAssignments(draft);
};

const pendingProfileIds = (toneIds: Iterable<string>): string[] =>
  [...toneIds]
    .map(parseLocalProfileToneId)
    .filter((profileId): profileId is string => profileId !== null);

/** Records profiles whose removal is in flight, so the sweep leaves them be. */
export const markLocalProfileDeletionsPending = (
  draft: AppState,
  toneIds: Iterable<string>,
): void => {
  const pending = new Set([
    ...(draft.tones.pendingLocalProfileDeletions ?? []),
    ...pendingProfileIds(toneIds),
  ]);
  draft.tones.pendingLocalProfileDeletions = [...pending];
};

/** Drops the in-flight marks once the removal is stored, or has failed. */
export const settleLocalProfileDeletions = (
  draft: AppState,
  toneIds: Iterable<string>,
): void => {
  const settled = new Set(pendingProfileIds(toneIds));
  const remaining = (draft.tones.pendingLocalProfileDeletions ?? []).filter(
    (profileId) => !settled.has(profileId),
  );
  draft.tones.pendingLocalProfileDeletions = remaining;
};

/** Records profiles whose creation is in flight, so the sweep leaves them be. */
export const markLocalProfileCreationsPending = (
  draft: AppState,
  profileIds: Iterable<string>,
): void => {
  const pending = new Set([
    ...(draft.tones.pendingLocalProfileCreations ?? []),
    ...profileIds,
  ]);
  draft.tones.pendingLocalProfileCreations = [...pending];
};

/** Drops the in-flight marks once the creation is stored, or has failed. */
export const settleLocalProfileCreations = (
  draft: AppState,
  profileIds: Iterable<string>,
): void => {
  const settled = new Set(profileIds);
  const remaining = (draft.tones.pendingLocalProfileCreations ?? []).filter(
    (profileId) => !settled.has(profileId),
  );
  draft.tones.pendingLocalProfileCreations = remaining;
};

/**
 * Clear an app target that names a style a complete registry does not hold.
 *
 * Four things make a missing tone evidence of removal, and the sweep needs all
 * of them: a preference payload it could read, a tone read that succeeded, a
 * preference payload that holds the profiles, and no deletion of that profile
 * still in flight. The readability check lives here rather than at the call
 * sites, because every caller inherits it: a payload the reader could not
 * understand reads as an empty config, and an empty config looks exactly like
 * every profile being deleted. A cloud tone id is
 * an unrestricted string, so a target can name one that starts with the local
 * prefix, and clearing it from a half-loaded registry dropped a style that
 * still exists.
 */
export const sweepDanglingLocalAssignments = (draft: AppState): void => {
  if (!draft.settings.localStyleProfilesReadable) return;
  if (draft.tones.status !== "success") return;
  // The read falls back to built-in styles when the user-defined query fails,
  // so a style missing from a partial read is not evidence of removal.
  if (draft.tones.userTonesComplete === false) return;
  if (!draft.userPrefs) return;
  clearDanglingLocalAssignments(draft);
};

/**
 * Clear an app target that names a style a complete registry does not hold. A
 * target still naming a style that no longer exists renders no style and keeps
 * the dictation raw, so the assignment goes. The test is the id after the sweep,
 * not the one the sweep removed: a rename rewrites the tone under the same id,
 * and clearing for that rewrite dropped the app's style on every edit.
 */
const isProfileWritePending = (draft: AppState, toneId: string): boolean => {
  const profileId = parseLocalProfileToneId(toneId);
  if (profileId === null) return false;
  return (
    (draft.tones.pendingLocalProfileDeletions ?? []).includes(profileId) ||
    (draft.tones.pendingLocalProfileCreations ?? []).includes(profileId)
  );
};

const clearDanglingLocalAssignments = (draft: AppState): void => {
  for (const target of Object.values(draft.appTargetById ?? {})) {
    const toneId = target.toneId;
    if (
      toneId?.startsWith(LOCAL_PROFILE_TONE_PREFIX) &&
      draft.toneById[toneId] === undefined &&
      !isProfileWritePending(draft, toneId)
    ) {
      target.toneId = null;
    }
  }
};
