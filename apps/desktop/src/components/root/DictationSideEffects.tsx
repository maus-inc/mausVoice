import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppTarget } from "@maus-inc/types";
import { delayed } from "@maus-inc/utilities";
import dayjs from "dayjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type IntlShape, useIntl } from "react-intl";
import {
  loadManualStyleForCurrentApp,
  saveManualStyleForApp,
  tryRegisterCurrentAppTarget,
} from "../../actions/app-target.actions";
import {
  createConversation,
  loadChatMessages,
  sendChatMessage,
} from "../../actions/chat.actions";
import { refreshMember } from "../../actions/member.actions";
import { declineVoiceActivationWake } from "../../actions/voice-activation.actions";
import { withAssistantMode } from "../../actions/assistant-mode.actions";
import {
  getFastStyleTruncationMessage,
  getPostProcessFeedback,
  getPostProcessFeedbackToastAction,
} from "../../actions/post-process-feedback";
import type {
  PostProcessFeedback,
  PostProcessFeedbackMetadata,
} from "../../actions/post-process-feedback";
import { dismissToast, runToast, showToast } from "../../actions/toast.actions";
import { getIntl } from "../../i18n/intl";
import { applyInDictationStyleSwitch } from "../../actions/tone.actions";
import {
  resolveToolPermission,
  setToolAlwaysAllow,
} from "../../actions/tool.actions";
import {
  storeTranscription,
  type StoreTranscriptionInput,
  type StoreTranscriptionOutput,
} from "../../actions/transcribe.actions";
import { scheduleAutomaticPostProcessEditRetry } from "../../actions/transcriptions.actions";
import type { ToastAction } from "../../types/toast.types";
import { recordStreak } from "../../actions/user.actions";
import {
  useHotkeyFire,
  useHotkeyFireMany,
  useHotkeyHold,
  useHotkeyHoldMany,
} from "../../hooks/hotkey.hooks";
import { useTauriListen } from "../../hooks/tauri.hooks";
import { useToastAction } from "../../hooks/toast.hooks";
import { getBrowserRouter } from "../../router";
import {
  createTranscriptionSession,
  resolveTranscriptionSessionKind,
  type TranscriptionSessionKind,
} from "../../sessions";
import type { AudioChunkAdmission } from "../../sessions/audio-chunk-events";
import {
  shouldForwardInterimSegment,
  startLiveProviderRecording,
  type PendingProviderStartup,
} from "./dictation-live-start";
import {
  getSessionProvider,
  isStartStillValidAfterStyleLoad,
  resolveDictationLanguage,
} from "./dictation-start-guards";
import { FINALIZATION_BOUNDS } from "../../sessions/finalization-bounds";
import {
  FINALIZE_TIMEOUT_LABEL,
  finalizeFailedResult,
  finalizeTimeoutResult,
  isFinalizeTimeoutError,
} from "../../sessions/finalize-timeout.utils";
import { RecordingMode } from "../../state/app.state";
import { getAppState, produceAppState, useAppStore } from "../../store";
import { AgentStrategy } from "../../strategies/agent.strategy";
import { BaseStrategy } from "../../strategies/base.strategy";
import { DictationStrategy } from "../../strategies/dictation.strategy";
import { TextFieldInfo } from "../../types/accessibility.types";
import type {
  HandleTranscriptResult,
  ReviewedTranscriptPersistenceInput,
} from "../../types/strategy.types";
import {
  abortRecordingIntake,
  commitNativeStart,
  attachSessionAudioIntake,
  createCurrentSegmentGuard,
  sealAndCheckLiveAudioDiscontinuity,
  isRecordingStartCurrent,
  releaseAudioIntake,
  releaseRecordingResources,
  requiresLiveIntakeRecovery,
  stopOwnedNativeStart,
  trackNativeStartHandle,
  type SessionAudioIntake,
} from "./dictation-recording-intake";
import { createSystemVolumeDim } from "./dictation-volume-dim";
import {
  assertDictationStartAvailable,
  attemptSurvivedNoClear,
  bindRecordingActivation,
  invokeGuardedRecordingStart,
  settleRecordingStart,
  subscribeRecordingAbortForClear,
} from "./recording-start-gate";
import { getLocalDataClearGeneration } from "../../utils/local-data-write-gate";
import type {
  OverlayPhase,
  OverlayResolvePermissionPayload,
} from "../../types/overlay.types";
import {
  StopRecordingResponse,
  TranscriptionSession,
  TranscriptionSessionResult,
} from "../../types/transcription-session.types";
import {
  ActivationController,
  debouncedToggle,
} from "../../utils/activation.utils";
import {
  trackAgentStart,
  trackAppUsed,
  trackDictationStart,
} from "../../utils/analytics.utils";
import { getIsAssistantModeEnabled } from "../../utils/assistant-mode.utils";
import { playAlertSound, tryPlayAudioChime } from "../../utils/audio.utils";
import {
  ActiveRecordingClock,
  DEFAULT_DICTATION_LIMIT_MINUTES,
  getDictationRecordingTimerDurations,
  getEffectiveDictationLimitMinutes,
  getProviderRecordingTimerDurations,
  shouldEnableDictationLimit,
} from "../../utils/dictation-limit.utils";
import {
  createUtteranceToneSnapshots,
  getEffectiveToneIdAtFinalize,
  isActivationComboHeld,
  resolveInDictationArrowStyleSwitch,
  resolveNewlyPressedDictationArrow,
} from "../../utils/dictation-style.utils";
import { getEffectiveStylingMode } from "../../utils/feature.utils";
import {
  enqueueHistoryPersist,
  isHistoryPersistQueueFull,
  snapshotStopRecordingAudio,
} from "../../utils/history-persist.utils";
import { isPersistenceAllowed } from "../../utils/incognito.utils";
import { createId } from "../../utils/id.utils";
import {
  AGENT_DICTATE_HOTKEY,
  CANCEL_TRANSCRIPTION_HOTKEY,
  DICTATE_HOTKEY,
  getAdditionalLanguageEntries,
  getHotkeyCombosForAction,
  getSwitchToStyleEntries,
  OPEN_CHAT_HOTKEY,
  SWITCH_WRITING_STYLE_BACKWARD_HOTKEY,
  SWITCH_WRITING_STYLE_FORWARD_HOTKEY,
} from "../../utils/keyboard.utils";
import { getLogger } from "../../utils/log.utils";
import { logOnRejection } from "../../utils/promise.utils";
import {
  getCancelTranscriptPromptMessage,
  getTranscriptionAudioDisclosure,
} from "../../utils/transcription-privacy.utils";
import { sendPillStageText } from "../../utils/overlay.utils";
import {
  markPipeline,
  startPipelineTrace,
  type PipelineTrace,
} from "../../utils/pipeline-trace";
import { resolvePillBodyClickIntent } from "../../utils/pill-click.utils";
import { resolvePillWindowSize } from "../../utils/pill-window-size.utils";
import { captureFaultNotice } from "../../utils/capture-fault-notice.utils";
import {
  getActiveManualToneIds,
  getManuallySelectedToneId,
  getToneById,
  getToneIdToUse,
} from "../../utils/tone.utils";
import { withTimeout } from "../../utils/timeout.utils";
import {
  effectiveVoiceActivationStartPhrase,
  effectiveVoiceActivationStopPhrase,
  trimVoiceActivationPhrases,
  type VoiceActivationPhrases,
} from "../../utils/voice-activation.utils";
import {
  getEffectivePillVisibility,
  getIsDictationUnlocked,
  getIsOnboarded,
  getMyPreferredMicrophone,
  getMyUserPreferences,
  getTranscriptionPrefs,
} from "../../utils/user.utils";
import { hasDictationBacklog } from "../../utils/output-routing.utils";
import { surfaceMainWindow } from "../../utils/window.utils";
import { resetHotkeyFilter } from "../../utils/hotkey-filter.utils";
import {
  ActiveRecordingError,
  invokeStopRecording,
  pauseNativeRecording,
  resumeNativeRecording,
} from "../../utils/native-recording-session";

const reportConversationOpenFailure = (error: unknown): void => {
  getLogger().warning(
    `Failed to open the conversation: ${error instanceof Error ? error.message : String(error)}`,
  );
};

type ActivationCue = "start" | "stop";

const playActivationCue = (
  cue: ActivationCue,
  currentCue: ActivationCue | null,
  audible: boolean | undefined,
): void => {
  if (currentCue !== cue || audible !== false) {
    tryPlayAudioChime(
      cue === "start" ? "start_recording_clip" : "stop_recording_clip",
    );
  }
};

const currentAudibleFeedback = (): boolean | undefined =>
  getMyUserPreferences(getAppState())?.voiceActivationAudibleFeedback;

const currentVisualFeedback = (): boolean | undefined =>
  getMyUserPreferences(getAppState())?.voiceActivationVisualFeedback;

const revealPillForActivityIfHidden = async (): Promise<void> => {
  if (
    getEffectivePillVisibility(
      getAppState().userPrefs?.dictationPillVisibility,
    ) !== "hidden"
  ) {
    return;
  }
  try {
    await invoke("set_pill_visibility", { visibility: "while_active" });
  } catch (error) {
    getLogger().error(`Failed to reveal pill: ${error}`);
  }
};

const revealPillForVisualCue = async (
  revealPill: () => Promise<void>,
): Promise<void> => {
  if (currentVisualFeedback() !== false) {
    await revealPill();
  }
};

const consumeActivationCue = (
  cue: ActivationCue,
  cueRef: { current: ActivationCue | null },
): void => {
  playActivationCue(cue, cueRef.current, currentAudibleFeedback());
  cueRef.current = null;
};

type VoiceActivationController = Pick<
  ActivationController,
  "isActive" | "toggle"
>;

type VoiceTakeRefs = {
  origin: { current: boolean };
  keepFromSample: { current: number | null };
};

type VoiceActivationPayload = {
  kind: string;
  cue?: string | null;
  phraseEndSample?: number;
};

const beginVoiceTake = (
  payload: VoiceActivationPayload,
  cueRef: { current: ActivationCue | null },
  controllerRef: { current: VoiceActivationController | null },
  voiceRefs: VoiceTakeRefs,
): void => {
  // Route through the shared controller so a later pill or hotkey gesture
  // stops this take instead of starting a second one. If the controller is not
  // ready yet (initial mount), drop the event instead of leaving the refs set,
  // because a later manual start would otherwise inherit this wake boundary.
  const controller = controllerRef.current;
  // Tell the worker to release the wake in both rejection cases. Otherwise it
  // would adopt this manual take and later stop or trim audio it does not own.
  if (!controller) {
    logOnRejection(declineVoiceActivationWake(), "voice activation decline");
    return;
  }
  // A start that lands while a take is already running must not set the refs:
  // the running take owns them, and leaving them set would make the next manual
  // dictation inherit a stale wake boundary and phrase trimming.
  if (controller.isActive) {
    logOnRejection(declineVoiceActivationWake(), "voice activation decline");
    return;
  }
  cueRef.current = payload.cue === "start" ? "start" : null;
  // Bind the wake boundary to this specific attempt instead of a module
  // global, so an unrelated manual start cannot inherit it.
  voiceRefs.keepFromSample.current = payload.phraseEndSample ?? null;
  // Mark the take as voice-activated so phrase trimming applies only to it.
  voiceRefs.origin.current = true;
  controller.toggle();
};

const endVoiceTake = (
  payload: VoiceActivationPayload,
  cueRef: { current: ActivationCue | null },
  controllerRef: { current: VoiceActivationController | null },
): void => {
  cueRef.current = payload.cue === "stop" ? "stop" : null;
  if (controllerRef.current?.isActive) controllerRef.current?.toggle();
};

const handleVoiceActivationEvent = (
  payload: VoiceActivationPayload,
  cueRef: { current: ActivationCue | null },
  controllerRef: { current: VoiceActivationController | null },
  voiceRefs: VoiceTakeRefs,
): void => {
  if (payload.kind === "start") {
    beginVoiceTake(payload, cueRef, controllerRef, voiceRefs);
  } else if (payload.kind === "stop") {
    endVoiceTake(payload, cueRef, controllerRef);
  }
};

const subscribeVoiceActivation = (
  cueRef: { current: ActivationCue | null },
  controllerRef: { current: VoiceActivationController | null },
  voiceRefs: VoiceTakeRefs,
): (() => void) => {
  let unlisten: (() => void) | undefined;
  let cancelled = false;
  void listen<{
    kind: string;
    state: string;
    phraseStartSample: number;
    phraseEndSample: number;
    cue: string | null;
  }>("voice-activation://event", (event) => {
    handleVoiceActivationEvent(event.payload, cueRef, controllerRef, voiceRefs);
  }).then((cleanup) => {
    if (cancelled) cleanup();
    else unlisten = cleanup;
  });
  return () => {
    cancelled = true;
    unlisten?.();
  };
};

const useVoiceActivationSubscription = (
  controllerRef: { current: VoiceActivationController | null },
  voiceRefs: VoiceTakeRefs,
): { cueRef: { current: ActivationCue | null } } => {
  const cueRef = useRef<ActivationCue | null>(null);
  useEffect(() => {
    // Only the main window drives recording, so a composer webview must not
    // react to the same voice event and start a second recording.
    if (getCurrentWindow().label !== "main") return undefined;
    return subscribeVoiceActivation(cueRef, controllerRef, voiceRefs);
  }, [controllerRef, voiceRefs]);
  return { cueRef };
};

const finalizeDictationActivation = (
  activation: ReturnType<typeof bindRecordingActivation>,
): ActivationController =>
  new ActivationController(activation.start, activation.stop, true);

const openPillConversationImpl = async (
  conversationId: string | undefined,
  isPendingPasteReview: boolean,
  intl: IntlShape,
  abortRecording: () => Promise<void>,
): Promise<void> => {
  let recoveryToastShown = false;
  const reportPasteRecovery = () => {
    if (!isPendingPasteReview || recoveryToastShown) return;
    recoveryToastShown = true;
    runToast(
      showToast({
        message: intl.formatMessage({
          defaultMessage:
            "Your Paste review was saved. If Chats did not open, find the review in Chats to finish the paste.",
        }),
        toastType: "info",
        duration: 8000,
      }),
    );
  };
  const reportOpenFailure = (error: unknown) => {
    reportConversationOpenFailure(error);
    reportPasteRecovery();
  };
  const id = conversationId ?? getAppState().pillConversationId;
  if (id) {
    loadChatMessages(id).catch(reportOpenFailure);
    await getBrowserRouter()
      .navigate(`/dashboard/chats?id=${encodeURIComponent(id)}`)
      .catch(reportOpenFailure);
  }
  try {
    if (!(await surfaceMainWindow())) reportPasteRecovery();
    await abortRecording();
  } catch (error) {
    reportPasteRecovery();
    throw error;
  }
};

type AbortMessage = {
  title?: string;
  body: unknown;
};

const resolveRecordingStrategy = (
  mode: RecordingMode,
  currentStrategy: BaseStrategy | null,
): BaseStrategy => {
  if (currentStrategy) return currentStrategy;
  return mode === "agent" ? new AgentStrategy() : new DictationStrategy();
};

type RawStopResp = {
  shouldContinue: boolean;
  abortMessage?: string;
  /**
   * History persistence for a stop that reached post-processing, deferred so
   * the stop gate can open while the pill already shows idle. The stop path
   * runs it after its teardown; failure paths never produce one.
   */
  persist?: () => Promise<void>;
};

const logFinalizedTranscript = (
  rawTranscript: string | null | undefined,
  toneId: string | null | undefined,
  appName: string | null | undefined,
): void => {
  const transcriptSummary = rawTranscript
    ? `${rawTranscript.length} chars`
    : "empty";
  getLogger().verbose(
    `Transcription result: rawTranscript=${transcriptSummary}, toneId=${toneId ?? "none"}, app=${appName ?? "unknown"}`,
  );
};

const trimVoiceActivatedResult = (
  result: TranscriptionSessionResult | undefined,
  phrases: VoiceActivationPhrases | null,
): TranscriptionSessionResult | undefined => {
  const transcript = result?.rawTranscript;
  if (!transcript || !phrases) return result;
  // The local sidecar seeds the recording after the start phrase, so the
  // transcript no longer contains it and only the stop phrase is trimmed. An
  // api take keeps the start phrase, so both edges are trimmed.
  const nativeSeeded = result?.metadata?.transcriptionMode === "local";
  const trimmed = trimVoiceActivationPhrases(
    transcript,
    nativeSeeded ? "" : phrases.startPhrase,
    phrases.stopPhrase,
  ).text;
  return trimmed === transcript
    ? result
    : { ...result, rawTranscript: trimmed };
};

type DictationToastOptions = {
  message: string;
  toastType: "info" | "error";
  duration?: number;
  action?: ToastAction;
};

type ShowDictationToast = (
  options: DictationToastOptions,
) => Promise<void> | void;

export type HandleEmptyResultInput = {
  audio: StopRecordingResponse;
  transcribeResult: TranscriptionSessionResult | undefined;
  /** Kind of the session that produced this result, per the dispatch table. */
  sessionKind: TranscriptionSessionKind;
  audioIntakeSubscriptionFailed?: boolean;
  audioIntakeDiscontinuous?: boolean;
  strategy: Pick<BaseStrategy, "shouldStoreTranscript">;
  formatMessage: (descriptor: { defaultMessage: string }) => string;
  showToast: ShowDictationToast;
  storeTranscriptionFn: typeof storeTranscription;
  refreshMember: () => void;
  /** Clears Transcribing before the background History write is scheduled. */
  sendIdle?: () => Promise<void>;
  createdAt?: string;
  persistAllowedAtCapture?: boolean;
};

const enqueueTranscriptionHistory = (
  store: typeof storeTranscription,
  input: StoreTranscriptionInput,
  context: string,
  options?: {
    onStored?: (stored: StoreTranscriptionOutput) => void;
  },
): Promise<StoreTranscriptionOutput> => {
  // Copy PCM and stamp createdAt now, not when the serial job starts. A later
  // take can reuse or mutate the stop-recording buffer while this job waits.
  const audio = snapshotStopRecordingAudio(input.audio);
  const createdAt = input.createdAt ?? dayjs().toISOString();
  const persistAllowedAtCapture =
    input.persistAllowedAtCapture ?? isPersistenceAllowed();
  return enqueueHistoryPersist(
    async () => {
      // Do not race this store with a timeout. persistTail must wait until the
      // native WAV write settles, or the next job overlaps store_transcription_audio.
      const stored = await store({
        ...input,
        audio,
        createdAt,
        persistAllowedAtCapture,
      });
      try {
        options?.onStored?.(stored);
      } catch (error) {
        getLogger().warning(
          `History persist callback failed after a durable write: ${error}`,
        );
      }
      return stored;
    },
    context,
    { awaited: true },
  );
};

const fireAndForgetToast = (
  show: ShowDictationToast,
  options: DictationToastOptions,
  context: string,
): void => {
  try {
    logOnRejection(Promise.resolve(show(options)), context);
  } catch (error) {
    getLogger().warning(`${context} threw: ${error}`);
  }
};

const toastEmptyTranscriptionOutcome = (
  showToast: ShowDictationToast,
  formatMessage: HandleEmptyResultInput["formatMessage"],
  recordingAudioSaved: boolean,
  incompleteLiveAudio = false,
): void => {
  let message: string;
  if (incompleteLiveAudio && recordingAudioSaved) {
    message = formatMessage({
      defaultMessage:
        "Incomplete transcription: recording saved for retry. Some text may already have been inserted.",
    });
  } else if (incompleteLiveAudio) {
    message = formatMessage({
      defaultMessage:
        "Incomplete transcription: recording audio not saved. Some text may already have been inserted.",
    });
  } else if (recordingAudioSaved) {
    message = formatMessage({
      defaultMessage:
        "Transcription failed. Your recording is saved so you can retry.",
    });
  } else {
    message = formatMessage({
      defaultMessage:
        "Transcription failed. The recording audio was not saved.",
    });
  }
  fireAndForgetToast(
    showToast,
    { message, toastType: "error", duration: 8_000 },
    "empty-transcription recovery toast",
  );
};

const notifyHistoryQueueFull = (showToast: ShowDictationToast): void => {
  getLogger().warning("History persist queue full; skipping stop-path save");
  fireAndForgetToast(
    showToast,
    {
      message: getIntl().formatMessage({
        defaultMessage:
          "Could not save that dictation to History because earlier recordings are still writing.",
      }),
      toastType: "error",
      duration: 8_000,
    },
    "history queue-full toast",
  );
};

const liveIntakeRecoveryWarning =
  "Live audio could not be sent to the transcription provider because the audio-chunk subscription failed.";

const recoveryWarningsForEmptyResult = (
  sessionKind: TranscriptionSessionKind,
  audioIntakeSubscriptionFailed: boolean,
  transcriptionWarnings: string[],
): string[] => {
  if (!requiresLiveIntakeRecovery(sessionKind, audioIntakeSubscriptionFailed)) {
    return transcriptionWarnings;
  }
  return [...transcriptionWarnings, liveIntakeRecoveryWarning];
};

const queueFailedTranscriptionHistory = (
  input: HandleEmptyResultInput,
  recoveryWarnings: string[],
): void => {
  const persistAllowedAtCapture =
    input.persistAllowedAtCapture ?? isPersistenceAllowed();
  const incompleteLiveAudio =
    input.sessionKind === "live-streaming" && !!input.audioIntakeDiscontinuous;
  const canPersist =
    input.strategy.shouldStoreTranscript() &&
    persistAllowedAtCapture &&
    isPersistenceAllowed();
  if (!canPersist || isHistoryPersistQueueFull()) {
    toastEmptyTranscriptionOutcome(
      input.showToast,
      input.formatMessage,
      false,
      incompleteLiveAudio,
    );
    return;
  }
  enqueueTranscriptionHistory(
    input.storeTranscriptionFn,
    {
      audio: input.audio,
      rawTranscript: null,
      sanitizedTranscript: null,
      transcript: null,
      transcriptionMetadata: input.transcribeResult?.metadata ?? {},
      postProcessMetadata: {},
      warnings: recoveryWarnings,
      remoteStatus: null,
      remoteDeviceId: null,
      createdAt: input.createdAt,
      persistAllowedAtCapture,
    },
    "storing failed-transcription history",
    {
      onStored: (stored) => {
        toastEmptyTranscriptionOutcome(
          input.showToast,
          input.formatMessage,
          stored.transcription?.audio != null,
          incompleteLiveAudio,
        );
      },
    },
  ).catch((error) => {
    getLogger().warning(
      `Could not preserve the failed recording: ${error instanceof Error ? error.message : String(error)}`,
    );
    toastEmptyTranscriptionOutcome(
      input.showToast,
      input.formatMessage,
      false,
      incompleteLiveAudio,
    );
  });
};

export const handleEmptyTranscriptionResult = async (
  input: HandleEmptyResultInput,
): Promise<{ handled: boolean }> => {
  const {
    transcribeResult,
    sessionKind,
    audioIntakeSubscriptionFailed = false,
    audioIntakeDiscontinuous = false,
  } = input;
  const incompleteLiveAudio =
    sessionKind === "live-streaming" && audioIntakeDiscontinuous;
  if (transcribeResult?.rawTranscript && !incompleteLiveAudio) {
    return { handled: false };
  }
  // A failed intake subscription costs a live-streaming provider its whole
  // transcript, so only that kind earns the recovery warning. Batch/after-stop
  // and local sessions still transcribe the captured recording, so a warning
  // here would mark their honest empty results as live-provider failures.
  const recoveryWarnings = recoveryWarningsForEmptyResult(
    sessionKind,
    audioIntakeSubscriptionFailed,
    transcribeResult?.warnings ?? [],
  );
  if (incompleteLiveAudio) {
    recoveryWarnings.push(
      "Live audio was incomplete; the transcript may be missing words.",
    );
  }
  if (recoveryWarnings.length === 0) {
    return { handled: false };
  }

  getLogger().warning(
    `stopRecordingRaw: incomplete transcription with ${recoveryWarnings.length} warning(s); preserving recording`,
  );
  if (input.sendIdle) {
    try {
      await withTimeout(input.sendIdle(), 1_000, "Return pill to idle");
    } catch (error) {
      getLogger().warning(
        `Could not return pill to idle before recovery: ${error}`,
      );
    }
  }
  queueFailedTranscriptionHistory(input, recoveryWarnings);
  input.refreshMember();
  return { handled: true };
};

/**
 * UI handoff happens only after the reviewed History row is durable. Neither a
 * native surface failure nor a client-side route failure may turn that durable
 * success into a retry that creates a duplicate transcription.
 */
export const surfacePersistedReviewInHistory = async (): Promise<void> => {
  if (!(await surfaceMainWindow())) {
    getLogger().warning("Could not surface the saved transcript");
  }
  try {
    await getBrowserRouter().navigate("/dashboard/transcriptions");
  } catch (error) {
    getLogger().warning(
      `Could not navigate to the saved transcript: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

type ReviewMessageFormatter = (descriptor: {
  defaultMessage: string;
}) => string;

/** Both message descriptors must remain literal so FormatJS can extract them. */
export const formatReviewPersistenceFailure = (
  formatMessage: ReviewMessageFormatter,
  incognitoModeEnabled: boolean,
): string => {
  if (incognitoModeEnabled) {
    return formatMessage({
      defaultMessage:
        "History is unavailable in Incognito Mode. Your edited transcript remains on the pill.",
    });
  }
  return formatMessage({
    defaultMessage:
      "Could not save the edited transcript. It remains on the pill so you can retry.",
  });
};

export type PhaseBookkeeper = {
  issue: () => number;
  markSent: (seq: number, phase: OverlayPhase) => void;
  getLastSent: () => OverlayPhase | null;
};

export const createPhaseBookkeeper = (): PhaseBookkeeper => {
  let issued = 0;
  let lastSent: OverlayPhase | null = null;
  return {
    issue: () => {
      issued += 1;
      return issued;
    },
    markSent: (seq, phase) => {
      if (seq === issued) {
        lastSent = phase;
      }
    },
    getLastSent: () => lastSent,
  };
};

export type PostTranscriptInput = {
  audio: StopRecordingResponse;
  a11yInfo: TextFieldInfo | null;
  appTarget: AppTarget | null;
  toneId: string | null;
  /** Language captured for this recording, so delayed recovery uses the same language. */
  languageCode?: string | null;
  rawTranscript: string;
  transcribeResult: TranscriptionSessionResult;
  strategy: Pick<BaseStrategy, "handleTranscript" | "shouldStoreTranscript">;
  isAgentMode: boolean;
  handleTranscriptTimeoutMs: number;
  sendIdle: () => Promise<void>;
  storeTranscriptionFn: typeof storeTranscription;
  refreshMember: () => void;
  /** Informational surface for warnings the user has to know about mid-flow. */
  showToast: ShowDictationToast;
  /** Review-before-insert persistence hook; forwarded to the strategy. */
  persistReviewedTranscript?: (
    input: ReviewedTranscriptPersistenceInput,
  ) => Promise<boolean>;
  /**
   * Writes the History row concurrently with delivery; forwarded to the
   * strategy, which starts it the moment the transcript is final.
   */
  persistTranscriptNow?: (
    input: ReviewedTranscriptPersistenceInput,
  ) => Promise<StoreTranscriptionOutput>;
  /** Pipeline timing marks threaded through to History storage. */
  trace?: PipelineTrace | null;
  /** Utterance end time. History rows must not stamp the delayed write. */
  createdAt?: string;
  persistAllowedAtCapture?: boolean;
};

type StopPathHistoryContext = {
  input: PostTranscriptInput;
  owner: NonNullable<HandleTranscriptResult["historyOwner"]>;
  postProcessMetadata: HandleTranscriptResult["postProcessMetadata"];
};

/** The pill toast shape the post-processing feedback is surfaced with. */
type PostProcessToastOptions = {
  message: string;
  toastType: "info" | "error";
  duration: number;
  action?: ToastAction;
};

const getPostProcessToastSeverity = (
  feedback: PostProcessFeedback | null | undefined,
): "info" | "error" => feedback?.severity ?? "info";

const getPostProcessToastDuration = (
  feedback: PostProcessFeedback | null | undefined,
  truncatedMessage: string | null | undefined,
): number => (feedback?.kind === "failed" || truncatedMessage ? 8_000 : 5_000);

const getPostProcessToastAction = (
  feedback: PostProcessFeedback | null | undefined,
): ToastAction | undefined => {
  const action = feedback?.action;
  return action ? getPostProcessFeedbackToastAction(action) : undefined;
};

// The native pill displays one toast at a time, so keep both outcomes and the
// Fix action when fast-style metadata reports an unstyled tail.
const getPostProcessToastOptions = (
  feedback: PostProcessFeedback | null | undefined,
  truncatedMessage: string | null | undefined,
): PostProcessToastOptions | undefined => {
  const message = [feedback?.message, truncatedMessage]
    .filter((part): part is string => Boolean(part))
    .join(" ");
  if (!message) return undefined;
  return {
    message,
    toastType: getPostProcessToastSeverity(feedback),
    duration: getPostProcessToastDuration(feedback, truncatedMessage),
    action: getPostProcessToastAction(feedback),
  };
};

// A partial edit batch blocks insertion, so the row is the only copy of what
// was said, and which sentence to use depends on whether a row was actually
// written: persistence being allowed does not mean the write succeeded, and
// an unconditional "saved in History" would point the user at a row that does
// not exist. The action is dropped with the row: a toast that offers to open
// History for a transcript that was never saved would be an offer to look at
// nothing.
const buildPartialEditFailureToast = (
  postProcessMetadata: { postProcessEditFailed?: boolean | null },
  historyEntryAvailable: boolean,
): PostProcessToastOptions | undefined => {
  if (!postProcessMetadata.postProcessEditFailed) {
    return undefined;
  }
  const message = historyEntryAvailable
    ? getIntl().formatMessage({
        defaultMessage:
          "Styling was discarded because not all requested edits could be applied. The complete raw transcript is saved in History.",
      })
    : getIntl().formatMessage({
        // Worded differently from the persisted copy on purpose: this
        // project derives message ids from the message text, and both
        // sentences answering the same event with the same opening words is
        // an id collision the extractor refuses.
        defaultMessage:
          "Not all requested styling edits could be applied, so the styling was discarded. History is unavailable in this session, so the raw transcript was not saved.",
      });
  return {
    message,
    toastType: "error",
    duration: 8_000,
    action: historyEntryAvailable ? "open_transcriptions" : undefined,
  };
};

// A fast-style result can report an unstyled tail, and a failed or degraded
// run carries its own classified feedback. Both are read only after storage
// tells us whether History can recover the original text.
const buildOutcomeFeedbackToast = (
  postProcessMetadata: PostProcessFeedbackMetadata & {
    fastStyleTruncatedChars?: number | null;
  },
  historyEntryAvailable: boolean,
): PostProcessToastOptions | undefined =>
  getPostProcessToastOptions(
    getPostProcessFeedback(postProcessMetadata, "dictation", {
      canRecoverFromHistory: historyEntryAvailable,
    }),
    getFastStyleTruncationMessage(postProcessMetadata.fastStyleTruncatedChars, {
      canRecoverFromHistory: historyEntryAvailable,
      context: "dictation",
    }),
  );

const worseToastType = (
  first: "info" | "error",
  second: "info" | "error",
): "info" | "error" =>
  first === "error" || second === "error" ? "error" : "info";

// The pill shows one toast at a time, so an edit failure and an outcome
// report from the same run leave as one toast: shown back to back, the second
// replaced the first mid-read and the user only ever saw one of the two.
// A toast carries one action, and when both halves want one the edit
// failure's open-History action wins: a partial edit batch blocked insertion,
// so History is the only copy of the words and recovering them outranks the
// settings shortcut, which stays reachable from the app itself.
const combinePostProcessToasts = (
  first: PostProcessToastOptions | undefined,
  second: PostProcessToastOptions | undefined,
): PostProcessToastOptions | undefined => {
  if (!first) return second;
  if (!second) return first;
  return {
    message: [first.message, second.message].join(" "),
    toastType: worseToastType(first.toastType, second.toastType),
    duration: Math.max(first.duration, second.duration),
    action: first.action ?? second.action,
  };
};

const notifyHistoryOutcome = (
  ctx: StopPathHistoryContext,
  historyEntryAvailable: boolean,
): void => {
  const toast = combinePostProcessToasts(
    buildPartialEditFailureToast(
      ctx.postProcessMetadata ?? {},
      historyEntryAvailable,
    ),
    buildOutcomeFeedbackToast(
      ctx.postProcessMetadata ?? {},
      historyEntryAvailable,
    ),
  );
  if (toast) {
    fireAndForgetToast(
      ctx.input.showToast,
      toast,
      "post-process outcome toast",
    );
  }
};

const onHistoryStored = (
  ctx: StopPathHistoryContext,
  stored: StoreTranscriptionOutput,
): void => {
  const saved = Boolean(stored.transcription);
  if (saved && stored.transcription) {
    logOnRejection(
      Promise.resolve(
        scheduleAutomaticPostProcessEditRetry({
          transcription: stored.transcription,
          toneId: ctx.input.toneId,
          languageCode: ctx.input.languageCode,
        }),
      ),
      "automatic post-process edit retry",
    );
  }
  notifyHistoryOutcome(ctx, saved);
};

const onHistoryMissed = (ctx: StopPathHistoryContext): void => {
  notifyHistoryOutcome(ctx, ctx.owner === "review");
};

const enqueueStopPathHistory = (
  ctx: StopPathHistoryContext,
  args: {
    transcript: HandleTranscriptResult["transcript"];
    sanitizedTranscript: HandleTranscriptResult["sanitizedTranscript"];
    postProcessMetadata: HandleTranscriptResult["postProcessMetadata"];
    postProcessWarnings: HandleTranscriptResult["postProcessWarnings"];
    remoteStatus: HandleTranscriptResult["remoteStatus"];
    remoteDeviceId: HandleTranscriptResult["remoteDeviceId"];
  },
): Promise<void> => {
  getLogger().verbose("Storing transcription");
  return enqueueTranscriptionHistory(
    ctx.input.storeTranscriptionFn,
    {
      audio: ctx.input.audio,
      rawTranscript: ctx.input.rawTranscript ?? null,
      sanitizedTranscript: args.sanitizedTranscript,
      transcript: args.transcript,
      transcriptionMetadata: ctx.input.transcribeResult.metadata,
      postProcessMetadata: args.postProcessMetadata,
      warnings: [
        ...ctx.input.transcribeResult.warnings,
        ...args.postProcessWarnings,
      ],
      remoteStatus: args.remoteStatus,
      remoteDeviceId: args.remoteDeviceId,
      trace: ctx.input.trace ?? null,
      createdAt: ctx.input.createdAt,
      persistAllowedAtCapture: ctx.input.persistAllowedAtCapture,
    },
    "storing transcription history",
    { onStored: (stored) => onHistoryStored(ctx, stored) },
  ).then(
    () => undefined,
    () => {
      onHistoryMissed(ctx);
    },
  );
};

const persistAllowedAtStop = (input: PostTranscriptInput): boolean =>
  (input.persistAllowedAtCapture ?? isPersistenceAllowed()) &&
  isPersistenceAllowed();

const makeStopPathHistoryContext = (
  input: PostTranscriptInput,
  historyOwner: HandleTranscriptResult["historyOwner"],
  postProcessMetadata: HandleTranscriptResult["postProcessMetadata"],
): StopPathHistoryContext => ({
  input,
  owner: historyOwner ?? "stop-path",
  postProcessMetadata,
});

const shouldStoreOnStopPath = (
  strategy: PostTranscriptInput["strategy"],
  owner: StopPathHistoryContext["owner"],
  input: PostTranscriptInput,
): boolean =>
  strategy.shouldStoreTranscript() &&
  owner === "stop-path" &&
  persistAllowedAtStop(input);

const followConcurrentWrite = (
  ctx: StopPathHistoryContext,
  pendingPersistence: HandleTranscriptResult["pendingPersistence"],
): Promise<void> | null => {
  if (ctx.owner !== "concurrent" || pendingPersistence === undefined) {
    return null;
  }
  return pendingPersistence
    .then((stored) => onHistoryStored(ctx, stored))
    .catch((error) => {
      getLogger().warning(`Concurrent history persist failed: ${error}`);
      onHistoryMissed(ctx);
    });
};

const writeOrMissStopPathHistory = async (
  ctx: StopPathHistoryContext,
  args: {
    shouldStore: boolean;
    transcript: HandleTranscriptResult["transcript"];
    sanitizedTranscript: HandleTranscriptResult["sanitizedTranscript"];
    postProcessMetadata: HandleTranscriptResult["postProcessMetadata"];
    postProcessWarnings: HandleTranscriptResult["postProcessWarnings"];
    remoteStatus: HandleTranscriptResult["remoteStatus"];
    remoteDeviceId: HandleTranscriptResult["remoteDeviceId"];
  },
): Promise<void> => {
  if (args.shouldStore && !isHistoryPersistQueueFull()) {
    await enqueueStopPathHistory(ctx, args);
    return;
  }
  if (args.shouldStore) {
    notifyHistoryQueueFull(ctx.input.showToast);
  }
  onHistoryMissed(ctx);
};

// Not `async`: it awaits nothing and returns `writeOrMissStopPathHistory`'s
// promise directly. An `async` keyword here produced a promise that resolves to
// another promise one step later for no reason, and it is what made this
// function report as a promise while containing no suspension point.
const scheduleStopPathHistory = ({
  input,
  strategy,
  historyOwner,
  pendingPersistence,
  transcript,
  sanitizedTranscript,
  postProcessMetadata,
  postProcessWarnings,
  remoteStatus,
  remoteDeviceId,
}: {
  input: PostTranscriptInput;
  strategy: PostTranscriptInput["strategy"];
  historyOwner: HandleTranscriptResult["historyOwner"];
  pendingPersistence: HandleTranscriptResult["pendingPersistence"];
  transcript: HandleTranscriptResult["transcript"];
  sanitizedTranscript: HandleTranscriptResult["sanitizedTranscript"];
  postProcessMetadata: HandleTranscriptResult["postProcessMetadata"];
  postProcessWarnings: HandleTranscriptResult["postProcessWarnings"];
  remoteStatus: HandleTranscriptResult["remoteStatus"];
  remoteDeviceId: HandleTranscriptResult["remoteDeviceId"];
}): Promise<void> => {
  // "stop-path" is the default: a strategy that never went through review
  // persisted nothing, so this is the only place the row gets written. A
  // review that reported an owner already wrote it, or is holding it on the
  // pill after a failure it told the user to retry from. Writing here in that
  // last case would contradict the toast and duplicate the row on the retry.
  const ctx = makeStopPathHistoryContext(
    input,
    historyOwner,
    postProcessMetadata,
  );
  const concurrent = followConcurrentWrite(ctx, pendingPersistence);
  if (concurrent) {
    return concurrent;
  }
  return writeOrMissStopPathHistory(ctx, {
    shouldStore: shouldStoreOnStopPath(strategy, ctx.owner, input),
    transcript,
    sanitizedTranscript,
    postProcessMetadata,
    postProcessWarnings,
    remoteStatus,
    remoteDeviceId,
  });
};

const createPostProcessStopResponse = async (
  input: PostTranscriptInput,
  result: HandleTranscriptResult,
  shouldSendIdle: boolean,
): Promise<RawStopResp> => {
  const { strategy } = input;
  const transcript = result.transcript;
  const sanitizedTranscript = result.sanitizedTranscript;
  const postProcessMetadata = result.postProcessMetadata;
  const postProcessWarnings = result.postProcessWarnings;
  getLogger().verbose(
    `Post-processing complete: transcript=${transcript ? `${transcript.length} chars` : "empty"}, warnings=${postProcessWarnings.length}`,
  );
  if (shouldSendIdle) {
    await input.sendIdle();
  }
  // Persistence is handed back instead of awaited. The stop gate opens while
  // the pill already shows idle. History still runs on the serial queue with
  // a PCM snapshot; this function must not wait for the WAV write.
  const persist = async (): Promise<void> => {
    await scheduleStopPathHistory({
      input,
      strategy,
      historyOwner: result.historyOwner,
      pendingPersistence: result.pendingPersistence,
      transcript,
      sanitizedTranscript,
      postProcessMetadata,
      postProcessWarnings,
      remoteStatus: result.remoteStatus,
      remoteDeviceId: result.remoteDeviceId,
    });
    input.refreshMember();
  };
  return {
    shouldContinue: result.shouldContinue,
    persist,
  };
};

type TranscriptHandlingState = {
  simulatedTypingStarted: boolean;
  timedOut: boolean;
};

const startTranscriptHandling = (
  input: PostTranscriptInput,
  state: TranscriptHandlingState,
): Promise<HandleTranscriptResult> =>
  input.strategy.handleTranscript({
    rawTranscript: input.rawTranscript,
    processedTranscript: input.transcribeResult.processedTranscript,
    serverPostProcessMetadata: input.transcribeResult.postProcessMetadata,
    toneId: input.toneId,
    a11yInfo: input.a11yInfo,
    currentApp: input.appTarget,
    loadingToken: null,
    audio: input.audio,
    transcriptionMetadata: input.transcribeResult.metadata,
    transcriptionWarnings: input.transcribeResult.warnings,
    persistReviewedTranscript: input.persistReviewedTranscript,
    persistTranscriptNow: input.persistTranscriptNow,
    onSimulatedTypingStart: () => {
      state.simulatedTypingStarted = true;
    },
    trace: input.trace ?? null,
  });

const shouldDeferHistoryPersistence = (
  input: PostTranscriptInput,
  state: TranscriptHandlingState,
): boolean =>
  state.timedOut && state.simulatedTypingStarted && !input.isAgentMode;

const createDeferredTranscriptResponse = (
  input: PostTranscriptInput,
  handleTranscriptPromise: Promise<HandleTranscriptResult>,
): RawStopResp => ({
  shouldContinue: false,
  persist: async () => {
    const result = await handleTranscriptPromise;
    const completed = await createPostProcessStopResponse(input, result, false);
    await completed.persist?.();
  },
});

const recoverTranscriptTimeout = (
  input: PostTranscriptInput,
  state: TranscriptHandlingState,
  handleTranscriptPromise: Promise<HandleTranscriptResult>,
  error: unknown,
): RawStopResp => {
  if (!shouldDeferHistoryPersistence(input, state)) throw error;
  getLogger().warning(
    "Transcript handling timed out during simulated typing; History persistence will resume after delivery settles",
  );
  return createDeferredTranscriptResponse(input, handleTranscriptPromise);
};

const awaitTranscriptHandling = async (
  input: PostTranscriptInput,
  state: TranscriptHandlingState,
  handleTranscriptPromise: Promise<HandleTranscriptResult>,
): Promise<RawStopResp> => {
  try {
    const result = await withTimeout(
      handleTranscriptPromise,
      input.handleTranscriptTimeoutMs,
      "Transcript post-processing",
      () => {
        state.timedOut = true;
      },
    );
    return createPostProcessStopResponse(input, result, true);
  } catch (error) {
    return recoverTranscriptTimeout(
      input,
      state,
      handleTranscriptPromise,
      error,
    );
  }
};

export const postProcessFinalizedTranscript = async (
  input: PostTranscriptInput,
): Promise<RawStopResp> => {
  if (input.isAgentMode) await input.sendIdle();
  getLogger().info("Post-processing transcript");

  const state: TranscriptHandlingState = {
    simulatedTypingStarted: false,
    timedOut: false,
  };
  const handleTranscriptPromise = startTranscriptHandling(input, state);
  return awaitTranscriptHandling(input, state, handleTranscriptPromise);
};

type StopContext = {
  a11yInfo: TextFieldInfo | null;
  appTarget: AppTarget | null;
};

type FinalizedRecording = {
  audio: StopRecordingResponse;
  a11yInfo: TextFieldInfo | null;
  appTarget: AppTarget | null;
  toneId: string | null;
  languageCode?: string | null;
  rawTranscript: string;
  transcribeResult: TranscriptionSessionResult;
  createdAt: string;
  persistAllowedAtCapture: boolean;
};

const FINALIZE_TIMEOUT_MS = FINALIZATION_BOUNDS.outerMs;
const HANDLE_TRANSCRIPT_TIMEOUT_MS = 60_000;
// Review-before-insert can remain open for its 5-minute decision window on
// either the native pill or the composer fallback. Budget the wrapper above
// that plus slack: a wrapper smaller than the review window would reject
// mid-review, skip storeTranscription below, and silently drop the transcript
// from history while the review could still insert on Save.
const REVIEW_HANDLE_TRANSCRIPT_TIMEOUT_MS = 6 * 60_000;
const PHASE_HEARTBEAT_INTERVAL_MS = 5_000;
/** Dictation backlog poll interval: how often to check whether the user
 *  has focused an editable target so accumulated backlog can be drained. */
const BACKLOG_DRAIN_POLL_MS = 1_000;
const IN_DICTATION_STYLE_KEYS = ["LeftArrow", "RightArrow"];

/**
 * Resuming is started from event listeners that cannot await it, so a failure
 * that escapes its own error handling is written to the log instead of
 * becoming an unhandled rejection.
 */
const logResumeFailure = (resuming: Promise<void>): void => {
  resuming.catch((error: unknown) => {
    getLogger().error(`Failed to resume dictation: ${error}`);
  });
};

// Surface capture failure even if transcription subsequently fails.
function warnOfShortCapture(intl: IntlShape, audio: StopRecordingResponse) {
  const faultNotice = captureFaultNotice(audio);
  if (faultNotice) {
    getLogger().warning(`stopRecordingRaw: ${faultNotice.logMessage}`);
    runToast(
      showToast({
        message:
          faultNotice.kind === "capture_faulted"
            ? intl.formatMessage(
                {
                  defaultMessage:
                    "The microphone stopped recording after {captured} of {expected} seconds. Check that it is still connected.",
                },
                faultNotice.values,
              )
            : intl.formatMessage(
                {
                  defaultMessage:
                    "The recording ended early. Check that the microphone is still connected.",
                },
                {},
              ),
        toastType: "error",
        duration: 8_000,
      }),
    );
  }
}

export async function runCurrentRecordingControl(
  runNative: () => Promise<void>,
  isCurrent: () => boolean,
  apply: () => Promise<void>,
): Promise<void> {
  try {
    await runNative();
    if (isCurrent()) await apply();
  } catch (error) {
    if (isCurrent()) throw error;
  }
}

export const DictationSideEffects = () => {
  const intl = useIntl();

  // The composer popout is a separate webview that loads the same SPA. Dictation
  // is owned by the main window only — in any other window the dictation
  // hotkeys, held-key style switching, and click-to-dictate pipeline must stay
  // inert so we never run two dictation sessions at once.
  const isMainWindow = getCurrentWindow().label === "main";

  const strategyRef = useRef<BaseStrategy | null>(null);
  const sessionRef = useRef<TranscriptionSession | null>(null);
  const audioChunkUnlistenRef = useRef<UnlistenFn | null>(null);
  const audioIntakeRef = useRef<SessionAudioIntake | null>(null);
  const recordingOperationRef = useRef(0);
  // The agent panel can stay open across multiple takes. Its mode is not a
  // microphone claim, and sessionRef is not set yet while preparing a start.
  const hasActiveTakeRef = useRef(false);
  const invalidateRecordingOperation = useCallback(() => {
    recordingOperationRef.current += 1;
    hasActiveTakeRef.current = false;
  }, []);
  const audioIntakeSubscriptionFailedRef = useRef(false);
  /** Session kind of the open recording; read at stop by the empty-result handler. */
  const recordingSessionKindRef = useRef<TranscriptionSessionKind>("local");
  const providerStartupRef = useRef<PendingProviderStartup | null>(null);
  const providerStartupAbortControllerRef = useRef<AbortController | null>(
    null,
  );
  const nativeStartOwnerRef = useRef<number | null>(null);
  const preDictationVolumeRef = useRef<number | null>(null);
  const recordingWarningTimerRef = useRef<NodeJS.Timeout | null>(null);
  const recordingAutoStopTimerRef = useRef<NodeJS.Timeout | null>(null);
  const providerWarningTimerRef = useRef<NodeJS.Timeout | null>(null);
  const providerAutoStopTimerRef = useRef<NodeJS.Timeout | null>(null);
  const cancelPromptTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isStoppingRef = useRef(false);
  const isPausedRef = useRef(false);
  const phaseBookkeeperRef = useRef(createPhaseBookkeeper());
  const pipelineTraceRef = useRef<PipelineTrace | null>(null);
  // Last phase actually sent to the pill; drives the idle-reconciliation
  // heartbeat and keeps duplicate idle writes out of the pipe.
  const lastPhaseSentRef = useRef<OverlayPhase | null>(null);
  const previousStyleSwitchKeysRef = useRef<string[]>([]);
  const utteranceTonesRef = useRef(createUtteranceToneSnapshots());
  const [isStopping, setIsStopping] = useState(false);
  const assistantModeEnabled = useAppStore(getIsAssistantModeEnabled);

  const isManualStyling = useAppStore(
    (state) => getEffectiveStylingMode(state) === "manual",
  );
  const isActiveSession = useAppStore(
    (state) => state.activeRecordingMode !== null,
  );
  const activeRecordingMode = useAppStore((state) => state.activeRecordingMode);
  const keysHeld = useAppStore((state) => state.keysHeld);
  const assistantInputMode = useAppStore((state) => state.assistantInputMode);
  const additionalLanguageEntries = useAppStore(getAdditionalLanguageEntries);
  const switchToStyleEntries = useAppStore(getSwitchToStyleEntries);
  const inDictationStyleSwitchingEnabled = useAppStore(
    (state) => state.userPrefs?.inDictationStyleSwitchingEnabled ?? false,
  );
  const dictateCombos = useAppStore((state) =>
    getHotkeyCombosForAction(state, DICTATE_HOTKEY),
  );
  const hasPendingReview = useAppStore(
    (state) => state.pendingPillReview !== null,
  );
  const isDictationUnlocked = useAppStore(getIsDictationUnlocked);
  const isDictationInteractable =
    isDictationUnlocked && !isStopping && !hasPendingReview;
  const pillVisibility = useAppStore((state) =>
    getEffectivePillVisibility(state.userPrefs?.dictationPillVisibility),
  );

  /**
   * A pill set to "hidden" stays off-screen even while recording, so a
   * hotkey-started dictation would have no visual feedback. Revealing it for
   * the session (without touching the persisted preference) means the first
   * shortcut use after hiding brings the pill back; it hides again when idle.
   * Resolves once the visibility change has been applied, so callers can
   * start recording only after the pill is on screen.
   */
  const dictationControllerRef = useRef<ActivationController | null>(null);
  const voiceOriginRef = useRef(false);
  const takeVoiceActivatedRef = useRef(false);
  const takeActivationPhrasesRef = useRef<VoiceActivationPhrases | null>(null);
  const voiceKeepFromSampleRef = useRef<number | null>(null);
  const voiceTakeRefs = useMemo(
    () => ({ origin: voiceOriginRef, keepFromSample: voiceKeepFromSampleRef }),
    [],
  );
  const { cueRef: voiceActivationCueRef } = useVoiceActivationSubscription(
    dictationControllerRef,
    voiceTakeRefs,
  );

  const dictationController = useMemo(() => {
    const activation = bindRecordingActivation(
      async (claim) => {
        // The visual feedback preference belongs to a voice-activated start.
        // A manual hotkey always reveals the pill, as it did before voice
        // activation existed.
        if (voiceOriginRef.current) {
          await revealPillForVisualCue(revealPillForActivityIfHidden);
        } else {
          await revealPillForActivityIfHidden();
        }
        await startDictationRecording(claim);
      },
      () => recordingOperationRef.current,
      () => stopDictationRecording(),
    );
    return finalizeDictationActivation(activation);
  }, []);

  useEffect(() => {
    dictationControllerRef.current = dictationController;
    return () => {
      dictationControllerRef.current = null;
    };
  }, [dictationController]);

  const agentController = useMemo(() => {
    const activation = bindRecordingActivation(
      async (claim) => {
        await revealPillForActivityIfHidden();
        await startAgentRecording(claim);
      },
      () => recordingOperationRef.current,
      () => stopAgentRecording(),
    );
    return new ActivationController(activation.start, activation.stop);
  }, []);

  const additionalLanguageControllers = useMemo(
    () =>
      additionalLanguageEntries.map((entry) => {
        const activation = bindRecordingActivation(
          async (claim) => {
            await revealPillForActivityIfHidden();
            await startRecording(
              { mode: "dictate", language: entry.language },
              claim,
            );
          },
          () => recordingOperationRef.current,
          () => stopRecording(),
        );
        return {
          actionName: entry.actionName,
          controller: new ActivationController(
            activation.start,
            activation.stop,
          ),
        };
      }),
    [additionalLanguageEntries],
  );

  const systemVolumeDim = useMemo(
    () =>
      createSystemVolumeDim({
        preDimVolumeRef: preDictationVolumeRef,
        getDimLevel: () => getAppState().userPrefs?.dictationAudioDim ?? 1.0,
      }),
    [],
  );

  const activeRecordingClock = useMemo(() => new ActiveRecordingClock(), []);

  const clearUserRecordingTimers = useCallback(() => {
    if (recordingWarningTimerRef.current) {
      clearTimeout(recordingWarningTimerRef.current);
      recordingWarningTimerRef.current = null;
    }
    if (recordingAutoStopTimerRef.current) {
      clearTimeout(recordingAutoStopTimerRef.current);
      recordingAutoStopTimerRef.current = null;
    }
  }, []);

  const clearProviderRecordingTimers = useCallback(() => {
    if (providerWarningTimerRef.current) {
      clearTimeout(providerWarningTimerRef.current);
      providerWarningTimerRef.current = null;
    }
    if (providerAutoStopTimerRef.current) {
      clearTimeout(providerAutoStopTimerRef.current);
      providerAutoStopTimerRef.current = null;
    }
  }, []);

  const clearRecordingTimers = useCallback(() => {
    activeRecordingClock.reset();
    clearUserRecordingTimers();
    clearProviderRecordingTimers();
  }, [
    activeRecordingClock,
    clearProviderRecordingTimers,
    clearUserRecordingTimers,
  ]);

  useEffect(() => () => clearRecordingTimers(), [clearRecordingTimers]);

  useEffect(() => {
    return () => {
      // Invalidate the operation token first so an in-flight start tail cannot
      // arm timers or dim the volume after teardown.
      invalidateRecordingOperation();
      audioIntakeSubscriptionFailedRef.current = false;
      audioIntakeRef.current = null;
      providerStartupAbortControllerRef.current?.abort(
        new DOMException("Dictation view unmounted", "AbortError"),
      );
      providerStartupAbortControllerRef.current = null;
      providerStartupRef.current = null;
      systemVolumeDim.endRecording();
      releaseRecordingResources({
        audioChunkUnlistenRef,
        sessionRef,
        strategyRef,
      });
    };
  }, [invalidateRecordingOperation, systemVolumeDim]);

  const clearCancelPromptTimer = useCallback(() => {
    if (cancelPromptTimerRef.current) {
      clearTimeout(cancelPromptTimerRef.current);
      cancelPromptTimerRef.current = null;
    }
  }, []);

  const clearUtteranceToneSnapshots = useCallback(() => {
    utteranceTonesRef.current.clear();
  }, []);

  const clearRecordingState = useCallback(() => {
    isPausedRef.current = false;
    produceAppState((draft) => {
      draft.activeRecordingMode = null;
      draft.dictationLanguageOverride = null;
      draft.assistantInputMode = "voice";
    });
  }, []);

  const hardResetHotkeyState = useCallback(() => {
    dictationController.forceReset();
    agentController.forceReset();
    for (const { controller } of additionalLanguageControllers) {
      controller.forceReset();
    }

    produceAppState((draft) => {
      draft.keysHeld = [];
    });

    invoke("reset_key_listener_state").catch((error) =>
      getLogger().verbose(`Failed to reset key listener state: ${error}`),
    );
    resetHotkeyFilter();
  }, [additionalLanguageControllers, agentController, dictationController]);

  /**
   * Sends a phase to the pill with one immediate retry, and records it for
   * the reconciliation heartbeat. A failed pipe write must not leave the
   * pill stuck on a stale phase.
   */
  const sendPhaseToPill = useCallback(async (phase: OverlayPhase) => {
    lastPhaseSentRef.current = phase;
    if (phase === "idle") sendPillStageText(null);
    const bookkeeper = phaseBookkeeperRef.current;
    const seq = bookkeeper.issue();
    try {
      await invoke<void>("set_phase", { phase });
      bookkeeper.markSent(seq, phase);
    } catch (error) {
      getLogger().warning(
        `Failed to send phase ${phase} to pill: ${error}; retrying once`,
      );
      try {
        await invoke<void>("set_phase", { phase });
        bookkeeper.markSent(seq, phase);
      } catch (retryError) {
        getLogger().error(
          `Failed to send phase ${phase} to pill on retry: ${retryError}`,
        );
      }
    }
  }, []);

  // Idle-reconciliation heartbeat: if nothing is recording and the pill was
  // not last told to idle, re-send idle so a dropped phase IPC self-heals.
  useEffect(() => {
    if (!isMainWindow) return;
    const interval = setInterval(() => {
      const state = getAppState();
      if (state.activeRecordingMode !== null) {
        return;
      }
      if (phaseBookkeeperRef.current.getLastSent() === "idle") {
        return;
      }
      sendPhaseToPill("idle");
    }, PHASE_HEARTBEAT_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [sendPhaseToPill]);

  // Dictation backlog drain poll: while a session is active and there is a
  // non-empty backlog, periodically probe whether the user has focused an
  // editable target.  When they have, drain the full backlog once.
  // This covers the case where the user clicks an input while not speaking
  // (no interim segment fires to trigger the drain).
  useEffect(() => {
    if (!isMainWindow || !isActiveSession) return;
    const interval = setInterval(() => {
      const strategy = strategyRef.current;
      if (!(strategy instanceof DictationStrategy)) return;
      if (!hasDictationBacklog()) return;
      strategy.checkAndDrainBacklog().catch((error: unknown) => {
        getLogger().warning(`Backlog drain poll failed: ${error}`);
      });
    }, BACKLOG_DRAIN_POLL_MS);
    return () => clearInterval(interval);
  }, [isMainWindow, isActiveSession]);

  const abortRecording = useCallback(
    async (message?: AbortMessage, preserveConcurrentCapture = false) => {
      const ownedAudioChunkUnlisten = audioChunkUnlistenRef.current;
      // Invalidate the operation token first, so an in-flight start tail cannot
      // act on a recording that is over, and end the dim, so a volume write
      // already in flight cannot apply after this returns.
      invalidateRecordingOperation();
      audioIntakeSubscriptionFailedRef.current = false;
      audioIntakeRef.current = null;
      providerStartupAbortControllerRef.current?.abort(
        new DOMException("Dictation canceled", "AbortError"),
      );
      providerStartupAbortControllerRef.current = null;
      providerStartupRef.current = null;
      systemVolumeDim.endRecording();
      getLogger().info(
        `Aborting recording (hasSession=${!!sessionRef.current}, hasStrategy=${!!strategyRef.current}${message ? `, reason=${String(message.body).slice(0, 120)}` : ""})`,
      );
      clearRecordingTimers();
      clearCancelPromptTimer();
      hardResetHotkeyState();
      // Before the `sendPhaseToPill` await, and with no await of its own between
      // taking the claim and releasing the stream. See
      // `stopNativeRecordingForAbort` for the race that ordering closes: an abort
      // suspending on the pill let a rapid restart call `start_recording` against
      // a still-live stream, and neither the abort nor the superseded start then
      // stopped it, so the restart inherited the old capture.
      //
      // A second `stop_recording` can still arrive from the superseded start's own
      // cleanup. That is already tolerated: the invoke is caught and logged.
      const stopNative = abortRecordingIntake(
        audioChunkUnlistenRef,
        ownedAudioChunkUnlisten,
        nativeStartOwnerRef,
        preserveConcurrentCapture,
      );
      // Detach the old session before any IPC can suspend. A later recording
      // must never be cleaned up by the tail of this abort.
      const session = sessionRef.current;
      const strategy = strategyRef.current;
      strategyRef.current = null;
      sessionRef.current = null;
      clearUtteranceToneSnapshots();
      clearRecordingState();

      try {
        session?.cleanup();
      } catch (error) {
        getLogger().warning(`Session cleanup failed during abort: ${error}`);
      }
      let strategyCleanup: Promise<void> | undefined;
      try {
        strategyCleanup = strategy?.cleanup().catch((error) => {
          getLogger().warning(`Strategy cleanup failed during abort: ${error}`);
        });
      } catch (error) {
        getLogger().warning(`Strategy cleanup failed during abort: ${error}`);
      }
      await sendPhaseToPill("idle");
      await stopNative;
      await strategyCleanup;

      if (message) {
        playAlertSound();
        runToast(
          showToast({
            message: String(message.body),
            toastType: "error",
            duration: 8_000,
          }),
        );
      }
    },
    [
      clearCancelPromptTimer,
      clearRecordingState,
      clearRecordingTimers,
      clearUtteranceToneSnapshots,
      hardResetHotkeyState,
      invalidateRecordingOperation,
      sendPhaseToPill,
      systemVolumeDim,
      intl,
    ],
  );

  useEffect(() => {
    if (!isMainWindow) return;
    return subscribeRecordingAbortForClear(
      () => getAppState().activeRecordingMode !== null,
      () => abortRecording(),
    );
  }, [abortRecording, isMainWindow]);

  const captureStopRecordingInfo = useCallback(async (): Promise<{
    audio: StopRecordingResponse | null;
    context: Promise<StopContext>;
    createdAt: string;
    persistAllowedAtCapture: boolean;
  }> => {
    const persistAllowedAtCapture = isPersistenceAllowed();
    consumeActivationCue("stop", voiceActivationCueRef);
    getLogger().verbose("Invoking stop_recording and fetching a11y info");
    // Focus/app lookups (accessibility tree walk, icon extraction, app
    // target upsert) only feed post-processing and history, so they resolve
    // alongside transcription instead of gating the audio handoff.
    const context = Promise.all([
      invoke<TextFieldInfo>("get_text_field_info").catch((error) => {
        getLogger().verbose(`Failed to get text field info: ${error}`);
        return null;
      }),
      tryRegisterCurrentAppTarget().catch((error) => {
        getLogger().verbose(`Failed to get current app target: ${error}`);
        return null;
      }),
    ]).then(([a11yInfo, appTarget]) => ({ a11yInfo, appTarget }));

    const audio = await getLogger().stopwatch("stopRecording", async () => {
      try {
        const [, outAudio] = await Promise.all([
          sendPhaseToPill("loading"),
          invokeStopRecording(),
        ]);
        getLogger().verbose(
          `Recording stopped (samples=${outAudio?.samples?.length ?? 0})`,
        );
        // Native keeps what it captured when the device fails mid-recording and
        // flags the result. The samples are still worth transcribing, but the
        // user has to know the dictation was cut short instead of silently
        // receiving a truncated transcript.
        if (outAudio?.captureFailed && !outAudio.captureFault) {
          getLogger().warning(
            "Recording capture failed partway; transcribing the captured audio",
          );
          runToast(
            showToast({
              message: intl.formatMessage({
                defaultMessage:
                  "Recording failed partway. Transcribing what was captured.",
              }),
              toastType: "error",
              duration: 8_000,
            }),
          );
        }
        return { outAudio, createdAt: dayjs().toISOString() };
      } catch (error) {
        getLogger().error(`Failed to stop recording: ${error}`);
        runToast(
          showToast({
            message: intl.formatMessage({
              defaultMessage: "Failed to stop recording",
            }),
            toastType: "error",
            duration: 8_000,
          }),
        );
        return null;
      }
    });

    return {
      audio: audio?.outAudio ?? null,
      context,
      createdAt: audio?.createdAt ?? dayjs().toISOString(),
      persistAllowedAtCapture,
    };
  }, [intl, sendPhaseToPill]);

  const processFinalizedRecording = useCallback(
    ({
      audio,
      a11yInfo,
      appTarget,
      toneId,
      languageCode,
      rawTranscript,
      transcribeResult,
      createdAt,
      persistAllowedAtCapture,
    }: FinalizedRecording): Promise<RawStopResp> => {
      const session = sessionRef.current;
      const strategy = strategyRef.current;
      if (!session || !strategy) {
        getLogger().warning(
          `stopRecordingRaw: refs cleared (session=${!!session}, strategy=${!!strategy})`,
        );
        return Promise.resolve({ shouldContinue: false });
      }

      const persistReviewedTranscript = async ({
        transcript: reviewedTranscript,
        sanitizedTranscript: reviewedSanitizedTranscript,
        postProcessMetadata: reviewedPostProcessMetadata,
        postProcessWarnings: reviewedPostProcessWarnings,
      }: ReviewedTranscriptPersistenceInput): Promise<boolean> => {
        try {
          // Review Save must not sit behind a leftover background WAV: the
          // card is open and pending review already blocks a new take, so
          // start_recording cannot race this IPC. Snapshot now so the buffer
          // cannot alias if a background job is still draining.
          const stored = await storeTranscription({
            audio: snapshotStopRecordingAudio(audio),
            rawTranscript: rawTranscript ?? null,
            sanitizedTranscript: reviewedSanitizedTranscript,
            transcript: reviewedTranscript,
            transcriptionMetadata: transcribeResult.metadata,
            postProcessMetadata: reviewedPostProcessMetadata,
            warnings: [
              ...transcribeResult.warnings,
              ...reviewedPostProcessWarnings,
            ],
            remoteStatus: null,
            remoteDeviceId: null,
            createdAt,
            persistAllowedAtCapture,
            trace: pipelineTraceRef.current,
          });
          if (stored.transcription) {
            // The scheduler returns once its claim is written and the delivery
            // is timed, so waiting here only covers the durable marker.
            await scheduleAutomaticPostProcessEditRetry({
              transcription: stored.transcription,
              toneId,
              languageCode,
            });
            await surfacePersistedReviewInHistory();
            return true;
          }
        } catch (error) {
          getLogger().warning(
            `Could not store the reviewed transcript: ${error instanceof Error ? error.message : String(error)}`,
          );
        }

        await showToast({
          message: formatReviewPersistenceFailure(
            intl.formatMessage,
            getAppState().userPrefs?.incognitoModeEnabled === true,
          ),
          toastType: "error",
          duration: 8_000,
        });
        return false;
      };

      // Writes the History row with the same arguments the stop path would,
      // so the strategy can start it during delivery. No navigation here:
      // surfacing History belongs to the review's Open action alone.
      const persistTranscriptNow = ({
        transcript: nowTranscript,
        sanitizedTranscript: nowSanitizedTranscript,
        postProcessMetadata: nowPostProcessMetadata,
        postProcessWarnings: nowPostProcessWarnings,
      }: ReviewedTranscriptPersistenceInput) =>
        enqueueTranscriptionHistory(
          storeTranscription,
          {
            audio,
            rawTranscript: rawTranscript ?? null,
            sanitizedTranscript: nowSanitizedTranscript,
            transcript: nowTranscript,
            transcriptionMetadata: transcribeResult.metadata,
            postProcessMetadata: nowPostProcessMetadata,
            warnings: [...transcribeResult.warnings, ...nowPostProcessWarnings],
            remoteStatus: null,
            remoteDeviceId: null,
            trace: pipelineTraceRef.current,
            createdAt,
            persistAllowedAtCapture,
          },
          "concurrent transcription history",
        );

      return postProcessFinalizedTranscript({
        audio,
        a11yInfo,
        appTarget,
        toneId,
        languageCode,
        rawTranscript,
        transcribeResult,
        strategy,
        isAgentMode: getAppState().activeRecordingMode === "agent",
        handleTranscriptTimeoutMs: getMyUserPreferences(getAppState())
          ?.reviewBeforeInsert
          ? REVIEW_HANDLE_TRANSCRIPT_TIMEOUT_MS
          : HANDLE_TRANSCRIPT_TIMEOUT_MS,
        sendIdle: () => sendPhaseToPill("idle"),
        storeTranscriptionFn: storeTranscription,
        refreshMember,
        showToast,
        persistReviewedTranscript,
        persistTranscriptNow,
        trace: pipelineTraceRef.current,
        createdAt,
        persistAllowedAtCapture,
      });
    },
    [sendPhaseToPill],
  );

  const finalizeAndPostProcess = useCallback(
    async ({
      audio,
      context,
      createdAt,
      persistAllowedAtCapture,
      audioIntakeSubscriptionFailed,
      audioIntakeDiscontinuous,
      recordingSessionKind,
    }: {
      audio: StopRecordingResponse;
      context: Promise<StopContext>;
      createdAt: string;
      persistAllowedAtCapture: boolean;
      audioIntakeSubscriptionFailed: boolean;
      audioIntakeDiscontinuous: boolean;
      recordingSessionKind: TranscriptionSessionKind;
    }): Promise<RawStopResp> => {
      const preserveFailedRecording = (
        transcribeResult: TranscriptionSessionResult | undefined,
      ) => {
        const strategy = strategyRef.current;
        if (!strategy) return null;
        return handleEmptyTranscriptionResult({
          audio,
          transcribeResult,
          sessionKind: recordingSessionKind,
          audioIntakeSubscriptionFailed,
          audioIntakeDiscontinuous,
          strategy,
          formatMessage: intl.formatMessage,
          showToast,
          storeTranscriptionFn: storeTranscription,
          refreshMember,
          sendIdle: () => sendPhaseToPill("idle"),
          createdAt,
          persistAllowedAtCapture,
        });
      };
      if (
        recordingSessionKind === "live-streaming" &&
        audioIntakeDiscontinuous
      ) {
        // Do not wait for a broken live provider to finalize before preserving
        // the waveform: finalize can hang, reject, or return a plausible but
        // incomplete transcript. The caller tears the session down afterward.
        const preservation = preserveFailedRecording(undefined);
        if (preservation) await preservation;
        return { shouldContinue: false };
      }
      getLogger().info("Finalizing transcription session");
      // Capture the language before the stop path clears the recording state.
      // The delayed recovery pass must use the same language as this utterance,
      // not a preference the user may choose while it is waiting.
      const languageCode = getAppState().dictationLanguageOverride;
      // Transcription needs only the audio, so it starts before the focus
      // context and style persistence below instead of queueing behind them.
      const finalizeSession = sessionRef.current;
      const finalize = finalizeSession?.finalize(audio);
      const transcription = withTimeout(
        finalize ?? Promise.resolve().then(() => undefined),
        FINALIZE_TIMEOUT_MS,
        FINALIZE_TIMEOUT_LABEL,
        // Rejecting the race alone leaves the provider request, and any native
        // inference behind it, running with no owner. Cancelling the session
        // aborts the request so the sidecar can stop the work.
        () => finalizeSession?.cancel?.(),
      )
        .catch((error: unknown): TranscriptionSessionResult | undefined => {
          // The outer bound exists so a hung provider cannot block the stop path
          // forever. Losing the result with it is not acceptable: the captured
          // audio is complete, so the stop path keeps it and writes a row whose
          // warning names the timeout.
          if (!isFinalizeTimeoutError(error)) {
            throw error;
          }
          getLogger().error(
            "Finalize exceeded the outer bound; keeping the recording",
          );
          return finalizeTimeoutResult(FINALIZE_TIMEOUT_MS);
        })
        .catch((error: unknown): TranscriptionSessionResult | undefined => {
          // A provider or sidecar failure is not a reason to lose a recording the
          // user already made. The failed result flows into the empty-transcript
          // branch below, which keeps the audio with a warning that names it.
          getLogger().error(
            `stopRecordingRaw: transcription failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          return finalizeFailedResult(error);
        });

      const { a11yInfo, appTarget } = await context;
      trackAppUsed(appTarget?.name ?? "Unknown");

      if (appTarget) {
        // Awaited so a fast next dictation cannot read the stale app tone
        // and clobber the live selection the user just switched to.
        await saveManualStyleForApp(appTarget);
      }

      // Manual mode: ONE style applies to the whole utterance and the LATEST
      // selection while recording wins. The stop snapshot (captured in
      // stopRecording) is the authoritative style, so a mid-dictation switch
      // (pill / hotkey / Left-Right) restyles the ENTIRE final transcript,
      // not just the words spoken after the switch — and, because the switch
      // also persists the selection, it becomes the default for the next
      // recording. toneIdAtStart is only the last-resort fallback when the
      // stop snapshot was never taken. Automatic mode prefers the app-target
      // tone and falls back to the live selection when the app has none.
      // Streamed interim text is never restyled here — DictationStrategy
      // skips post-processing once segments are inserted.
      const utteranceTones = utteranceTonesRef.current.read();
      const toneId = getEffectiveToneIdAtFinalize({
        stylingMode: getEffectiveStylingMode(getAppState()),
        toneIdAtStart: utteranceTones.start,
        toneIdAtStop: utteranceTones.stop,
        liveSelectedToneId: getManuallySelectedToneId(getAppState()),
        appTargetToneId: appTarget?.toneId ?? null,
      });
      const finalizedResult = await transcription;
      markPipeline(pipelineTraceRef.current, "audioFinalized");
      if (!pipelineTraceRef.current?.marks.transcribed) {
        markPipeline(pipelineTraceRef.current, "transcribed");
      }
      const transcribeResult = takeVoiceActivatedRef.current
        ? trimVoiceActivatedResult(
            finalizedResult,
            takeActivationPhrasesRef.current,
          )
        : finalizedResult;
      const rawTranscript = transcribeResult?.rawTranscript;
      logFinalizedTranscript(rawTranscript, toneId, appTarget?.name);

      if (!rawTranscript || !transcribeResult) {
        const preservation = preserveFailedRecording(transcribeResult);
        if (preservation) await preservation;
        getLogger().warning(
          "stopRecordingRaw: no complete transcript from finalize",
        );
        return { shouldContinue: false };
      }

      return processFinalizedRecording({
        audio,
        a11yInfo,
        appTarget,
        toneId,
        languageCode,
        rawTranscript,
        transcribeResult,
        createdAt,
        persistAllowedAtCapture,
      });
    },
    [processFinalizedRecording, sendPhaseToPill],
  );

  const stopRecordingRaw = useCallback(async (): Promise<RawStopResp> => {
    const ownedAudioChunkUnlisten = audioChunkUnlistenRef.current;
    const ownedAudioIntake = audioIntakeRef.current;
    const pendingProviderStartup = providerStartupRef.current;
    const audioIntakeSubscriptionFailed =
      audioIntakeSubscriptionFailedRef.current;
    const recordingSessionKind = recordingSessionKindRef.current;
    getLogger().info("Stopping recording");
    clearRecordingTimers();
    // The recording is over from here, so the dim is ended now rather than after
    // transcription finishes below. A dim this recording started can still be in
    // flight: it reads the system volume and writes the dimmed one, and a stop
    // landing between the two has nothing to put back. Ending the dim here is
    // what makes that dim give up, so it cannot apply after the stop with no
    // restore following it.
    systemVolumeDim.endRecording();

    try {
      const { audio, context, createdAt, persistAllowedAtCapture } =
        await captureStopRecordingInfo();
      if (!audio) {
        getLogger().warning("stopRecordingRaw: no audio data received");
        return {
          shouldContinue: false,
          abortMessage: "No audio data received",
        };
      }
      warnOfShortCapture(intl, audio);
      if (pendingProviderStartup) {
        await pendingProviderStartup.promise;
      }
      const audioIntakeDiscontinuous = sealAndCheckLiveAudioDiscontinuity(
        recordingSessionKind,
        ownedAudioIntake,
        audio,
      );
      sendPillStageText(intl.formatMessage({ defaultMessage: "Transcribing" }));
      return await finalizeAndPostProcess({
        audio,
        context,
        createdAt,
        persistAllowedAtCapture,
        audioIntakeSubscriptionFailed,
        audioIntakeDiscontinuous,
        recordingSessionKind,
      });
    } catch (error) {
      const errorName = error instanceof Error ? ` [name=${error.name}]` : "";
      getLogger().error(`Error during stopRecording: ${error}${errorName}`);
      clearUtteranceToneSnapshots();
      return {
        shouldContinue: false,
        abortMessage: String(error),
      };
    } finally {
      releaseAudioIntake(audioChunkUnlistenRef, ownedAudioChunkUnlisten);
      if (audioIntakeRef.current === ownedAudioIntake) {
        audioIntakeRef.current = null;
      }
      audioIntakeSubscriptionFailedRef.current = false;
      // Phase convergence: every stop path (success, error, watchdog
      // timeout) must return the pill to idle.
      await sendPhaseToPill("idle");
    }
  }, [
    captureStopRecordingInfo,
    clearRecordingTimers,
    clearUtteranceToneSnapshots,
    finalizeAndPostProcess,
    sendPhaseToPill,
    systemVolumeDim,
    intl,
  ]);

  const stopRecording = useCallback(async () => {
    if (isStoppingRef.current) {
      getLogger().info("stopRecording skipped (already stopping)");
      return;
    }

    const hasOnboarded = getIsOnboarded(getAppState());
    if (hasOnboarded) {
      delayed(2000)
        .then(() => recordStreak())
        .catch(() => {});
    }

    getLogger().info("stopRecording entered");
    isStoppingRef.current = true;
    setIsStopping(true);
    pipelineTraceRef.current = startPipelineTrace();
    markPipeline(pipelineTraceRef.current, "stopped");
    sendPillStageText(
      intl.formatMessage({ defaultMessage: "Finalizing audio" }),
    );
    // Capture the live tone at stop: this is the style the whole utterance is
    // finalized with, so a mid-dictation style switch restyles the entire
    // transcript (and, being persisted, starts the next recording too).
    utteranceTonesRef.current.snapshotAtStop(
      getToneIdToUse(getAppState(), {
        currentAppToneId: null,
      }),
    );
    let persistTranscript: (() => Promise<void>) | undefined;
    try {
      const res: RawStopResp = await stopRecordingRaw().catch(
        (error): RawStopResp => {
          getLogger().error(
            `Error during stopRecording: ${error}${error instanceof Error ? ` [name=${error.name}, stack=${error.stack}]` : ""}`,
          );
          return {
            shouldContinue: false,
            abortMessage: String(error),
          };
        },
      );
      persistTranscript = res.persist;

      getLogger().info(
        `stopRecording result: shouldContinue=${res.shouldContinue}, abortMessage=${res.abortMessage ?? "none"}`,
      );
      if (!res.shouldContinue) {
        await abortRecording(
          res.abortMessage ? { body: res.abortMessage } : undefined,
        );
      }
    } finally {
      // Invalidate the operation token so an in-flight start tail can never arm
      // timers for this recording now that it has ended. The dim is not guarded
      // by this token: it retired at the top of `stopRecordingRaw`, where a stop
      // becomes a stop rather than waiting for transcription first.
      invalidateRecordingOperation();
      // Timers must be cleared even when the transcribe chain fails or the
      // watchdog fires, so no stale auto-stop can fire into the next session.
      clearRecordingTimers();
      hardResetHotkeyState();
      isStoppingRef.current = false;
      setIsStopping(false);
      // Finalize has already read the snapshots. Drop them so a later
      // session cannot inherit this utterance's tone if start is raced.
      clearUtteranceToneSnapshots();
    }
    // History persistence runs only now that the gate above is open. The pill
    // has shown idle since before storage began, so a start clicked during a
    // slow save must not sit behind the disk write and the DB insert. The
    // closure handles its own outcomes; the catch only keeps an unexpected
    // rejection from going unhandled.
    persistTranscript?.().catch((error: unknown) => {
      getLogger().error(
        `Deferred transcription persistence failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }, [
    abortRecording,
    clearRecordingTimers,
    clearUtteranceToneSnapshots,
    hardResetHotkeyState,
    invalidateRecordingOperation,
    stopRecordingRaw,
    setIsStopping,
    intl,
  ]);

  const startUserRecordingTimers = useCallback(() => {
    clearUserRecordingTimers();

    const state = getAppState();
    const preferences = getMyUserPreferences(state);
    const transcriptionPrefs = getTranscriptionPrefs(state);
    const dictationLimitMinutes = shouldEnableDictationLimit(
      transcriptionPrefs.mode,
    )
      ? getEffectiveDictationLimitMinutes(preferences)
      : DEFAULT_DICTATION_LIMIT_MINUTES;
    const { warningDurationMs, autoStopDurationMs } =
      getDictationRecordingTimerDurations(
        dictationLimitMinutes,
        activeRecordingClock.resume(),
      );

    if (warningDurationMs !== null) {
      recordingWarningTimerRef.current = setTimeout(() => {
        getLogger().warning(
          `Recording duration warning (${dictationLimitMinutes} min limit)`,
        );
        runToast(
          showToast({
            message: intl.formatMessage({
              defaultMessage: "Recording will stop in 60 seconds",
            }),
            toastType: "info",
            duration: 5_000,
          }),
        );
      }, warningDurationMs);
    }

    if (autoStopDurationMs !== null) {
      recordingAutoStopTimerRef.current = setTimeout(() => {
        getLogger().warning(
          `Recording auto-stopped (${dictationLimitMinutes} min limit)`,
        );
        runToast(
          showToast({
            message: intl.formatMessage({
              defaultMessage: "Recording stopped: duration limit reached",
            }),
            toastType: "info",
            duration: 5_000,
          }),
        );
        void stopRecording();
      }, autoStopDurationMs);
    }
  }, [activeRecordingClock, clearUserRecordingTimers, intl, stopRecording]);

  const startProviderRecordingTimers = useCallback(() => {
    clearProviderRecordingTimers();

    const providerLimitMs =
      sessionRef.current?.getMaximumRecordingDurationMs?.() ?? null;
    const { warningDurationMs, autoStopDurationMs } =
      getProviderRecordingTimerDurations(providerLimitMs);
    if (autoStopDurationMs === null) {
      return;
    }

    if (warningDurationMs !== null) {
      providerWarningTimerRef.current = setTimeout(() => {
        getLogger().warning(
          `Provider recording duration warning (${providerLimitMs} ms limit)`,
        );
        runToast(
          showToast({
            message: intl.formatMessage({
              defaultMessage:
                "Provider limit: recording will stop in 60 seconds",
            }),
            toastType: "info",
            duration: 5_000,
          }),
        );
      }, warningDurationMs);
    }
    providerAutoStopTimerRef.current = setTimeout(() => {
      getLogger().warning(
        `Recording auto-stopped at provider limit (${providerLimitMs} ms)`,
      );
      runToast(
        showToast({
          message: intl.formatMessage({
            defaultMessage:
              "Recording stopped: provider duration limit reached",
          }),
          toastType: "info",
          duration: 5_000,
        }),
      );
      void stopRecording();
    }, autoStopDurationMs);
  }, [clearProviderRecordingTimers, intl, stopRecording]);

  /**
   * Loads the app's manual style before the utterance is seeded, when the
   * preference allows it.
   *
   * Returns false when a newer start or an abort took over while the load was in
   * flight, which is the caller's signal to stop: continuing would seed a tone
   * snapshot for a recording that is no longer current.
   */
  const prepareAutoStyle = useCallback(
    async (
      mode: RecordingMode,
      state: ReturnType<typeof getAppState>,
      attempt: number,
    ): Promise<boolean> => {
      if (
        mode !== "dictate" ||
        state.onboarding.dictationOverrideEnabled ||
        state.local.disableAutoStyleLoading
      ) {
        return true;
      }
      await loadManualStyleForCurrentApp();
      if (recordingOperationRef.current !== attempt) {
        getLogger().warning(
          "Recording start was aborted or replaced while loading the style",
        );
        return false;
      }
      return true;
    },
    [],
  );

  /**
   * Unwinds a start that threw.
   *
   * Extracted from `startRecording` because this block is almost entirely
   * branches, and inlining it here was what pushed the function over the
   * cognitive-complexity limit. The behaviour is unchanged.
   */
  const handleStartFailure = useCallback(
    (
      error: unknown,
      activeSession: TranscriptionSession | null,
      operationId: number,
    ): void => {
      if (operationId !== recordingOperationRef.current) {
        getLogger().warning(
          "Start failed after a newer recording took over; ignoring stale failure",
        );
        activeSession?.cleanup();
        return;
      }
      getLogger().error(`Failed to start recording: ${error}`);

      activeSession?.cleanup();
      if (sessionRef.current === activeSession) {
        sessionRef.current = null;
        strategyRef.current = null;
      }
      clearRecordingState();
      abortRecording(
        undefined,
        activeSession === null || error instanceof ActiveRecordingError,
      ).catch(() => {
        getLogger().warning("Could not finish aborting the failed start");
      });

      hardResetHotkeyState();
      clearRecordingTimers();

      // An unconfirmed ALSA release needs an app restart, not a retry. The
      // native message already says so; surface it instead of the generic
      // failure so the user knows what to do.
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      const needsRestart = errorMessage.includes("restart MausVoice");
      runToast(
        showToast({
          message: needsRestart
            ? intl.formatMessage({
                defaultMessage: "Please restart MausVoice to continue",
              })
            : intl.formatMessage({
                defaultMessage: "Recording failed",
              }),
          toastType: "error",
          duration: 8_000,
        }),
      );
    },
    [
      abortRecording,
      clearRecordingState,
      clearRecordingTimers,
      hardResetHotkeyState,
    ],
  );

  // Extracted from `startRecording`: the mode-based tracking conditionals
  // counted against its cognitive complexity. Both branches are independent
  // side effects, so a helper keeps the intent clear without nesting.
  const trackStartByMode = (
    mode: RecordingMode,
    requestedLanguage: string | null | undefined,
  ) => {
    if (mode === "agent") {
      trackAgentStart();
    } else if (!requestedLanguage) {
      trackDictationStart();
    }
  };

  // Extracted from `startRecording`: the pre-capture hook is optional and
  // may throw; the guard must not abort the recording. Isolating it keeps
  // the try/catch out of the main start flow's complexity budget.
  const runPreCaptureSetup = async (session: TranscriptionSession) => {
    try {
      await session.onBeforeRecordingStart?.();
    } catch (error) {
      getLogger().warning(
        `Pre-capture session setup failed, continuing without it: ${error}`,
      );
    }
  };

  const NO_VOICE_TAKE: {
    activated: boolean;
    keepFromSample: number | null;
  } = {
    activated: false,
    keepFromSample: null,
  };

  const startRecording = useCallback(
    async (
      {
        mode,
        language: requestedLanguage,
      }: { mode: RecordingMode; language?: string | null },
      claim: (operation: number) => void,
      voiceTake: {
        activated: boolean;
        keepFromSample: number | null;
      } = NO_VOICE_TAKE,
    ) => {
      const keepFromSample = voiceTake.keepFromSample;
      const voiceActivated = voiceTake.activated;
      const state = getAppState();
      const activationPreferences = getMyUserPreferences(state);
      const activationPhrases = voiceActivated
        ? {
            startPhrase: effectiveVoiceActivationStartPhrase(
              activationPreferences?.voiceActivationStartPhrase,
            ),
            stopPhrase: effectiveVoiceActivationStopPhrase(
              activationPreferences?.voiceActivationStopPhrase,
            ),
          }
        : null;
      assertDictationStartAvailable(
        hasActiveTakeRef.current,
        isStoppingRef.current,
        { current: state.activeRecordingMode, requested: mode },
      );
      // Assign only once admission succeeds. A competing start that the guard
      // rejects (for example an additional-language hotkey passing NO_VOICE_TAKE)
      // must not clear the active take's voice origin and phrases, or its final
      // phrase trim would be skipped and the stop command kept in the transcript.
      takeVoiceActivatedRef.current = voiceActivated;
      takeActivationPhrasesRef.current = activationPhrases;
      const clearGeneration = getLocalDataClearGeneration();
      const operationId = ++recordingOperationRef.current;
      hasActiveTakeRef.current = true;
      let activeSession: TranscriptionSession | null = null;
      try {
        claim(operationId);
        audioIntakeSubscriptionFailedRef.current = false;
        audioIntakeRef.current = null;
        const language = resolveDictationLanguage(requestedLanguage, state);
        produceAppState((draft) => {
          draft.activeRecordingMode = mode;
          draft.dictationLanguageOverride = language;
          if (mode === "agent") draft.assistantInputMode = "voice";
          else if (!requestedLanguage) draft.local.lastDictatedAt = Date.now();
        });
        trackStartByMode(mode, requestedLanguage);

        const strategy = resolveRecordingStrategy(mode, strategyRef.current);

        const validationError = strategy.validateAvailability();
        if (validationError) {
          await abortRecording(
            {
              title: validationError.title,
              body: validationError.body,
            },
            true,
          );
          return;
        }

        // Extracted with the rest of the start-failure handling: another nested
        // branch set that was counting against `startRecording`'s cognitive
        // complexity. False means a newer start took over while the style loaded,
        // so the caller must stop.
        if (
          !isStartStillValidAfterStyleLoad(
            await prepareAutoStyle(mode, state, operationId),
            operationId,
            recordingOperationRef.current,
            clearGeneration,
          )
        ) {
          // Only release the take claim if this operation still owns it. A
          // newer start has already claimed the next operation; clearing
          // here would unblock a competing start mid-take.
          if (recordingOperationRef.current === operationId) {
            invalidateRecordingOperation();
          }
          return;
        }

        // Seed the start snapshot after app-based style load. It is the
        // fallback style for the utterance; the snapshot taken at stop (which
        // includes any mid-dictation switch) is the authoritative one.
        utteranceTonesRef.current.seed(
          getToneIdToUse(getAppState(), {
            currentAppToneId: null,
          }),
        );

        const preferredMicrophone = getMyPreferredMicrophone(state);
        const transcriptPrefs = getTranscriptionPrefs(state);
        getLogger().info(`Transcription prefs: mode=${transcriptPrefs.mode}`);
        let chunkAdmission: AudioChunkAdmission | null = null;
        const getChunkAdmission = () => chunkAdmission;
        const session = createTranscriptionSession(
          transcriptPrefs,
          getChunkAdmission,
          voiceActivated,
          activationPhrases,
        );
        activeSession = session;
        getLogger().info(
          `Created transcription session: ${session.constructor.name}`,
        );

        let audioForwardingReady = false;
        const isCurrentStart = () =>
          attemptSurvivedNoClear(clearGeneration) &&
          isRecordingStartCurrent(
            operationId,
            recordingOperationRef.current,
            session,
            sessionRef.current,
            strategy,
            strategyRef.current,
          );
        sessionRef.current = session;
        strategyRef.current = strategy;

        const intake = await attachSessionAudioIntake(
          session,
          isCurrentStart,
          () => audioForwardingReady,
          (droppedSamples) => {
            getLogger().warning(
              `[Dictation] Startup audio buffer overflowed; dropped ${droppedSamples} samples`,
            );
          },
          getChunkAdmission,
        );
        const startupAudioBuffer = intake.buffer;
        if (!intake.current) {
          session.cleanup();
          return;
        }
        audioIntakeSubscriptionFailedRef.current = intake.subscriptionFailed;
        audioIntakeRef.current = intake;
        // The stop path passes both values to the empty-result handler, which
        // decides whether a lost subscription is a live-provider failure
        // (live-streaming kind) or only lost pause pretranscription
        // (batch/after-stop/local kinds still transcribe the recording).
        recordingSessionKindRef.current = resolveTranscriptionSessionKind({
          mode: transcriptPrefs.mode,
          provider: getSessionProvider(transcriptPrefs),
        });
        releaseAudioIntake(audioChunkUnlistenRef);
        audioChunkUnlistenRef.current = intake.unlisten;

        consumeActivationCue("start", voiceActivationCueRef);
        if (session.supportsStreaming()) {
          session.setInterimResultCallback(
            createCurrentSegmentGuard(
              operationId,
              () => recordingOperationRef.current,
              (segment) => {
                if (
                  shouldForwardInterimSegment(
                    recordingSessionKindRef.current,
                    intake.hasDiscontinuity(),
                  )
                ) {
                  strategy.handleInterimSegment(segment);
                }
              },
            ),
          );
        }

        await strategy.onBeforeStart();
        if (!isCurrentStart()) {
          session.cleanup();
          return;
        }

        getLogger().info(
          `Starting recording (mic=${preferredMicrophone ?? "default"})`,
        );
        isPausedRef.current = false;
        nativeStartOwnerRef.current = operationId;
        // Give the session its audio_chunk subscription before the microphone
        // opens. Tauri does not replay events, so anything captured while the
        // sidecar is still loading would otherwise be lost, which is the first
        // words of the dictation. A session that takes no live audio resolves
        // immediately. If a live subscription fails, keep native capture running:
        // local/after-stop sessions can transcribe the full recording, while a
        // live provider may return empty and the failure handler retains the
        // captured audio for retry when strategy and persistence policy allow.
        //
        // The catch is what makes that last sentence true. The hook is optional
        // and newly added to the interface, so an implementation is free to
        // throw from it; without a guard here that rejection landed in the outer
        // catch, which aborted the recording and showed "Recording failed" for a
        // start that had not begun. It only behaved because the one local
        // implementation happens to swallow its own errors.
        await runPreCaptureSetup(session);
        if (!isCurrentStart()) {
          session.cleanup();
          return;
        }
        const [, startRecordingResult] = await Promise.all([
          strategy.setPhase("recording"),
          settleRecordingStart(
            invokeGuardedRecordingStart(preferredMicrophone, {
              onAdmission: (handle) => {
                chunkAdmission = handle;
              },
              ...(keepFromSample != null ? { keepFromSample } : {}),
            }).then((result) => {
              // Track the admission before anything can abort this start, so a
              // stop that lands now addresses the stream this start opened.
              trackNativeStartHandle(
                nativeStartOwnerRef,
                operationId,
                result.handle,
              );
              return result;
            }),
            isCurrentStart,
            startProviderRecordingTimers,
            () => stopOwnedNativeStart(nativeStartOwnerRef, operationId),
          ),
        ]);

        const sampleRate = startRecordingResult.sampleRate;
        startupAudioBuffer.setSampleRate(sampleRate);
        getLogger().verbose(`Recording started (sampleRate=${sampleRate})`);

        // A stop/abort can arrive while `start_recording` is still opening
        // the mic (WASAPI init can take >1s on loaded machines).
        // `abortRecording` nulls the refs, so require the refs to still match
        // this invocation's session before continuing. Reading and invoking a
        // nullable current ref here previously crashed when the user stopped
        // mid-initialization.
        if (!isCurrentStart()) {
          getLogger().warning(
            "Recording start raced an abort or replacement; stopping the stale native stream",
          );
          await stopOwnedNativeStart(nativeStartOwnerRef, operationId);
          return;
        }
        commitNativeStart(nativeStartOwnerRef, operationId);
        const startedSession = session;
        const sessionKind = resolveTranscriptionSessionKind({
          mode: transcriptPrefs.mode,
          provider: getSessionProvider(transcriptPrefs),
        });
        const cleanupStartedSession = () => {
          try {
            startedSession.cleanup();
          } catch (error) {
            getLogger().warning(
              `Session cleanup failed after startup: ${error}`,
            );
          }
        };
        const replayStartupAudio = () => {
          startupAudioBuffer.setSink(intake.forward);
          startupAudioBuffer.replay();
          startupAudioBuffer.reset();
          audioForwardingReady = true;
        };
        const startActiveRecordingEffects = () => {
          startUserRecordingTimers();
          void systemVolumeDim.dim(operationId);
        };

        // Extracted to a nested helper: the live-streaming startup path has
        // enough nested conditionals that keeping it inline pushes
        // `startRecording` past SonarCloud's cognitive-complexity limit.
        const startLiveStreamingStart = () => {
          const controller = new AbortController();
          providerStartupAbortControllerRef.current = controller;
          const startupPromise = startLiveProviderRecording({
            operationId,
            session: startedSession,
            sampleRate,
            controller,
            isCurrentStart,
            cleanupStartedSession,
            replayStartupAudio,
            onStartupAudioDiscarded: () => {
              startupAudioBuffer.reset();
              audioForwardingReady = true;
            },
            isStopping: () => isStoppingRef.current,
            sendPillStageText,
            stopRecording,
            providerStartupRef,
            providerStartupAbortControllerRef,
          });
          providerStartupRef.current = {
            operationId,
            promise: startupPromise,
          };
          sendPillStageText(
            intl.formatMessage({ defaultMessage: "Connecting" }),
          );
          startActiveRecordingEffects();
        };

        if (sessionKind === "live-streaming") {
          startLiveStreamingStart();
          return;
        }

        await startedSession.onRecordingStart(sampleRate);

        if (!isCurrentStart()) {
          getLogger().warning(
            "Session was aborted while starting; skipping timers",
          );
          cleanupStartedSession();
          return;
        }

        replayStartupAudio();
        startActiveRecordingEffects();
      } catch (error) {
        handleStartFailure(error, activeSession, operationId);
      }
    },
    [
      abortRecording,
      clearRecordingState,
      clearRecordingTimers,
      handleStartFailure,
      prepareAutoStyle,
      hardResetHotkeyState,
      intl,
      stopRecording,
      startProviderRecordingTimers,
      startUserRecordingTimers,
      systemVolumeDim,
    ],
  );

  const startDictationRecording = useCallback(
    async (claim: (operation: number) => void) => {
      // Consume the wake boundary and origin once at entry, so a rejected start
      // cannot leave them for a later manual start to inherit.
      const voiceTake = {
        activated: voiceOriginRef.current,
        keepFromSample: voiceKeepFromSampleRef.current,
      };
      voiceOriginRef.current = false;
      voiceKeepFromSampleRef.current = null;
      const state = getAppState();
      if (!getIsDictationUnlocked(state)) {
        getLogger().verbose("Dictation not unlocked, ignoring start");
        return;
      }
      if (state.pendingPillReview !== null) {
        getLogger().info("Dictation blocked: review is pending");
        playAlertSound();
        return;
      }

      getLogger().info("Starting dictation recording");
      await startRecording({ mode: "dictate" }, claim, voiceTake);
    },
    [startRecording],
  );

  const stopDictationRecording = useCallback(async () => {
    getLogger().info("Stopping dictation recording");
    await stopRecording();
  }, [stopRecording]);

  const startAgentRecording = useCallback(
    async (claim: (operation: number) => void) => {
      const state = getAppState();
      if (!getIsDictationUnlocked(state)) {
        getLogger().verbose("Dictation not unlocked, ignoring agent start");
        return;
      }
      if (state.pendingPillReview !== null) {
        getLogger().info("Agent start blocked: review is pending");
        playAlertSound();
        return;
      }

      getLogger().info("Starting agent recording");
      await startRecording({ mode: "agent" }, claim);
    },
    [startRecording],
  );

  const stopAgentRecording = useCallback(async () => {
    getLogger().info("Stopping agent recording");
    await stopRecording();
  }, [stopRecording]);

  const handleSwitchWritingStyleForward = useCallback(
    () =>
      applyInDictationStyleSwitch({ channel: "cycle-hotkey", direction: 1 }),
    [],
  );

  const handleSwitchWritingStyleBackward = useCallback(
    () =>
      applyInDictationStyleSwitch({ channel: "cycle-hotkey", direction: -1 }),
    [],
  );

  const promptCancelTranscription = useCallback(() => {
    if (cancelPromptTimerRef.current) {
      clearCancelPromptTimer();
      runToast(dismissToast());
      void abortRecording();
      return;
    }

    const CANCEL_PROMPT_DURATION = 5_000;
    cancelPromptTimerRef.current = setTimeout(() => {
      cancelPromptTimerRef.current = null;
    }, CANCEL_PROMPT_DURATION);

    // Only a live-streaming provider already holds the audio at this point, so
    // only that case changes the wording. A batch provider uploads after
    // recording stops and local mode never leaves the machine, so both keep the
    // original prompt rather than claim something was sent.
    void showToast({
      message: getCancelTranscriptPromptMessage(
        getTranscriptionAudioDisclosure(getAppState()),
        intl,
      ),
      toastType: "info",
      action: "confirm_cancel_transcription",
      duration: CANCEL_PROMPT_DURATION,
    }).catch((error) => {
      getLogger().error(`Failed to show cancel transcription toast: ${error}`);
    });
  }, [intl]);

  useEffect(() => {
    const previous = new Set(
      previousStyleSwitchKeysRef.current.map((key) => key.toLowerCase()),
    );
    const current = new Set(keysHeld.map((key) => key.toLowerCase()));
    // Combos are subscribed via `dictateCombos` so we don't rebuild them
    // on every keysHeld change. While dictation is active and the
    // activation key is held, Left/Right cycles the writing style.
    const activationHeld = isActivationComboHeld(dictateCombos, current);
    const newlyPressed = resolveNewlyPressedDictationArrow(current, previous);
    const arrowDirection = resolveInDictationArrowStyleSwitch({
      enabled: inDictationStyleSwitchingEnabled,
      isMainWindow,
      isActiveDictateSession:
        isActiveSession && activeRecordingMode === "dictate",
      isManualStyling,
      activationHeld,
      newlyPressed,
    });
    if (arrowDirection === "forward") {
      void applyInDictationStyleSwitch({ channel: "arrows", direction: 1 });
    } else if (arrowDirection === "backward") {
      void applyInDictationStyleSwitch({ channel: "arrows", direction: -1 });
    }

    previousStyleSwitchKeysRef.current = keysHeld;
  }, [
    // `previousStyleSwitchKeysRef` is intentionally excluded: it is a
    // mutation-based snapshot of the prior `keysHeld` updated at the end of this
    // effect, so including it would trigger a render loop.
    activeRecordingMode,
    dictateCombos,
    inDictationStyleSwitchingEnabled,
    isActiveSession,
    isMainWindow,
    isManualStyling,
    keysHeld,
  ]);

  useHotkeyFireMany({
    actions: switchToStyleEntries.map((entry) => ({
      actionName: entry.actionName,
      onFire: () => {
        void applyInDictationStyleSwitch({
          channel: "hotkey",
          toneId: entry.toneId,
        });
      },
    })),
    isDisabled: !isDictationUnlocked || !isMainWindow,
  });

  useHotkeyFire({
    actionName: SWITCH_WRITING_STYLE_FORWARD_HOTKEY,
    isDisabled: !isActiveSession || !isManualStyling || !isMainWindow,
    onFire: handleSwitchWritingStyleForward,
  });

  useHotkeyFire({
    actionName: SWITCH_WRITING_STYLE_BACKWARD_HOTKEY,
    isDisabled: !isActiveSession || !isManualStyling || !isMainWindow,
    onFire: handleSwitchWritingStyleBackward,
  });

  useHotkeyHold({
    actionName: DICTATE_HOTKEY,
    isDisabled:
      !isDictationInteractable ||
      activeRecordingMode === "agent" ||
      !isMainWindow,
    controller: dictationController,
    // Only the two style-switch arrows may be held in addition to the
    // activation key, and only after dictation is already active. This keeps
    // Fn+any-key from becoming an accidental hold-to-talk gesture.
    allowedAdditionalKeys:
      inDictationStyleSwitchingEnabled &&
      isManualStyling &&
      activeRecordingMode === "dictate"
        ? IN_DICTATION_STYLE_KEYS
        : undefined,
  });

  useHotkeyHold({
    actionName: AGENT_DICTATE_HOTKEY,
    isDisabled:
      !isDictationInteractable ||
      !assistantModeEnabled ||
      activeRecordingMode === "dictate" ||
      !isMainWindow,
    controller: agentController,
  });

  useHotkeyFire({
    actionName: CANCEL_TRANSCRIPTION_HOTKEY,
    isDisabled: !isActiveSession || !isMainWindow,
    onFire: promptCancelTranscription,
  });

  useHotkeyHoldMany({
    isDisabled:
      !isDictationInteractable ||
      activeRecordingMode === "agent" ||
      !isMainWindow,
    actions: additionalLanguageControllers,
  });

  // Native combo sync lives in AppSideEffects: it subscribes to every
  // grab-relevant input (session state, styling mode, unlock state, hotkey
  // map, strategy) and repushes on any change, so a per-component effect keyed
  // to just recording/styling state can't leave the listener stale.

  const openPillConversation = useCallback(
    (conversationId?: string, isPendingPasteReview = false) =>
      openPillConversationImpl(
        conversationId,
        isPendingPasteReview,
        intl,
        abortRecording,
      ),
    [abortRecording, intl],
  );

  useTauriListen<void>("assistant-mode-close", async () => {
    if (!isMainWindow) return;
    await abortRecording();
  });

  useTauriListen<void>("assistant-enable-type-mode", () => {
    if (!isMainWindow) return;
    getLogger().info("Switching to type mode");

    // Stop the microphone/transcription without tearing down the assistant panel.
    const hadTake = hasActiveTakeRef.current;
    invalidateRecordingOperation();
    audioIntakeSubscriptionFailedRef.current = false;
    audioIntakeRef.current = null;
    providerStartupAbortControllerRef.current?.abort(
      new DOMException("Switched to text mode", "AbortError"),
    );
    providerStartupAbortControllerRef.current = null;
    providerStartupRef.current = null;
    systemVolumeDim.endRecording();
    clearRecordingTimers();
    hardResetHotkeyState();
    releaseAudioIntake(audioChunkUnlistenRef);
    void sendPhaseToPill("idle");
    if (hadTake) {
      void abortRecordingIntake(
        audioChunkUnlistenRef,
        audioChunkUnlistenRef.current,
        nativeStartOwnerRef,
      );
    }
    sessionRef.current?.cleanup();
    sessionRef.current = null;
    clearUtteranceToneSnapshots();

    produceAppState((draft) => {
      draft.assistantInputMode = "type";
    });
  });

  useTauriListen<{ text: string }>(
    "assistant-typed-message",
    async (payload) => {
      if (!isMainWindow) return;
      const { text } = payload;
      if (!text.trim()) return;

      let conversationId = getAppState().pillConversationId;
      if (!conversationId) {
        const now = new Date().toISOString();
        const conversation = await createConversation({
          id: createId(),
          title: intl.formatMessage({
            defaultMessage: "New conversation",
          }),
          createdAt: now,
          updatedAt: now,
        });
        conversationId = conversation.id;
        produceAppState((draft) => {
          draft.pillConversationId = conversation.id;
        });
      }

      getLogger().info(`Sending typed message (${text.length} chars)`);
      sendChatMessage(conversationId, text).catch((error) => {
        getLogger().error(`Failed to send typed message: ${error}`);
      });
    },
  );

  useTauriListen<{
    conversationId: string;
    pendingPasteReview?: boolean;
  }>("open-pill-conversation", (payload) => {
    if (!isMainWindow) return;
    openPillConversation(
      payload.conversationId,
      payload.pendingPasteReview === true,
    ).catch(reportConversationOpenFailure);
  });

  useHotkeyFire({
    actionName: OPEN_CHAT_HOTKEY,
    isDisabled: !isMainWindow,
    // `onFire` is typed `() => void` and `desktop-utils/src/hotkey.ts` calls it
    // bare (`onFire?.()` at :332 and :342), so handing it an async function
    // discards the promise with nobody to catch a rejection. That is the third
    // discard path on this function, and the one my previous commit named while
    // leaving it in place. Wrapping here rather than in the shared hotkey helper
    // keeps the fix local to a caller that has a logger, and keeps every other
    // `onFire` caller untouched.
    //
    // With assistant mode off there is no conversation to open, so the key
    // opens the switch instead of a chat window the person cannot use. Same
    // class as the Help page's action (issue #355): an assistant entry point
    // that fired while the feature was off. Only this key is routed: the
    // assistant hold key above stays disabled, because a hold that opens a
    // settings page mid-gesture would be a worse surprise than a key that does
    // nothing, and its row now says which switch it needs.
    onFire: () =>
      withAssistantMode(
        assistantModeEnabled,
        () => {
          void openPillConversation().catch(reportConversationOpenFailure);
        },
        // Opening the chat window is also what ends an in-flight recording, so
        // the off-path has to do it too. Otherwise the key navigates to a
        // settings page while the pill keeps recording, which is a state the
        // person cannot see and did not ask for.
        () => {
          void abortRecording().catch((error: unknown) => {
            getLogger().error(
              `Failed to abort the recording before opening assistant mode settings: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
        },
      ),
  });

  const getRecordingControlTarget = useCallback(() => {
    const session = sessionRef.current;
    const strategy = strategyRef.current;
    if (!session || !strategy || isStoppingRef.current) return null;
    const operation = recordingOperationRef.current;
    const isCurrent = () =>
      !isStoppingRef.current &&
      operation === recordingOperationRef.current &&
      session === sessionRef.current &&
      strategy === strategyRef.current;
    return { strategy, isCurrent };
  }, []);

  const pauseDictation = useCallback(async () => {
    const target = getRecordingControlTarget();
    if (
      !target ||
      isPausedRef.current ||
      getAppState().activeRecordingMode === null
    ) {
      return;
    }
    try {
      getLogger().info("Pausing dictation");
      await runCurrentRecordingControl(
        pauseNativeRecording,
        target.isCurrent,
        async () => {
          isPausedRef.current = true;
          // User timers measure active audio; provider hard limits are wall-clock.
          activeRecordingClock.pause();
          clearUserRecordingTimers();
          await target.strategy.setPhase("paused");
          if (!target.isCurrent()) return;
          runToast(
            showToast({
              message: intl.formatMessage({
                defaultMessage: "Dictation paused",
              }),
              toastType: "info",
              duration: 2_000,
            }),
          );
        },
      );
    } catch (error) {
      getLogger().error(`Failed to pause dictation: ${error}`);
    }
  }, [
    activeRecordingClock,
    clearUserRecordingTimers,
    getRecordingControlTarget,
    intl,
  ]);

  const resumeDictation = useCallback(async () => {
    const target = getRecordingControlTarget();
    if (!target || !isPausedRef.current) return;
    try {
      getLogger().info("Resuming dictation");
      await runCurrentRecordingControl(
        resumeNativeRecording,
        target.isCurrent,
        async () => {
          isPausedRef.current = false;
          startUserRecordingTimers();
          await target.strategy.setPhase("recording");
        },
      );
    } catch (error) {
      getLogger().error(`Failed to resume dictation: ${error}`);
      runToast(
        showToast({
          message: intl.formatMessage({
            defaultMessage: "Could not resume dictation",
          }),
          toastType: "error",
          duration: 5_000,
        }),
      );
    }
  }, [getRecordingControlTarget, intl, startUserRecordingTimers]);

  useTauriListen<void>("cancel-dictation", () => {
    if (!isMainWindow) return;
    void abortRecording();
  });

  useTauriListen<void>("pause-dictation", () => {
    if (!isMainWindow) return;
    void pauseDictation();
  });

  useTauriListen<void>("resume-dictation", () => {
    if (!isMainWindow) return;
    logResumeFailure(resumeDictation());
  });

  useToastAction(async (payload) => {
    if (payload.action === "confirm_cancel_transcription") {
      if (!isMainWindow) return;
      await abortRecording();
    }
  });

  useTauriListen<void>("on-click-dictate", () => {
    const intent = resolvePillBodyClickIntent({
      isMainWindow,
      isDictationInteractable,
      isPaused: isPausedRef.current,
    });
    if (intent === "resume") {
      logResumeFailure(resumeDictation());
      return;
    }
    if (intent === "toggle") {
      debouncedToggle("dictation", dictationController);
    }
  });

  useTauriListen<void>("on-click-agent-talk", () => {
    if (isMainWindow && isDictationInteractable) {
      debouncedToggle("agent", agentController);
    }
  });

  useTauriListen<void>("tone-switch-forward", () => {
    if (!isMainWindow) return;
    void applyInDictationStyleSwitch({ channel: "pill", direction: 1 });
  });

  useTauriListen<void>("tone-switch-backward", () => {
    if (!isMainWindow) return;
    void applyInDictationStyleSwitch({ channel: "pill", direction: -1 });
  });

  useTauriListen<OverlayResolvePermissionPayload>(
    "overlay-resolve-permission",
    (payload) => {
      if (!isMainWindow) return;
      if (payload.alwaysAllow) {
        const permission =
          getAppState().toolPermissionById[payload.permissionId];
        if (permission) {
          setToolAlwaysAllow({
            toolId: permission.toolId,
            params: permission.params,
            allowed: true,
            scope: `conversation:${permission.conversationId}`,
          });
        }
      }
      resolveToolPermission(payload.permissionId, payload.status);
    },
  );

  useEffect(() => {
    if (!isMainWindow) return;
    invoke("set_pill_visibility", { visibility: pillVisibility }).catch(
      console.error,
    );
  }, [pillVisibility]);

  const pillHasContent = useAppStore((state) => {
    if (!state.pillConversationId) return false;
    const ids =
      state.chatMessageIdsByConversationId[state.pillConversationId] ?? [];
    if (ids.length > 0) return true;
    return Object.values(state.toolPermissionById).some(
      (p) =>
        p.conversationId === state.pillConversationId && p.status === "pending",
    );
  });

  useEffect(() => {
    if (!isMainWindow) return;
    const size = resolvePillWindowSize({
      hasPendingReview,
      isAgentRecording: activeRecordingMode === "agent",
      isAssistantTyping: assistantInputMode === "type",
      pillHasContent,
    });
    invoke("set_pill_window_size", { size }).catch(console.error);
  }, [
    activeRecordingMode,
    pillHasContent,
    assistantInputMode,
    hasPendingReview,
  ]);

  // Sync style info to native GTK4 pill
  const pillStyleCount = useAppStore((state) => {
    if (getEffectiveStylingMode(state) !== "manual") return 0;
    return getActiveManualToneIds(state).length;
  });
  const pillStyleName = useAppStore((state) => {
    const toneId = getManuallySelectedToneId(state);
    return getToneById(state, toneId)?.name ?? "-";
  });

  useEffect(() => {
    if (!isMainWindow) return;
    invoke("notify_pill_style_info", {
      count: pillStyleCount,
      name: pillStyleName,
    }).catch(console.error);
  }, [pillStyleCount, pillStyleName]);

  return null;
};
