import type { AppState } from "../state/app.state";
import { getHotkeyCombosForAction } from "./keyboard.utils";

const lower = (keys: string[]): string[] =>
  keys.map((key) => key.toLowerCase());

const isSubset = (candidate: string[], container: string[]): boolean => {
  const held = new Set(lower(container));
  return lower(candidate).every((key) => held.has(key));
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
  a.some((left) => b.some((right) => combosOverlap(right, left)));

/** The action names that have at least one saved binding. */
const actionsWithSavedCombos = (state: AppState): Set<string> =>
  new Set(
    Object.values(state.hotkeyById)
      .filter((hotkey) => hotkey.keys.length > 0)
      .map((hotkey) => hotkey.actionName),
  );

/** The saved combos of an action the caller has not already accounted for. */
const unexcludedCombos = (
  state: AppState,
  actionName: string,
  isExcluded: (actionName: string, bindingIndex: number) => boolean,
): string[][] =>
  getHotkeyCombosForAction(state, actionName).filter(
    (_combo, index) => !isExcluded(actionName, index),
  );

/**
 * Configured actions whose combos overlap the given ones, excluding whatever
 * the caller names. Only actions with a saved binding participate, matching the
 * shortcuts dialog's established warning scope; an unconfigured action's
 * platform default is not treated as a counterpart here.
 *
 * The exclusion is per binding, named by its action and its position among that
 * action's saved combos, not per action. An action can hold several bindings and
 * a draft does not necessarily replace all of them: the dictation-language save
 * rewrites the first "Hold to dictate" binding and re-inserts the others
 * (untouchedDictationRows in save-dictation-language-settings.ts), so a draft
 * that displays only the first must still warn about the rest.
 */
export const getActionsOverlappingCombos = (
  state: AppState,
  combos: string[][],
  isExcluded: (actionName: string, bindingIndex: number) => boolean,
): string[] => {
  if (combos.length === 0) return [];
  const conflicting = new Set<string>();
  for (const actionName of actionsWithSavedCombos(state)) {
    const saved = unexcludedCombos(state, actionName, isExcluded);
    if (saved.length > 0 && anyOverlap(combos, saved)) {
      conflicting.add(actionName);
    }
  }
  return [...conflicting].sort((left, right) => left.localeCompare(right));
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
