import type { AppState } from "../state/app.state";
import { memoizeSelector } from "./selector-memo.utils";

export const ADDITIONAL_LANGUAGE_HOTKEY_PREFIX = "additional-language:";

export const getAdditionalLanguageActionName = (language: string): string =>
  `${ADDITIONAL_LANGUAGE_HOTKEY_PREFIX}${language}`;

const getAdditionalLanguageCode = (actionName: string): string | null => {
  if (!actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX)) {
    return null;
  }
  const raw = actionName.slice(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX.length);
  return raw.length > 0 ? raw : null;
};

type AdditionalLanguageEntry = {
  actionName: string;
  language: string;
  hotkeyCombos: string[][];
};

const computeAdditionalLanguageEntries = (
  state: AppState,
): AdditionalLanguageEntry[] => {
  return Object.values(state.hotkeyById)
    .filter(
      (hotkey) =>
        hotkey &&
        hotkey.actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX),
    )
    .map((hotkey) => {
      const language = getAdditionalLanguageCode(hotkey.actionName);
      if (!language) {
        return null;
      }
      return {
        actionName: hotkey.actionName,
        language,
        // Rows represent individual bindings, even when several use the same
        // language. Looking up all combos by action would give each row the
        // first binding and silently overwrite the others on the next save.
        hotkeyCombos: hotkey.keys.length > 0 ? [hotkey.keys] : [],
      };
    })
    .filter((entry): entry is AdditionalLanguageEntry => Boolean(entry));
};

/**
 * Cached on the identity of `hotkeyById` so the per-row mapping runs only when
 * bindings change. Re-exported by `keyboard.utils`, so both importers share one
 * cache and one canonical implementation.
 */
export const getAdditionalLanguageEntries = memoizeSelector(
  computeAdditionalLanguageEntries,
  (state: AppState) => [state.hotkeyById],
);
