import type { AppState } from "../state/app.state";

/**
 * Whether the app may quit to install an update.
 *
 * The updater installs by replacing the running bundle and relaunching, so
 * anything the app is still finishing is lost. This reads the state that
 * already owns those operations rather than tracking activity separately: a
 * second notion of "busy" would drift from the one the pill, the History queue,
 * the chat stream and the backup flow actually run on.
 *
 * Covered, in the order the work finishes:
 * - a live take, from the hotkey press to the final insert (`activeRecordingMode`),
 *   including post-processing, which holds the pill in `loading`;
 * - a History row whose write the database has not acknowledged yet;
 * - a retranscription still running;
 * - a transcript parked on the pill for review, which only the person can finish;
 * - a chat response still streaming, and an agent run mid-iteration, neither of
 *   which touches the pill's state;
 * - a backup create or restore, and a Voquill import, both of which move the
 *   user's data.
 */
export const isSafeToRestartApp = (state: AppState): boolean => {
  const dictationActive =
    state.activeRecordingMode !== null || state.overlayPhase !== "idle";

  const persistenceActive =
    state.transcriptions.pendingHistoryEntries.length > 0 ||
    state.transcriptions.retranscribingIds.length > 0 ||
    state.settings.backupDialogs.create.busy ||
    state.settings.backupDialogs.restore.restoring ||
    state.voquillMigration.status === "loading";

  // A typed chat send never reaches the pill, so it has to be read from the
  // stream itself: `isStreaming` covers the answer, and the run's own status
  // covers the tool calls between its tokens.
  const chatActive =
    Object.values(state.streamingMessageById).some(
      (streaming) => streaming?.isStreaming ?? false,
    ) ||
    Object.values(state.agentStateByConversationId).some(
      (run) =>
        run.status === "calling-llm" || run.status === "processing-tools",
    );

  const reviewPending = state.pendingPillReview !== null;

  return (
    !dictationActive && !persistenceActive && !chatActive && !reviewPending
  );
};
