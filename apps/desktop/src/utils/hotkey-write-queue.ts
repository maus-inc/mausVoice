import type { Hotkey } from "@maus-inc/types";
import type { AppState } from "../state/app.state";

let queue: Promise<void> = Promise.resolve();
let writeRevision = 0;
let pendingWrites = 0;
let optimisticRevision = 0;
const optimisticRevisionsById = new Map<string, number>();

/** A read can wait for these writes, then verify no newer write joined them. */
export const snapshotHotkeyWrites = () => ({
  revision: writeRevision,
  drained: queue,
});

/** A partial native push may not complete while any shortcut write is pending. */
export const hasPendingHotkeyWrites = (): boolean => pendingWrites > 0;

/** Track changes published before their queued persistence finishes. */
export const markOptimisticHotkeyWrite = (id: string): void => {
  optimisticRevision += 1;
  optimisticRevisionsById.set(id, optimisticRevision);
  const pending = onboardingWrites.get(id);
  if (pending) pending.revision += 1;
  const shortcut = shortcutBaselines.get(id);
  if (shortcut) shortcut.revision += 1;
};

export const snapshotOptimisticHotkeyRevision = (): number =>
  optimisticRevision;

/** A later edit of this row wins over an earlier queued group replacement. */
export const hasNewerOptimisticHotkeyWrite = (
  id: string,
  revision: number,
): boolean => (optimisticRevisionsById.get(id) ?? 0) > revision;

/** Order shortcut persistence across editors, including after an editor unmounts. */
export const enqueueHotkeyWrite = <T>(write: () => Promise<T>): Promise<T> => {
  writeRevision += 1;
  pendingWrites += 1;
  const result = queue.then(write);
  const settle = () => {
    pendingWrites -= 1;
    if (pendingWrites === 0) optimisticRevisionsById.clear();
  };
  queue = result.then(settle, settle);
  return result;
};

// The durable value a binding had before the current run of optimistic writes
// began, and how many of those writes are still in flight. A failed write
// restores this rather than the store's current value: after two failed saves
// in a row the store holds the first unsaved edit, and restoring that would
// leave a binding on screen that never reached disk.
type HotkeyOrder = { listed: string[]; stored: string[] };
const shortcutBaselines = new Map<
  string,
  {
    value: Hotkey | undefined;
    pending: number;
    revision: number;
    deleteOrder?: HotkeyOrder;
  }
>();

// The row order before the current run of deletes began, and how many are still
// in flight. Each delete reads an index the earlier optimistic removals already
// shifted, so a failed delete cannot use its own index to find its place: two
// deletes issued together would come back in the wrong order. The baseline is
// shared by the whole run and dropped once the last delete settles.
let deleteOrderBaseline: HotkeyOrder | undefined;
let pendingDeletes = 0;

/** Join the run, retaining both UI order and native binding order. */
export const beginDeleteOrder = (
  id: string,
  ids: string[],
  storedIds: string[],
): void => {
  if (pendingDeletes === 0)
    deleteOrderBaseline = { listed: [...ids], stored: [...storedIds] };
  pendingDeletes += 1;
  const entry = shortcutBaselines.get(id);
  // A later save for this id may be the operation that finally rolls it back.
  if (entry && !entry.deleteOrder) entry.deleteOrder = deleteOrderBaseline;
  const onboarding = onboardingWrites.get(id);
  if (onboarding && !onboarding.deleteOrder)
    onboarding.deleteOrder = deleteOrderBaseline;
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

const getDeleteOrder = (id: string): HotkeyOrder | undefined =>
  shortcutBaselines.get(id)?.deleteOrder ??
  onboardingWrites.get(id)?.deleteOrder;

export const deleteRestoreIndex = (
  ids: string[],
  id: string,
  order: "listed" | "stored" = "listed",
): number => {
  const baseline = getDeleteOrder(id)?.[order];
  if (!baseline) return ids.length;
  const was = baseline.indexOf(id);
  if (was < 0) return ids.length;
  return restoreAnchor(baseline, ids, was);
};

/** Restore both UI and bridge order without replacing a newer pending edit. */
export const restoreShortcutOrder = (draft: AppState, id: string): void => {
  const current = draft.hotkeyById[id];
  if (!current || !getDeleteOrder(id)) return;
  const ids = draft.settings.hotkeyIds.filter((hid) => hid !== id);
  ids.splice(deleteRestoreIndex(ids, id), 0, id);
  draft.settings.hotkeyIds = ids;
  const entries = Object.entries(draft.hotkeyById).filter(
    ([hid]) => hid !== id,
  );
  entries.splice(
    deleteRestoreIndex(
      entries.map(([hid]) => hid),
      id,
      "stored",
    ),
    0,
    [id, current],
  );
  draft.hotkeyById = Object.fromEntries(entries);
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
  // Another editor may already have published an optimistic value for this
  // id. Share its durable baseline instead of treating that value as saved.
  const onboarding = onboardingWrites.get(id);
  shortcutBaselines.set(id, {
    value: onboarding ? onboarding.saved : current,
    pending: 1,
    revision: 0,
    deleteOrder: onboarding?.deleteOrder,
  });
};

/** Invalidate a settings rollback when any editor publishes a newer value. */
export const shortcutBaselineRevision = (id: string): number | undefined =>
  shortcutBaselines.get(id)?.revision;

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
  {
    count: number;
    revision: number;
    saved: Hotkey | undefined;
    deleteOrder?: HotkeyOrder;
  }
>();
let pendingOnboardingWrites = 0;
let onboardingNeedsSync = false;

/** The live store may contain optimistic rows until every write settles. */
export const hasPendingOptimisticHotkeyWrites = (): boolean =>
  shortcutBaselines.size > 0 || pendingOnboardingWrites > 0;

export const beginOnboardingHotkeyWrite = (
  id: string,
  previous: Hotkey | undefined,
) => {
  const pending = onboardingWrites.get(id) ?? {
    count: 0,
    revision: 0,
    saved: shortcutBaselines.has(id) ? shortcutBaseline(id) : previous,
    deleteOrder: shortcutBaselines.get(id)?.deleteOrder,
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
