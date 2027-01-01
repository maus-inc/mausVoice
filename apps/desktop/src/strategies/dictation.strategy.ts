import { invoke } from "@tauri-apps/api/core";
import type { Nullable, RouteTranscriptOutputArgs } from "@maus-inc/types";
import { showErrorSnackbar, showSnackbar } from "../actions/app.actions";
import { tryRegisterCurrentAppTarget } from "../actions/app-target.actions";
import { getIntl } from "../i18n/intl";
import { showToast } from "../actions/toast.actions";
import {
  appendTranscriptionWarnings,
  postProcessTranscript,
  type PostProcessMetadata,
} from "../actions/transcribe.actions";
import { getAppState } from "../store";
import type { OverlayPhase } from "../types/overlay.types";
import type {
  HandleTranscriptParams,
  HandleTranscriptResult,
  HistoryOwner,
  StrategyValidationError,
} from "../types/strategy.types";
import { getEffectiveHandsFreeDelayMs } from "../utils/hands-free-delay.utils";
import {
  isHistoryPersistQueueFull,
  shouldPersistBeforeDelivery,
} from "../utils/history-persist.utils";
import { getLogger } from "../utils/log.utils";
import { sendPillPhase, sendPillStageText } from "../utils/overlay.utils";
import {
  routeTranscriptOutput,
  appendToDictationBacklog,
  claimDictationBacklog,
  drainDictationBacklog,
  hasDictationBacklog,
  ownsDictationBacklog,
  OutputDeliveryError,
  releaseDictationBacklog,
  resolveInsertionMethod,
  TypingDeliveryError,
  type RouteTranscriptOutputHooks,
} from "../utils/output-routing.utils";
import { createId } from "../utils/id.utils";
import { sanitizeTranscriptText } from "../utils/sanitize-transcript.utils";
import { withTimeout } from "../utils/timeout.utils";
import { getToneIdToUse, VERBATIM_TONE_ID } from "../utils/tone.utils";
import {
  getMyDictationLanguage,
  getMyUserPreferences,
} from "../utils/user.utils";
import { BaseStrategy } from "./base.strategy";

/** Cap how long start waits on focused-app resolution so a hung native call
 * cannot block recording indefinitely. Misses leave currentAppId null. */
const LOAD_APP_TARGET_TIMEOUT_MS = 1500;

/**
 * The text the router delivered when it changed what was sent, so a bulk take
 * records what actually reached the field. `null` means nothing to record.
 */
const editedDelivery = (
  result: Awaited<ReturnType<typeof routeTranscriptOutput>>,
  textToPaste: string,
): string | null => {
  if (!result.delivered || result.deliveredText === null) return null;
  return result.deliveredText === textToPaste ? null : result.deliveredText;
};

/**
 * Thin wrapper around the Tauri `check_focused_paste_target` command.
 * Returns the target state without any side effects.
 */
async function checkFocusedPasteTarget(): Promise<
  "editable" | "not_editable" | "unknown"
> {
  try {
    const state = await invoke<"editable" | "not_editable" | "unknown">(
      "check_focused_paste_target",
    );
    return state;
  } catch (error) {
    getLogger().warning(`check_focused_paste_target failed: ${error}`);
    return "unknown";
  }
}

/** Mutable record of one bulk dictation delivery, threaded through its stages. */
type BulkTranscriptState = {
  transcript: string | null;
  sanitizedTranscript: string | null;
  postProcessMetadata: PostProcessMetadata;
  postProcessWarnings: string[];
  deliveryWarnings: string[];
  remoteStatus: "sent" | null;
  remoteDeviceId: string | null;
  historyOwner: HistoryOwner;
  pendingPersistence: HandleTranscriptResult["pendingPersistence"];
};

export class DictationStrategy extends BaseStrategy {
  private streamedSegmentCount = 0;
  private streamedProcessedText = "";
  /**
   * Set when simulated typing fails partway through a streamed take. The text
   * that landed is not queued again, so the field may be missing the tail, and
   * the final result carries a warning so the person can check the field.
   */
  private streamedTypingFailed = false;
  /**
   * Set when the paste that should have carried streamed text never reached the
   * field. Nothing landed, so the text is not re-queued, and the final result
   * warns that the text is missing rather than that it may be partial.
   */
  private streamedPasteFailed = false;
  /**
   * Set when the paired device rejected a streamed segment. Nothing queues the
   * segment for retry, so the final result warns that the text never arrived.
   */
  private streamedRemoteFailed = false;
  private pasteQueue: Promise<void> = Promise.resolve();
  private currentAppId: string | null = null;
  /** True when the last known paste target was NOT editable, meaning
   *  segments are being backlogged instead of pasted live. */
  private backlogActive = false;
  /** Monotonic session generation counter to prevent in-flight async paste
   *  or backlog tasks from delivering after cleanup() runs. */
  private sessionGeneration = 0;
  private activeSimulatedTypingCount = 0;
  private simulatedTypingStartCallback?: () => void;
  /**
   * This take's identity for the merge-ordered resources it shares with the
   * take after it: the app-state backlog lease, and the delivery queue.
   */
  private readonly takeId = `dictation-take-${createId()}`;
  /**
   * The language this take was transcribed in, handed over with the transcript.
   *
   * Sanitization used to read the live preference. A detached take can finish
   * after the next recording has already changed the language, and the spoken
   * commands and replacement rules are language-specific: the words in hand
   * were transcribed in the language the take captured.
   */
  private languageCode: string | null = null;
  /**
   * Delivery of every utterance that stopped before this one.
   *
   * Interim segments are inserted as they arrive, which is unbounded in time,
   * so a take that started while the previous transcript was still being
   * produced would otherwise paste the newer words first. Chaining the paste
   * queue onto the earlier delivery keeps the field in utterance order without
   * holding the microphone or the pill for it.
   */
  private inheritedDelivery: Promise<void> = Promise.resolve();
  /** Live cancellation of the take that owns this strategy. */
  private cancellationCheck?: () => boolean;
  /** True once the surface released the pill before this take finalized. */
  private detached = false;

  /**
   * What every delivery from this take carries besides its text.
   *
   * Cancellation and the progress label are properties of the take, not of the
   * call site. The router waits (review, hands-free delay) after the checks the
   * callers make, so it needs a live answer, and it writes the "Inserting"
   * label itself, so it needs the same answer `sendStageLabel` uses. Passing
   * both from one place means a route added later inherits them.
   */
  private get takeRoutingGates(): Pick<
    RouteTranscriptOutputArgs,
    "isCancelled" | "suppressProgressLabel"
  > {
    return {
      isCancelled: () => this.deliveryCancelled,
      suppressProgressLabel: this.detached,
    };
  }

  private get routeOutputHooks(): RouteTranscriptOutputHooks {
    return {
      onSimulatedTypingStart: () => {
        this.activeSimulatedTypingCount += 1;
        this.simulatedTypingStartCallback?.();
      },
      onSimulatedTypingEnd: () => {
        this.activeSimulatedTypingCount = Math.max(
          0,
          this.activeSimulatedTypingCount - 1,
        );
      },
    };
  }

  shouldStoreTranscript(): boolean {
    return true;
  }

  /**
   * Wait for an earlier utterance's delivery before inserting anything.
   *
   * Called once, when the take is created: the strategy belongs to exactly one
   * recording, so there is nothing to re-adopt later.
   */
  adoptDeliveryBarrier(delivery: Promise<void>): void {
    // The barrier is released by the take that owns it, which never rejects it;
    // the catch only keeps a defensive rejection from wedging this queue.
    this.inheritedDelivery = delivery.catch(() => undefined);
  }

  setCancellationCheck(isCancelled: () => boolean): void {
    this.cancellationCheck = isCancelled;
  }

  markDetached(): void {
    this.detached = true;
  }

  /** True once the user cancelled the take this strategy belongs to. */
  private get deliveryCancelled(): boolean {
    return this.cancellationCheck?.() === true;
  }

  /**
   * Progress label for the pill.
   *
   * A detached take draws no label. The pill renders stage text only inside its
   * loading presentation, and a detached take by definition does not own that
   * phase: the label would either be invisible or, if the next recording turned
   * the pill loading, appear on that recording instead. A serial take owns the
   * pill until it finishes, which is why review-before-insert must keep its
   * "Polishing" note even though a recording mode is still set.
   */
  private sendStageLabel(text: string | null): void {
    if (this.detached) return;
    sendPillStageText(text);
  }

  get hasStreamedSegments(): boolean {
    return this.streamedSegmentCount > 0;
  }

  /**
   * True while text this take could not paste yet is still waiting.
   *
   * Another take's backlog is not this take's pending work: polling for it
   * would queue drain attempts behind a barrier none of them can help.
   */
  hasPendingBacklog(): boolean {
    if (!ownsDictationBacklog(this.takeId)) return false;
    return this.backlogActive || hasDictationBacklog();
  }

  private getActiveRemoteTargetDeviceId(): string | null {
    const prefs = getMyUserPreferences(getAppState());
    if (!prefs?.remoteOutputEnabled || !prefs.remoteTargetDeviceId) {
      return null;
    }
    return prefs.remoteTargetDeviceId;
  }

  /**
   * Drain the accumulated backlog, track the trailing space in
   * `streamedProcessedText`, and log/recover from any failure. Reports whether
   * text was delivered and which kind of failure stopped it.
   *
   * This is the single place backlog-drain + trailing-space bookkeeping
   * happens, so its callers cannot desync or double-space.
   */
  private async drainBacklogAndAppendSpace(newSegment?: string): Promise<{
    delivered: boolean;
    typingFailed: boolean;
    pasteFailed: boolean;
  }> {
    if (!ownsDictationBacklog(this.takeId))
      return { delivered: false, typingFailed: false, pasteFailed: false };
    // Ownership survives a cancellation of a detached take -- the generation and
    // the backlog lease are not touched until finalization ends -- so the
    // cancelled poll below would otherwise paste text the user cancelled. The
    // check is here, at the drain itself, because this is the one path both
    // callers reach.
    if (this.deliveryCancelled)
      return { delivered: false, typingFailed: false, pasteFailed: false };
    try {
      const result = await drainDictationBacklog(
        newSegment,
        this.currentAppId,
        this.routeOutputHooks,
        this.takeId,
        // The queue wait this call joins is not the take's own: the write can
        // be behind an earlier paste, so the answer is asked again there.
        () => this.deliveryCancelled,
      );
      // Only add a trailing separator when this is a standalone drain
      // (no newSegment).  When the caller provides newSegment it has
      // already appended the segment text to streamedProcessedText, so
      // adding another space here would double-space.
      if (result.delivered && !newSegment) {
        this.streamedProcessedText += " ";
      }
      // A paste failure leaves its whole segment in the backlog, so a drain
      // that delivered has put that text in the field and the warning about it
      // is stale. A typing failure keeps its warning, because the characters it
      // left behind are not in the backlog.
      if (result.delivered) this.streamedPasteFailed = false;
      return {
        delivered: result.delivered,
        typingFailed: false,
        pasteFailed: false,
      };
    } catch (error) {
      getLogger().error(`Backlog drain failed: ${error}`);
      // A drain that typed part of the text must not be queued again: the
      // characters that landed would be typed a second time. A paste that never
      // started leaves the field empty, and the person still needs to know the
      // text did not arrive.
      const typingFailed = error instanceof TypingDeliveryError;
      const pasteFailed = error instanceof OutputDeliveryError;
      if (typingFailed) this.streamedTypingFailed = true;
      if (pasteFailed) this.streamedPasteFailed = true;
      return { delivered: false, typingFailed, pasteFailed };
    }
  }

  /**
   * Chain paste work onto the serial queue. The stored chain always catches
   * and logs failures, so one rejected callback cannot poison the queue and
   * silently stop every later interim segment and backlog drain.
   */
  private enqueuePasteWork(work: () => Promise<void>): Promise<void> {
    const task = this.pasteQueue.then(() => this.inheritedDelivery).then(work);
    this.pasteQueue = task.catch((error) => {
      getLogger().error(`Queued paste work failed: ${error}`);
    });
    return this.pasteQueue;
  }

  /**
   * Probe the currently focused element and, if it is editable (or the
   * platform cannot tell), drain any accumulated dictation backlog into it.
   *
   * Fire-and-forget (logging errors internally). Safe to call from a
   * polling interval — the operation is serialised on `this.pasteQueue`
   * so it never races an in-flight interim segment.
   */
  checkAndDrainBacklog(): Promise<void> {
    const generation = this.sessionGeneration;
    return this.enqueuePasteWork(async () => {
      if (this.sessionGeneration !== generation) {
        return;
      }
      if (!hasDictationBacklog() && !this.backlogActive) {
        return;
      }

      const state = await checkFocusedPasteTarget();
      if (this.sessionGeneration !== generation) {
        return;
      }
      if (state === "editable" || state === "unknown") {
        // Target is now editable (or we can't tell — try paste anyway).
        if (hasDictationBacklog()) {
          await this.drainBacklogAndAppendSpace();
        }
        this.backlogActive = false;
      }
    });
  }

  handleInterimSegment(segment: string): void {
    const state = getAppState();

    const prefs = getMyUserPreferences(state);
    const realtimeEnabled = prefs?.realtimeOutputEnabled ?? false;
    const toneId = getToneIdToUse(state);
    if (!realtimeEnabled || toneId !== VERBATIM_TONE_ID) {
      return;
    }

    const sanitized = this.sanitizeTranscript(segment, { interim: true });
    if (!sanitized) {
      return;
    }

    const isFirst = this.streamedSegmentCount === 0;
    this.streamedSegmentCount++;
    const generation = this.sessionGeneration;

    void this.enqueuePasteWork(async () => {
      if (this.sessionGeneration !== generation) return;
      if (this.deliveryCancelled) return;
      // Queued work runs after any earlier utterance has delivered, so taking
      // the shared backlog here cannot discard text that is still owed to the
      // field.
      claimDictationBacklog(this.takeId);
      const text = sanitized;
      // Interim sanitize skips structural commands, so this rarely ends with
      // "\n"; keep the branch for replacement/symbol output that already
      // includes a trailing newline.
      const textToPaste = text.endsWith("\n") ? text : `${text} `;
      this.streamedProcessedText += (isFirst ? "" : " ") + text;

      // Remote mode bypasses the backlog altogether.
      if (prefs?.remoteOutputEnabled && prefs.remoteTargetDeviceId) {
        try {
          // `isInterim` is load-bearing here, not decoration, and it was missing:
          // without it this call is indistinguishable from a final delivery. The
          // local branch below sets it, and `RouteTranscriptOutputArgs.isInterim`
          // documents why -- the hands-free delay applies "when you stop
          // recording", so an interim segment routed without the flag waits out
          // the full `MAX_HANDS_FREE_DELAY_MS` (60s) per segment. Those waits
          // serialise on the paste queue, so remote interim text stopped
          // streaming and arrived as one burst at the end.
          //
          // The same omission also fired the "Inserting" pill stage
          // (`deliverWithInsertionStage`) and `beginEditWatch` -- a clipboard
          // read and a toast dismissal -- on every interim segment, none of which
          // the local path does.
          await routeTranscriptOutput(
            {
              text: textToPaste,
              mode: "dictation",
              currentAppId: this.currentAppId,
              isInterim: true,
              skipReview: true,
              ...this.takeRoutingGates,
            },
            null,
            this.routeOutputHooks,
          );
        } catch (error) {
          getLogger().error(
            `Failed to remote-deliver interim segment: ${error}`,
          );
          // The paired device did not take this segment and nothing queues it
          // for a later attempt, so the final result has to say the text is
          // missing rather than let the failure end in the log.
          this.streamedRemoteFailed = true;
        }
        return;
      }

      await this.deliverLocalInterim(text, textToPaste, generation);
    });
  }

  /**
   * Resolves once the paste queue and every drain chained onto it have settled.
   * The stored chain swallows its own errors, so this never rejects. A caller
   * that needs to know an interim segment's delivery is finished (a test, or a
   * finalize that must not race the queue) awaits this instead of guessing at
   * a microtask count.
   */
  whenIdle(): Promise<void> {
    return this.pasteQueue;
  }

  private async deliverLocalInterim(
    text: string,
    textToPaste: string,
    generation: number,
  ): Promise<void> {
    const target = await checkFocusedPasteTarget();
    if (this.sessionGeneration !== generation) {
      return;
    }
    // A cancel that landed while the probe was pending has no new session to
    // change the generation: for a detached take the generation is frozen until
    // finalization ends, so the check above cannot see it. Typing here would
    // deliver text the user cancelled.
    if (this.deliveryCancelled) return;

    if (target === "not_editable") {
      // No editable target: accumulate, don't paste, don't flash.
      this.appendToBacklog(text);
      return;
    }

    // Target is editable (or unknown -- optimistically try to paste).
    // Drain any accumulated backlog first, then paste the current segment.
    if (hasDictationBacklog()) {
      await this.deliverThroughBacklog(text, generation);
      return;
    }
    await this.pasteLiveInterim(text, textToPaste, generation);
  }

  /**
   * Hand this segment to the shared backlog and let it own the paste. A drain
   * that never owned this segment leaves the older entries in place, so the
   * segment is parked rather than dropped on the floor.
   */
  private async deliverThroughBacklog(
    text: string,
    generation: number,
  ): Promise<void> {
    const { delivered, typingFailed } =
      await this.drainBacklogAndAppendSpace(text);
    if (this.sessionGeneration !== generation) return;
    if (typingFailed) {
      // The drain may have typed part of this text. Queuing it again would
      // type the characters that already landed a second time.
      return;
    }
    if (!delivered) {
      this.appendToBacklog(text);
      return;
    }
    this.backlogActive = false;
  }

  /** Paste this segment live, with no backlog to drain. */
  private async pasteLiveInterim(
    text: string,
    textToPaste: string,
    generation: number,
  ): Promise<void> {
    this.backlogActive = false;
    try {
      const result = await routeTranscriptOutput(
        {
          text: textToPaste,
          mode: "dictation",
          currentAppId: this.currentAppId,
          isInterim: true,
          skipReview: true,
          // A segment can still arrive after the take was cancelled, and the
          // router waits inside the clipboard queue after the checks above. The
          // generation check cannot see that cancel for a detached take, whose
          // generation is frozen until its finalize ends.
          ...this.takeRoutingGates,
        },
        null,
        this.routeOutputHooks,
      );
      if (this.sessionGeneration !== generation) {
        return;
      }
      if (!result.delivered) {
        this.appendToBacklog(text);
      }
    } catch (error) {
      getLogger().error(`Failed to paste interim segment: ${error}`);
      if (error instanceof TypingDeliveryError) {
        // The field may hold a partial segment. Queuing the full text would
        // type the characters that already landed a second time.
        this.streamedTypingFailed = true;
        return;
      }
      this.appendToBacklog(text);
    }
  }

  /**
   * Park a segment the field would not take.
   *
   * Only the take that owns the shared backlog may write to it. A cancelled
   * take can still be finishing a paste, and the take after it may already own
   * the buffer by then; appending here would deliver this take's text in the
   * next one's position.
   */
  private appendToBacklog(text: string): void {
    if (this.deliveryCancelled) return;
    if (!ownsDictationBacklog(this.takeId)) return;
    appendToDictationBacklog(text);
    this.backlogActive = true;
  }

  private sanitizeTranscript(
    text: string,
    opts?: { interim?: boolean },
  ): string | null {
    const state = getAppState();
    const prefs = getMyUserPreferences(state);
    const replacementRules = Object.values(state.termById)
      .filter((term) => term.isReplacement)
      .map((term) => ({
        sourceValue: term.sourceValue,
        destinationValue: term.destinationValue,
      }));

    const sanitized = sanitizeTranscriptText({
      rawTranscript: text,
      replacementRules,
      language: this.languageCode ?? getMyDictationLanguage(state),
      spokenCommandsEnabled: prefs?.spokenCommandsEnabled ?? true,
      hallucinationFilterEnabled: prefs?.hallucinationFilterEnabled ?? true,
      skipStructuralCommands: opts?.interim === true,
    });
    // Preserve structural whitespace such as "\n" from spoken "new line".
    return /^[ \t]*$/.test(sanitized) ? null : sanitized;
  }

  validateAvailability(): Nullable<StrategyValidationError> {
    // The mausVoice Cloud word-limit check was removed with the cloud
    // offering in 0.1.6; local and API dictation are always available.
    return null;
  }

  async loadAppTarget(): Promise<void> {
    try {
      const appTarget = await withTimeout(
        tryRegisterCurrentAppTarget(),
        LOAD_APP_TARGET_TIMEOUT_MS,
        "loadAppTarget",
      );
      this.currentAppId = appTarget?.id ?? null;
    } catch {
      getLogger().verbose("Failed to resolve current app target at start");
    }
  }

  async onBeforeStart(): Promise<void> {
    // Nothing about the shared backlog is touched here any more. This take does
    // not own it until its first queued paste, and clearing it at start would
    // throw away text the previous utterance has not delivered yet. Resolving
    // the focused app id is the only work that has to happen before capture:
    // block on it (with a timeout) so interim paste has currentAppId.
    // Style seeding is owned by DictationSideEffects after
    // loadManualStyleForCurrentApp.
    await this.loadAppTarget();
  }

  async setPhase(phase: OverlayPhase): Promise<void> {
    await sendPillPhase(phase);
  }

  /**
   * What the person needs to know about text this take never put in the field.
   * Resolved at finalization so each message follows the active locale.
   */
  private deliveryWarnings(): string[] {
    const warnings: string[] = [];
    if (this.streamedTypingFailed) {
      warnings.push(
        getIntl().formatMessage({
          defaultMessage:
            "Some dictated text may not have reached the focused field because typing stopped partway. Check the field for missing text.",
        }),
      );
    }
    if (this.streamedPasteFailed) {
      warnings.push(
        getIntl().formatMessage({
          defaultMessage:
            "Some dictated text did not reach the focused field because the paste was blocked.",
        }),
      );
    }
    if (this.streamedRemoteFailed) {
      warnings.push(
        getIntl().formatMessage({
          defaultMessage:
            "Some dictated text did not reach the paired device. Check the receiving device for missing text.",
        }),
      );
    }
    return warnings;
  }

  private async handleFinalStreamedTranscript(
    args: HandleTranscriptParams,
  ): Promise<HandleTranscriptResult> {
    const sanitizedTranscript = this.sanitizeTranscript(args.rawTranscript);

    // Drain any remaining backlog inside the serial queue. A polled drain
    // (checkAndDrainBacklog) may already be in flight; running this drain
    // outside the queue would let both snapshot and deliver the same backlog.
    await this.enqueuePasteWork(async () => {
      // A cancelled take released its delivery slot the moment it was
      // cancelled, so the take after it may already own the backlog. Claiming
      // would clear that take's undelivered text and take its lease.
      if (this.deliveryCancelled) return;
      claimDictationBacklog(this.takeId);
      if (hasDictationBacklog()) {
        getLogger().info("Draining backlog segment(s) on finalize");
        this.sendStageLabel(
          getIntl().formatMessage({ defaultMessage: "Inserting" }),
        );
        await this.drainBacklogAndAppendSpace();
      }
    });

    // Interim paste already hit the focused app without structural commands
    // (chunk-safe). The saved transcript uses the full sanitize so scratch /
    // new-line are recorded. We do not rewrite already-streamed keystrokes.
    const transcript =
      sanitizedTranscript ?? this.streamedProcessedText ?? null;
    getLogger().verbose(
      `Streaming dictation complete (${this.streamedSegmentCount} segments)`,
    );

    const deliveryWarnings = this.deliveryWarnings();
    return {
      shouldContinue: false,
      transcript: transcript,
      sanitizedTranscript,
      postProcessMetadata: {},
      // A streamed take has no post-processing step, so every warning it can
      // raise is about text that never arrived.
      postProcessWarnings: deliveryWarnings,
      deliveryWarnings,
      remoteStatus: null,
      remoteDeviceId: null,
    };
  }

  private async handleFinalBulkTranscript(
    args: HandleTranscriptParams,
  ): Promise<HandleTranscriptResult> {
    const state: BulkTranscriptState = {
      transcript: null,
      sanitizedTranscript: null,
      postProcessMetadata: {},
      postProcessWarnings: [],
      deliveryWarnings: [],
      remoteStatus: null,
      remoteDeviceId: null,
      historyOwner: "stop-path",
      pendingPersistence: undefined,
    };

    try {
      Object.assign(state, await this.resolveBulkTranscript(args));
      this.logPostProcessOutcome(state.postProcessMetadata);

      if (this.mayDeliverBulkTranscript(state)) {
        // Settle the slot this take waits on before the History decision and the
        // remote target are read, not after. Both are answered from live
        // preferences, and a receiver paired during that wait must select the
        // serial path and be the device the row reports -- capturing the answer
        // first stored a local-only row and then sent it over the wire as
        // `sent` with no device. Delivery awaits the same promise; this only
        // moves the wait in front of the reads it already assumed.
        await this.inheritedDelivery;
        this.startConcurrentHistoryWrite(args, state);
        await this.deliverBulkTranscript(args, state);
      }
    } catch (error) {
      getLogger().error(`Failed to process transcription: ${error}`);

      this.recordBulkFailureWarning(
        state,
        error instanceof Error ? error.message : "An error occurred.",
      );

      await showToast({
        message: "Transcription failed",
        toastType: "error",
      });
    }

    return {
      shouldContinue: false,
      transcript: state.transcript,
      sanitizedTranscript: state.sanitizedTranscript,
      postProcessMetadata: state.postProcessMetadata,
      postProcessWarnings: state.postProcessWarnings,
      deliveryWarnings: state.deliveryWarnings,
      remoteStatus: state.remoteStatus,
      remoteDeviceId: state.remoteStatus ? state.remoteDeviceId : null,
      historyOwner: state.historyOwner,
      pendingPersistence: state.pendingPersistence,
    };
  }

  private async resolveBulkTranscript(
    args: HandleTranscriptParams,
  ): Promise<
    Pick<
      BulkTranscriptState,
      | "transcript"
      | "sanitizedTranscript"
      | "postProcessMetadata"
      | "postProcessWarnings"
    >
  > {
    const sanitizedTranscript = this.sanitizeTranscript(args.rawTranscript);
    if (!sanitizedTranscript) {
      return {
        transcript: null,
        sanitizedTranscript: null,
        postProcessMetadata: {},
        postProcessWarnings: [],
      };
    }

    if (args.processedTranscript) {
      return {
        transcript: args.processedTranscript,
        sanitizedTranscript,
        postProcessMetadata: args.serverPostProcessMetadata ?? {},
        postProcessWarnings: [],
      };
    }

    const state = getAppState();
    const effectiveToneId = args.toneId ?? getToneIdToUse(state);
    const tone = effectiveToneId ? state.toneById[effectiveToneId] : undefined;
    const result = await postProcessTranscript({
      rawTranscript: sanitizedTranscript,
      toneId: effectiveToneId,
      toneIsLocal: args.toneIsLocal,
      // The take's own language, not the preference as it stands now. A take
      // that finishes after the next recording changed the language would
      // otherwise be gated and styled as the language the user picked since.
      dictationLanguage: this.languageCode ?? undefined,
      trace: args.trace,
      onPolishStart: tone?.shouldDisablePostProcessing
        ? undefined
        : () => {
            this.sendStageLabel(
              getIntl().formatMessage({ defaultMessage: "Polishing" }),
            );
          },
    });

    return {
      transcript: result.transcript,
      sanitizedTranscript,
      postProcessMetadata: result.metadata,
      postProcessWarnings: result.warnings,
    };
  }

  private logPostProcessOutcome(metadata: PostProcessMetadata): void {
    if (
      metadata.postProcessFallback &&
      metadata.postProcessError &&
      !metadata.postProcessFailed
    ) {
      getLogger().warning(
        "Post-processing provider failed; delivered the local fast style instead",
      );
    }

    if (metadata.postProcessEditFailed) {
      getLogger().warning(
        "Post-processing edits could not be applied; preserving the original transcript without insertion",
      );
      // The History toast is the caller's to show once storage has actually
      // produced a row: persistence being allowed does not mean the write
      // succeeded. Routing stays blocked here either way, so the row is
      // what preserves the raw transcript.
    } else if (metadata.postProcessFailed) {
      getLogger().warning(
        "Post-processing failed; preserving the transcript without insertion",
      );
    }
  }

  private mayDeliverBulkTranscript(state: BulkTranscriptState): boolean {
    return (
      state.transcript !== null &&
      !state.postProcessMetadata.postProcessEditFailed &&
      !state.postProcessMetadata.postProcessFailed
    );
  }

  private recordBulkFailureWarning(
    state: BulkTranscriptState,
    errorMessage: string,
  ): void {
    state.postProcessWarnings.push(errorMessage);
    state.deliveryWarnings.push(errorMessage);
    if (state.pendingPersistence) {
      void state.pendingPersistence.then(({ transcription }) => {
        if (transcription) {
          void appendTranscriptionWarnings(transcription.id, [errorMessage]);
        }
      });
    }
  }

  /**
   * Starts the History write before delivery when delivery cannot change what
   * gets stored, and leaves it to the stop path otherwise. Returns the owner of
   * the row and the device id delivery will report against.
   */
  private startConcurrentHistoryWrite(
    args: HandleTranscriptParams,
    state: BulkTranscriptState,
  ): void {
    const transcript = state.transcript;
    if (!transcript) return;

    // Both preference reads are fresh rather than the values captured before
    // the post-processing await: a receiver paired or a review toggled during
    // that wait must still select the serial path, because routing reads the
    // live preferences in the same tick right after.
    state.remoteDeviceId = this.getActiveRemoteTargetDeviceId();
    const deliveryState = getAppState();
    const deliveryTarget = args.currentApp
      ? (deliveryState.appTargetById[args.currentApp.id] ?? null)
      : null;
    const prefs = getMyUserPreferences(deliveryState);
    const persistTranscriptNow = args.persistTranscriptNow;
    const canPersistBeforeDelivery = shouldPersistBeforeDelivery({
      hasPersistenceHook: persistTranscriptNow !== undefined,
      reviewBeforeInsert: prefs?.reviewBeforeInsert === true,
      remoteDeviceId: state.remoteDeviceId,
      insertionMethod: resolveInsertionMethod(deliveryTarget, prefs),
      handsFreeDelayMs: getEffectiveHandsFreeDelayMs(prefs),
      activeSimulatedTypingCount: this.activeSimulatedTypingCount,
      queueFull: isHistoryPersistQueueFull(),
    });
    if (!canPersistBeforeDelivery || !persistTranscriptNow) return;
    // The user cancelled this take, so its words must not reach History even
    // though delivery is still being attempted.
    if (this.deliveryCancelled) return;

    state.pendingPersistence = persistTranscriptNow({
      transcript,
      sanitizedTranscript: state.sanitizedTranscript,
      postProcessMetadata: state.postProcessMetadata,
      postProcessWarnings: state.postProcessWarnings,
    }).catch((error) => {
      getLogger().error(`Concurrent history persistence failed: ${error}`);
      return { transcription: null, wordCount: 0 };
    });
    state.historyOwner = "concurrent";
  }

  private async adoptReviewedTranscript(
    args: HandleTranscriptParams,
    state: BulkTranscriptState,
    deliveredText: string,
  ): Promise<void> {
    // The review settled on an edited text. Adopt it for History and persist
    // now so the exact edit becomes durable as soon as it lands.
    state.transcript = deliveredText;
    if (!args.persistReviewedTranscript) return;

    // A failure leaves the transcript on the pill, which the toast tells the
    // user to retry from, so the row is the pill's from here either way. Only
    // the distinction decides who may write it.
    const persisted = await args.persistReviewedTranscript({
      transcript: state.transcript,
      sanitizedTranscript: state.sanitizedTranscript,
      postProcessMetadata: state.postProcessMetadata,
      postProcessWarnings: state.postProcessWarnings,
    });
    state.historyOwner = persisted ? "review" : "pill";
  }

  private async deliverBulkTranscript(
    args: HandleTranscriptParams,
    state: BulkTranscriptState,
  ): Promise<void> {
    const transcript = state.transcript;
    if (!transcript) return;
    const concurrentPersistence = state.historyOwner === "concurrent";
    const textToPaste = transcript.trim() + " ";

    try {
      // The delivery slot is not the insertion order, and the barrier has already
      // been awaited by the caller -- before the History decision was taken, so
      // that decision and the remote target were read from the same moment this
      // routing does. Awaiting the same settled promise again would yield to
      // other microtasks first, which reopens exactly that gap.
      getLogger().verbose(
        `Routing transcript output (${transcript.length} chars, app=${args.currentApp?.id ?? "none"})`,
      );

      const { result, editedText } = await this.routeBulkTranscript(
        args,
        textToPaste,
        concurrentPersistence,
      );
      // A concurrent row already stores this utterance; adopting a review edit
      // here would persist a second row. skipReview makes this unreachable
      // today, and the guard keeps it impossible tomorrow.
      if (editedText !== null && !concurrentPersistence) {
        await this.adoptReviewedTranscript(args, state, editedText);
      }
      this.reportRemoteDelivery(state, result);

      getLogger().info("Transcript output routed successfully");
    } catch (error) {
      this.handleDeliveryFailure(state, error);
    }
  }

  /**
   * Routes the utterance and reports the text the user's review settled on,
   * or null when delivery kept the text it was given.
   */
  private async routeBulkTranscript(
    args: HandleTranscriptParams,
    textToPaste: string,
    concurrentPersistence: boolean,
  ): Promise<{
    result: Awaited<ReturnType<typeof routeTranscriptOutput>>;
    editedText: string | null;
  }> {
    // Cancelled after polishing started: the text must not reach the field.
    if (this.deliveryCancelled) {
      return {
        result: { delivered: false, remote: false, deliveredText: null },
        editedText: null,
      };
    }
    const result = await routeTranscriptOutput(
      {
        text: textToPaste,
        mode: "dictation",
        currentAppId: args.currentApp?.id ?? null,
        // Two reasons to pin the review off. The concurrent row already stores
        // this exact text, so a review would offer to save a second row. And a
        // detached take left the stop with review off: reading the live
        // preference here would open a card for an utterance that is finishing
        // behind a recording the user has already started.
        skipReview: concurrentPersistence || this.detached || undefined,
        ...this.takeRoutingGates,
      },
      args.trace ?? null,
      this.routeOutputHooks,
    );
    return { result, editedText: editedDelivery(result, textToPaste) };
  }

  private reportRemoteDelivery(
    state: BulkTranscriptState,
    result: Awaited<ReturnType<typeof routeTranscriptOutput>>,
  ): void {
    if (!result.remote || !result.delivered) return;
    state.remoteStatus = "sent";
    showSnackbar("Transcript sent to paired receiver.", {
      mode: "success",
    });
  }

  private handleDeliveryFailure(
    state: BulkTranscriptState,
    error: unknown,
  ): void {
    getLogger().error(`Failed to route transcription output: ${error}`);
    // A delivery failure is a failure of this utterance, so it rides on the
    // row the same way a post-processing failure does: on the serial path via
    // the warning list, on the concurrent row via the append.
    this.recordBulkFailureWarning(
      state,
      error instanceof Error ? error.message : "An error occurred.",
    );
    showErrorSnackbar(
      error instanceof Error
        ? error.message
        : String(error) || "Unable to insert transcription.",
    );
  }

  async handleTranscript(
    args: HandleTranscriptParams,
  ): Promise<HandleTranscriptResult> {
    this.languageCode = args.languageCode ?? this.languageCode;
    this.simulatedTypingStartCallback = args.onSimulatedTypingStart;
    if (this.activeSimulatedTypingCount > 0) {
      this.simulatedTypingStartCallback?.();
    }

    try {
      if (this.hasStreamedSegments) {
        return await this.handleFinalStreamedTranscript(args);
      }
      return await this.handleFinalBulkTranscript(args);
    } finally {
      this.simulatedTypingStartCallback = undefined;
    }
  }

  async cleanup(): Promise<void> {
    // Increment the session generation counter first so in-flight tasks and
    // deferred target probes are immediately invalidated and will not deliver.
    this.sessionGeneration++;
    this.pasteQueue = Promise.resolve();
    this.streamedSegmentCount = 0;
    this.streamedProcessedText = "";
    this.currentAppId = null;
    this.backlogActive = false;
    // The lease, not the buffer: another take may have claimed it by now, and
    // that take's text is not this one's to clear.
    releaseDictationBacklog(this.takeId);
    this.sendStageLabel(null);
  }
}
