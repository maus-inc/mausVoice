import { useMemo, type ReactNode } from "react";
import { useAppStore } from "../../store";
import {
  getActionsOverlappingCombos,
  getConflictingActionNames,
  getRowConflictPartners,
} from "../../utils/shortcut-conflicts";
import { shortcutActionLabel } from "./shortcut-action-label";

/**
 * The counterpart names a single action's effective combos overlap, for the
 * shortcuts dialog's per-row warning.
 *
 * The selector returns a stable primitive (the joined action names) so the row
 * does not re-render on every store tick; the names are resolved to labels
 * against the current state when they change.
 */
export const useHotkeyConflictLabels = (actionName: string): ReactNode[] => {
  const conflictKey = useAppStore((state) =>
    getConflictingActionNames(state, actionName).join("\n"),
  );
  const conflictingActions = conflictKey ? conflictKey.split("\n") : [];
  return conflictingActions.map((name) =>
    shortcutActionLabel(useAppStore.getState(), name),
  );
};

/**
 * The counterpart names each draft row's binding overlaps: the other rows in
 * the same draft, then any configured action outside it.
 *
 * The style and language dialogs share this so a draft row reports the same
 * overlaps, in the same order, with the same shared predicate the shortcuts
 * dialog uses. `labelForRow` names a fellow draft row (a style name, a language
 * label, the primary dictation title); `isOutsideDraft` selects which configured
 * actions count as counterparts beyond the draft itself.
 *
 * Subscribing to hotkeyById and toneById keeps the names fresh when a binding or
 * a style name changes while the dialog is open.
 */
export const useShortcutRowConflictLabels = <Row>(
  rows: Row[],
  keysOf: (row: Row) => string[],
  labelForRow: (row: Row, index: number) => ReactNode,
  isOutsideDraft: (actionName: string) => boolean,
): ReactNode[][] => {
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
        isOutsideDraft,
      ).map((name) => shortcutActionLabel(state, name));
      return [...withinDraft, ...crossStore];
    });
  }, [rows, keysOf, labelForRow, isOutsideDraft, hotkeyById, toneById]);
};
