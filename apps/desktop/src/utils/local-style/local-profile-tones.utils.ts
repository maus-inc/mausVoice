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
export const localProfileToTone = (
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

/** Replace every synthesized local profile tone, leaving cloud tones alone. */
export const applyLocalProfileTones = (draft: AppState): void => {
  for (const id of Object.keys(draft.toneById)) {
    if (id.startsWith(LOCAL_PROFILE_TONE_PREFIX)) delete draft.toneById[id];
  }
  draft.settings.localStyleProfiles.custom.forEach((definition, index) => {
    draft.toneById[localProfileToneId(definition.id)] = localProfileToTone(
      definition,
      index,
    );
  });
};
