import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import type { PasteOutcome } from "@maus-inc/desktop-native-apis";
import type { ChatMessage, ToolInfo } from "@maus-inc/types";
import { BaseTool, type ToolExecutionContext } from "./base.tool";
import {
  getToolAlwaysAllow,
  setToolAlwaysAllow,
} from "../utils/tool-permission.utils";
import { getAppState } from "../store";
import { getLogger } from "../utils/log.utils";
import { pasteFailureMessage } from "../utils/paste-error.utils";
import { createId } from "../utils/id.utils";
import { getIntl } from "../i18n/intl";
import { runToast, showToast } from "../actions/toast.actions";
import { reviewTranscriptBeforeInsert } from "../actions/pill-review.actions";
import {
  cancelPendingPasteReview,
  createPendingPasteReview,
  getPendingPasteReview,
  updatePendingPasteReviewDraft,
  updatePendingPasteReviewDraftById,
} from "../actions/pending-paste-review.actions";

/**
 * Record the paste for a manual hand-off, without ever failing the caller.
 *
 * The card is bookkeeping about a paste the user may already be able to
 * complete another way: on the clipboard fallback the text is in the clipboard,
 * and on a failed insert the insert's own error is the failure worth surfacing.
 * A chat-message write that rejects must not swallow either, or the user ends
 * up with neither the paste nor its record and only a bookkeeping error.
 */
const savePendingPasteReview = async (
  conversationId: string,
  text: string,
): Promise<void> => {
  try {
    await createPendingPasteReview(conversationId, text);
  } catch (error) {
    getLogger().error(`Failed to save the pending Paste review: ${error}`);
  }
};

const PASTE_REVIEW_CLEANUP_TIMEOUT_MS = 5_000;
const PASTE_CHAT_NAVIGATION_TIMEOUT_MS = 5_000;

const requestOpenChatsNavigation = (conversationId: string): void => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timeout = setTimeout(
      () => reject(new Error("Opening Chats for the Paste review timed out")),
      PASTE_CHAT_NAVIGATION_TIMEOUT_MS,
    );
  });
  void Promise.race([
    emit("open-pill-conversation", {
      conversationId,
      pendingPasteReview: true,
    }),
    timedOut,
  ])
    .catch((error: unknown) => {
      getLogger().warning(
        `Could not open the saved Paste review in Chats: ${error}`,
      );
      runToast(
        showToast({
          message: getIntl().formatMessage({
            defaultMessage:
              "Your Paste review was saved. Open Chats to find it and finish the paste.",
          }),
          toastType: "info",
          duration: 8000,
        }),
      );
    })
    .finally(() => {
      if (timeout !== undefined) clearTimeout(timeout);
    });
};

type PasteReviewState = {
  openedPendingPaste: boolean;
  copiedReviewedText: boolean;
  reviewExpired: boolean;
  reviewFailed: boolean;
  pendingReviewMessage: ChatMessage | null;
  latestSaveText: string | null;
  latestSaveGeneration: number;
  reviewResolved: boolean;
  activeOpenSaves: number;
};

const createPasteReviewState = (): PasteReviewState => ({
  openedPendingPaste: false,
  copiedReviewedText: false,
  reviewExpired: false,
  reviewFailed: false,
  pendingReviewMessage: null,
  latestSaveText: null,
  latestSaveGeneration: 0,
  reviewResolved: false,
  activeOpenSaves: 0,
});

const cancelUnusedPendingReview = (state: PasteReviewState): void => {
  if (
    !state.reviewResolved ||
    state.activeOpenSaves > 0 ||
    state.openedPendingPaste ||
    !state.pendingReviewMessage
  ) {
    return;
  }
  const unusedMessage = state.pendingReviewMessage;
  // Clear synchronously so a concurrent completion cannot launch duplicate
  // cleanup; this is best-effort bookkeeping and must not delay Insert/Copy.
  state.pendingReviewMessage = null;
  const cleanup = cancelPendingPasteReview(unusedMessage, "");
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timeout = setTimeout(
      () => reject(new Error("Paste review cleanup timed out")),
      PASTE_REVIEW_CLEANUP_TIMEOUT_MS,
    );
  });
  void Promise.race([cleanup, timedOut])
    .catch((error: unknown) => {
      getLogger().warning(
        `Could not close an unused Paste review after the user chose another action: ${error}`,
      );
      runToast(
        showToast({
          message: getIntl().formatMessage({
            defaultMessage:
              "An unused Paste review could not be closed. Check Chats and dismiss the leftover card.",
          }),
          toastType: "error",
          duration: 8000,
        }),
      );
    })
    .finally(() => {
      if (timeout !== undefined) clearTimeout(timeout);
    });
};

/** Reject a save whose stored row no longer carries the text we wrote. */
const assertLatestDraftMatches = (
  saved: ChatMessage,
  savedText: string,
): void => {
  const stored = getPendingPasteReview(saved.metadata);
  if (stored && stored.text !== savedText) {
    throw new Error(
      getIntl().formatMessage({
        defaultMessage: "This Paste review is no longer pending",
      }),
    );
  }
};

const reconcileLatestExistingReviewDraft = async (
  state: PasteReviewState,
  saved: ChatMessage,
  savedText: string,
  generation: number,
): Promise<ChatMessage> => {
  const latestText = state.latestSaveText;
  if (generation === state.latestSaveGeneration) {
    // This is the latest save. A lost compare-and-set returns the stored row
    // without our text, so report the conflict instead of storing a row whose
    // revision matches but whose wording does not. A row that is not a pending
    // review at all has already been rejected upstream.
    assertLatestDraftMatches(saved, savedText);
    return saved;
  }
  if (!latestText || savedText === latestText) {
    return saved;
  }

  // Every correction must observe the previous CAS result before its next revision.
  const corrected = await updatePendingPasteReviewDraft(
    saved,
    latestText,
    state.latestSaveGeneration,
  );
  return reconcileLatestExistingReviewDraft(
    state,
    corrected,
    latestText,
    generation,
  );
};

const updateLatestExistingReviewDraft = async (
  state: PasteReviewState,
  message: ChatMessage,
  text: string,
  generation: number,
): Promise<void> => {
  const saved = await updatePendingPasteReviewDraft(message, text, generation);
  state.pendingReviewMessage = await reconcileLatestExistingReviewDraft(
    state,
    saved,
    text,
    generation,
  );
};

/** Whether a create failed because the reused id was already committed. */
const isDuplicateIdError = (error: unknown): boolean => {
  const message = String(error).toLowerCase();
  return (
    message.includes("unique constraint failed") &&
    message.includes("chat_messages.id")
  );
};

const createOrRecoverReviewDraft = async (
  state: PasteReviewState,
  conversationId: string,
  pendingReviewId: string | null,
  text: string,
  generation: number,
): Promise<void> => {
  try {
    const saved = await createPendingPasteReview(
      conversationId,
      text,
      pendingReviewId ?? undefined,
    );
    // The row is committed whether or not the correction below lands, so it is
    // retained first: cleanup can only cancel a card the state knows about, and
    // a rejected correction would otherwise leave the committed row untracked.
    state.pendingReviewMessage = saved;
    // A newer save can land while this create is in flight. The create writes
    // its own row into the store on the way back, so converge the durable row
    // and the store on the latest text, exactly as the update path does.
    const reconciled = await reconcileLatestExistingReviewDraft(
      state,
      saved,
      text,
      generation,
    );
    state.pendingReviewMessage = reconciled;
  } catch (error) {
    if (
      !isDuplicateIdError(error) ||
      generation !== state.latestSaveGeneration ||
      !pendingReviewId
    ) {
      throw error;
    }
    const recovered = await updatePendingPasteReviewDraftById(
      conversationId,
      pendingReviewId,
      text,
      generation,
    );
    // A newer save can land while the recovery read is in flight, so converge
    // the recovered row on the latest text exactly as the create path does.
    state.pendingReviewMessage = await reconcileLatestExistingReviewDraft(
      state,
      recovered,
      text,
      generation,
    );
  }
};

const saveLatestReviewDraft = async (
  state: PasteReviewState,
  conversationId: string,
  pendingReviewId: string | null,
  text: string,
): Promise<void> => {
  // Reuse one id so a retry can recover a committed create after a timed-out write.
  const generation = ++state.latestSaveGeneration;
  state.latestSaveText = text;
  if (state.pendingReviewMessage) {
    await updateLatestExistingReviewDraft(
      state,
      state.pendingReviewMessage,
      text,
      generation,
    );
    return;
  }
  await createOrRecoverReviewDraft(
    state,
    conversationId,
    pendingReviewId,
    text,
    generation,
  );
};

const openPendingPasteInChats = async (
  state: PasteReviewState,
  conversationId: string,
  pendingReviewId: string | null,
  reviewedText: string,
  signal?: AbortSignal,
): Promise<void> => {
  if (signal?.aborted) return;
  state.activeOpenSaves += 1;
  try {
    await saveLatestReviewDraft(
      state,
      conversationId,
      pendingReviewId,
      reviewedText,
    );
    if (signal?.aborted || state.reviewResolved) return;
    state.openedPendingPaste = true;
    // Durable persistence completes the review. Navigation is best-effort and
    // must not leave Open retryable after the card is already committed.
    requestOpenChatsNavigation(conversationId);
  } finally {
    state.activeOpenSaves -= 1;
    cancelUnusedPendingReview(state);
  }
};

const completeOpenedPendingPaste = async (
  state: PasteReviewState,
  text: string | null,
  conversationId?: string,
): Promise<Record<string, unknown>> => {
  // Open may time out while the review remains available for another decision.
  if (text?.trim() && conversationId) {
    await saveLatestReviewDraft(state, conversationId, null, text);
  }
  return { awaitingManualPaste: true };
};

/**
 * The app the review was opened against, or null when the platform cannot say.
 *
 * Read before the review and again before the insert, so the insert can tell
 * whether the user is still in the app they started in.
 */
const captureFrontmostApp = async (): Promise<string | null> => {
  try {
    const info = await invoke<{ appName?: string }>("get_current_app_info");
    const name = info?.appName?.trim() ?? "";
    return name || null;
  } catch (error) {
    // A platform that cannot report the frontmost app (Wayland) leaves the insert
    // unguarded, which is the behaviour every platform had before the guard.
    getLogger().warning(`Could not read the frontmost app: ${error}`);
    return null;
  }
};

/**
 * Copy instead of inserting when focus left the app the review started in.
 *
 * The paste command types into whatever field has focus when it runs, so a user
 * who switches apps while the review is open would otherwise get the transcript
 * in the new app. The clipboard keeps it where they can reach it and the pending
 * card keeps it recoverable.
 */
const copyInsteadOfInsert = async (
  conversationId: string | undefined,
  text: string,
): Promise<Record<string, unknown>> => {
  try {
    await invoke<void>("copy_to_clipboard", { text });
  } catch (error) {
    await savePendingPasteReview(conversationId ?? "", text);
    throw error;
  }
  await savePendingPasteReview(conversationId ?? "", text);
  return { copiedToClipboard: true };
};

const pasteReviewedText = async (
  conversationId: string | undefined,
  text: string,
  reviewedApp: string | null,
): Promise<Record<string, unknown>> => {
  if (reviewedApp !== null && (await captureFrontmostApp()) !== reviewedApp) {
    return copyInsteadOfInsert(conversationId, text);
  }
  let outcome: PasteOutcome;
  try {
    outcome = await invoke<PasteOutcome>("paste", { text, keybind: null });
  } catch (error) {
    // A failed insert leaves the reviewed text recoverable via a saved card.
    await savePendingPasteReview(conversationId ?? "", text);
    // The command reports the reason with the failure, so the tool reports that
    // sentence rather than stringifying the error object.
    throw new Error(pasteFailureMessage(error));
  }
  if (outcome === "copied_to_clipboard") {
    await savePendingPasteReview(conversationId ?? "", text);
    return { copiedToClipboard: true };
  }
  return {};
};

const completePasteReview = async (
  state: PasteReviewState,
  text: string | null,
  conversationId: string | undefined,
  reviewedApp: string | null,
): Promise<Record<string, unknown>> => {
  if (state.openedPendingPaste) {
    return completeOpenedPendingPaste(state, text, conversationId);
  }
  if (state.copiedReviewedText) return { copiedToClipboard: true };
  if (state.reviewExpired) {
    throw new Error(
      "Paste transcript review expired before a decision was made.",
    );
  }
  if (state.reviewFailed) {
    throw new Error("Paste transcript review could not be completed.");
  }
  if (!text?.trim()) return { canceled: true };
  return pasteReviewedText(conversationId, text, reviewedApp);
};

export class PasteTool extends BaseTool {
  constructor(info: ToolInfo) {
    super(info);
  }

  async execute(
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<Record<string, unknown>> {
    const requestedText = typeof params.text === "string" ? params.text : "";
    const state = createPasteReviewState();
    const conversationId = context?.conversationId;
    const pendingReviewId = conversationId ? createId() : null;
    const reviewOptions = {
      onCopy: () => {
        state.copiedReviewedText = true;
      },
      onExpire: () => {
        state.reviewExpired = true;
      },
      onFailure: () => {
        state.reviewFailed = true;
      },
      ...(conversationId
        ? {
            onOpen: (reviewedText: string, signal?: AbortSignal) =>
              openPendingPasteInChats(
                state,
                conversationId,
                pendingReviewId,
                reviewedText,
                signal,
              ),
          }
        : {}),
    };
    const reviewEnabled = getAppState().userPrefs?.reviewBeforeInsert === true;
    // Captured before the review, because the review is where the user can leave
    // for another app.
    const reviewedApp = reviewEnabled ? await captureFrontmostApp() : null;
    let text: string | null;
    try {
      text = reviewEnabled
        ? await reviewTranscriptBeforeInsert(
            requestedText,
            "assistant-tool",
            reviewOptions,
          )
        : requestedText;
    } finally {
      state.reviewResolved = true;
      cancelUnusedPendingReview(state);
    }
    return completePasteReview(state, text, conversationId, reviewedApp);
  }

  getAlwaysAllow(_params: Record<string, unknown>, scope = "global"): boolean {
    return getToolAlwaysAllow(this.info.id, scope);
  }

  setAlwaysAllow(
    _params: Record<string, unknown>,
    allowed: boolean,
    scope = "global",
  ): void {
    setToolAlwaysAllow(this.info.id, allowed, scope);
  }
}
