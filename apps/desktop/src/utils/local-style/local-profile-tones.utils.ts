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
  const present = new Set<string>();
  draft.settings.localStyleProfiles.custom.forEach((definition, index) => {
    const id = localProfileToneId(definition.id);
    present.add(id);
    // A missing tone is a profile that has never been synthesized, so it is
    // created. Only an entry that exists and is not one of ours is a cloud tone
    // holding the same id, and that one stays as the user made it.
    const existing = draft.toneById[id];
    if (existing !== undefined && existing.localProfileId === undefined) return;
    draft.toneById[id] = localProfileToTone(definition, index);
  });
  // A target still naming a style that no longer exists renders no style and
  // keeps the dictation raw. The test is the id after reconciliation, not the
  // one the sweep removed: a rename rewrites the tone under the same id, and
  // clearing the assignment for that rewrite dropped the app's style on every
  // edit.
  //
  // A cloud tone id is an unrestricted string, so one can start with the local
  // prefix and be none of ours. `present` holds only the profiles, so the
  // prefix alone cleared that target and the app lost a style that still
  // exists. The tone left in the registry after the sweep is what tells a
  // dropped profile from a cloud style that happens to share the prefix.
  //
  // The delete path passes `clearAssignments: false` and clears the stored row
  // after the preference write commits, through the app-target queue. A clear
  // taken from the optimistic projection could be copied into the stored row by
  // an unrelated write, and a failed save then left the app without the style
  // the profile still holds.
  if (!clearAssignments) return;
  for (const target of Object.values(draft.appTargetById ?? {})) {
    const toneId = target.toneId;
    if (
      toneId?.startsWith(LOCAL_PROFILE_TONE_PREFIX) &&
      !present.has(toneId) &&
      draft.toneById[toneId] === undefined
    ) {
      target.toneId = null;
    }
  }
};
