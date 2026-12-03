import type { AppState } from "../state/app.state";
import { getHotkeyCombosForAction } from "./keyboard.utils";

const lower = (keys: string[]): string[] =>
  keys.map((key) => key.toLowerCase());

const isSubset = (a: string[], b: string[]): boolean => {
  const setB = new Set(lower(b));
  return lower(a).every((key) => setB.has(key));
};

/**
 * Whether two bindings can fire on the same press: one combo is a
 * case-insensitive subset of the other, so holding the larger also satisfies
 * the smaller. Empty combos never overlap.
 *
 * This is the rule the shortcuts dialog has always warned by, lifted into one
 * place so the style and language dialogs report the same overlaps instead of
 * each carrying a narrower variant of it.
 */
export const combosOverlap = (a: string[], b: string[]): boolean => {
  if (a.length === 0 || b.length === 0) return false;
  return isSubset(a, b) || isSubset(b, a);
};

const anyOverlap = (a: string[][], b: string[][]): boolean =>
  a.some((left) => b.some((right) => combosOverlap(left, right)));

/**
 * Configured actions whose combos overlap the given ones, excluding whatever
 * the caller names. Only actions with a saved binding participate, matching the
 * shortcuts dialog's established warning scope; an unconfigured action's
 * platform default is not treated as a counterpart here.
 */
export const getActionsOverlappingCombos = (
  state: AppState,
  combos: string[][],
  isExcluded: (actionName: string) => boolean,
): string[] => {
  if (combos.length === 0) return [];
  const others = new Set(
    Object.values(state.hotkeyById)
      .filter(
        (hotkey) => hotkey.keys.length > 0 && !isExcluded(hotkey.actionName),
      )
      .map((hotkey) => hotkey.actionName),
  );
  const conflicting: string[] = [];
  for (const actionName of others) {
    if (anyOverlap(combos, getHotkeyCombosForAction(state, actionName))) {
      conflicting.push(actionName);
    }
  }
  return conflicting.sort();
};

/** The other actions a given action's effective combos overlap. */
export const getConflictingActionNames = (
  state: AppState,
  actionName: string,
): string[] =>
  getActionsOverlappingCombos(
    state,
    getHotkeyCombosForAction(state, actionName),
    (name) => name === actionName,
  );

/**
 * For each draft row, the indices of the other rows it overlaps. A dialog maps
 * those indices to the counterpart names so a warning can say which assignment
 * conflicts rather than only that some do.
 */
export const getRowConflictPartners = (rows: string[][]): number[][] =>
  rows.map((keys, index) =>
    rows
      .map((other, otherIndex) =>
        otherIndex !== index && combosOverlap(keys, other) ? otherIndex : -1,
      )
      .filter((otherIndex) => otherIndex >= 0),
  );
