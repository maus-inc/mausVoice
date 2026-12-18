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
 * The action families whose name lives in the suffix of the action name: a
 * style hotkey is named by its style, a language hotkey by its language.
 *
 * A new family is a row here rather than another branch in the resolver, so
 * every surface that names a counterpart picks it up at once.
 */
const PREFIXED_NAMES: readonly {
  prefix: string;
  nameOf: (state: AppState, suffix: string) => string | undefined;
}[] = [
  {
    prefix: SWITCH_TO_STYLE_HOTKEY_PREFIX,
    nameOf: (state, toneId) => state.toneById[toneId]?.name,
  },
  {
    prefix: ADDITIONAL_LANGUAGE_HOTKEY_PREFIX,
    nameOf: (_state, code) => LANGUAGE_LABELS.get(code),
  },
];

const prefixedActionName = (
  state: AppState,
  actionName: string,
): string | undefined => {
  for (const { prefix, nameOf } of PREFIXED_NAMES) {
    if (!actionName.startsWith(prefix)) continue;
    const name = nameOf(state, actionName.slice(prefix.length));
    if (name) return name;
  }
  return undefined;
};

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
): ReactNode =>
  COPY_BY_ACTION.get(actionName)?.title ??
  prefixedActionName(state, actionName) ?? (
    <FormattedMessage defaultMessage="another shortcut" />
  );
