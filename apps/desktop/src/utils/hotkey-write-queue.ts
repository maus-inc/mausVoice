import type { Hotkey } from "@maus-inc/types";

let queue: Promise<void> = Promise.resolve();
const optimisticRevisions = new Map<string, number>();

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
export const setShortcutBaseline = (id: string, value: Hotkey | undefined) => {
  const entry = shortcutBaselines.get(id);
  if (entry) entry.value = value;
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
