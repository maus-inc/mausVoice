import { Nullable, Transcription } from "@maus-inc/types";
import type { DictationLanguageCode } from "../utils/language.utils";
import { ActionStatus } from "../types/state.types";
import type { AppState } from "./app.state";

export type RetranscribeDialogSelection = {
  transcriptionId: string;
  defaultToneId: Nullable<string>;
  selectedToneId: Nullable<string>;
  selectedLanguage: DictationLanguageCode;
};

/**
 * A transcription that has been delivered and whose History row is being
 * written, before the database has acknowledged it.
 *
 * `id` is the id the persisted row will carry, so the placeholder and the real
 * row share one identity: reconciliation replaces the entry in the same store
 * write that registers the row, and React reuses the list slot. Pending entries
 * never enter `transcriptionById` or `transcriptionIds`, so they cannot count
 * toward the retention window or survive as a row that was never saved.
 */
export type PendingHistoryEntry = {
  id: string;
  createdAt: string;
};

export type TranscriptionsState = {
  transcriptionIds: string[];
  pendingHistoryEntries: PendingHistoryEntry[];
  status: ActionStatus;
  detailsDialogOpen: boolean;
  detailsDialogTranscriptionId: Nullable<string>;
  retranscribeDialogOpen: boolean;
  retranscribeDialogTranscriptionId: Nullable<string>;
  retranscribeDialogSelection: Nullable<RetranscribeDialogSelection>;
  retranscribingIds: string[];
  retranscriptionSuccessIds: string[];
};

export const INITIAL_TRANSCRIPTIONS_STATE: TranscriptionsState = {
  transcriptionIds: [],
  pendingHistoryEntries: [],
  status: "idle",
  detailsDialogOpen: false,
  detailsDialogTranscriptionId: null,
  retranscribeDialogOpen: false,
  retranscribeDialogTranscriptionId: null,
  retranscribeDialogSelection: null,
  retranscribingIds: [],
  retranscriptionSuccessIds: [],
};

/** How long a row keeps the completed check after a successful retranscribe. */
export const RETRANSCRIPTION_SUCCESS_VISIBLE_MS = 900;

/**
 * Register a pending History entry, newest first like `transcriptionIds`.
 *
 * Writes are normally serialized, so this inserts at the front. Two writes can
 * still overlap on a path that does not use the History queue, and then a slow
 * take can reach its write after a newer one; inserting by `createdAt` keeps
 * the list ordered by when the person spoke rather than by when the write
 * happened to start.
 */
export const beginPendingHistoryEntry = (
  state: TranscriptionsState,
  entry: PendingHistoryEntry,
): void => {
  if (state.pendingHistoryEntries.some((each) => each.id === entry.id)) {
    return;
  }
  const insertAt = state.pendingHistoryEntries.findIndex(
    (each) => each.createdAt <= entry.createdAt,
  );
  state.pendingHistoryEntries.splice(
    insertAt === -1 ? state.pendingHistoryEntries.length : insertAt,
    0,
    entry,
  );
};

/**
 * Register a saved row's id by when the person spoke, newest first.
 *
 * The incoming placeholder sits at its capture time, so the saved row has to
 * land in the same slot. Prepending instead would move the row to the top of
 * the list whenever an older write finishes after a newer one, which is the
 * swap the placeholder was there to keep still.
 */
export const insertTranscriptionIdByCreatedAt = (
  state: TranscriptionsState,
  id: string,
  createdAt: string,
  createdAtOf: (id: string) => string,
): void => {
  const withoutId = state.transcriptionIds.filter((each) => each !== id);
  const insertAt = withoutId.findIndex(
    (each) => createdAtOf(each) <= createdAt,
  );
  withoutId.splice(insertAt === -1 ? withoutId.length : insertAt, 0, id);
  state.transcriptionIds = withoutId;
};

/**
 * Register a saved row in one store write: the record itself, and its id in
 * created-at order. Every writer that has just persisted a row goes through
 * here, so the map and the ordered id list can never disagree.
 */
export const registerStoredTranscription = (
  draft: Pick<AppState, "transcriptionById" | "transcriptions">,
  transcription: Transcription,
): void => {
  draft.transcriptionById[transcription.id] = transcription;
  insertTranscriptionIdByCreatedAt(
    draft.transcriptions,
    transcription.id,
    transcription.createdAt,
    (id) => draft.transcriptionById[id]?.createdAt ?? "",
  );
};

/** Drop one entry by the id its persisted row carries. */
export const finishPendingHistoryEntry = (
  state: TranscriptionsState,
  id: string,
): void => {
  if (!state.pendingHistoryEntries.some((entry) => entry.id === id)) {
    return;
  }
  state.pendingHistoryEntries = state.pendingHistoryEntries.filter(
    (entry) => entry.id !== id,
  );
};

/** A clear wipes the rows these entries were waiting to become. */
export const clearPendingHistoryEntries = (
  state: TranscriptionsState,
): void => {
  if (state.pendingHistoryEntries.length > 0) {
    state.pendingHistoryEntries = [];
  }
};

export const isRetranscribingId = (
  state: TranscriptionsState,
  transcriptionId: string,
): boolean => state.retranscribingIds.includes(transcriptionId);

export const didRetranscribeSucceed = (
  state: TranscriptionsState,
  transcriptionId: string,
): boolean => state.retranscriptionSuccessIds.includes(transcriptionId);

export const beginRetranscribe = (
  state: TranscriptionsState,
  transcriptionId: string,
): void => {
  if (!state.retranscribingIds.includes(transcriptionId)) {
    state.retranscribingIds.push(transcriptionId);
  }
  state.retranscriptionSuccessIds = state.retranscriptionSuccessIds.filter(
    (id) => id !== transcriptionId,
  );
};

export const finishRetranscribe = (
  state: TranscriptionsState,
  transcriptionId: string,
  didSucceed: boolean,
): void => {
  state.retranscribingIds = state.retranscribingIds.filter(
    (id) => id !== transcriptionId,
  );
  if (!didSucceed) {
    return;
  }
  if (!state.retranscriptionSuccessIds.includes(transcriptionId)) {
    state.retranscriptionSuccessIds.push(transcriptionId);
  }
};

export const clearRetranscribeSuccess = (
  state: TranscriptionsState,
  transcriptionId: string,
): void => {
  state.retranscriptionSuccessIds = state.retranscriptionSuccessIds.filter(
    (id) => id !== transcriptionId,
  );
};
