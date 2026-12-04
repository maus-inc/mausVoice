import { useMemo } from "react";
import { useAppStore } from "../../store";
import {
  getActionsOverlappingCombos,
  getConflictingActionNames,
  getRowConflictPartners,
} from "../../utils/shortcut-conflicts";
import { shortcutActionLabel } from "./shortcut-action-label";
import type { ShortcutConflictLabel } from "./ShortcutConflictWarning";

/**
 * The counterpart names a single action's effective combos overlap, for the
 * shortcuts dialog's per-row warning.
 *
 * The selector returns a stable primitive (the joined action names) so the row
 * does not re-render on every store tick; the names are resolved to labels
 * against the current state when they change. Subscribing to toneById as well
 * keeps a named style current: renaming a style while the dialog is open
 * changes no binding, so the joined names alone would not refresh the warning.
 */
export const useHotkeyConflictLabels = (
  actionName: string,
): ShortcutConflictLabel[] => {
  const conflictKey = useAppStore((state) =>
    getConflictingActionNames(state, actionName).join("\n"),
  );
  const toneById = useAppStore((state) => state.toneById);
  return useMemo(() => {
    const state = useAppStore.getState();
    const names = conflictKey ? conflictKey.split("\n") : [];
    return names.map((name) => ({
      id: name,
      label: shortcutActionLabel(state, name),
    }));
  }, [conflictKey, toneById]);
};

/**
 * The counterpart names each draft row's binding overlaps: the other rows in
 * the same draft, then any configured action the draft does not own.
 *
 * The style and language dialogs share this so a draft row reports the same
 * overlaps, in the same order, with the same shared predicate the shortcuts
 * dialog uses. `labelForRow` names and identifies a fellow draft row (a style
 * name, a language label, the primary dictation title); `ownsBinding` selects
 * the saved bindings the dialog's save replaces, by action and by position
 * among that action's saved combos.
 *
 * What a save replaces was read in the save path, not assumed from the SQL
 * alone. The style save sends one row per style and replace_hotkeys_by_prefix
 * deletes the whole prefix family first, so the style dialog owns its family
 * outright. The language save also deletes the family first, but it re-inserts
 * the dictate bindings it did not edit: untouchedDictationRows in
 * save-dictation-language-settings.ts collects every dictate row except the
 * primary and passes them back into replaceDictationLanguageHotkeys. Those
 * bindings survive the commit, so the language dialog owns only the primary
 * dictate binding and the additional-language rows, and a draft row must still
 * be warned about a second "Hold to dictate" binding it never displays.
 *
 * Subscribing to hotkeyById and toneById keeps the names fresh when a binding or
 * a style name changes while the dialog is open.
 */
export const useShortcutRowConflictLabels = <Row>(
  rows: Row[],
  keysOf: (row: Row) => string[],
  labelForRow: (row: Row, index: number) => ShortcutConflictLabel,
  ownsBinding: (actionName: string, bindingIndex: number) => boolean,
): ShortcutConflictLabel[][] => {
  const hotkeyById = useAppStore((state) => state.hotkeyById);
  const toneById = useAppStore((state) => state.toneById);
  return useMemo(() => {
    const state = useAppStore.getState();
    const partners = getRowConflictPartners(rows.map(keysOf));
    return rows.map((row, index) => {
      const keys = keysOf(row);
      const withinDraft = partners[index].map((other) =>
        labelForRow(rows[other], other),
      );
      const crossStore = getActionsOverlappingCombos(
        state,
        keys.length > 0 ? [keys] : [],
        ownsBinding,
      ).map((name) => ({ id: name, label: shortcutActionLabel(state, name) }));
      return [...withinDraft, ...crossStore];
    });
  }, [rows, keysOf, labelForRow, ownsBinding, hotkeyById, toneById]);
};
