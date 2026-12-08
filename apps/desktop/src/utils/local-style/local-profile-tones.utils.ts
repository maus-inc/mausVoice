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
export const applyLocalProfileTones = (draft: AppState): void => {
  const removed: string[] = [];
  for (const [id, tone] of Object.entries(draft.toneById)) {
    if (id.startsWith(LOCAL_PROFILE_TONE_PREFIX) && isLocalProfileTone(tone)) {
      delete draft.toneById[id];
      removed.push(id);
    }
  }
  // A target still naming a style that no longer exists renders no style and
  // keeps the dictation raw. Clearing the pointer here covers every way a
  // profile disappears, including a preference sync that never passes through
  // the delete action.
  if (removed.length > 0) {
    const gone = new Set(removed);
    for (const target of Object.values(draft.appTargetById ?? {})) {
      if (target.toneId != null && gone.has(target.toneId)) {
        target.toneId = null;
      }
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
};
