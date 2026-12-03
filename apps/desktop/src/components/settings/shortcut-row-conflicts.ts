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

/** A saved binding's identity, for telling a displayed one from a hidden one. */
const bindingKey = (actionName: string, keys: string[]): string =>
  `${actionName}\u0000${keys
    .map((key) => key.toLowerCase())
    .sort((left, right) => left.localeCompare(right))
    .join("\u0000")}`;

/**
 * The counterpart names each draft row's binding overlaps: the other rows in
 * the same draft, then any saved binding the draft does not display.
 *
 * The style and language dialogs share this so a draft row reports the same
 * overlaps, in the same order, with the same shared predicate the shortcuts
 * dialog uses. `labelForRow` names and identifies a fellow draft row (a style
 * name, a language label, the primary dictation title); `actionOf` gives the
 * action a row edits.
 *
 * A row never conflicts with itself: its own action is excluded, so an edit
 * that overlaps the binding it is about to replace is not reported. Every other
 * action contributes the bindings the draft does not show, which is what makes
 * a second "Hold to dictate" binding visible to a language row even though the
 * dialog only displays the first. Names already reported from the draft are not
 * repeated from the store.
 *
 * Subscribing to hotkeyById and toneById keeps the names fresh when a binding or
 * a style name changes while the dialog is open.
 */
export const useShortcutRowConflictLabels = <Row>(
  rows: Row[],
  keysOf: (row: Row) => string[],
  labelForRow: (row: Row, index: number) => ShortcutConflictLabel,
  actionOf: (row: Row, index: number) => string,
): ShortcutConflictLabel[][] => {
  const hotkeyById = useAppStore((state) => state.hotkeyById);
  const toneById = useAppStore((state) => state.toneById);
  return useMemo(() => {
    const state = useAppStore.getState();
    const partners = getRowConflictPartners(rows.map(keysOf));
    const displayed = new Set(
      rows.map((row, index) => bindingKey(actionOf(row, index), keysOf(row))),
    );
    return rows.map((row, index) => {
      const keys = keysOf(row);
      const ownAction = actionOf(row, index);
      const withinDraft = partners[index].map((other) =>
        labelForRow(rows[other], other),
      );
      const named = new Set(
        partners[index].map((other) => actionOf(rows[other], other)),
      );
      const crossStore = getActionsOverlappingCombos(
        state,
        keys.length > 0 ? [keys] : [],
        (name, combo) =>
          name === ownAction || displayed.has(bindingKey(name, combo)),
      )
        .filter((name) => !named.has(name))
        .map((name) => ({ id: name, label: shortcutActionLabel(state, name) }));
      return [...withinDraft, ...crossStore];
    });
  }, [rows, keysOf, labelForRow, actionOf, hotkeyById, toneById]);
};
