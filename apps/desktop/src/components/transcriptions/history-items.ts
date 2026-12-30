import type { PendingHistoryEntry } from "../../state/transcriptions.state";

/**
 * One slot in a History list. A pending entry has no record yet, only the id
 * its row will carry and the moment the person spoke, so the list can order it
 * against saved rows before the database answers.
 */
export type HistoryListItem = {
  id: string;
  createdAt: string;
  pending: boolean;
};

type CreatedAtById = Readonly<
  Record<string, { createdAt: string } | undefined>
>;

/**
 * The newest-first list both History surfaces render, pending rows included.
 *
 * Writes are normally serialized, so a pending entry is newer than every saved
 * row. A review save can bypass the History queue, and then an older write can
 * still be running after a newer row has landed; merging by `createdAt` keeps
 * the list ordered by when the person spoke rather than by which write
 * finished first. Ties keep the pending row above the saved one.
 */
export const buildHistoryItems = (
  pendingEntries: readonly PendingHistoryEntry[],
  transcriptionIds: readonly string[],
  transcriptionById: CreatedAtById,
): HistoryListItem[] => {
  const persisted: HistoryListItem[] = transcriptionIds.map((id) => ({
    id,
    createdAt: transcriptionById[id]?.createdAt ?? "",
    pending: false,
  }));
  // A row that already has its record owns the slot, so a placeholder left
  // over from an earlier read can never render beside the saved card.
  const outstanding = pendingEntries.filter(
    (entry) => !transcriptionIds.includes(entry.id),
  );
  if (outstanding.length === 0) {
    return persisted;
  }
  const items: HistoryListItem[] = [];
  let pendingIndex = 0;
  const pushPending = () => {
    const entry = outstanding[pendingIndex];
    items.push({ id: entry.id, createdAt: entry.createdAt, pending: true });
    pendingIndex += 1;
  };
  for (const item of persisted) {
    while (
      pendingIndex < outstanding.length &&
      outstanding[pendingIndex].createdAt >= item.createdAt
    ) {
      pushPending();
    }
    items.push(item);
  }
  while (pendingIndex < outstanding.length) {
    pushPending();
  }
  return items;
};
