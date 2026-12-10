import type { Tone } from "@maus-inc/types";
import { getIntl } from "../../i18n/intl";
import type { AppState } from "../../state/app.state";
import type { LocalStyleProfileDefinition } from "./local-style.types";
import {
  LOCAL_PROFILE_TONE_PREFIX,
  localProfileToneId,
} from "./local-style.ids";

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
  name: definition.name,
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
export const isLocalProfileTone = (tone: Tone | undefined): boolean =>
  tone !== undefined && tone.localProfileId !== undefined;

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
  for (const [id, tone] of Object.entries(draft.toneById)) {
    if (id.startsWith(LOCAL_PROFILE_TONE_PREFIX) && isLocalProfileTone(tone)) {
      delete draft.toneById[id];
    }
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
  // A tone read that has not succeeded leaves the registry incomplete, so a
  // missing id is not evidence that the style is gone. A cloud tone id is an
  // unrestricted string, so a target can name one that starts with the local
  // prefix, and clearing it from a half-loaded registry dropped a style that
  // still exists. The read calls this again once it succeeds.
  if (draft.tones.status !== "success") return;
  clearDanglingLocalAssignments(draft);
};

/**
 * Clear an app target that names a style a complete registry does not hold. A
 * target still naming a style that no longer exists renders no style and keeps
 * the dictation raw, so the assignment goes. The test is the id after the sweep,
 * not the one the sweep removed: a rename rewrites the tone under the same id,
 * and clearing for that rewrite dropped the app's style on every edit.
 */
export const clearDanglingLocalAssignments = (draft: AppState): void => {
  for (const target of Object.values(draft.appTargetById ?? {})) {
    const toneId = target.toneId;
    if (
      toneId?.startsWith(LOCAL_PROFILE_TONE_PREFIX) &&
      draft.toneById[toneId] === undefined
    ) {
      target.toneId = null;
    }
  }
};
