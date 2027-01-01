import type {
  PasteOutcome,
  SimulatedTypingOutcome,
} from "@maus-inc/desktop-native-apis";
import { invoke } from "@tauri-apps/api/core";
import type {
  RouteTranscriptOutputArgs,
  RouteTranscriptOutputResult,
} from "@maus-inc/types";
import {
  beginEditWatch,
  supersedeEditWatch,
} from "../actions/edit-watch.actions";
import {
  beginClipboardFallbackOutput,
  completeClipboardFallbackOutput,
  showClipboardFallbackNotification,
} from "../actions/clipboard-fallback.actions";
import { runClipboardWriteInOrder } from "./clipboard-write-queue";
import { runToast } from "../actions/toast.actions";
import { getIntl } from "../i18n/intl";
import { getAppState, produceAppState } from "../store";
import { getEffectiveHandsFreeDelayMs } from "./hands-free-delay.utils";
import { reviewTranscriptBeforeInsert } from "../actions/pill-review.actions";
import { getLogger } from "./log.utils";
import { isPartialTypingPaste, pasteFailureMessage } from "./paste-error.utils";
import { sendPillStageText } from "./overlay.utils";
import { markPipeline, type PipelineTrace } from "./pipeline-trace";
import {
  beginSimulatedTypingGuard,
  endSimulatedTypingGuard,
} from "./simulated-typing-guard";
import { sanitizeIndentation } from "./string.utils";
import { getMyUserPreferences } from "./user.utils";
import { withLocalDataWrite } from "./local-data-write-gate";

let handsFreeSessionId = 0;

type OutputContext = {
  state: ReturnType<typeof getAppState>;
  prefs: ReturnType<typeof getMyUserPreferences>;
  currentApp: ReturnType<typeof getAppState>["appTargetById"][string] | null;
};

export type RouteTranscriptOutputHooks = {
  onSimulatedTypingStart?: () => void;
  onSimulatedTypingEnd?: () => void;
};

const getOutputContext = (args: RouteTranscriptOutputArgs): OutputContext => {
  const state = getAppState();
  return {
    state,
    prefs: getMyUserPreferences(state),
    currentApp: args.currentAppId
      ? (state.appTargetById[args.currentAppId] ?? null)
      : null,
  };
};

const deliverRemoteOutput = async (
  args: RouteTranscriptOutputArgs,
  prefs: NonNullable<OutputContext["prefs"]>,
): Promise<RouteTranscriptOutputResult> => {
  if (!args.text.trim()) {
    return { delivered: false, remote: true, deliveredText: null };
  }
  await invoke<void>("remote_sender_deliver_final_text", {
    args: {
      targetDeviceId: prefs.remoteTargetDeviceId,
      text: args.text,
      mode: args.mode,
    },
  });
  return { delivered: true, remote: true, deliveredText: args.text };
};

const reviewOutputText = async (
  text: string,
  prefs: OutputContext["prefs"],
  skipReview?: boolean,
): Promise<string | null> => {
  if (skipReview || prefs?.reviewBeforeInsert !== true || !text.trim()) {
    return text;
  }
  // NOTE: the pill intentionally keeps its processing phase while this
  // review is open. The review await sits inside the caller's
  // handleTranscript chain, which also gates `isStoppingRef`, so
  // advertising an idle pill here would promise interactions the flow
  // cannot honor yet — and the wrapper's timeout must stay larger than
  // the composer's own decision window so a long read can never be
  // misclassified as a hang and skip history persistence. True phase
  // decoupling needs the review wait lifted out of stopRecording and is
  // tracked as a follow-up.
  return reviewTranscriptBeforeInsert(text, "dictation");
};

const reviewOutputTextWithStage = async (
  text: string,
  prefs: OutputContext["prefs"],
  skipReview: boolean | undefined,
  trace: PipelineTrace | null,
): Promise<string | null> => {
  if (!skipReview && prefs?.reviewBeforeInsert === true && text.trim()) {
    sendPillStageText(getIntl().formatMessage({ defaultMessage: "Reviewing" }));
    markPipeline(trace, "reviewing");
  }
  return reviewOutputText(text, prefs, skipReview);
};

export const insertLocalTranscriptOutputViaPaste = async (
  text: string,
  keybind: string | null,
  isInterim?: boolean,
  outputGeneration?: number,
  /**
   * Asked again inside the clipboard queue, immediately before the paste.
   *
   * The checks before this point run before the write joins the shared queue,
   * which can sit behind an earlier paste or fallback copy. A cancel that lands
   * during that wait is not seen by them, and the paste would still reach the
   * focused app.
   */
  isCancelled?: () => boolean,
): Promise<PasteOutcome | "cancelled_before_start"> => {
  const fallbackGeneration = isInterim
    ? null
    : (outputGeneration ?? beginClipboardFallbackOutput());
  const sanitized = sanitizeIndentation(text);

  return runClipboardWriteInOrder(async () => {
    if (isCancelled?.()) {
      getLogger().info("Skipped a cancelled paste that was queued");
      return "cancelled_before_start" as const;
    }
    const outcome = await invoke<PasteOutcome>("paste", {
      text: sanitized,
      keybind,
    }).catch((error: unknown) => {
      // The command types the text itself when the clipboard step fails, so it
      // can stop with a prefix already in the field. That case must reach the
      // callers as a typed delivery, because re-sending the text duplicates it.
      if (isPartialTypingPaste(error)) {
        throw new TypingDeliveryError(pasteFailureMessage(error));
      }
      throw error;
    });

    if (fallbackGeneration !== null) {
      const isCurrentCompletion =
        completeClipboardFallbackOutput(fallbackGeneration);
      if (outcome === "copied_to_clipboard" && isCurrentCompletion) {
        getLogger().info(
          "Focused element was not editable, transcription copied to clipboard",
        );
        runToast(
          showClipboardFallbackNotification(sanitized, fallbackGeneration),
        );
      }
    }

    return outcome;
  });
};

/**
 * A typing delivery that failed inside `simulate_type`. The field may hold a
 * partial segment, so a caller must not queue the full text again: re-typing it
 * would duplicate the characters that already landed.
 */
export class TypingDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TypingDeliveryError";
  }
}

/**
 * An output delivery that failed before any of the text reached the field.
 * Unlike a `TypingDeliveryError`, the field holds nothing, so the caller may
 * offer the text again and the person needs to know it never arrived.
 */
export class OutputDeliveryError extends Error {
  readonly cause: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "OutputDeliveryError";
    this.cause = cause;
  }
}

export const insertLocalTranscriptOutputViaTyping = async (
  text: string,
  delayMs: number,
): Promise<SimulatedTypingOutcome> => {
  const sanitized = sanitizeIndentation(text);

  // ReentryGuard serializes simulate_type, so cancel_typing always
  // targets the one live session — no session id is needed.
  const handleCancel = () => {
    // Fire-and-forget, but never unhandled: a failed cancel must not raise
    // an unhandled rejection on every blur/Escape.
    void invoke("cancel_typing").catch((error: unknown) => {
      getLogger().warning(`Failed to cancel simulated typing: ${error}`);
    });
  };

  window.addEventListener("blur", handleCancel, { once: true });
  const keydownHandler = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      handleCancel();
    }
  };
  window.addEventListener("keydown", keydownHandler);
  beginSimulatedTypingGuard();

  try {
    try {
      return await invoke<SimulatedTypingOutcome>("simulate_type", {
        text: sanitized,
        delayMs,
      });
    } catch (error) {
      throw new TypingDeliveryError(
        error instanceof Error ? error.message : String(error),
      );
    }
  } finally {
    endSimulatedTypingGuard();
    window.removeEventListener("blur", handleCancel);
    window.removeEventListener("keydown", keydownHandler);
  }
};

/** Resolve app override, user preference, then paste for delivery and persistence. */
export const resolveInsertionMethod = (
  currentApp: { insertionMethod?: string | null } | null | undefined,
  prefs: { insertionMethod?: string | null } | null | undefined,
): string => currentApp?.insertionMethod ?? prefs?.insertionMethod ?? "paste";

const getInsertionMethod = (context: OutputContext): string =>
  resolveInsertionMethod(context.currentApp, context.prefs);

const runWithSimulatedTypingHooks = async <T>(
  context: OutputContext,
  hooks: RouteTranscriptOutputHooks,
  operation: () => Promise<T>,
): Promise<T> => {
  if (getInsertionMethod(context) !== "type") {
    return operation();
  }

  try {
    hooks.onSimulatedTypingStart?.();
  } catch (error) {
    getLogger().warning(`Simulated typing start hook failed: ${error}`);
  }
  try {
    return await operation();
  } finally {
    try {
      hooks.onSimulatedTypingEnd?.();
    } catch (error) {
      getLogger().warning(`Simulated typing end hook failed: ${error}`);
    }
  }
};

const getTypingSpeedMs = (context: OutputContext): number =>
  context.currentApp?.typingSpeedMs ?? context.prefs?.typingSpeedMs ?? 5;

const getPasteKeybind = (context: OutputContext): string | null => {
  if (context.state.supportsPasteKeybinds === "global") {
    return context.prefs?.pasteKeybind ?? null;
  }
  return (
    context.currentApp?.pasteKeybind ?? context.prefs?.pasteKeybind ?? null
  );
};

const insertLocalOutput = async (
  context: OutputContext,
  text: string,
  isInterim?: boolean,
  outputGeneration?: number,
  isCancelled?: () => boolean,
): Promise<PasteOutcome | SimulatedTypingOutcome> => {
  if (getInsertionMethod(context) === "type") {
    return insertLocalTranscriptOutputViaTyping(
      text,
      getTypingSpeedMs(context),
    );
  }

  return insertLocalTranscriptOutputViaPaste(
    text,
    getPasteKeybind(context),
    isInterim,
    outputGeneration,
    isCancelled,
  );
};

const waitForHandsFreeDelay = async (
  prefs: ReturnType<typeof getMyUserPreferences>,
  sessionId: number,
  isInterim: boolean | undefined,
): Promise<boolean> => {
  const handsFreeDelayMs = getEffectiveHandsFreeDelayMs(prefs);
  if (handsFreeDelayMs <= 0 || isInterim) {
    return true;
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, handsFreeDelayMs);
  });
  return sessionId === handsFreeSessionId;
};

const deliverWithInsertionStage = async (
  isInterim: boolean | undefined,
  trace: PipelineTrace | null,
  deliver: () => Promise<RouteTranscriptOutputResult>,
): Promise<RouteTranscriptOutputResult> => {
  if (!isInterim) {
    sendPillStageText(getIntl().formatMessage({ defaultMessage: "Inserting" }));
  }
  const result = await deliver();
  if (!isInterim && result.delivered) markPipeline(trace, "inserted");
  return result;
};

const resolveLocalInsertResult = (
  args: RouteTranscriptOutputArgs,
  outputText: string,
  outcome: Awaited<ReturnType<typeof insertLocalOutput>>,
): RouteTranscriptOutputResult => {
  if (
    outcome === "cancelled_before_start" ||
    (args.isInterim && outcome === "copied_to_clipboard")
  ) {
    return { delivered: false, remote: false, deliveredText: null };
  }

  // After a final dictation lands in the target app, watch for corrections
  // the user makes there and offer to learn them. Interim streamed segments
  // are excluded: there is no single "final" paste to diff against.
  // A clipboard-only outcome inserted nothing, so any later edit in the focused
  // app is the user's own typing, not a correction of this text. It still
  // supersedes the previous dictation's watch, whose proposal would otherwise
  // stay answerable and keep blocking polls.
  if (!args.isInterim && args.mode === "dictation") {
    if (outcome === "copied_to_clipboard") {
      supersedeEditWatch();
    } else {
      beginEditWatch(outputText);
    }
  }

  return { delivered: true, remote: false, deliveredText: outputText };
};

export const routeTranscriptOutput = async (
  args: RouteTranscriptOutputArgs,
  trace: PipelineTrace | null = null,
  hooks: RouteTranscriptOutputHooks = {},
): Promise<RouteTranscriptOutputResult> => {
  const outputGeneration = args.isInterim
    ? null
    : beginClipboardFallbackOutput();
  const context = getOutputContext(args);
  const { prefs } = context;
  const sessionId = ++handsFreeSessionId;

  const remotePrefs =
    prefs?.remoteOutputEnabled && prefs.remoteTargetDeviceId ? prefs : null;
  const outputText = await reviewOutputTextWithStage(
    args.text,
    prefs,
    args.skipReview,
    trace,
  );
  if (!outputText?.trim()) {
    return {
      delivered: false,
      remote: remotePrefs !== null,
      deliveredText: null,
    };
  }
  // The review is the longest wait before insertion and it happens after the
  // caller's check: a cancel during it must not be followed by a paste.
  if (args.isCancelled?.()) {
    getLogger().info("Output routing dropped a cancelled delivery");
    return {
      delivered: false,
      remote: remotePrefs !== null,
      deliveredText: null,
    };
  }
  if (remotePrefs) {
    const result = await deliverWithInsertionStage(args.isInterim, trace, () =>
      withLocalDataWrite(() =>
        deliverRemoteOutput({ ...args, text: outputText }, remotePrefs),
      ),
    );
    if (result.delivered && outputGeneration !== null) {
      completeClipboardFallbackOutput(outputGeneration);
    }
    return result;
  }

  const result = await deliverWithInsertionStage(args.isInterim, trace, () =>
    runWithSimulatedTypingHooks(context, hooks, async () => {
      const canProceed = await waitForHandsFreeDelay(
        prefs,
        sessionId,
        args.isInterim,
      );
      if (!canProceed) {
        return { delivered: false, remote: false, deliveredText: null };
      }

      // The delay is the widest window this side of the caller's check: a
      // cancel that lands inside it has already asked the native side to stop
      // typing, and typing now would ignore that. Asked again immediately
      // before the insert for the same reason.
      if (args.isCancelled?.()) {
        getLogger().info("Output routing dropped a cancelled delivery");
        return { delivered: false, remote: false, deliveredText: null };
      }

      const outcome = await insertLocalOutput(
        context,
        outputText,
        args.isInterim,
        outputGeneration ?? undefined,
        args.isCancelled,
      );

      return resolveLocalInsertResult(args, outputText, outcome);
    }),
  );
  if (result.delivered && outputGeneration !== null) {
    completeClipboardFallbackOutput(outputGeneration);
  }
  return result;
};

// ──────────────────────────────────────────────────────────────────────────────
// Dictation backlog state management
// ──────────────────────────────────────────────────────────────────────────────

/**
 * The shared backlog is leased to one utterance.
 *
 * The backlog lives in app state because it survives the async delivery of a
 * segment, but two utterances can now overlap: a stop releases the pill while
 * its transcript is still being produced, so the next take can start recording
 * before the previous one has delivered the text it could not paste yet. The
 * backlog is therefore leased to one take at a time. A take claims the lease
 * before it appends or drains, and claiming it from a different take discards
 * whatever was left behind -- the earlier take is finished by then, because its
 * delivery holds the queue slot the later take waits on.
 *
 * The owner is one of the three fields that describe the buffer, so it lives in
 * the store beside the buffer and the nonce: a claim or a release has to change
 * all three atomically or a reader can see a lease that does not match the text
 * it protects.
 */

/** True when the backlog is non-empty. */
export const hasDictationBacklog = (): boolean => {
  return getAppState().dictationBacklog.length > 0;
};

/**
 * Claim the backlog for one take.
 *
 * Leftovers from another take are discarded, never delivered: they belong to an
 * utterance whose position in the text field is already behind the caller's.
 * That ordering is the delivery queue's, not a guess here: a take waits on the
 * barrier of the take before it (`apps/desktop/src/components/root/dictation-delivery-queue.ts`)
 * before it appends, so the older utterance has had its turn by the time this
 * runs.
 */
export const claimDictationBacklog = (owner: string): void => {
  produceAppState((draft) => {
    if (draft.dictationBacklogOwner === owner) return;
    draft.dictationBacklogOwner = owner;
    draft.dictationBacklog = [];
    draft.dictationBacklogNonce += 1;
  });
};

/** Give the backlog back once the take that held it is finished. */
export const releaseDictationBacklog = (owner: string): void => {
  produceAppState((draft) => {
    if (draft.dictationBacklogOwner !== owner) return;
    draft.dictationBacklogOwner = null;
    draft.dictationBacklog = [];
    draft.dictationBacklogNonce += 1;
  });
};

/** Whether the backlog may be read or written by this take. */
export const ownsDictationBacklog = (owner: string): boolean => {
  const { dictationBacklogOwner } = getAppState();
  return dictationBacklogOwner === null || dictationBacklogOwner === owner;
};

/**
 * Empty the buffer after a delivery.
 *
 * The lease is left alone: the take that drained it still owns it until it
 * releases in its own cleanup, and releasing here would let the next take claim
 * a buffer this one is about to write to.
 */
const clearDictationBacklog = (): void => {
  produceAppState((draft) => {
    draft.dictationBacklog = [];
  });
};

/** Append a segment to the backlog. No side effects. */
export const appendToDictationBacklog = (text: string): void => {
  produceAppState((draft) => {
    draft.dictationBacklog.push(text);
  });
};

/**
 * Snapshot of backlog + session nonce. Consumers compare the nonce against
 * the current value before acting on old data (e.g. a queued drain that
 * completed after a new session started).
 */
type BacklogSnapshot = { segments: string[]; nonce: number };

const takeBacklogSnapshot = (): BacklogSnapshot => {
  const { dictationBacklog, dictationBacklogNonce } = getAppState();
  return { segments: [...dictationBacklog], nonce: dictationBacklogNonce };
};

/**
 * Drain the dictation backlog (and optionally a newSegment) into the
 * currently focused field via the standard paste pipeline.
 *
 * - If an editable target is focused: paste and return
 *   `{ delivered: true, copiedToClipboard: false }`.
 * - If NOT editable: single clipboard write + actionable Copy toast, return
 *   `{ delivered: true, copiedToClipboard: true }`.
 * - Empty backlog + no newSegment → return
 *   `{ delivered: false, copiedToClipboard: false }`.
 *
 * The backlog is CLEARED on successful delivery. If the drain fails while
 * pasting, the backlog is preserved so the user doesn't lose text. A typing
 * failure is the exception: part of the text may already be in the field, so
 * the backlog is cleared to stop the next drain from typing it again.
 *
 * @param newSegment  Optional additional segment to deliver with the backlog.
 * @param currentAppId  Optional app target id for resolving app-specific
 *                      insertion method and paste keybind preferences.
 * @param owner  The take draining the backlog. Another take's text is never
 *               delivered into this one's position in the field.
 * @param isCancelled  Asked again inside the clipboard queue, immediately before
 *                     the paste. The drain runs inside the take's queued work,
 *                     but the write itself can still sit behind an earlier one,
 *                     and a cancel that lands during that wait must win.
 */
export const drainDictationBacklog = async (
  newSegment?: string,
  currentAppId?: string | null,
  hooks: RouteTranscriptOutputHooks = {},
  owner?: string,
  isCancelled?: () => boolean,
): Promise<{ delivered: boolean; copiedToClipboard: boolean }> => {
  if (owner !== undefined && !ownsDictationBacklog(owner)) {
    return { delivered: false, copiedToClipboard: false };
  }
  const snap = takeBacklogSnapshot();
  if (snap.segments.length === 0 && !newSegment?.trim()) {
    return { delivered: false, copiedToClipboard: false };
  }

  // Build the combined text: backlog segments joined with spaces (same
  // separator used by the live path when it accumulates streamedText).
  // Then apply the same trailing-space/newline logic as handleInterimSegment
  // so the backlog text behaves identically to live segments.
  const segments = [...snap.segments];
  if (newSegment?.trim()) {
    segments.push(newSegment.trim());
  }
  const raw = segments.join(" ");
  const combinedText = raw.endsWith("\n") ? raw : `${raw} `;

  // Check nonce BEFORE delivery — if the session already advanced, this
  // backlog belongs to a prior session and must not be delivered.
  if (getAppState().dictationBacklogNonce !== snap.nonce) {
    return { delivered: false, copiedToClipboard: false };
  }
  const outputGeneration = beginClipboardFallbackOutput();

  // Deliver the combined backlog text through the standard output path so
  // app- and user-specific insertion methods and paste keybinds are
  // respected.
  const state = getAppState();
  const context: OutputContext = {
    state,
    prefs: getMyUserPreferences(state),
    currentApp: currentAppId
      ? (state.appTargetById[currentAppId] ?? null)
      : null,
  };
  const pasteOutcome = await runWithSimulatedTypingHooks(context, hooks, () =>
    insertLocalOutput(
      context,
      combinedText,
      false,
      outputGeneration,
      isCancelled,
    ),
  ).catch((error: unknown) => {
    // A typing failure can land part of the combined text before it fails.
    // Keeping the backlog would type those characters again on the next
    // drain, so drop it under the same nonce guard as the success path.
    if (
      error instanceof TypingDeliveryError &&
      getAppState().dictationBacklogNonce === snap.nonce
    ) {
      clearDictationBacklog();
    }
    completeClipboardFallbackOutput(outputGeneration);
    // Everything else failed before the field took any text, so the callers
    // can tell "nothing arrived" apart from "part of it landed".
    throw error instanceof TypingDeliveryError
      ? error
      : new OutputDeliveryError(String(error), error);
  });

  if (pasteOutcome === "cancelled_before_start") {
    return { delivered: false, copiedToClipboard: false };
  }
  completeClipboardFallbackOutput(outputGeneration);

  // Post-delivery nonce check: session may have advanced during the
  // async deliver call.
  if (getAppState().dictationBacklogNonce !== snap.nonce) {
    return {
      delivered: true,
      copiedToClipboard: pasteOutcome === "copied_to_clipboard",
    };
  }

  // Clear the backlog on successful delivery.
  clearDictationBacklog();

  return {
    delivered: true,
    copiedToClipboard: pasteOutcome === "copied_to_clipboard",
  };
};
