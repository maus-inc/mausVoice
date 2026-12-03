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
 * name, a language label, the primary dictation title); `ownsAction` selects the
 * action family the dialog's save replaces wholesale.
 *
 * That family is excluded from the cross-store pass because the save is a
 * replace, not a merge: replace_dictation_language_hotkeys deletes every dictate
 * and additional-language row before inserting the draft, and
 * replace_hotkeys_by_prefix does the same for the style prefix. A saved binding
 * inside the family therefore says nothing about the state the user is about to
 * commit — whether it is a second binding the draft never showed or the binding
 * of a row the user just deleted — so only the draft's own rows are compared
 * against each other, and everything outside the family is compared as saved.
 *
 * Subscribing to hotkeyById and toneById keeps the names fresh when a binding or
 * a style name changes while the dialog is open.
 */
export const useShortcutRowConflictLabels = <Row>(
  rows: Row[],
  keysOf: (row: Row) => string[],
  labelForRow: (row: Row, index: number) => ShortcutConflictLabel,
  ownsAction: (actionName: string) => boolean,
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
        ownsAction,
      ).map((name) => ({ id: name, label: shortcutActionLabel(state, name) }));
      return [...withinDraft, ...crossStore];
    });
  }, [rows, keysOf, labelForRow, ownsAction, hotkeyById, toneById]);
};
