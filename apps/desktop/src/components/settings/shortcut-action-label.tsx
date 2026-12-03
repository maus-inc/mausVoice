import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import type { AppState } from "../../state/app.state";
import {
  ADDITIONAL_LANGUAGE_HOTKEY_PREFIX,
  SWITCH_TO_STYLE_HOTKEY_PREFIX,
} from "../../utils/keyboard.utils";
import { DICTATION_LANGUAGE_OPTIONS } from "../../utils/language.utils";
import { SHORTCUT_COPY } from "./shortcut-copy";

const COPY_BY_ACTION = new Map(
  Object.values(SHORTCUT_COPY).map((copy) => [copy.action, copy] as const),
);

const LANGUAGE_LABELS = new Map(DICTATION_LANGUAGE_OPTIONS);

/**
 * The human identity of a shortcut action, for the one place a conflict names
 * its counterpart.
 *
 * A built-in action reads its centralized title, a style hotkey reads the
 * style's name and a language hotkey reads the language's menu label, so the
 * same action is called the same thing on every surface that reports it. An
 * action this build does not know falls back to a generic phrase rather than
 * leaking its internal name.
 */
export const shortcutActionLabel = (
  state: AppState,
  actionName: string,
): ReactNode => {
  const copy = COPY_BY_ACTION.get(actionName);
  if (copy) return copy.title;

  if (actionName.startsWith(SWITCH_TO_STYLE_HOTKEY_PREFIX)) {
    const toneId = actionName.slice(SWITCH_TO_STYLE_HOTKEY_PREFIX.length);
    const tone = state.toneById[toneId];
    if (tone) return tone.name;
  }

  if (actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX)) {
    const code = actionName.slice(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX.length);
    const label = LANGUAGE_LABELS.get(code);
    if (label) return label;
  }

  return <FormattedMessage defaultMessage="another shortcut" />;
};
