import type { Hotkey } from "@maus-inc/types";

let queue: Promise<void> = Promise.resolve();
let writeRevision = 0;
const optimisticRevisions = new Map<string, number>();

/** A read can wait for these writes, then verify no newer write joined them. */
export const snapshotHotkeyWrites = () => ({
  revision: writeRevision,
  drained: queue,
});

/** Track changes published before their queued persistence finishes. */
export const markOptimisticHotkeyWrite = (action: string, id?: string) => {
  optimisticRevisions.set(action, (optimisticRevisions.get(action) ?? 0) + 1);
  const pending = id === undefined ? undefined : onboardingWrites.get(id);
  if (pending) pending.revision += 1;
};

export const optimisticHotkeyRevision = (prefix: string) =>
  [...optimisticRevisions].reduce(
    (total, [action, revision]) =>
      total + (action.startsWith(prefix) ? revision : 0),
    0,
  );

/** Order shortcut persistence across editors, including after an editor unmounts. */
export const enqueueHotkeyWrite = <T>(write: () => Promise<T>): Promise<T> => {
  writeRevision += 1;
  const result = queue.then(write);
  queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
};

// The durable value a binding had before the current run of optimistic writes
// began, and how many of those writes are still in flight. A failed write
// restores this rather than the store's current value: after two failed saves
// in a row the store holds the first unsaved edit, and restoring that would
// leave a binding on screen that never reached disk.
const shortcutBaselines = new Map<
  string,
  { value: Hotkey | undefined; pending: number }
>();

// The row order before the current run of deletes began, and how many are still
// in flight. Each delete reads an index the earlier optimistic removals already
// shifted, so a failed delete cannot use its own index to find its place: two
// deletes issued together would come back in the wrong order. The baseline is
// shared by the whole run and dropped once the last delete settles.
let deleteOrderBaseline: string[] | undefined;
let pendingDeletes = 0;

/** Join the run of deletes, seeding the order from the list they started from. */
export const beginDeleteOrder = (ids: string[]): void => {
  if (pendingDeletes === 0) deleteOrderBaseline = [...ids];
  pendingDeletes += 1;
};

/** Leave the run; the next delete seeds a fresh order. */
export const endDeleteOrder = (): void => {
  pendingDeletes = Math.max(0, pendingDeletes - 1);
  if (pendingDeletes === 0) deleteOrderBaseline = undefined;
};

/**
 * Where a failed delete belongs in the list as it stands now. It goes after the
 * last of its old predecessors still listed, or before the first of its old
 * successors when none survive, so rows added or removed meanwhile keep their
 * places and a delete that really succeeded is not undone.
 */
const restoreAnchor = (
  baseline: string[],
  ids: string[],
  was: number,
): number => {
  const listed = (row: string) => ids.includes(row);
  const before = baseline.slice(0, was).reverse().find(listed);
  if (before !== undefined) return ids.indexOf(before) + 1;
  const after = baseline.slice(was + 1).find(listed);
  return after === undefined ? ids.length : ids.indexOf(after);
};

export const deleteRestoreIndex = (ids: string[], id: string): number => {
  const baseline = deleteOrderBaseline;
  if (!baseline) return ids.length;
  const was = baseline.indexOf(id);
  if (was < 0) return ids.length;
  return restoreAnchor(baseline, ids, was);
};

/** Join the run of writes for a binding, seeding it from the durable value. */
export const beginShortcutBaseline = (
  id: string,
  current: Hotkey | undefined,
): void => {
  const entry = shortcutBaselines.get(id);
  if (entry) {
    entry.pending += 1;
    return;
  }
  shortcutBaselines.set(id, { value: current, pending: 1 });
};

/** What the binding last held on disk, for a write that has to be undone. */
export const shortcutBaseline = (id: string): Hotkey | undefined =>
  shortcutBaselines.get(id)?.value;

/** Record a new durable value once the repo has actually kept it. */
export const setShortcutBaseline = (id: string, value?: Hotkey) => {
  const entry = shortcutBaselines.get(id);
  if (entry) entry.value = value;
};

/**
 * A full-group replacement durably rewrote these rows. A run of optimistic
 * writes still in flight for any of them must roll back to the replacement's
 * value, not to what the row held before the replacement landed; a row the
 * replacement deleted has no durable value left to restore. Rows with no run
 * in flight have no entry and are skipped: their next write seeds from the
 * store, which the replacement's publish already updated.
 */
export const rebaseShortcutBaselines = (
  saved: Hotkey[],
  replacedIds: string[],
): void => {
  for (const id of replacedIds) {
    setShortcutBaseline(
      id,
      saved.find((row) => row.id === id),
    );
  }
};

/** Whether this is the last write in flight, so an undo would be the final word. */
export const isLastShortcutWrite = (id: string): boolean =>
  (shortcutBaselines.get(id)?.pending ?? 0) <= 1;

/** Leave the run of writes; the next one seeds a fresh baseline. */
export const endShortcutBaseline = (id: string): void => {
  const entry = shortcutBaselines.get(id);
  if (!entry) return;
  entry.pending -= 1;
  if (entry.pending <= 0) shortcutBaselines.delete(id);
};

// Transaction bookkeeping lives with the shared queue because saves can
// outlive a component or a store reset. It is not persisted or UI state.
const onboardingWrites = new Map<
  string,
  { count: number; revision: number; saved: Hotkey | undefined }
>();
let pendingOnboardingWrites = 0;
let onboardingNeedsSync = false;

export const beginOnboardingHotkeyWrite = (
  id: string,
  previous: Hotkey | undefined,
) => {
  const pending = onboardingWrites.get(id) ?? {
    count: 0,
    revision: 0,
    saved: previous,
  };
  pending.count += 1;
  pendingOnboardingWrites += 1;
  onboardingWrites.set(id, pending);
};

export const onboardingHotkeyRevision = (id: string) =>
  onboardingWrites.get(id)?.revision;
export const onboardingSavedHotkey = (id: string) =>
  onboardingWrites.get(id)?.saved;
export const setOnboardingSavedHotkey = (id: string, value?: Hotkey) => {
  const pending = onboardingWrites.get(id);
  if (pending) pending.saved = value;
};
export const markOnboardingSyncNeeded = () => {
  onboardingNeedsSync = true;
};
export const takeOnboardingSyncNeeded = () => {
  if (pendingOnboardingWrites !== 0 || !onboardingNeedsSync) return false;
  onboardingNeedsSync = false;
  return true;
};
export const finishOnboardingHotkeyWrite = (id: string) => {
  const pending = onboardingWrites.get(id);
  if (!pending) return;
  pendingOnboardingWrites -= 1;
  pending.count -= 1;
  if (pending.count === 0) onboardingWrites.delete(id);
};
