import { getRec } from "@maus-inc/utilities";
import type { AppState } from "../../state/app.state";

/**
 * Shared parameterized selectors for a transcription card and its action
 * menus. Kept in one place so the row and the Options hook subscribe to the
 * exact same slices of state and never drift on what "this record" means.
 */
export const selectTranscription = (id: string) => (state: AppState) =>
  getRec(state.transcriptionById, id);

export const selectIsRetranscribing = (id: string) => (state: AppState) =>
  state.transcriptions.retranscribingIds.includes(id);

export const selectDidRetranscribe = (id: string) => (state: AppState) =>
  state.transcriptions.retranscriptionSuccessIds.includes(id);
