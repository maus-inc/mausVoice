import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppTarget, type StylingMode } from "@maus-inc/types";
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
import { showSnackbar } from "../../actions/app.actions";
import {
  declineVoiceActivationWake,
  recoverVoiceActivationSidecar,
} from "../../actions/voice-activation.actions";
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
import {
  dismissToast,
  dismissToastIfGeneration,
  runToast,
  showToast,
} from "../../actions/toast.actions";
import { getNativeToastGeneration } from "../../utils/native-toast-generation";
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
import { getLiveProviderStartupTimeoutMs } from "../../sessions/provider-startup.utils";
import {
  LIVE_PROVIDER_UNAVAILABLE_WARNING,
  shouldForwardInterimSegment,
  startLiveProviderRecording,
  type PendingProviderStartup,
} from "./dictation-live-start";
import {
  getSessionProvider,
  claimResolvedLanguage,
  settleStyleLoadStart,
  resolveDictationLanguage,
} from "./dictation-start-guards";
import { FINALIZATION_BOUNDS } from "../../sessions/finalization-bounds";
import {
  FINALIZE_TIMEOUT_LABEL,
  finalizeFailedResult,
  finalizeTimeoutResult,
  isFinalizeTimeoutError,
} from "../../sessions/finalize-timeout.utils";
import { AppState, RecordingMode } from "../../state/app.state";
import type { TranscriptionPrefs } from "../../types/transcription-prefs.types";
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
import { createOutcomeSessionGate } from "./dictation-outcome-session";
import { routeTerminalOutcome } from "./dictation-outcome-delivery";
import { createSystemVolumeDim } from "./dictation-volume-dim";
import {
  createDictationStopGate,
  resolveHeartbeatPhase,
  shouldAbortPublishIdle,
} from "./dictation-stop-gate";
import {
  createDictationTakeRegistry,
  type CancellableDictationTake,
} from "./dictation-take-registry";
import {
  createDictationDeliveryQueue,
  settleBeforeRelease,
  shouldDetachFinalize,
  shouldPublishTakeIdle,
  type DictationDeliverySlot,
} from "./dictation-delivery-queue";
import { runDictationStop } from "./dictation-stop-runner";
import {
  captureDictationStyleAtStop,
  seedDictationStyleAtStart,
} from "../../utils/dictation-style-runner";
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
  getEffectiveToneAtFinalize,
  isActivationComboHeld,
  resolveInDictationArrowStyleSwitch,
  resolveNewlyPressedDictationArrow,
  type ToneSnapshot,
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
import { useDictationBacklogDrain } from "./use-dictation-backlog-drain";
import { logOnRejection } from "../../utils/promise.utils";
import {
  getCancelTranscriptPromptMessage,
  getTranscriptionAudioDisclosure,
  getTranscriptionAudioDisclosureForPrefs,
} from "../../utils/transcription-privacy.utils";
import {
  getPillVisibilitySentToNative,
  sendPillOutcome,
  sendPillPhase,
  sendPillStageText,
  syncPillVisibility,
  type PillOutcome,
} from "../../utils/overlay.utils";
import {
  markPipeline,
  startPipelineTrace,
  type PipelineTrace,
} from "../../utils/pipeline-trace";
import {
  resolveDictationInteractable,
  resolvePillBodyClickIntent,
} from "../../utils/pill-click.utils";
import {
  createDictationLifecycleLog,
  recordDictationLifecycle,
  type DictationLifecycleEvent,
  type DictationLifecycleLog,
  type DictationLifecycleTrace,
} from "../../utils/dictation-lifecycle";
import { resolvePillWindowSize } from "../../utils/pill-window-size.utils";
import { captureFaultNotice } from "../../utils/capture-fault-notice.utils";
import {
  getActiveManualToneIds,
  getManuallySelectedToneId,
  getToneById,
  toneSnapshot,
} from "../../utils/tone.utils";
import { withTimeout } from "../../utils/timeout.utils";
import {
  effectiveVoiceActivationStartPhrase,
  effectiveVoiceActivationStopPhrase,
  shouldPlayActivationCue,
  stopBoundaryKnown,
  stopPhraseSealedNatively,
  trimVoiceActivatedResult,
  type ActivationCue,
  type VoiceActivationPhrases,
  voiceTakeStartCue,
} from "../../utils/voice-activation.utils";
import {
  getEffectivePillVisibility,
  getIsDictationUnlocked,
  getIsOnboarded,
  getMyDictationLanguage,
  resolveConcreteDictationLanguage,
  getMyPreferredMicrophone,
  getMyUserPreferences,
  getTranscriptionPrefs,
} from "../../utils/user.utils";
import {
  surfaceMainWindow,
  surfaceMainWindowDetached,
} from "../../utils/window.utils";
import { resetHotkeyFilter } from "../../utils/hotkey-filter.utils";
import {
  ActiveRecordingError,
  hasLiveNativeRecording,
  invokeStopRecording,
  pauseNativeRecording,
  resumeNativeRecording,
} from "../../utils/native-recording-session";

const reportConversationOpenFailure = (error: unknown): void => {
  getLogger().warning(
    `Failed to open the conversation: ${error instanceof Error ? error.message : String(error)}`,
  );
};

const playActivationCue = (
  cue: ActivationCue,
  currentCue: ActivationCue | null,
  audible: boolean | undefined,
): void => {
  if (!shouldPlayActivationCue(cue, currentCue, audible)) return;
  tryPlayAudioChime(
    cue === "start" ? "start_recording_clip" : "stop_recording_clip",
  );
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
    await syncPillVisibility("while_active");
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
  "isActive" | "isStopping" | "toggle"
>;

type VoiceTake = {
  activated: boolean;
  /** Capture-rate index where the kept audio begins, absent for a manual take. */
  keepFromSample: number | undefined;
  cue: ActivationCue | null;
};

type VoiceTakeRefs = {
  origin: { current: boolean };
  /** True while the take that is recording now was started by a wake phrase. */
  takeActivated: { current: boolean };
  keepFromSample: { current: number | null };
  /** Set when an accepted voice stop closed this take, so its phrase is trimmed. */
  stopCommand: { current: boolean };
  /**
   * Set when that accepted stop carried a known trim position, so native
   * capture removed the phrase from the audio a local transcript reads.
   */
  stopSealed: { current: boolean };
  /** The controller generation the current wake belongs to. */
  generation: { current: number };
};

/**
 * Takes the wake values a start attempt set and clears them, so an attempt that
 * never reaches recording cannot leave a boundary, origin or cue for the next
 * manual dictation to inherit.
 */
export const consumeVoiceTake = (
  refs: Pick<VoiceTakeRefs, "origin" | "keepFromSample">,
  cue: { current: ActivationCue | null },
): VoiceTake => {
  const take: VoiceTake = {
    activated: refs.origin.current,
    keepFromSample: refs.keepFromSample.current ?? undefined,
    cue: cue.current,
  };
  refs.origin.current = false;
  refs.keepFromSample.current = null;
  cue.current = null;
  return take;
};

/**
 * Clears and declines a wake only while the attempt that set the refs still
 * owns them. A newer wake that landed during a cancelled attempt's reveal owns
 * its own boundary and worker wake, so the cancelled attempt leaves both alone.
 */
export const releaseCancelledWake = (
  refs: Pick<VoiceTakeRefs, "generation" | "origin" | "keepFromSample">,
  cue: { current: ActivationCue | null },
  generation: number,
  decline: () => void,
): void => {
  if (refs.generation.current !== generation) return;
  if (consumeVoiceTake(refs, cue).activated) decline();
};

type VoiceActivationPayload = {
  kind: string;
  state?: string;
  cue?: string | null;
  phraseStartSample?: number;
  phraseEndSample?: number;
  /** True only for a recognized start or stop command, never for a safety halt. */
  accepted?: boolean;
};

const declineWake = (): void =>
  logOnRejection(declineVoiceActivationWake(), "voice activation decline");

const voiceTakePhrases = (
  voiceActivated: boolean,
  preferences: ReturnType<typeof getMyUserPreferences>,
): VoiceActivationPhrases | null =>
  voiceActivated
    ? {
        startPhrase: effectiveVoiceActivationStartPhrase(
          preferences?.voiceActivationStartPhrase,
        ),
        stopPhrase: effectiveVoiceActivationStopPhrase(
          preferences?.voiceActivationStopPhrase,
        ),
      }
    : null;

// A refused voice start must decline the wake, or the worker stalls in
// WakeDetected and later wakes are blocked. Kept out of `startRecording` so the
// admission guard's catch does not add a branch to that already long function.
const assertVoiceStartAdmitted = (
  voiceActivated: boolean,
  hasActiveTake: boolean,
  stopHeld: boolean,
  mode: { current: RecordingMode | null; requested: RecordingMode },
): void => {
  try {
    assertDictationStartAvailable(hasActiveTake, stopHeld, mode);
  } catch (error) {
    if (voiceActivated) declineWake();
    throw error;
  }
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
    declineWake();
    return;
  }
  // A start that lands while a take is running or the controller is still
  // stopping must not set the refs: `toggle()` ignores it during stopping, and
  // leaving the refs set would make the next manual dictation inherit a stale
  // wake boundary and phrase trimming.
  if (controller.isActive || controller.isStopping) {
    declineWake();
    return;
  }
  cueRef.current = payload.cue === "start" ? "start" : null;
  // Bind the wake boundary to this specific attempt instead of a module
  // global, so an unrelated manual start cannot inherit it.
  voiceRefs.keepFromSample.current = payload.phraseEndSample ?? null;
  // Mark the take as voice-activated so phrase trimming applies only to it.
  voiceRefs.origin.current = true;
  voiceRefs.generation.current = controller.toggle();
};

export const endVoiceTake = (
  payload: VoiceActivationPayload,
  cueRef: { current: ActivationCue | null },
  controllerRef: { current: VoiceActivationController | null },
  voiceRefs: VoiceTakeRefs,
): void => {
  // Only a recognized stop command marks the take so finalization trims the
  // stop phrase. A safety halt that stops the take because the worker is
  // retiring leaves the phrase as spoken words, but it must not clear a mark an
  // accepted stop already set for this take, or the phrase would be inserted.
  if (payload.accepted === true) {
    voiceRefs.stopCommand.current = true;
    voiceRefs.stopSealed.current = stopBoundaryKnown(payload.phraseStartSample);
  }
  // A halt from a worker that no longer owns a take must not cut a manual
  // recording, and must not leave a stop cue for it to consume. The ref is set
  // by every take start, so it names the take that is active now, and a manual
  // take sets it false.
  if (!voiceRefs.takeActivated.current) {
    // A halt can arrive while a voice start still waits for the pill. The
    // controller is active in its starting phase, and a toggle there records
    // the stop request so the start deactivates when it resolves. A manual
    // start has origin false, so it is never cancelled here.
    if (voiceRefs.origin.current && controllerRef.current?.isActive) {
      controllerRef.current.toggle();
    }
    return;
  }
  cueRef.current = payload.cue === "stop" ? "stop" : null;
  if (controllerRef.current?.isActive) controllerRef.current?.toggle();
};

/**
 * Hands over the voice ownership of the take that is ending and clears it.
 *
 * The flag answers "is a voice take running now", so it has to fall when the
 * take stops. Left set, a halt from a retiring worker that lands while the next
 * manual take is still opening would pass the ownership check in
 * `endVoiceTake` and cut a recording the user started by hand.
 */
export const claimVoiceTakeForStop = (ref: { current: boolean }): boolean => {
  const activated = ref.current;
  ref.current = false;
  return activated;
};

/**
 * Declines a pending wake when an abort owns it.
 *
 * The ref is true only while the current take owns the wake, so a manual take
 * or a newer voice take is never declined here. A cancelled start that left
 * the wake pending would make the worker time out and report the microphone
 * unavailable, which blocks every later hands-free start.
 */
export const releaseWakeOnAbort = (
  ref: { current: boolean },
  decline: () => void,
): void => {
  if (!ref.current) return;
  ref.current = false;
  decline();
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
    endVoiceTake(payload, cueRef, controllerRef, voiceRefs);
  } else if (payload.kind === "status" && payload.state === "Unavailable") {
    // The worker reports unavailable when its sidecar stops answering. If the
    // sidecar was replaced on a new port, restart the worker with the new URL
    // instead of leaving it posting to a dead port until the user toggles.
    void recoverVoiceActivationSidecar().catch((error: unknown) => {
      getLogger().warning(
        `Voice activation sidecar recovery failed: ${String(error)}`,
      );
    });
  }
};

const MAX_VOICE_ACTIVATION_LISTENER_ATTEMPTS = 5;
const VOICE_ACTIVATION_LISTENER_RETRY_MS = 1_000;

const subscribeVoiceActivation = (
  cueRef: { current: ActivationCue | null },
  controllerRef: { current: VoiceActivationController | null },
  voiceRefs: VoiceTakeRefs,
): (() => void) => {
  let unlisten: (() => void) | undefined;
  let cancelled = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const attach = (attempt: number): void => {
    void listen<{
      kind: string;
      state: string;
      phraseStartSample: number;
      phraseEndSample: number;
      cue: string | null;
      accepted: boolean;
    }>("voice-activation://event", (event) => {
      handleVoiceActivationEvent(
        event.payload,
        cueRef,
        controllerRef,
        voiceRefs,
      );
    })
      .then((cleanup) => {
        if (cancelled) cleanup();
        else unlisten = cleanup;
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        getLogger().warning(
          `Voice activation listener registration failed (attempt ${attempt}): ${error}`,
        );
        // Re-establish before the worker can accept wakes, so a transient
        // failure does not silently drop every wake for the rest of the session.
        if (attempt < MAX_VOICE_ACTIVATION_LISTENER_ATTEMPTS) {
          retryTimer = setTimeout(
            () => attach(attempt + 1),
            VOICE_ACTIVATION_LISTENER_RETRY_MS,
          );
        } else {
          getLogger().error(
            "Voice activation listener could not be registered; reload the window to recover.",
          );
        }
      });
  };
  attach(1);
  return () => {
    cancelled = true;
    if (retryTimer) clearTimeout(retryTimer);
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

const resolveSessionKind = (
  prefs: TranscriptionPrefs,
): TranscriptionSessionKind =>
  resolveTranscriptionSessionKind({
    mode: prefs.mode,
    provider: getSessionProvider(prefs),
    transcriptionModel: prefs.mode === "api" ? prefs.transcriptionModel : null,
    customStreamingConfig:
      prefs.mode === "api" ? prefs.customStreamingConfig : null,
    baseUrl: prefs.mode === "api" ? prefs.baseUrl : null,
  });

const recordingOptionsFor = (
  prefs: TranscriptionPrefs,
  dictationLanguage: string | null,
) => ({
  dictationLanguage,
  transcriptionPrefsSnapshot: prefs.mode === "api" ? prefs : undefined,
});

const recordingStartupContextFor = (
  prefs: TranscriptionPrefs,
  dictationLanguage: string | null,
) => {
  const recordingOptions = recordingOptionsFor(prefs, dictationLanguage);
  return {
    sessionKind: resolveSessionKind(prefs),
    recordingOptions,
    startupTimeoutMs: getLiveProviderStartupTimeoutMs(recordingOptions),
  };
};

const captureOpenAICompatibleRequestScope = async (
  prefs: TranscriptionPrefs,
  isCurrent: () => boolean,
): Promise<TranscriptionPrefs | null> => {
  if (
    prefs.mode !== "api" ||
    prefs.provider !== "openai-compatible" ||
    !prefs.baseUrl
  ) {
    return prefs;
  }
  try {
    const requestScopeId = await invoke<string>(
      "openai_compatible_create_request_scope",
      { apiKeyId: prefs.apiKeyId },
    );
    if (!isCurrent()) return null;
    return { ...prefs, openAICompatibleRequestScopeId: requestScopeId };
  } catch (error) {
    // Without the native-issued snapshot, recovery can use only the endpoint
    // that remains saved at stop. Never pass a renderer URL as authority to
    // the native HTTP command.
    getLogger().warning(
      `Could not capture OpenAI-compatible request scope: ${String(error).slice(0, 120)}`,
    );
    return prefs;
  }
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
  /**
   * Settles when the work this stop gave up waiting for has stopped touching
   * the field.
   *
   * A transcript that timed out while simulated typing was running keeps
   * typing after the stop returns. The take's delivery slot must not be given
   * back before that settles, or the next take's text can interleave with it;
   * the wait is bounded by the caller.
   */
  settles?: Promise<unknown>;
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
  /**
   * True when the live provider never started for this recording. The take's
   * audio is complete, so the stop path stores it for retry rather than
   * finalizing against a socket that never opened.
   */
  liveProviderUnavailable?: boolean;
  strategy: Pick<BaseStrategy, "shouldStoreTranscript">;
  formatMessage: (descriptor: { defaultMessage: string }) => string;
  showToast: ShowDictationToast;
  /** The pill surface for a terminal outcome. */
  showOutcome: (outcome: PillOutcome) => void;
  storeTranscriptionFn: typeof storeTranscription;
  refreshMember: () => void;
  /** Clears Transcribing before the background History write is scheduled. */
  sendIdle?: () => Promise<void>;
  lifecycle?: DictationLifecycleTrace | null;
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

/** What the empty-result outcome needs to know about one recording. */
type EmptyOutcomeInput = {
  showOutcome: (outcome: PillOutcome) => void;
  formatMessage: HandleEmptyResultInput["formatMessage"];
  recordingAudioSaved: boolean;
  incompleteLiveAudio: boolean;
  noAudioCaptured: boolean;
  /**
   * True when the mode or a privacy setting keeps this recording out of
   * History by design, so losing it is expected rather than a failure.
   */
  storageSuppressed: boolean;
};

/**
 * The pill message for a recording that produced no transcript.
 *
 * It is a terminal outcome rather than a toast because it reports what
 * happened to the recording. The saved wording is only used after storage
 * returned an audio snapshot, so the pill never promises a retry the disk did
 * not receive. The same rule covers a partial live transcript: the message
 * says what was kept, not what might have been.
 *
 * A suppressed write is neither of those. Incognito mode, an ephemeral session
 * and Agent mode all decline to keep the recording, and reporting that as an
 * error would blame the app for a setting the user chose.
 */
const showEmptyTranscriptionOutcome = ({
  showOutcome,
  formatMessage,
  recordingAudioSaved,
  incompleteLiveAudio,
  noAudioCaptured,
  storageSuppressed,
}: EmptyOutcomeInput): void => {
  if (noAudioCaptured) {
    showOutcome({
      text: formatMessage({ defaultMessage: "No audio captured" }),
      tone: "error",
    });
    return;
  }
  if (recordingAudioSaved) {
    // A partial live result is not a clean save: some text may already have
    // been inserted, and the words the provider lost are what the retry will
    // recover. The audio half is kept, so this is informational rather than an
    // error.
    showOutcome(
      incompleteLiveAudio
        ? {
            text: formatMessage({
              defaultMessage: "Incomplete result. Audio saved for retry",
            }),
            tone: "info",
          }
        : {
            text: formatMessage({ defaultMessage: "Saved for retry" }),
            tone: "success",
          },
    );
    return;
  }
  // A partial result outranks the suppression: the words the provider lost are
  // the news, and the missing audio half is what the person already chose.
  if (incompleteLiveAudio) {
    showOutcome({
      text: formatMessage({
        defaultMessage: "Partial result. Audio not saved",
      }),
      tone: "error",
    });
    return;
  }
  if (storageSuppressed) {
    showOutcome({
      text: formatMessage({ defaultMessage: "Recording not kept" }),
      tone: "info",
    });
    return;
  }
  showOutcome({
    text: formatMessage({ defaultMessage: "Audio not saved" }),
    tone: "error",
  });
};

/**
 * Puts a terminal outcome in the app window.
 *
 * This is the fallback for a pill the user hid or a pill that cannot be
 * reached. It carries the same words as the pill banner, and it is not shown
 * beside one: a caller reaches it only when the pill could not draw the
 * outcome, so the two surfaces never describe the same recording twice.
 */
const showOutcomeSnackbar = (outcome: PillOutcome): void => {
  showSnackbar(outcome.text, {
    mode: outcome.tone ?? "info",
    duration: outcome.tone === "error" ? 8_000 : 4_000,
  });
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
  liveProviderUnavailable = false,
): string[] => {
  const warnings = [...transcriptionWarnings];
  if (liveProviderUnavailable) {
    warnings.push(LIVE_PROVIDER_UNAVAILABLE_WARNING);
  }
  if (!requiresLiveIntakeRecovery(sessionKind, audioIntakeSubscriptionFailed)) {
    return warnings;
  }
  return [...warnings, liveIntakeRecoveryWarning];
};

const queueFailedTranscriptionHistory = (
  input: HandleEmptyResultInput,
  recoveryWarnings: string[],
): void => {
  const persistAllowedAtCapture =
    input.persistAllowedAtCapture ?? isPersistenceAllowed();
  const incompleteLiveAudio =
    input.sessionKind === "live-streaming" && !!input.audioIntakeDiscontinuous;
  const noAudioCaptured = input.audio.samples.length === 0;
  const showOutcome = (
    recordingAudioSaved: boolean,
    storageSuppressed = false,
  ): void =>
    showEmptyTranscriptionOutcome({
      showOutcome: input.showOutcome,
      formatMessage: input.formatMessage,
      recordingAudioSaved,
      incompleteLiveAudio,
      noAudioCaptured,
      storageSuppressed,
    });
  // The mode and the privacy gate decide before any write is attempted, so a
  // refusal from either one is the expected outcome rather than a lost write.
  // The queue below is the loss: those recordings were meant to be kept.
  const storageSuppressed =
    !input.strategy.shouldStoreTranscript() ||
    !persistAllowedAtCapture ||
    !isPersistenceAllowed();
  if (storageSuppressed) {
    showOutcome(false, true);
    return;
  }
  if (isHistoryPersistQueueFull()) {
    showOutcome(false);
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
      lifecycle: input.lifecycle,
      createdAt: input.createdAt,
      persistAllowedAtCapture,
    },
    "storing failed-transcription history",
    {
      onStored: (stored) => {
        showOutcome(stored.transcription?.audio != null);
      },
    },
  ).catch((error) => {
    getLogger().warning(
      `Could not preserve the failed recording: ${error instanceof Error ? error.message : String(error)}`,
    );
    showOutcome(false);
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
    input.liveProviderUnavailable,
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
  issue: (phase: OverlayPhase) => number;
  /** False once a newer phase has been issued, so a retry cannot overtake it. */
  isLatest: (seq: number) => boolean;
  markSent: (seq: number, phase: OverlayPhase) => void;
  /** Every attempt at this write failed, so the phase is not on the pill. */
  markFailed: (seq: number) => void;
  getLastSent: () => OverlayPhase | null;
  /** The newest phase issued, whether or not it reached the pill. */
  getLastIssued: () => OverlayPhase | null;
  /** The newest issued phase is the one the pill acknowledged. */
  isSettled: () => boolean;
  /** The newest issued phase has neither landed nor failed yet. */
  isInFlight: () => boolean;
};

/**
 * Give a phase written outside `sendPhaseToPill` its place in the bookkeeper.
 *
 * The bookkeeper is what orders the pill's writes: a retry of an older write is
 * dropped once a newer one has been issued. The recording phase is written by
 * the strategy through `set_phase` directly, so without this an idle whose first
 * attempt failed could still retry afterwards -- its sequence was the newest one
 * as far as the bookkeeper knew -- and store idle over a live recording, which
 * the heartbeat then treats as settled. Issuing before the write is what makes
 * the older retry stale; marking it sent is what stops it reading as in flight.
 */
export const orderExternalPhaseWrite = async (
  bookkeeper: PhaseBookkeeper,
  phase: OverlayPhase,
  write: () => Promise<void>,
): Promise<void> => {
  const seq = bookkeeper.issue(phase);
  try {
    await write();
    bookkeeper.markSent(seq, phase);
  } catch (error) {
    // The write never landed. Reporting it as failed is what keeps the sequence
    // from sitting in the in-flight set for the life of the page, and keeps the
    // bookkeeper's answer about the newest phase honest.
    bookkeeper.markFailed(seq);
    throw error;
  }
};

/**
 * What the reconciliation heartbeat needs to know.
 *
 * `getLastSent` answers with the phase the pill last *acknowledged*, and that
 * answer stops describing the pill the moment a newer write is issued. An
 * acknowledgement that arrives after a newer phase is ignored -- it has to be,
 * or it would repaint -- and a newer write that fails leaves the older answer
 * standing. A stop that dispatches its loading phase and then issues an idle
 * that fails twice therefore still reads as "idle acknowledged" and the
 * heartbeat never repairs the pill, which stays on loading. So the heartbeat
 * asks about the newest write instead: settled, or still in flight.
 */
export const createPhaseBookkeeper = (): PhaseBookkeeper => {
  let issued = 0;
  let lastIssued: OverlayPhase | null = null;
  let lastSent: OverlayPhase | null = null;
  const inFlight = new Set<number>();
  return {
    issue: (phase) => {
      issued += 1;
      lastIssued = phase;
      inFlight.add(issued);
      return issued;
    },
    isLatest: (seq) => seq === issued,
    markSent: (seq, phase) => {
      inFlight.delete(seq);
      if (seq === issued) {
        lastSent = phase;
      }
    },
    markFailed: (seq) => {
      inFlight.delete(seq);
      // The older acknowledgement describes a pill this write was meant to
      // change, so it is no longer an answer about the newest phase.
      if (seq === issued) {
        lastSent = null;
      }
    },
    getLastSent: () => lastSent,
    getLastIssued: () => lastIssued,
    isSettled: () => lastIssued !== null && lastSent === lastIssued,
    isInFlight: () => inFlight.has(issued),
  };
};

/**
 * Record one step of an idle request on the trace that owns it.
 *
 * An idle asked for by a finished take belongs to that take's trace, not to
 * whichever recording owns the log by the time it is published: the handoff
 * timing it writes is the take's, and putting it on the next recording would
 * charge that recording for a phase it never asked for. Requests with no take
 * behind them -- the heartbeat, the gate release, the abort -- write to the log.
 */
const recordIdleStep = (
  trace: DictationLifecycleTrace | null | undefined,
  log: DictationLifecycleLog,
  event: DictationLifecycleEvent,
): void => {
  if (trace) {
    recordDictationLifecycle(trace, event);
    return;
  }
  log.record(event);
};

export type PostTranscriptInput = {
  audio: StopRecordingResponse;
  a11yInfo: TextFieldInfo | null;
  appTarget: AppTarget | null;
  toneId: string | null;
  /**
   * Whether the captured style ran on this machine, read with `toneId`.
   * Undefined when the id answered for nothing at capture.
   */
  toneIsLocal?: boolean;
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
  /**
   * Lifecycle trace for this utterance, so the steps taken after delivery are
   * attributable to the recording that produced them.
   */
  lifecycle?: DictationLifecycleTrace | null;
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
      lifecycle: ctx.input.lifecycle ?? null,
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
  recordDictationLifecycle(input.lifecycle, "finalization-completed");
  if (shouldSendIdle) {
    // Bounded, because this wait is the last thing between a finished take and
    // the slot the next one is queued behind: `sendIdle` dispatches `set_phase`
    // and awaits it with no timeout of its own, so a stalled IPC would keep the
    // pill busy and this take's History write waiting with it. The dispatch has
    // already happened synchronously, so a timeout costs only the acknowledgement.
    try {
      await withTimeout(input.sendIdle(), 1_000, "Return pill to idle");
    } catch (error) {
      getLogger().warning(
        `Could not return pill to idle after finalize: ${error}`,
      );
    }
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
    languageCode: input.languageCode ?? null,
    processedTranscript: input.transcribeResult.processedTranscript,
    serverPostProcessMetadata: input.transcribeResult.postProcessMetadata,
    toneId: input.toneId,
    toneIsLocal: input.toneIsLocal,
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

/**
 * Whether the recording this stop was capturing is still the live one.
 *
 * An abort clears the refs and tears the session down, while the values read
 * before a wait still point at it, so the locals are compared with the live refs
 * rather than trusted.
 */
const recordingStillLive = (
  session: TranscriptionSession,
  strategy: BaseStrategy,
  liveSession: TranscriptionSession | null,
  liveStrategy: BaseStrategy | null,
): boolean => liveSession === session && liveStrategy === strategy;

/** Whether the next stop should hold the transcript for review before insert. */
const prefersReviewBeforeInsert = (state: AppState): boolean =>
  getMyUserPreferences(state)?.reviewBeforeInsert === true;

/**
 * The refs a stop captures from, or null when an abort cleared them first.
 *
 * The warning is part of the answer: a stop that finds no session has nothing
 * left to capture, and the log says which half was gone.
 */
const readCaptureRefs = (
  session: TranscriptionSession | null,
  strategy: BaseStrategy | null,
): { session: TranscriptionSession; strategy: BaseStrategy } | null => {
  if (session && strategy) return { session, strategy };
  getLogger().warning(
    `captureStopForTake: refs cleared (session=${String(Boolean(session))}, strategy=${String(Boolean(strategy))})`,
  );
  return null;
};

/**
 * Wait out a start that was already in flight, and say whether it took the take
 * down with it.
 *
 * The recorder is not free while a start is still opening: the provider startup
 * owns the stream handle the next take would claim, so this is the one wait a
 * stop cannot move behind the gate. It is bounded by a start that was already in
 * flight when the user stopped. An abort during that wait clears the refs and
 * tears the session down while the promise still settles normally, so liveness
 * is read after it: building a take there would reserve a slot for a recording
 * the user already cancelled, and run it against a dead session.
 */
export const createStartupCompletionBarrier = (operationId: number) => {
  let resolve!: () => void;
  let providerStartup: Promise<void> | null = null;
  const entry: PendingProviderStartup = {
    operationId,
    promise: new Promise<void>((complete) => {
      resolve = complete;
    }),
  };
  return {
    entry,
    extendUntil(startup: Promise<unknown>): void {
      providerStartup = startup.then(
        () => undefined,
        () => undefined,
      );
    },
    complete(): void {
      if (providerStartup) void providerStartup.then(resolve);
      else resolve();
    },
  };
};

const startupCancelledTake = async (
  pending: PendingProviderStartup | null,
  isStillLive: () => boolean,
): Promise<boolean> => {
  // Awaited even when there is no start to wait for. The await is a microtask
  // boundary, and an abort queued behind it -- a local-data clear, a native
  // cancel -- clears the refs this take is about to be built from. Reading
  // liveness only after a real wait left that window uncovered.
  await pending?.promise;
  if (isStillLive()) return false;
  getLogger().warning(
    "startupCancelledTake: the recording was aborted before its take was built",
  );
  return true;
};

/**
 * How a take captured from this stop will finish.
 *
 * Agent mode answers on the pill and never retires the surface; review-before-
 * insert holds the pill by design, so it stays serial. Everything else may
 * detach, which is the only case where the stop hands off and the pill goes idle
 * before the transcript lands.
 */
const readTakeShape = (
  isAgentMode: boolean,
  reviewBeforeInsert: boolean,
): { detached: boolean; retiresSurface: boolean } => ({
  detached: shouldDetachFinalize({
    mode: isAgentMode ? "agent" : "dictate",
    reviewBeforeInsert,
  }),
  retiresSurface: !isAgentMode,
});

/**
 * The style and mode a take opens with, read once at its own stop.
 *
 * `recordingLanguage` is what the start resolved for this recording, sentinel
 * and all: the language the audio is transcribed in and the one the transcript
 * is sanitized in after the pill is free. A take that outlives the pill can
 * finish after the user picked another language for the next recording, and the
 * live answer could still be a sentinel no provider accepts.
 */
const readOpeningTakeState = (
  state: AppState,
  recordingLanguage: string | null,
) => {
  const liveSelectedToneId = getManuallySelectedToneId(state);
  return {
    stylingModeAtStop: getEffectiveStylingMode(state),
    liveSelectedToneId,
    explicitChoiceVersionAtStop: state.local.explicitManualStyleChoiceVersion,
    // Captured with the id it names, so a profile deleted or reused while the
    // take finalizes cannot turn a local selection into a cloud one.
    liveSelectionTone: toneSnapshot(state, liveSelectedToneId),
    languageCode: recordingLanguage ?? getMyDictationLanguage(state),
    isAgentMode: state.activeRecordingMode === "agent",
    reviewBeforeInsert: prefersReviewBeforeInsert(state),
  };
};

/**
 * Give the intake this stop captured back to the audio layer.
 *
 * The ref is cleared only while it still points at the intake this stop owned: a
 * start admitted in the meantime owns its own, and clearing that one would leave
 * the next recording with no intake to release.
 */
const releaseCapturedIntake = (
  unlistenRef: { current: UnlistenFn | null },
  intakeRef: { current: SessionAudioIntake | null },
  ownedUnlisten: UnlistenFn | null,
  ownedIntake: SessionAudioIntake | null,
): void => {
  releaseAudioIntake(unlistenRef, ownedUnlisten);
  if (intakeRef.current === ownedIntake) {
    intakeRef.current = null;
  }
};

/**
 * The bound a single finalize may take. Declared here because the settle race
 * below reads it, and the timeout cluster it used to sit in is further down.
 */
const FINALIZE_TIMEOUT_MS = FINALIZATION_BOUNDS.outerMs;

/**
 * How long a take waits for the focus context before it goes on without it.
 *
 * The lookups behind it walk another application's accessibility tree, which a
 * busy or unresponsive app can stall indefinitely. Nothing about the transcript
 * needs the answer, and a take that waits forever holds the delivery slot every
 * later take's insert is queued behind.
 */
const STOP_CONTEXT_TIMEOUT_MS = 2_000;

/**
 * Ask the live typing session to stop, then report when the deferred handling is
 * done.
 *
 * `cancel_typing` is the same cancel the blur and Escape paths use, so this adds
 * no new native contract. It is sent separately and never raced: the command
 * only sets the latch and returns, and the session it addresses reads that latch
 * one character at a time. A race won by the acknowledgement would give the
 * take's delivery slot back while `simulate_type` is still running, and the next
 * take's insertion is then refused as "already in progress" -- so the wait is on
 * the handling itself, bounded so a hung session cannot hold the slot forever.
 */
const cancelTypingThenSettle = (
  handleTranscriptPromise: Promise<HandleTranscriptResult>,
): Promise<unknown> => {
  invoke("cancel_typing").catch((error: unknown) => {
    getLogger().warning(`Failed to stop typing after a timeout: ${error}`);
  });
  // A hung session must not hold the next take's delivery beyond the same bound
  // the finalize itself gets.
  const bound = delayed(FINALIZE_TIMEOUT_MS).then(() => undefined);
  return Promise.race([handleTranscriptPromise, bound]);
};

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
  // The typed text is durable through `persist` below; what still reaches the
  // field is the typing session, so it is ended here rather than left running.
  settles: cancelTypingThenSettle(handleTranscriptPromise),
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
  appTargetTone: ToneSnapshot;
};

/**
 * One finished utterance, owned by itself.
 *
 * A take exists because the stop no longer ends when the transcript does. It
 * captures every value the finalize path used to read back out of the surface
 * refs (session, strategy, tones, trace, language, mode) at the moment the
 * microphone stopped, so the work that continues afterwards cannot be pointed
 * at a newer recording that started in the meantime.
 */
type DictationTake = CancellableDictationTake & {
  /** This take's place in the order its text may reach the field. */
  slot: DictationDeliverySlot;
  /** 1-based order of the take, for logs. */
  sequence: number;
  session: TranscriptionSession;
  /** Keeps this take's committed stream callbacks valid after surface detach. */
  segmentDeliveryLease: { open: boolean };
  onCancel: () => void;
  strategy: BaseStrategy;
  audio: StopRecordingResponse;
  context: Promise<StopContext>;
  appTargetToneRef: { value: ToneSnapshot | null };
  createdAt: string;
  persistAllowedAtCapture: boolean;
  recordingSessionKind: TranscriptionSessionKind;
  audioIntakeSubscriptionFailed: boolean;
  audioIntakeDiscontinuous: boolean;
  /**
   * True when this recording's live provider never started. The native
   * waveform is complete, so the stop path stores it for retry instead of
   * finalizing a socket that never opened.
   */
  liveProviderUnavailable: boolean;
  /** The recording that owns the pill, captured when the take was made. */
  outcomeSession: number;
  /** Style snapshots taken while the recording was open, with locality. */
  tones: { start: ToneSnapshot; stop: ToneSnapshot };
  /** Manual selection at stop, so a later switch cannot restyle this take. */
  liveSelectedToneId: string | null;
  liveSelectionTone: ToneSnapshot;
  /** Styling mode at stop, for the same reason as the selection above. */
  stylingModeAtStop: StylingMode;
  /**
   * Explicit-choice version at stop, so a pick made while this take finalizes
   * keeps its protection when the stop save clears it.
   */
  explicitChoiceVersionAtStop: number;
  /**
   * The local-data clear generation at capture. A clear while this take is
   * finalizing must stop its History write: the grant was given before it.
   */
  clearGeneration: number;
  languageCode: string | null;
  pipelineTrace: PipelineTrace | null;
  lifecycle: DictationLifecycleTrace | null;
  isAgentMode: boolean;
  reviewBeforeInsert: boolean;
  /** True when the pill was released before this take was finalized. */
  detached: boolean;
  /**
   * Whether this take was started by a voice wake, and the phrases to trim. A
   * snapshot taken at stop, so a later take cannot overwrite the shared refs
   * before this take finalizes.
   */
  voiceActivated: boolean;
  activationPhrases: VoiceActivationPhrases | null;
  /** True when an accepted voice stop closed this take, so its phrase is trimmed. */
  stopCommandAccepted: boolean;
  /**
   * True when native capture dropped the wake phrase audio before the provider
   * saw it, so the transcript does not contain the start phrase and the text
   * fallback must not trim it. A snapshot taken at start.
   */
  nativeTrimmedWake: boolean;
  /**
   * True when the accepted stop carried a trim position, so native capture
   * dropped the stop phrase from the audio a local transcript reads. False
   * when a rebuilt sink forced it to keep the whole capture, and the text
   * fallback must still remove the phrase. A snapshot taken at stop.
   */
  nativeSealedStop: boolean;
  /**
   * Set when the user cancels while this take is still finalizing. The take
   * keeps its session and its slot, but it must not deliver or persist.
   */
  cancelled: boolean;
  /** The utterance that produced this take, for a cancel scoped to it. */
  utterance: number;
  /**
   * Set when this take's place in the field is closed, whether or not the user
   * cancelled it: a timed-out handler keeps running after its slot was given
   * back, and its words must not land behind the next take's.
   *
   * It is deliberately not `cancelled`. History is written from the take's
   * answer, and a transcript that arrived too late to be typed is still one the
   * user spoke -- only a cancel by the user may drop the row.
   */
  deliveryClosed: boolean;
  /**
   * Whether ending this take gives the surface back. Agent mode keeps its refs
   * across turns so the conversation stays open; a dictation take owns its
   * session until its transcript has landed.
   */
  retiresSurface: boolean;
};

/** What a stop produced: a take to finish, or the reason there is none. */
type DictationTakeStart =
  | { status: "captured"; take: DictationTake }
  | { status: "failed"; message?: AbortMessage };

const saveTakeStyleForApp = async (
  take: DictationTake,
  appTarget: AppTarget | null,
): Promise<void> => {
  if (!appTarget) return;
  await saveManualStyleForApp(
    appTarget,
    {
      toneId: take.liveSelectedToneId,
      stylingMode: take.stylingModeAtStop,
      choiceVersion: take.explicitChoiceVersionAtStop,
    },
    () => take.cancelled,
  );
};

const markTakeTranscriptionComplete = (trace: PipelineTrace | null): void => {
  markPipeline(trace, "audioFinalized");
  if (!trace?.marks.transcribed) markPipeline(trace, "transcribed");
};

type FinalizedRecording = DictationTake & {
  a11yInfo: TextFieldInfo | null;
  appTarget: AppTarget | null;
  toneId: string | null;
  /** Whether the captured style ran on this machine, read with `toneId`. */
  toneIsLocal?: boolean;
  rawTranscript: string;
  transcribeResult: TranscriptionSessionResult;
  /**
   * Live answers from the take this was spread from. A copy freezes `cancelled`
   * and `clearGeneration` at the moment it was made, and both can still change
   * while the copy is being processed.
   */
  isCancelled: () => boolean;
  localDataCleared: () => boolean;
};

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

const finalizeTakeTranscription = (
  take: DictationTake,
): Promise<TranscriptionSessionResult | undefined> => {
  const finalize = take.session.finalize(take.audio, {
    dictationLanguage: take.languageCode,
  });
  return withTimeout(
    finalize,
    FINALIZE_TIMEOUT_MS,
    FINALIZE_TIMEOUT_LABEL,
    // Stop the underlying request as well as ending the local wait.
    () => take.session.cancel?.(),
  )
    .catch((error: unknown): TranscriptionSessionResult | undefined => {
      // Keep the captured audio even when its provider exceeds the outer bound.
      if (!isFinalizeTimeoutError(error)) throw error;
      getLogger().error(
        "Finalize exceeded the outer bound; keeping the recording",
      );
      return finalizeTimeoutResult(FINALIZE_TIMEOUT_MS);
    })
    .catch((error: unknown): TranscriptionSessionResult | undefined => {
      getLogger().error(
        `finalizeCapturedTake: transcription failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return finalizeFailedResult(error);
    });
};

type LiveStartDependencies = Parameters<typeof startLiveProviderRecording>[0];

const startLiveStreamingTake = (options: {
  operationId: number;
  session: LiveStartDependencies["session"];
  sampleRate: number;
  recordingOptions: LiveStartDependencies["recordingOptions"];
  isCurrentStart: LiveStartDependencies["isCurrentStart"];
  cleanupStartedSession: LiveStartDependencies["cleanupStartedSession"];
  replayStartupAudio: LiveStartDependencies["replayStartupAudio"];
  markUnavailable: () => void;
  stopForwarding: () => void;
  resetStartupBuffer: () => void;
  markAudioReady: () => void;
  publishOutcome: (text: string) => void;
  unavailableMessage: string;
  isStopping: LiveStartDependencies["isStopping"];
  sendPillStageText: LiveStartDependencies["sendPillStageText"];
  providerStartupRef: LiveStartDependencies["providerStartupRef"];
  providerStartupAbortControllerRef: LiveStartDependencies["providerStartupAbortControllerRef"];
  startupBarrier: ReturnType<typeof createStartupCompletionBarrier>;
  startActiveRecordingEffects: () => void;
  intl: IntlShape;
}): void => {
  const controller = new AbortController();
  options.providerStartupAbortControllerRef.current = controller;
  const startupPromise = startLiveProviderRecording({
    operationId: options.operationId,
    session: options.session,
    sampleRate: options.sampleRate,
    recordingOptions: options.recordingOptions,
    controller,
    isCurrentStart: options.isCurrentStart,
    cleanupStartedSession: options.cleanupStartedSession,
    replayStartupAudio: options.replayStartupAudio,
    onLiveProviderUnavailable: (error, stillRecording) =>
      reportLiveProviderUnavailable({
        markUnavailable: options.markUnavailable,
        stopForwarding: options.stopForwarding,
        resetStartupBuffer: options.resetStartupBuffer,
        markAudioReady: options.markAudioReady,
        publishOutcome: options.publishOutcome,
        unavailableMessage: options.unavailableMessage,
        stillRecording,
        error,
      }),
    isStopping: options.isStopping,
    sendPillStageText: options.sendPillStageText,
    providerStartupRef: options.providerStartupRef,
    providerStartupAbortControllerRef:
      options.providerStartupAbortControllerRef,
  });
  options.providerStartupRef.current = {
    operationId: options.operationId,
    promise: startupPromise,
  };
  // A stop may already have captured the whole-startup promise. Keep that
  // barrier pending through live-provider initialization too.
  options.startupBarrier.extendUntil(startupPromise);
  options.sendPillStageText(
    options.intl.formatMessage({ defaultMessage: "Connecting" }),
  );
  options.startActiveRecordingEffects();
};

const sendAssistantTypedMessage = async (
  payload: { text: string },
  isMainWindow: boolean,
  intl: IntlShape,
): Promise<void> => {
  if (!isMainWindow) return;
  const { text } = payload;
  if (!text.trim()) return;

  let conversationId = getAppState().pillConversationId;
  if (!conversationId) {
    const now = new Date().toISOString();
    const conversation = await createConversation({
      id: createId(),
      title: intl.formatMessage({ defaultMessage: "New conversation" }),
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
};

const isDictateShortcutDisabled = (options: {
  isDictationInteractable: boolean;
  activeRecordingMode: RecordingMode | null;
  isMainWindow: boolean;
}): boolean =>
  !options.isDictationInteractable ||
  options.activeRecordingMode === "agent" ||
  !options.isMainWindow;

const isCancelShortcutDisabled = (
  isActiveSession: boolean,
  hasNoUnfinishedTake: boolean,
  isMainWindow: boolean,
): boolean => (!isActiveSession && hasNoUnfinishedTake) || !isMainWindow;

const isAgentShortcutDisabled = (options: {
  isDictationInteractable: boolean;
  assistantModeEnabled: boolean;
  activeRecordingMode: RecordingMode | null;
  isMainWindow: boolean;
}): boolean =>
  !options.isDictationInteractable ||
  !options.assistantModeEnabled ||
  options.activeRecordingMode === "dictate" ||
  !options.isMainWindow;

const cleanupSessionQuietly = (session: { cleanup: () => void }): void => {
  try {
    session.cleanup();
  } catch (error) {
    getLogger().warning(`Session cleanup failed after startup: ${error}`);
  }
};

type StartupAudioReplayOptions = {
  buffer: {
    setSink: (sink: (chunk: Float32Array, offset: number) => void) => void;
    replay: () => void;
    replayAsync: (
      drain: (chunk: Float32Array, offset: number) => Promise<void>,
      signal?: AbortSignal,
    ) => Promise<void>;
    reset: () => void;
  };
  forward: (chunk: Float32Array, offset: number) => void;
  waitForAudioDrain?: () => Promise<boolean>;
  markAudioReady: () => void;
};

const replayStartupAudioThrough = async (
  options: StartupAudioReplayOptions,
  signal?: AbortSignal,
): Promise<void> => {
  const { buffer, forward, waitForAudioDrain, markAudioReady } = options;
  buffer.setSink(forward);
  if (waitForAudioDrain) {
    await buffer.replayAsync(async (chunk, offset) => {
      forward(chunk, offset);
      if (!(await waitForAudioDrain())) {
        throw new Error("Provider audio startup replay could not drain.");
      }
    }, signal);
  } else {
    buffer.replay();
  }
  buffer.reset();
  markAudioReady();
};

const reportLiveProviderUnavailable = (options: {
  markUnavailable: () => void;
  stopForwarding: () => void;
  resetStartupBuffer: () => void;
  markAudioReady: () => void;
  publishOutcome: (text: string) => void;
  unavailableMessage: string;
  stillRecording: boolean;
  error: unknown;
}): void => {
  options.markUnavailable();
  options.stopForwarding();
  options.resetStartupBuffer();
  options.markAudioReady();
  if (options.stillRecording) {
    options.publishOutcome(options.unavailableMessage);
  }
  getLogger().info(
    `Live provider unavailable; continuing local capture: ${String(options.error).slice(0, 120)}`,
  );
};

export const DictationSideEffects = () => {
  const intl = useIntl();

  // The composer popout is a separate webview that loads the same SPA. Dictation
  // is owned by the main window only — in any other window the dictation
  // hotkeys, held-key style switching, and click-to-dictate pipeline must stay
  // inert so we never run two dictation sessions at once.
  const isMainWindow = getCurrentWindow().label === "main";

  const strategyRef = useRef<BaseStrategy | null>(null);
  const sessionRef = useRef<TranscriptionSession | null>(null);
  const segmentDeliveryLeasesRef = useRef(
    new WeakMap<TranscriptionSession, { open: boolean }>(),
  );
  const audioChunkUnlistenRef = useRef<UnlistenFn | null>(null);
  const audioIntakeRef = useRef<SessionAudioIntake | null>(null);
  const recordingOperationRef = useRef(0);
  /**
   * Identity of the recording and the work it produced.
   *
   * A new start takes the next value; nothing else does. That is what makes it
   * usable as the identity a cancel prompt is opened against, because the prompt
   * has to keep addressing the same utterance after the recording ended. The
   * operation token cannot serve that purpose: retiring a detached stop
   * invalidates it, so a prompt opened before the stop would stop matching the
   * take it is meant to cancel.
   */
  const utteranceRef = useRef(0);
  /**
   * The language this recording is transcribed in, resolved once at its start.
   *
   * The selection can be a sentinel -- `keyboard-layout` names the layout in use
   * at that moment, and providers reject the word. Resolving it at the stop or,
   * worse, after the pill was freed would read a layout the user has since
   * changed, so the concrete code is captured here and the take carries it.
   */
  const recordingLanguageRef = useRef<string | null>(null);
  // The agent panel can stay open across multiple takes. Its mode is not a
  // microphone claim, and sessionRef is not set yet while preparing a start.
  const hasActiveTakeRef = useRef(false);
  const invalidateRecordingOperation = useCallback(() => {
    recordingOperationRef.current += 1;
    hasActiveTakeRef.current = false;
  }, []);
  const audioIntakeSubscriptionFailedRef = useRef(false);
  /** True when this recording's live provider failed to start. */
  const liveProviderUnavailableRef = useRef(false);
  /**
   * The recording that owns the pill's terminal outcome.
   *
   * A take carries the number it was made under, and an outcome it publishes
   * later is dropped once a newer recording has taken the pill, so an old
   * take's result can never overwrite a new recording's Connecting, Recording
   * or Loading state.
   */
  const outcomeSessionGateRef = useRef(createOutcomeSessionGate());
  /** Session kind of the open recording; read at stop by the empty-result handler. */
  const recordingSessionKindRef = useRef<TranscriptionSessionKind>("local");
  const recordingSessionKindBySessionRef = useRef(
    new WeakMap<TranscriptionSession, TranscriptionSessionKind>(),
  );
  const recordingAudioDisclosureRef = useRef(
    getTranscriptionAudioDisclosure(getAppState()),
  );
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
  /** The utterance the open cancel prompt belongs to. */
  const cancelPromptUtteranceRef = useRef<number | null>(null);
  /**
   * Which prompt owns the identity above.
   *
   * Two prompts can be in the air at once -- the user starts the next recording
   * and presses Cancel again while the first toast's IPC is still pending. The
   * ticket is what tells a late answer, from either the timer or a failed toast,
   * that it no longer describes the prompt the pill is showing; without it a
   * stale failure cleared a live prompt and confirming it did nothing.
   */
  const cancelPromptTicketRef = useRef(0);
  /**
   * How many teardowns are running that own the pill's next idle.
   *
   * A standalone abort owns it until it has published it itself, and the
   * reconciliation heartbeat must not publish into that window.
   */
  const idleTeardownRef = useRef(0);
  // The stop gate is the single answer to "may a new recording start yet". It
  // also owns when the pill may be told to go idle, so the two cannot drift.
  const stopGateRef = useRef(createDictationStopGate());
  /** Where finished utterances queue to insert their text in order. */
  const deliveryQueueRef = useRef(createDictationDeliveryQueue());
  /** Monotonic take number, so logs can pair a take with its delivery. */
  const takeSequenceRef = useRef(0);
  /** Takes that have been captured and are not finished yet. */
  // The cancel shortcut is disabled while no session is active, but a take can
  // still be finalizing with the pill idle. This count is what keeps the
  // shortcut live for exactly that window.
  const [unfinishedTakeCount, setUnfinishedTakeCount] = useState(0);
  const takeRegistryRef = useRef(
    createDictationTakeRegistry<DictationTake>(
      (error) =>
        getLogger().warning(`Could not cancel a take's finalize: ${error}`),
      (size) => setUnfinishedTakeCount(size),
    ),
  );
  const lifecycleLogRef = useRef(createDictationLifecycleLog());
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
  // Drives the hotkey props, which are re-grabbed on every render. A click does
  // not wait for that render, so the listeners read `canAcceptDictationInput`.
  const isDictationInteractable = resolveDictationInteractable({
    isDictationUnlocked,
    isStopping,
    hasPendingReview,
  });
  const canAcceptDictationInput = useCallback(
    // Reads the store and the gate instead of the render values on purpose: a
    // native click arrives between commits, and the stop that released the gate
    // may not have rendered yet. `getAppState()` is only reachable off-render,
    // so this is the one place the live values can be read from.
    (): boolean =>
      resolveDictationInteractable({
        isDictationUnlocked: getIsDictationUnlocked(getAppState()),
        isStopping: stopGateRef.current.isHeld(),
        hasPendingReview: getAppState().pendingPillReview !== null,
      }),
    [],
  );
  const pillVisibility = useAppStore((state) =>
    getEffectivePillVisibility(state.userPrefs?.dictationPillVisibility),
  );

  const dictationControllerRef = useRef<ActivationController | null>(null);
  const voiceOriginRef = useRef(false);
  const takeVoiceActivatedRef = useRef(false);
  const takeActivationPhrasesRef = useRef<VoiceActivationPhrases | null>(null);
  const takeNativeTrimmedWakeRef = useRef(false);
  const voiceKeepFromSampleRef = useRef<number | null>(null);
  const voiceTakeGenerationRef = useRef(0);
  const voiceStopCommandRef = useRef(false);
  const voiceStopSealedRef = useRef(false);
  const voiceTakeRefs = useMemo(
    () => ({
      origin: voiceOriginRef,
      takeActivated: takeVoiceActivatedRef,
      keepFromSample: voiceKeepFromSampleRef,
      stopCommand: voiceStopCommandRef,
      stopSealed: voiceStopSealedRef,
      generation: voiceTakeGenerationRef,
    }),
    [],
  );
  const { cueRef: voiceActivationCueRef } = useVoiceActivationSubscription(
    dictationControllerRef,
    voiceTakeRefs,
  );

  const dictationController = useMemo(() => {
    const activation = bindRecordingActivation(
      async (claim, isStillWanted, generation) => {
        // The visual feedback preference belongs to a voice-activated start.
        // A manual hotkey always reveals the pill, as it did before voice
        // activation existed.
        if (voiceOriginRef.current) {
          await revealPillForVisualCue(revealPillForActivityIfHidden);
        } else {
          await revealPillForActivityIfHidden();
        }
        if (!isStillWanted()) {
          // The reveal was cancelled, so `startDictationRecording` never ran and
          // its consume never cleared what this wake set. Release only this
          // attempt's wake: a newer one may own the refs and the worker wake now.
          releaseCancelledWake(
            voiceTakeRefs,
            voiceActivationCueRef,
            generation,
            declineWake,
          );
          return;
        }
        await startDictationRecording(claim);
      },
      () => recordingOperationRef.current,
      () => stopDictationRecording(),
      () => dictationControllerRef.current?.isStopping ?? false,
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
      async (claim, isStillWanted) => {
        await revealPillForActivityIfHidden();
        if (!isStillWanted()) return;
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
          async (claim, isStillWanted) => {
            await revealPillForActivityIfHidden();
            if (!isStillWanted()) return;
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
      liveProviderUnavailableRef.current = false;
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
    // Nothing is left to confirm once the prompt is gone, and anything still in
    // the air belongs to a prompt that is no longer showing.
    cancelPromptUtteranceRef.current = null;
    cancelPromptTicketRef.current += 1;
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
   *
   * The ordering rule for every phase write in this component: writes leave in
   * program order, and a write is never retried once a newer phase has been
   * issued. That is what makes it safe to dispatch a phase without awaiting its
   * acknowledgement -- the loading label, in particular -- because the only
   * writer that could come after it is the idle, and the idle is issued by the
   * stop gate's release, which happens after the label has been dispatched.
   */
  const sendPhaseToPill = useCallback(async (phase: OverlayPhase) => {
    // Every caller dispatches a phase without waiting for it, so this promise
    // must never reject. The statements before the guard are a ref write, a
    // stage-text call that handles its own rejection, and a counter increment:
    // none of them can throw, and the only await that can fail is inside it.
    lastPhaseSentRef.current = phase;
    if (phase === "idle") sendPillStageText(null);
    const bookkeeper = phaseBookkeeperRef.current;
    const seq = bookkeeper.issue(phase);
    try {
      await sendPillPhase(phase);
      bookkeeper.markSent(seq, phase);
    } catch (error) {
      getLogger().warning(
        `Failed to send phase ${phase} to pill: ${error}; retrying once`,
      );
      // A newer phase may have been issued while this one was in flight. The
      // native pill stores whatever arrives last, so a late retry of "idle"
      // would repaint a pill whose next stop already began -- the very state a
      // click can be refused in.
      if (!bookkeeper.isLatest(seq)) {
        // The newer write is the one the pill is waiting for; this one is gone.
        bookkeeper.markFailed(seq);
        return;
      }
      try {
        await sendPillPhase(phase);
        bookkeeper.markSent(seq, phase);
      } catch (retryError) {
        // Both attempts failed. Recording that is what lets the heartbeat see
        // that the newest phase never landed, instead of trusting the phase it
        // acknowledged before this one.
        bookkeeper.markFailed(seq);
        getLogger().error(
          `Failed to send phase ${phase} to pill on retry: ${retryError}`,
        );
      }
    }
  }, []);

  /**
   * The only way an idle phase reaches the pill.
   *
   * Every finalization path ends by asking for idle, and each of them used to
   * send it directly. That is how the pill came to advertise a ready, clickable
   * idle while the stop was still tearing down and a start was still refused:
   * the phase went out at the first of those paths, the gate opened at the last.
   * Routing them all through the stop gate makes the ordering a property of the
   * mechanism instead of a property of each call site, so a finalization path
   * added later cannot reintroduce the gap.
   */
  const publishIdle = useCallback(
    async (trace?: DictationLifecycleTrace | null) => {
      const log = lifecycleLogRef.current;
      recordIdleStep(trace, log, "idle-requested");
      if (stopGateRef.current.requestIdle() === "defer") {
        recordIdleStep(trace, log, "idle-deferred");
        return;
      }
      // `set_phase` is dispatched before this returns, and the phase bookkeeper
      // records it as the last phase sent, so the step is true once issued. A
      // failed write retries and logs inside `sendPhaseToPill`.
      const publishing = sendPhaseToPill("idle");
      recordIdleStep(trace, log, "idle-published");
      await publishing;
    },
    [sendPhaseToPill],
  );

  /**
   * Open the recording-start gate and pay the idle the pill is owed.
   *
   * The order is the fix. The gate opens first, so the phase that tells the user
   * the pill is ready cannot arrive before the app can honour a click on it. The
   * idle phase is dispatched without being awaited, so the stop handoff and the
   * deferred History write do not sit behind an IPC round trip.
   */
  const releaseStopGate = useCallback(() => {
    const idleWasHeld = stopGateRef.current.release();
    lifecycleLogRef.current.record(
      "stop-gate-released",
      idleWasHeld ? "idle-follows" : "no-idle-pending",
    );
    setIsStopping(false);
    if (idleWasHeld) void publishIdle();
  }, [publishIdle]);

  /**
   * Shows a terminal outcome for the recording that owns the pill.
   *
   * The session number is captured when a take is made, so a take that
   * finishes after the next recording started is refused. The native pill
   * clears its banner when a recording starts, and this gate is what stops a
   * stale outcome from painting over the pill again once that recording is
   * live, so only the session that still owns the pill may publish.
   *
   * The outcome also has to reach someone who hid the pill or whose pill
   * process is gone, so the router sends it to the app window in those cases.
   * The ownership check is handed to the router and asked again when the
   * message reaches the pill queue, because a recording can start while an
   * earlier banner is still queued.
   */
  const publishTerminalOutcome = useCallback(
    (session: number, outcome: PillOutcome): void => {
      routeTerminalOutcome({
        outcome,
        ownsPill: () => outcomeSessionGateRef.current.owns(session),
        visibilitySentToNative: getPillVisibilitySentToNative,
        sendToPill: sendPillOutcome,
        retractFromPill: () => {
          void dismissToastIfGeneration(getNativeToastGeneration());
        },
        surfaceWindow: surfaceMainWindowDetached,
        showSnackbar: showOutcomeSnackbar,
        onPillError: (error: unknown) => {
          getLogger().warning(
            `Could not show the outcome on the pill: ${String(error)}`,
          );
        },
      });
    },
    [],
  );

  // Phase-reconciliation heartbeat: a phase IPC that failed twice leaves the
  // pill on whatever it drew last, and for a recording that is an idle pill for
  // the whole take. Re-send the newest phase the app issued so a drop heals on a
  // timer. It goes through `publishIdle` for the same reason every other path
  // does, because a heartbeat that jumped the stop gate would recreate the
  // lost-click window on a timer, which is the hardest version to reproduce.
  useEffect(() => {
    if (!isMainWindow) return;
    const interval = setInterval(() => {
      const state = getAppState();
      const bookkeeper = phaseBookkeeperRef.current;
      const phase = resolveHeartbeatPhase({
        recordingActive: state.activeRecordingMode !== null,
        intended: bookkeeper.getLastIssued(),
        settled: bookkeeper.isSettled(),
        inFlight: bookkeeper.isInFlight(),
        teardownOwnsIdle: idleTeardownRef.current > 0,
      });
      if (phase === null) return;
      if (phase === "idle") {
        void publishIdle();
        return;
      }
      void sendPhaseToPill(phase);
    }, PHASE_HEARTBEAT_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [publishIdle, sendPhaseToPill]);

  // While a session is active, drain backlog text into an editable target the
  // user focuses between utterances.
  useDictationBacklogDrain(strategyRef, isMainWindow && isActiveSession);

  const abortRecording = useCallback(
    async (message?: AbortMessage, preserveConcurrentCapture = false) => {
      const ownedAudioChunkUnlisten = audioChunkUnlistenRef.current;
      // Invalidate the operation token first, so an in-flight start tail cannot
      // act on a recording that is over, and end the dim, so a volume write
      // already in flight cannot apply after this returns.
      invalidateRecordingOperation();
      // A voice take cancelled before capture starts must release the wake, or
      // the worker waits out its start timeout, reports unavailable, and blocks
      // later hands-free starts.
      releaseWakeOnAbort(takeVoiceActivatedRef, declineWake);
      // The counter this abort invalidated. A start admitted while the teardown
      // below waits takes the next value, and the pill then belongs to that
      // recording: publishing idle afterwards would paint a ready pill over a
      // live microphone, and a press on it would be refused by the start guard.
      const operationAtAbort = recordingOperationRef.current;
      audioIntakeSubscriptionFailedRef.current = false;
      liveProviderUnavailableRef.current = false;
      audioIntakeRef.current = null;
      providerStartupAbortControllerRef.current?.abort(
        new DOMException("Dictation canceled", "AbortError"),
      );
      providerStartupAbortControllerRef.current = null;
      providerStartupRef.current = null;
      systemVolumeDim.endRecording();
      // The reason is formatted on its own: a template inside this one is what
      // `typescript:S4624` refused, and the line is more readable in two parts.
      const abortReason = message
        ? `, reason=${String(message.body).slice(0, 120)}`
        : "";
      getLogger().info(
        `Aborting recording (hasSession=${String(Boolean(sessionRef.current))}, hasStrategy=${String(Boolean(strategyRef.current))}${abortReason})`,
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
      // From here this teardown owns the pill's idle, and it publishes it last.
      // The heartbeat reads "nothing is recording" as permission, which is true
      // from `clearRecordingState()` onwards -- before the native stop and the
      // strategy cleanup have run -- so it has to see this count instead.
      idleTeardownRef.current += 1;
      clearRecordingState();

      try {
        try {
          session?.cleanup();
        } catch (error) {
          getLogger().warning(`Session cleanup failed during abort: ${error}`);
        }
        let strategyCleanup: Promise<void> | undefined;
        try {
          strategyCleanup = strategy?.cleanup().catch((error) => {
            getLogger().warning(
              `Strategy cleanup failed during abort: ${error}`,
            );
          });
        } catch (error) {
          getLogger().warning(`Strategy cleanup failed during abort: ${error}`);
        }
        await stopNative;
        await strategyCleanup;
        // Idle last: the pill may not advertise a press while the native stop
        // and the strategy cleanup are still running. Deferred while a stop
        // owns the gate, so an abort inside one cannot publish idle ahead of it
        // either. Only while this abort still owns the operation: a recording
        // admitted during the wait above owns the pill now.
        if (
          shouldAbortPublishIdle({
            currentOperation: recordingOperationRef.current,
            operationAtAbort,
          })
        ) {
          await publishIdle();
        }
      } finally {
        // Released whichever way the teardown went: a leaked count would leave
        // the heartbeat unable to heal a dropped idle for the rest of the run.
        idleTeardownRef.current -= 1;
      }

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
      publishIdle,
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
    appTargetToneRef: { value: ToneSnapshot | null };
    createdAt: string;
    persistAllowedAtCapture: boolean;
  }> => {
    const persistAllowedAtCapture = isPersistenceAllowed();
    // The recording this stop belongs to, read before any await. A stop that
    // fails while the next recording is already running must not paint its
    // failure over that recording's pill.
    const outcomeSession = outcomeSessionGateRef.current.current();
    consumeActivationCue("stop", voiceActivationCueRef);
    getLogger().verbose("Invoking stop_recording and fetching a11y info");
    // Focus/app lookups (accessibility tree walk, icon extraction, app
    // target upsert) only feed post-processing and history, so they resolve
    // alongside transcription instead of gating the audio handoff.
    // The target lookup resolves before the accessibility walk, so the holder
    // keeps the tone it captured even when the walk stalls. Finalization reads
    // the holder, so a lookup that resolves before it runs still supplies its
    // local tone.
    const appTargetToneRef: { value: ToneSnapshot | null } = { value: null };
    const context = Promise.all([
      invoke<TextFieldInfo>("get_text_field_info").catch((error) => {
        getLogger().verbose(`Failed to get text field info: ${error}`);
        return null;
      }),
      tryRegisterCurrentAppTarget()
        .then((appTarget) => {
          // Captured when the target lookup resolves, not after the
          // accessibility walk: a profile deleted or reused while that walk is
          // pending must not turn this take's local app style into a cloud one.
          const appTargetTone = toneSnapshot(
            getAppState(),
            appTarget?.toneId ?? null,
          );
          appTargetToneRef.value = appTargetTone;
          return { appTarget, appTargetTone };
        })
        .catch((error) => {
          getLogger().verbose(`Failed to get current app target: ${error}`);
          const appTargetTone = toneSnapshot(getAppState(), null);
          appTargetToneRef.value = appTargetTone;
          return { appTarget: null, appTargetTone };
        }),
    ]).then(([a11yInfo, { appTarget, appTargetTone }]) => ({
      a11yInfo,
      appTarget,
      appTargetTone,
    }));

    const audio = await getLogger().stopwatch("stopRecording", async () => {
      try {
        // The native stop is recorded on its own, not after the phase write it
        // is raced against: the trace is read to find out how long the
        // microphone was held, and a slow `set_phase` would otherwise be filed
        // under the native stop.
        const stopped = invokeStopRecording().then((outAudio) => {
          lifecycleLogRef.current.record("native-stopped");
          return outAudio;
        });
        // The loading label is dispatched before the native stop is awaited, and
        // it is not awaited: the two writes leave in program order, and the
        // idle that ends this stop is only issued by the gate release further
        // down, so the label cannot overtake it. Waiting for the label's
        // acknowledgement here would put a slow `set_phase` in front of the
        // microphone being free, which is the wait this whole split removes. A
        // write that fails retries inside `sendPhaseToPill`, and that retry is
        // dropped if a newer phase has been issued by then.
        // `sendPhaseToPill` cannot reject (`typescript:S3735` refused the `void`
        // that used to sit here, and a `.catch` would be unreachable), so the
        // dispatch is a plain call.
        sendPhaseToPill("loading");
        const outAudio = await stopped;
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
        publishTerminalOutcome(outcomeSession, {
          text: intl.formatMessage({ defaultMessage: "Recording failed" }),
          tone: "error",
        });
        return null;
      }
    });

    return {
      audio: audio?.outAudio ?? null,
      context,
      appTargetToneRef,
      createdAt: audio?.createdAt ?? dayjs().toISOString(),
      persistAllowedAtCapture,
    };
  }, [intl, publishTerminalOutcome, sendPhaseToPill]);

  /**
   * The idle a finished utterance may still owe the pill.
   *
   * A detached take keeps running long after the pill has moved on, and its
   * finalization paths still end by asking for idle. That request is only
   * meaningful while no newer recording owns the pill: publishing it during one
   * would repaint a live recording as ready and read as a lost click, which is
   * the exact defect the stop gate exists to prevent. Agent mode keeps its stop
   * serial and its surface open, so it publishes as it always did.
   */
  const publishIdleForTake = useCallback(
    async (detached: boolean, lifecycle: DictationLifecycleTrace | null) => {
      const mayPublish = shouldPublishTakeIdle(detached, {
        hasActiveTake: hasActiveTakeRef.current,
        activeRecordingMode: getAppState().activeRecordingMode,
        // An abort in progress holds the microphone until its own cleanup ends,
        // and it publishes the idle itself when no newer recording took over.
        teardownOwnsIdle: idleTeardownRef.current > 0,
      });
      if (!mayPublish) return;
      await publishIdle(lifecycle);
    },
    [publishIdle],
  );

  const processFinalizedRecording = useCallback(
    ({
      audio,
      a11yInfo,
      appTarget,
      toneId,
      toneIsLocal,
      languageCode,
      rawTranscript,
      transcribeResult,
      createdAt,
      persistAllowedAtCapture,
      strategy,
      pipelineTrace,
      lifecycle,
      isAgentMode,
      reviewBeforeInsert,
      detached,
      isCancelled,
      localDataCleared,
    }: FinalizedRecording): Promise<RawStopResp> => {
      if (isCancelled()) {
        getLogger().info(
          "Take cancelled before delivery; nothing will be sent",
        );
        return Promise.resolve({ shouldContinue: false });
      }
      // Every History write of this take goes through one gate: the user can
      // cancel it or clear local data while it is still finalizing, and either
      // one must win over the grant taken at capture.
      const storeUnlessStale: typeof storeTranscription = async (input) => {
        if (isCancelled() || localDataCleared()) {
          getLogger().info(
            "Skipping History write: the take was cancelled or local data was cleared",
          );
          return { transcription: null, wordCount: 0 };
        }
        return storeTranscription(input);
      };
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
          const stored = await storeUnlessStale({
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
            trace: pipelineTrace,
            lifecycle,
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
          storeUnlessStale,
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
            trace: pipelineTrace,
            lifecycle,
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
        toneIsLocal,
        languageCode,
        rawTranscript,
        transcribeResult,
        strategy,
        isAgentMode,
        handleTranscriptTimeoutMs: reviewBeforeInsert
          ? REVIEW_HANDLE_TRANSCRIPT_TIMEOUT_MS
          : HANDLE_TRANSCRIPT_TIMEOUT_MS,
        sendIdle: () => publishIdleForTake(detached, lifecycle),
        storeTranscriptionFn: storeUnlessStale,
        refreshMember,
        showToast,
        persistReviewedTranscript,
        persistTranscriptNow,
        trace: pipelineTrace,
        lifecycle,
        createdAt,
        persistAllowedAtCapture,
      });
    },
    [publishIdleForTake],
  );

  /**
   * Finalize one take against the values it captured at stop.
   *
   * Nothing below reads a surface ref. The pill and the microphone belong to the
   * next recording from the moment the gate opens, so this path can only use
   * what the take copied: its session, its strategy, its style snapshots, its
   * language, its trace. That is what makes the two recordings independent
   * instead of merely interleaved.
   */
  const finalizeCapturedTake = useCallback(
    async (take: DictationTake): Promise<RawStopResp> => {
      const {
        audio,
        context,
        appTargetToneRef,
        createdAt,
        persistAllowedAtCapture,
        audioIntakeSubscriptionFailed,
        audioIntakeDiscontinuous,
        recordingSessionKind,
        strategy,
        lifecycle,
      } = take;

      const storeUnlessStale: typeof storeTranscription = async (input) => {
        if (
          take.cancelled ||
          take.clearGeneration !== getLocalDataClearGeneration()
        ) {
          getLogger().info(
            "Skipping History write: the take was cancelled or local data was cleared",
          );
          return { transcription: null, wordCount: 0 };
        }
        return storeTranscription(input);
      };

      const preserveFailedRecording = (
        transcribeResult: TranscriptionSessionResult | undefined,
      ) =>
        handleEmptyTranscriptionResult({
          audio,
          transcribeResult,
          sessionKind: recordingSessionKind,
          audioIntakeSubscriptionFailed,
          audioIntakeDiscontinuous,
          liveProviderUnavailable: take.liveProviderUnavailable,
          strategy,
          formatMessage: intl.formatMessage,
          showToast,
          showOutcome: (outcome) =>
            publishTerminalOutcome(take.outcomeSession, outcome),
          storeTranscriptionFn: storeUnlessStale,
          refreshMember,
          sendIdle: () => publishIdleForTake(take.detached, take.lifecycle),
          lifecycle,
          createdAt,
          persistAllowedAtCapture,
        });

      if (
        recordingSessionKind === "live-streaming" &&
        take.liveProviderUnavailable
      ) {
        // The provider never opened a socket, so finalize could only hang or
        // return nothing. The waveform is complete, so the stop path keeps it.
        await preserveFailedRecording(undefined);
        return { shouldContinue: false };
      }
      if (
        recordingSessionKind === "live-streaming" &&
        audioIntakeDiscontinuous &&
        !take.session.usesCapturedAudioForFinalize
      ) {
        // Do not wait for a broken live provider to finalize before preserving
        // the waveform: finalize can hang, reject, or return a plausible but
        // incomplete transcript. The caller tears the session down afterward.
        await preserveFailedRecording(undefined);
        return { shouldContinue: false };
      }
      getLogger().info("Finalizing transcription session");
      // Transcription needs only the audio, so it starts before the focus
      // context and style persistence below instead of queueing behind them.
      const transcription = finalizeTakeTranscription(take);

      // Bounded: a focus lookup that never answers must not hold this take's
      // place in the insertion order behind it, because every later take's
      // insert waits on this one's slot. The words are transcribed either way;
      // post-processing simply runs without the accessibility text. The holder
      // keeps the tone the target lookup already resolved, so a lookup that
      // finished before this wait still routes a local app style on device.
      const { a11yInfo, appTarget, appTargetTone } = await withTimeout(
        context,
        STOP_CONTEXT_TIMEOUT_MS,
        "stop context",
      ).catch((error: unknown): StopContext => {
        getLogger().warning(
          `Finalize: ${error instanceof Error ? error.message : String(error)}; continuing without focus context`,
        );
        return {
          a11yInfo: null,
          appTarget: null,
          appTargetTone: appTargetToneRef.value ?? {
            id: null,
            kind: "missing" as const,
          },
        };
      });
      trackAppUsed(appTarget?.name ?? "Unknown");

      // Awaited so an out-of-order finalize cannot overwrite a newer selection.
      await saveTakeStyleForApp(take, appTarget);

      // Manual mode: ONE style applies to the whole utterance and the LATEST
      // selection while recording wins. The stop snapshot (captured before the
      // gate opened) is the authoritative style, so a mid-dictation switch
      // (pill / hotkey / Left-Right) restyles the ENTIRE final transcript, and a
      // switch made for a later take cannot restyle this one.
      // Streamed interim text is never restyled here — DictationStrategy
      // skips post-processing once segments are inserted.
      const liveState = getAppState();
      const finalizeTone = getEffectiveToneAtFinalize({
        // The mode this take stopped in. Reading the live one here would let a
        // switch made while the take finalizes restyle text the user has
        // already spoken, and the switch belongs to the next recording.
        stylingMode: take.stylingModeAtStop,
        toneAtStart: take.tones.start,
        toneAtStop: take.tones.stop,
        liveTone: toneSnapshot(liveState, take.liveSelectedToneId),
        liveSelectionTone: take.liveSelectionTone,
        appTargetTone,
      });
      const toneId = finalizeTone.id;
      const toneIsLocal =
        finalizeTone.kind === "missing"
          ? undefined
          : finalizeTone.kind === "local";
      const transcribeResult = await transcription;
      if (take.cancelled) {
        getLogger().info("dictation take cancelled before delivery");
        return { shouldContinue: false };
      }
      markTakeTranscriptionComplete(take.pipelineTrace);
      const trimmedResult = take.voiceActivated
        ? trimVoiceActivatedResult(
            transcribeResult,
            take.activationPhrases,
            take.stopCommandAccepted,
            take.nativeTrimmedWake,
            take.nativeSealedStop,
          )
        : transcribeResult;
      const rawTranscript = trimmedResult?.rawTranscript;
      logFinalizedTranscript(rawTranscript, toneId, appTarget?.name);

      if (!rawTranscript || !trimmedResult) {
        await preserveFailedRecording(trimmedResult);
        getLogger().warning("finalizeCapturedTake: no complete transcript");
        return { shouldContinue: false };
      }

      return processFinalizedRecording({
        ...take,
        a11yInfo,
        appTarget,
        toneId,
        toneIsLocal,
        rawTranscript,
        transcribeResult: trimmedResult,
        isCancelled: () => take.cancelled,
        localDataCleared: () =>
          take.clearGeneration !== getLocalDataClearGeneration(),
      });
    },
    [processFinalizedRecording, publishIdleForTake, publishTerminalOutcome],
  );

  /**
   * Stop native typing that a cancelled take may already have started.
   *
   * Cancelling the provider session is not enough: text can already be being
   * typed into the field, and cancelling the take does not stop a native typing
   * session that is underway. `cancel_typing` is the same call the blur and
   * Escape paths use, and ReentryGuard serialises it.
   */
  const stopNativeTyping = useCallback((): void => {
    void invoke("cancel_typing").catch((error: unknown) => {
      getLogger().warning(`Failed to stop typing on cancel: ${error}`);
    });
  }, []);

  /**
   * Cancel every take that is still finalizing.
   *
   * The pill is idle while a transcript is being produced, so the cancel
   * shortcut can arrive when there is no recording left to abort. The audio was
   * already captured and belongs to a take, and cancelling has to reach that
   * take: its session is asked to stop, its place in the delivery order is given
   * back so the next utterance is not blocked by work nobody wants, and the
   * take itself skips delivery and persistence.
   *
   * Returns true when at least one take was cancelled.
   */
  const cancelInFlightTakes = useCallback((): boolean => {
    const cancelled = takeRegistryRef.current.cancelAll();
    if (cancelled > 0) stopNativeTyping();
    return cancelled > 0;
  }, [stopNativeTyping]);

  /**
   * Cancel the unfinished takes from one utterance.
   *
   * The prompt the user confirms names the recording they just made. Cancelling
   * every unfinished take would also discard an older take still finalizing,
   * which is words that user never asked to lose.
   */
  const cancelTakesOfUtterance = useCallback(
    (utterance: number): boolean => {
      const cancelled = takeRegistryRef.current.cancelUtterance(utterance);
      if (cancelled > 0) stopNativeTyping();
      return cancelled > 0;
    },
    [stopNativeTyping],
  );

  /**
   * Cancel whatever dictation is live: the recording, or the take that outlived
   * it.
   *
   * Every cancel control ends here. The keyboard shortcut, the confirmation on
   * the cancel toast and the native pill's own cancel all used to abort only a
   * recording, which no longer exists once the pill has gone idle; the words the
   * user cancelled would still be transcribed and inserted.
   */
  const cancelDictationNow = useCallback(
    async (options?: { utterance?: number }): Promise<void> => {
      // A finalizing take and a live recording can coexist, because the take
      // outlives the recording that produced it. The takes are cancelled first so
      // a live recording's abort cannot hide one, and the abort still runs when
      // there is a surface left to tear down.
      //
      // Scoped to one utterance, both halves narrow: only that utterance's takes
      // are cancelled, so an older take still finalizing keeps its words, and the
      // recording is aborted only if it is that utterance's own -- a newer
      // recording is someone else's work.
      const utterance = options?.utterance;
      const cancelledTake =
        utterance === undefined
          ? cancelInFlightTakes()
          : cancelTakesOfUtterance(utterance);
      const abortsLiveRecording =
        utterance === undefined || utterance === utteranceRef.current;
      if (
        abortsLiveRecording &&
        (getAppState().activeRecordingMode !== null || !cancelledTake)
      ) {
        await abortRecording();
      }
    },
    [abortRecording, cancelInFlightTakes, cancelTakesOfUtterance],
  );

  /**
   * Run the detached part of a stop: wait for the utterance in front of this
   * one, finalize, deliver, and give back everything the take owns.
   *
   * The slot is released here, in `finally`, so a take that fails still lets the
   * next one deliver, and the session and strategy are cleaned up only after the
   * delivery they belong to has finished.
   */
  const runDictationTake = useCallback(
    async (take: DictationTake): Promise<RawStopResp> => {
      const waitedFrom = performance.now();
      let res: RawStopResp = { shouldContinue: false };
      takeRegistryRef.current.add(take);
      try {
        await take.slot.barrier;
        // From here this take may type, so a cancel must not hand its place in
        // the insertion order to the next take: this take's `finally` gives the
        // slot back after `settleBeforeRelease`.
        take.delivering = true;
        if (take.cancelled) return res;
        recordDictationLifecycle(
          take.lifecycle,
          "delivery-barrier-open",
          `waited=${Math.round(performance.now() - waitedFrom)}ms`,
        );
        // Only a take that owns the pill labels it: the pill draws stage text
        // inside its loading presentation, and a detached take released that
        // phase at stop. Writing the label anyway would either be invisible or
        // land on the next recording's pill.
        if (!take.detached) {
          sendPillStageText(
            intl.formatMessage({ defaultMessage: "Transcribing" }),
          );
        }
        res = await finalizeCapturedTake(take);
      } catch (error) {
        const errorName = error instanceof Error ? ` [name=${error.name}]` : "";
        getLogger().error(
          `Error during dictation finalization: ${error}${errorName}`,
        );
        res = { shouldContinue: false, abortMessage: String(error) };
      } finally {
        // Kept registered until its typing has settled: a cancel that arrives
        // while this take is still being typed into the field has to find it,
        // or the cancel path has nothing to send `cancel_typing` at.
        try {
          if (take.retiresSurface) {
            try {
              take.session.cleanup();
            } catch (error) {
              getLogger().warning(
                `Session cleanup failed after stop: ${error}`,
              );
            }
            try {
              await take.strategy.cleanup();
            } catch (error) {
              getLogger().warning(
                `Strategy cleanup failed after stop: ${error}`,
              );
            }
          }
          // A timed-out take can still be typing into the field. Its slot is the
          // next take's place in the insertion order, so it is given back only
          // once that has stopped, and it is given back even if the wait fails.
          await settleBeforeRelease(res.settles);
          // That wait is bounded, so a hung handler can outlive it with the
          // session still typing. Closing delivery is what keeps it out of the
          // field -- the next take's words are already queued behind this
          // slot -- while its answer still reaches History: the user did not
          // cancel, and a transcript that arrived too late to be typed is still
          // one they spoke.
          take.deliveryClosed = true;
          take.segmentDeliveryLease.open = false;
          take.slot.release();
        } finally {
          takeRegistryRef.current.remove(take);
        }
      }
      getLogger().info(
        `dictation take ${take.sequence} finished: shouldContinue=${res.shouldContinue}, abortMessage=${res.abortMessage ?? "none"}`,
      );
      return res;
    },
    [finalizeCapturedTake, intl],
  );

  /**
   * Report what a finished take produced, without owning the surface.
   *
   * History persistence is started here and never awaited: the pill has been
   * idle since before this take began finalizing, so a start clicked during a
   * slow save must not sit behind the disk write and the DB insert.
   */
  const reportStopOutcome = useCallback((res: RawStopResp) => {
    if (res.abortMessage) {
      playAlertSound();
      runToast(
        showToast({
          message: res.abortMessage,
          toastType: "error",
          duration: 8_000,
        }),
      );
    }
    res.persist?.().catch((error: unknown) => {
      getLogger().error(
        `Deferred transcription persistence failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }, []);

  /**
   * Give back the agent turn that produced nothing.
   *
   * Agent mode leaves its session and strategy in place after a stop, because
   * the conversation continues. A turn whose transcript was filtered out, or
   * whose provider failed, is not continued: keeping the mode selected would
   * refuse ordinary dictation until the panel is closed, and keeping the
   * conversation would leave the next turn answering from the failed one.
   * This is the teardown the abort path used to do for that result.
   */
  const discardAgentTurn = useCallback(() => {
    const session = sessionRef.current;
    const strategy = strategyRef.current;
    sessionRef.current = null;
    strategyRef.current = null;
    try {
      session?.cleanup();
    } catch (error) {
      getLogger().warning(
        `Session cleanup failed after a failed turn: ${error}`,
      );
    }
    try {
      strategy?.cleanup().catch((error: unknown) => {
        getLogger().warning(
          `Strategy cleanup failed after a failed turn: ${error}`,
        );
      });
    } catch (error) {
      getLogger().warning(
        `Strategy cleanup failed after a failed turn: ${error}`,
      );
    }
    clearRecordingState();
  }, [clearRecordingState]);

  /**
   * Give the recording surface back to the app.
   *
   * Everything here is synchronous and runs before the gate opens, so a click
   * that the idle phase invites lands on a surface that is actually ready. The
   * session and strategy are deliberately not cleaned up here: they belong to
   * the take that is still finalizing, which is the whole point of the split.
   */
  const retireRecordingSurface = useCallback(() => {
    sessionRef.current = null;
    strategyRef.current = null;
    audioIntakeSubscriptionFailedRef.current = false;
    liveProviderUnavailableRef.current = false;
    providerStartupRef.current = null;
    // Invalidate the operation token so an in-flight start tail can never arm
    // timers for this recording now that it has ended.
    invalidateRecordingOperation();
    // Timers must be cleared even when the transcribe chain fails or the
    // watchdog fires, so no stale auto-stop can fire into the next session.
    clearRecordingTimers();
    // The take already read these; drop them so the next session cannot
    // inherit this utterance's tone.
    clearUtteranceToneSnapshots();
    clearRecordingState();
    // The controller goes idle before the gate opens, so a click that the pill
    // invites from the idle phase published by `releaseStopGate` lands on an
    // idle activation rather than a controller that is still stopping.
    hardResetHotkeyState();
  }, [
    clearRecordingState,
    clearRecordingTimers,
    clearUtteranceToneSnapshots,
    hardResetHotkeyState,
    invalidateRecordingOperation,
  ]);

  /**
   * Capture the stop and confirm the recording is still the live one.
   *
   * This is the only part of a stop the pill still waits on, and it ends where
   * the microphone does: `stop_recording` has returned, the live intake is
   * released, and every value the finalize path needs has been copied out of the
   * refs. Anything slower than that belongs to the take.
   *
   * Apart from `beginDictationTake` so the take is built by a function that only
   * has to decide what survived the waits: this one owns the audio and the refs,
   * and answers with the failure the abort path owns when there is nothing to
   * build. Both checks compare the locals with the live refs, because an abort
   * clears the refs and tears the session down while the locals still point at
   * it, and the capture and the provider startup are two windows it can land in.
   */
  const captureStopForTake = useCallback(async (): Promise<
    | {
        status: "captured";
        audio: StopRecordingResponse;
        context: Promise<StopContext>;
        appTargetToneRef: { value: ToneSnapshot | null };
        createdAt: string;
        persistAllowedAtCapture: boolean;
        session: TranscriptionSession;
        strategy: BaseStrategy;
        /**
         * Seal this stop's live intake and give it back.
         *
         * The caller runs it once a provider that was still starting has
         * settled, because the seal reads the offset the replay advances.
         */
        sealLiveAudio: () => boolean;
      }
    | { status: "failed"; message?: AbortMessage }
  > => {
    const ownedAudioChunkUnlisten = audioChunkUnlistenRef.current;
    const ownedAudioIntake = audioIntakeRef.current;
    const refs = readCaptureRefs(sessionRef.current, strategyRef.current);
    if (!refs) return { status: "failed" };
    const { session, strategy } = refs;

    // A press can land while the start is still preparing. The language
    // resolve, the style load, the audio-intake subscription and the strategy's
    // app-target lookup all run in front of `start_recording`, and the
    // microphone is shut for the whole of it. Nothing was captured, so there is
    // no take: finalizing one would run a transcription on empty audio and
    // publish the pill's idle from that take's detached path, which is the
    // loading-then-idle flash with no transcript behind it. Cancelling the
    // start is what the press meant, and the abort path owns the idle.
    if (!hasLiveNativeRecording()) {
      getLogger().info(
        "captureStopForTake: the microphone never opened; cancelling the start",
      );
      return { status: "failed" };
    }

    const {
      audio,
      context,
      appTargetToneRef,
      createdAt,
      persistAllowedAtCapture,
    } = await captureStopRecordingInfo();
    if (!audio) {
      getLogger().warning("captureStopForTake: no audio data received");
      return {
        status: "failed",
        message: {
          body: intl.formatMessage({
            defaultMessage: "No audio data received",
          }),
        },
      };
    }
    // The capture awaited the loading-phase IPC, and an abort can land in that
    // window.
    if (
      !recordingStillLive(
        session,
        strategy,
        sessionRef.current,
        strategyRef.current,
      )
    ) {
      getLogger().warning(
        "captureStopForTake: the recording was aborted during capture",
      );
      return { status: "failed" };
    }
    warnOfShortCapture(intl, audio);
    // Sealing is handed back rather than done here. A provider that is still
    // connecting replays the chunks this recording buffered before it was
    // ready, and that replay moves the offset the missing tail is measured
    // against; sealing first would forward the whole waveform into a sink that
    // is not installed yet and then replay it again. The caller seals once the
    // start it was waiting for has settled, which is also the point the
    // recording's own liveness is re-read at.
    const sealLiveAudio = (): boolean => {
      const discontinuous = sealAndCheckLiveAudioDiscontinuity(
        recordingSessionKindBySessionRef.current.get(session) ??
          recordingSessionKindRef.current,
        ownedAudioIntake,
        audio,
      );
      releaseCapturedIntake(
        audioChunkUnlistenRef,
        audioIntakeRef,
        ownedAudioChunkUnlisten,
        ownedAudioIntake,
      );
      return discontinuous;
    };
    return {
      status: "captured",
      audio,
      context,
      appTargetToneRef,
      createdAt,
      persistAllowedAtCapture,
      session,
      strategy,
      sealLiveAudio,
    };
  }, [captureStopRecordingInfo, intl]);

  const beginDictationTake =
    useCallback(async (): Promise<DictationTakeStart> => {
      // Which utterance this take belongs to, read before anything can start the
      // next one. A cancel prompt names an utterance, and this is what lets the
      // confirmation reach this take and only this take.
      const utterance = utteranceRef.current;
      // Capture the voice-take metadata at stop entry, before any await lets the
      // next take overwrite the shared refs. The ownership flag falls with the
      // capture so a halt that lands after this take cannot cut the next one.
      const voiceActivated = claimVoiceTakeForStop(takeVoiceActivatedRef);
      const activationPhrases = takeActivationPhrasesRef.current;
      const nativeTrimmedWake = takeNativeTrimmedWakeRef.current;
      const pendingProviderStartup = providerStartupRef.current;
      const audioIntakeSubscriptionFailed =
        audioIntakeSubscriptionFailedRef.current;
      const outcomeSession = outcomeSessionGateRef.current.current();
      const tones = utteranceTonesRef.current.read();
      // Read once, at this take's own stop. Finalization uses these values
      // instead of the live ones: a switch made while this take finalizes is a
      // choice for the next recording, and letting it through would restyle
      // text the user already spoke under the other mode.
      const {
        stylingModeAtStop,
        liveSelectedToneId,
        explicitChoiceVersionAtStop,
        liveSelectionTone,
        languageCode,
        isAgentMode,
        reviewBeforeInsert,
      } = readOpeningTakeState(getAppState(), recordingLanguageRef.current);
      const { detached, retiresSurface } = readTakeShape(
        isAgentMode,
        reviewBeforeInsert,
      );
      const pipelineTrace = pipelineTraceRef.current;
      const lifecycle = lifecycleLogRef.current.trace();
      const clearGeneration = getLocalDataClearGeneration();

      getLogger().info("Stopping recording");
      clearRecordingTimers();
      // The recording is over from here, so the dim is ended now rather than after
      // transcription finishes below. A dim this recording started can still be in
      // flight: it reads the system volume and writes the dimmed one, and a stop
      // landing between the two has nothing to put back. Ending the dim here is
      // what makes that dim give up, so it cannot apply after the stop with no
      // restore following it.
      systemVolumeDim.endRecording();

      const captured = await captureStopForTake();
      if (captured.status === "failed") return captured;
      const {
        audio,
        context,
        appTargetToneRef,
        createdAt,
        persistAllowedAtCapture,
      } = captured;
      const { session, strategy } = captured;
      const recordingSessionKind =
        recordingSessionKindBySessionRef.current.get(session) ??
        recordingSessionKindRef.current;

      // The second window an abort can land in, and the one wait a stop cannot
      // move behind the gate; the helper says why liveness is read after it.
      const stillLive = () =>
        recordingStillLive(
          session,
          strategy,
          sessionRef.current,
          strategyRef.current,
        );
      if (await startupCancelledTake(pendingProviderStartup, stillLive)) {
        // The abort that cancelled this stop has already released the intake
        // it owned, so there is nothing left here to seal.
        return { status: "failed" };
      }
      // The seal belongs after that wait, not inside the capture: the audio
      // this stop retained is measured against what the provider actually
      // received, and a start still opening has not received it yet.
      const audioIntakeDiscontinuous = captured.sealLiveAudio();
      // Read after the startup wait: a stop pressed mid-handshake learns the
      // provider failed only when that promise settles, and the take has to
      // carry the answer. A start that superseded this one has already made
      // the stop return above, so a reset flag cannot be misread here.
      const liveProviderUnavailable = liveProviderUnavailableRef.current;
      // Read the accepted-stop marks after the capture, so a stop the worker
      // accepts while the audio is being sealed still trims the phrase. No next
      // take can start while the controller is stopping, so these still belong
      // to this take.
      const stopCommandAccepted = voiceStopCommandRef.current;
      const stopBoundaryAccepted = voiceStopSealedRef.current;
      // A sink rebuilt before the seal drops the boundary, so an accepted
      // boundary alone does not mean the phrase left the audio. The text
      // fallback has to run whenever native did not trim.
      const nativeSealedStop = stopPhraseSealedNatively(
        stopBoundaryAccepted,
        audio.trimmedSamples,
      );

      const segmentDeliveryLease = segmentDeliveryLeasesRef.current.get(
        session,
      ) ?? { open: false };
      segmentDeliveryLease.open = true;
      const take: DictationTake = {
        slot: deliveryQueueRef.current.reserve(),
        sequence: ++takeSequenceRef.current,
        session,
        segmentDeliveryLease,
        onCancel: () => {
          segmentDeliveryLease.open = false;
        },
        strategy,
        audio,
        context,
        appTargetToneRef,
        createdAt,
        persistAllowedAtCapture,
        recordingSessionKind,
        audioIntakeSubscriptionFailed,
        audioIntakeDiscontinuous,
        liveProviderUnavailable,
        outcomeSession,
        tones,
        liveSelectedToneId,
        liveSelectionTone,
        stylingModeAtStop,
        explicitChoiceVersionAtStop,
        languageCode,
        pipelineTrace,
        lifecycle,
        isAgentMode,
        reviewBeforeInsert,
        clearGeneration,
        detached,
        voiceActivated,
        activationPhrases,
        stopCommandAccepted,
        nativeTrimmedWake,
        nativeSealedStop,
        utterance,
        cancelled: false,
        deliveryClosed: false,
        // Set once this take is past its barrier and may be typing; the cancel
        // path reads it to decide whether the slot may be given back now.
        delivering: false,
        retiresSurface,
      };
      // The take owns this strategy from here. Cancelling has to reach the
      // delivery that is still ahead. A detached take draws no progress label,
      // though it may publish idle when the pill is free: `markDetached` below
      // suppresses the progress and stage labels this take would otherwise
      // write, and `publishIdleForTake` decides the idle separately, only when
      // no recording holds the pill.
      // Delivery stops for three reasons: the user's cancel, the take's place in
      // the field closing when it gave its slot back, and a clear of local data
      // starting after this take was captured. The last one has no other guard
      // on the typing path -- a detached take is not aborted by the clear, and
      // `simulate_type` writes to the focused field without consulting the write
      // gate the remote branch uses -- so the words would land after the user
      // asked for everything to be gone. Persistence reads `cancelled` alone, so
      // a late transcript is still written to History.
      strategy.setCancellationCheck(
        () =>
          take.cancelled ||
          take.deliveryClosed ||
          take.clearGeneration !== getLocalDataClearGeneration(),
      );
      if (detached) strategy.markDetached();
      return { status: "captured", take };
    }, [captureStopForTake, clearRecordingTimers, systemVolumeDim]);

  const stopRecording = useCallback(async () => {
    if (stopGateRef.current.isHeld()) {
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
    lifecycleLogRef.current.record("stop-requested");
    setIsStopping(true);
    pipelineTraceRef.current = startPipelineTrace();
    markPipeline(pipelineTraceRef.current, "stopped");
    sendPillStageText(
      intl.formatMessage({ defaultMessage: "Finalizing audio" }),
    );
    // Capture the live tone at stop: this is the style the whole utterance is
    // finalized with, so a mid-dictation style switch restyles the entire
    // transcript (and, being persisted, starts the next recording too).
    captureDictationStyleAtStop(utteranceTonesRef.current);

    // The ordering lives in `runDictationStop` so a test can execute it: the
    // gate is held for the whole stop, a take that may detach hands off only
    // after the pill is free, and every path releases the gate.
    await runDictationStop<DictationTake, RawStopResp>({
      holdGate: () => stopGateRef.current.hold(),
      beginTake: beginDictationTake,
      abortFailedStart: (message) => abortRecording(message as AbortMessage),
      releaseGate: releaseStopGate,
      publishIdle,
      retireSurface: retireRecordingSurface,
      retireSerialSurface: (shouldContinue) => {
        // Agent mode keeps its session refs: the strategy carries the open
        // conversation into the next turn. A turn that produced nothing is not
        // that turn, and closes the conversation it was holding.
        invalidateRecordingOperation();
        clearRecordingTimers();
        clearUtteranceToneSnapshots();
        if (!shouldContinue) discardAgentTurn();
        hardResetHotkeyState();
      },
      runTake: runDictationTake,
      reportOutcome: reportStopOutcome,
      onDetachedHandoff: () => {
        lifecycleLogRef.current.record("finalize-detached");
      },
      onDetachedError: (error) => {
        getLogger().error(`Detached dictation take failed: ${error}`);
      },
      onRetireError: (error) => {
        getLogger().warning(`Detached surface retirement failed: ${error}`);
      },
      onCaptureError: (error) => {
        getLogger().error(
          `Error during stopRecording: ${error}${error instanceof Error ? ` [name=${error.name}, stack=${error.stack}]` : ""}`,
        );
      },
    });
  }, [
    abortRecording,
    beginDictationTake,
    clearRecordingTimers,
    clearUtteranceToneSnapshots,
    hardResetHotkeyState,
    invalidateRecordingOperation,
    discardAgentTurn,
    publishIdle,
    releaseStopGate,
    reportStopOutcome,
    retireRecordingSurface,
    runDictationTake,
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
   * A voice take that failed before capture began must release the wake, or the
   * worker waits out its start timeout, reports unavailable, and blocks every
   * later hands-free start.
   */
  const releaseVoiceTake = useCallback((activated: boolean): void => {
    if (!activated) return;
    takeVoiceActivatedRef.current = false;
    declineWake();
  }, []);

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

      releaseVoiceTake(takeVoiceActivatedRef.current);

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
      publishTerminalOutcome(outcomeSessionGateRef.current.current(), {
        text: needsRestart
          ? intl.formatMessage({
              defaultMessage: "Please restart MausVoice to continue",
            })
          : intl.formatMessage({ defaultMessage: "Recording failed" }),
        tone: "error",
      });
    },
    [
      abortRecording,
      clearRecordingState,
      clearRecordingTimers,
      hardResetHotkeyState,
      publishTerminalOutcome,
      releaseVoiceTake,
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

  const NO_VOICE_TAKE: VoiceTake = {
    activated: false,
    keepFromSample: undefined,
    cue: null,
  };

  const startRecording = useCallback(
    async (
      {
        mode,
        language: requestedLanguage,
      }: { mode: RecordingMode; language?: string | null },
      claim: (operation: number) => void,
      voiceTake: VoiceTake = NO_VOICE_TAKE,
    ) => {
      const keepFromSample = voiceTake.keepFromSample;
      const voiceActivated = voiceTake.activated;
      const activationCue = voiceTakeStartCue(
        voiceTake.activated,
        voiceTake.cue,
      );
      const state = getAppState();
      const activationPhrases = voiceTakePhrases(
        voiceActivated,
        getMyUserPreferences(state),
      );
      // The guard runs before the attempt opens: a start it refuses admitted
      // nothing, and opening an attempt first took the live recording's trace
      // away from the stop that recording is about to run.
      assertVoiceStartAdmitted(
        voiceActivated,
        hasActiveTakeRef.current,
        stopGateRef.current.isHeld(),
        { current: state.activeRecordingMode, requested: mode },
      );
      lifecycleLogRef.current.beginAttempt();
      lifecycleLogRef.current.record("start-requested", `mode=${mode}`);
      // Assign only once admission succeeds. A competing start that the guard
      // rejects (for example an additional-language hotkey passing NO_VOICE_TAKE)
      // must not clear the active take's voice origin and phrases, or its final
      // phrase trim would be skipped and the stop command kept in the transcript.
      takeVoiceActivatedRef.current = voiceActivated;
      takeActivationPhrasesRef.current = activationPhrases;
      // Native capture drops the wake phrase audio for every provider, not only
      // local, so the start-phrase text fallback keys off this, not the mode.
      takeNativeTrimmedWakeRef.current = keepFromSample != null;
      // A new take starts with no voice stop yet.
      voiceStopCommandRef.current = false;
      voiceStopSealedRef.current = false;
      const clearGeneration = getLocalDataClearGeneration();
      const operationId = ++recordingOperationRef.current;
      // Publish the whole startup window before the first await. A stop can land
      // before session initialization begins and must wait for it before finalize.
      const startupBarrier = createStartupCompletionBarrier(operationId);
      providerStartupRef.current = startupBarrier.entry;
      // A new recording takes the pill from any take still finishing, so its
      // terminal outcome can no longer paint over this one.
      outcomeSessionGateRef.current.begin();
      liveProviderUnavailableRef.current = false;
      // The recording that is starting, for the cancel prompt's identity. Taken
      // here, before anything else in the start can suspend.
      utteranceRef.current += 1;
      hasActiveTakeRef.current = true;
      let activeSession: TranscriptionSession | null = null;
      try {
        claim(operationId);
        lifecycleLogRef.current.record("start-admitted", `op=${operationId}`);
        audioIntakeSubscriptionFailedRef.current = false;
        audioIntakeRef.current = null;
        const prepareStartStrategy = async (language: string) => {
          // Resolve into a local first: the layout lookup suspends, so a clear
          // or replacement start must not overwrite the current recording.
          const resolvedLanguage =
            await resolveConcreteDictationLanguage(language);
          if (
            !claimResolvedLanguage(
              resolvedLanguage,
              {
                attempt: operationId,
                currentAttempt: recordingOperationRef.current,
                survivedNoClear: attemptSurvivedNoClear(clearGeneration),
              },
              (claimed) => {
                recordingLanguageRef.current = claimed;
              },
              () => {
                hasActiveTakeRef.current = false;
              },
            )
          ) {
            getLogger().warning(
              "Recording start superseded while resolving its language",
            );
            // A local-data clear can supersede this attempt without an abort.
            // Release only if this start still owns the voice wake; a newer
            // start has already replaced the operation and keeps its own wake.
            if (recordingOperationRef.current === operationId) {
              releaseVoiceTake(voiceActivated);
            }
            return null;
          }
          produceAppState((draft) => {
            draft.activeRecordingMode = mode;
            draft.dictationLanguageOverride = language;
            if (mode === "agent") draft.assistantInputMode = "voice";
            else if (!requestedLanguage)
              draft.local.lastDictatedAt = Date.now();
          });
          const announceStart = () => {
            // Capture has not opened yet: the style load, the app-target lookup
            // and the audio-intake subscription all run in front of
            // `start_recording`. An idle pill across that window is
            // indistinguishable from a press that was ignored, and under the
            // default while-active visibility it is not on screen at all. The
            // label goes first, as it does at stop, so the first loading frame
            // already carries it; the recording phase replaces both the moment
            // the microphone opens. Agent mode owns its own surface, so it keeps
            // its presentation.
            if (mode !== "dictate") return;
            sendPillStageText(
              intl.formatMessage({ defaultMessage: "Starting" }),
            );
            void sendPhaseToPill("loading");
          };

          trackStartByMode(mode, requestedLanguage);
          announceStart();

          const strategy = resolveRecordingStrategy(mode, strategyRef.current);
          strategy.adoptDeliveryBarrier(deliveryQueueRef.current.tail());
          const validationError = strategy.validateAvailability();
          if (validationError) {
            await abortRecording(
              {
                title: validationError.title,
                body: validationError.body,
              },
              true,
            );
            return null;
          }
          if (
            !settleStyleLoadStart(
              await prepareAutoStyle(mode, state, operationId),
              operationId,
              recordingOperationRef.current,
              clearGeneration,
              invalidateRecordingOperation,
            )
          ) {
            return null;
          }
          return strategy;
        };
        const language = resolveDictationLanguage(requestedLanguage, state);
        const strategy = await prepareStartStrategy(language);
        if (!strategy) return;

        // Seed the start snapshot after app-based style load. It is the
        // fallback style for the utterance; the snapshot taken at stop (which
        // includes any mid-dictation switch) is the authoritative one. Both read
        // the same live selection the pill names.
        seedDictationStyleAtStart(utteranceTonesRef.current);

        const preferredMicrophone = getMyPreferredMicrophone(state);
        let transcriptPrefs = getTranscriptionPrefs(state);
        const scopedPrefs = await captureOpenAICompatibleRequestScope(
          transcriptPrefs,
          () =>
            recordingOperationRef.current === operationId &&
            attemptSurvivedNoClear(clearGeneration),
        );
        if (!scopedPrefs) return;
        transcriptPrefs = scopedPrefs;
        const {
          sessionKind: takeSessionKind,
          recordingOptions,
          startupTimeoutMs,
        } = recordingStartupContextFor(
          transcriptPrefs,
          recordingLanguageRef.current,
        );
        recordingAudioDisclosureRef.current =
          getTranscriptionAudioDisclosureForPrefs(transcriptPrefs);
        getLogger().info(`Transcription prefs: mode=${transcriptPrefs.mode}`);
        let chunkAdmission: AudioChunkAdmission | null = null;
        const getChunkAdmission = () => chunkAdmission;
        const session = createTranscriptionSession(
          transcriptPrefs,
          getChunkAdmission,
          voiceActivated,
        );
        const segmentDeliveryLease = { open: false };
        segmentDeliveryLeasesRef.current.set(session, segmentDeliveryLease);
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
          startupTimeoutMs,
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
        recordingSessionKindRef.current = takeSessionKind;
        recordingSessionKindBySessionRef.current.set(session, takeSessionKind);
        releaseAudioIntake(audioChunkUnlistenRef);
        audioChunkUnlistenRef.current = intake.unlisten;

        playActivationCue("start", activationCue, currentAudibleFeedback());
        if (session.supportsStreaming()) {
          session.setInterimResultCallback(
            createCurrentSegmentGuard(
              operationId,
              () => recordingOperationRef.current,
              (segment) => {
                if (
                  shouldForwardInterimSegment(
                    takeSessionKind,
                    intake.hasDiscontinuity(),
                  )
                ) {
                  strategy.handleInterimSegment(segment);
                }
              },
              () => segmentDeliveryLease.open,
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
        const startRecordingResult = await settleRecordingStart(
          invokeGuardedRecordingStart(preferredMicrophone, {
            onAdmission: (handle) => {
              chunkAdmission = handle;
            },
            keepFromSample,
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
        );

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
        // The pill can only name a recording that exists, so the recording
        // phase replaces "Starting" here, where `start_recording` has returned
        // and capture is open. Issuing it beside the start instead left the
        // device-open window claiming a recording it did not have. The write is
        // issued in the same turn as the guard above, so a later abort or stop
        // publishes after it and wins; going through the bookkeeper keeps a
        // failed idle retry issued before it from landing afterwards.
        await orderExternalPhaseWrite(
          phaseBookkeeperRef.current,
          "recording",
          () => strategy.setPhase("recording"),
        );
        if (!isCurrentStart()) {
          // A cancel or a replacement lands here as well, while the phase
          // write is in flight. Neither leg below has started the take's
          // limits or its session hook yet, and the path that invalidated this
          // start owns the teardown, so both must not resume into a recording.
          getLogger().warning("Recording start was superseded before it began");
          return;
        }
        const startedSession = session;
        const sessionKind = takeSessionKind;
        const cleanupStartedSession = () =>
          cleanupSessionQuietly(startedSession);
        const replayStartupAudio = (signal?: AbortSignal) =>
          replayStartupAudioThrough(
            {
              buffer: startupAudioBuffer,
              forward: intake.forward,
              waitForAudioDrain: startedSession.waitForAudioDrain
                ? () =>
                    startedSession.waitForAudioDrain?.() ??
                    Promise.resolve(true)
                : undefined,
              markAudioReady: () => {
                audioForwardingReady = true;
              },
            },
            signal,
          );
        const startActiveRecordingEffects = () => {
          startUserRecordingTimers();
          void systemVolumeDim.dim(operationId);
        };

        // Extracted to a nested helper: the live-streaming startup path has
        // enough nested conditionals that keeping it inline pushes
        // `startRecording` past SonarCloud's cognitive-complexity limit.
        const startLiveStreamingStart = () =>
          startLiveStreamingTake({
            operationId,
            session: startedSession,
            sampleRate,
            recordingOptions,
            isCurrentStart,
            cleanupStartedSession,
            replayStartupAudio,
            markUnavailable: () => {
              liveProviderUnavailableRef.current = true;
            },
            stopForwarding: () => intake.stopForwarding(),
            resetStartupBuffer: () => startupAudioBuffer.reset(),
            markAudioReady: () => {
              audioForwardingReady = true;
            },
            publishOutcome: (text) =>
              publishTerminalOutcome(outcomeSessionGateRef.current.current(), {
                text,
                tone: "info",
              }),
            unavailableMessage: intl.formatMessage({
              defaultMessage:
                "Connection unavailable. Recording continues locally.",
            }),
            isStopping: () => stopGateRef.current.isHeld(),
            sendPillStageText,
            providerStartupRef,
            providerStartupAbortControllerRef,
            startupBarrier,
            startActiveRecordingEffects,
            intl,
          });

        if (sessionKind === "live-streaming") {
          startLiveStreamingStart();
          return;
        }

        // The language is part of the recording: a take that outlives the pill
        // must not be transcribed in whatever language is selected when its
        // audio finally reaches the provider.
        await startedSession.onRecordingStart(
          sampleRate,
          undefined,
          recordingOptionsFor(transcriptPrefs, recordingLanguageRef.current),
        );

        if (!isCurrentStart()) {
          getLogger().warning("Session was aborted while starting");
          // The session is not cleaned up here on purpose. Every path that
          // invalidated this start already owns the teardown: an abort calls
          // `session.cleanup()` itself and clears the timers, and a stop hands
          // the session to its take, whose finalize cleans up in its own
          // `finally`. A second cleanup here aborts the take's request scope,
          // which discards the transcript the user is still waiting for.
          return;
        }

        // Capture is open and this start still owns it, so the take's own
        // limits start counting here. Starting them before the guard above
        // let a cancel during the phase write leave timers and the volume dim
        // running over a teardown that had already restored both.
        startActiveRecordingEffects();
        await replayStartupAudio();
      } catch (error) {
        handleStartFailure(error, activeSession, operationId);
      } finally {
        startupBarrier.complete();
        if (providerStartupRef.current === startupBarrier.entry) {
          providerStartupRef.current = null;
        }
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
      publishTerminalOutcome,
      releaseVoiceTake,
      sendPhaseToPill,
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
      const voiceTake = consumeVoiceTake(voiceTakeRefs, voiceActivationCueRef);
      const state = getAppState();
      if (!getIsDictationUnlocked(state)) {
        getLogger().verbose("Dictation not unlocked, ignoring start");
        // A voice take the start path refuses must decline the wake and throw so
        // the controller resets to idle. Otherwise the worker stays in
        // WakeDetected and times out to unavailable, blocking later wakes.
        if (voiceTake.activated) {
          declineWake();
          throw new Error("dictation is locked");
        }
        return;
      }
      if (state.pendingPillReview !== null) {
        getLogger().info("Dictation blocked: review is pending");
        playAlertSound();
        if (voiceTake.activated) {
          declineWake();
          throw new Error("paste review pending");
        }
        return;
      }

      getLogger().info("Starting dictation recording");
      await startRecording({ mode: "dictate" }, claim, voiceTake);
    },
    [startRecording, voiceTakeRefs, voiceActivationCueRef],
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

  /**
   * Cancel the work the prompt was opened for, and nothing else.
   *
   * The prompt outlives the moment it was opened in: five seconds is enough for
   * the recording to end, the pill to go idle and the user to start the next
   * one. Confirming after that used to cancel the *new* recording, because the
   * handler asked what was live now instead of what the prompt was about. The
   * utterance is that identity -- a start takes the next value, a stop does not
   * -- so the prompt still reaches the take its recording produced, and stops
   * reaching anything once the next recording begins.
   */
  const cancelPromptedWork = useCallback(() => {
    const openedAt = cancelPromptUtteranceRef.current;
    cancelPromptUtteranceRef.current = null;
    if (openedAt === null || openedAt !== utteranceRef.current) {
      return;
    }
    // Confirming reaches the recording when one is live and the unfinished
    // take when the pill has already gone idle, so the words the user
    // cancelled cannot still arrive. Scoped to the prompted utterance: an older
    // take still finalizing is not what this prompt asked about.
    void cancelDictationNow({ utterance: openedAt });
  }, [cancelDictationNow]);

  const openCancelPrompt = useCallback(() => {
    const CANCEL_PROMPT_DURATION = 5_000;
    const ticket = cancelPromptTicketRef.current + 1;
    cancelPromptTicketRef.current = ticket;
    cancelPromptUtteranceRef.current = utteranceRef.current;
    cancelPromptTimerRef.current = setTimeout(() => {
      if (cancelPromptTicketRef.current !== ticket) return;
      cancelPromptTimerRef.current = null;
      cancelPromptUtteranceRef.current = null;
    }, CANCEL_PROMPT_DURATION);

    // Only a live-streaming provider already holds the audio at this point, so
    // only that case changes the wording. A batch provider uploads after
    // recording stops and local mode never leaves the machine, so both keep the
    // original prompt rather than claim something was sent.
    void showToast({
      message: getCancelTranscriptPromptMessage(
        recordingAudioDisclosureRef.current,
        intl,
      ),
      toastType: "info",
      action: "confirm_cancel_transcription",
      duration: CANCEL_PROMPT_DURATION,
    }).catch((error) => {
      getLogger().error(`Failed to show cancel transcription toast: ${error}`);
      // The toast queue may already have shown a newer prompt, whose identity
      // this failure has no claim on.
      if (cancelPromptTicketRef.current !== ticket) return;
      cancelPromptUtteranceRef.current = null;
    });
  }, [intl]);

  const promptCancelTranscription = useCallback(() => {
    if (cancelPromptTimerRef.current) {
      // The press is answered against the prompt that is open, so whether it is
      // still that prompt's work decides what happens next: confirming it
      // cancels that work, and a press about something newer closes the stale
      // prompt and asks again instead of being spent on it.
      const stillTheSameWork =
        cancelPromptUtteranceRef.current === utteranceRef.current;
      cancelPromptedWork();
      clearCancelPromptTimer();
      runToast(dismissToast());
      if (!stillTheSameWork) openCancelPrompt();
      return;
    }
    openCancelPrompt();
  }, [cancelPromptedWork, openCancelPrompt]);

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
    isDisabled: isDictateShortcutDisabled({
      isDictationInteractable,
      activeRecordingMode,
      isMainWindow,
    }),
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
    isDisabled: isAgentShortcutDisabled({
      isDictationInteractable,
      assistantModeEnabled,
      activeRecordingMode,
      isMainWindow,
    }),
    controller: agentController,
  });

  useHotkeyFire({
    actionName: CANCEL_TRANSCRIPTION_HOTKEY,
    // A finished recording leaves nothing for the shortcut to abort, but its
    // take can still be transcribing; keeping the shortcut live for that window
    // is what lets the user cancel words that have not landed yet.
    isDisabled: isCancelShortcutDisabled(
      isActiveSession,
      unfinishedTakeCount === 0,
      isMainWindow,
    ),
    onFire: promptCancelTranscription,
  });

  useHotkeyHoldMany({
    isDisabled: isDictateShortcutDisabled({
      isDictationInteractable,
      activeRecordingMode,
      isMainWindow,
    }),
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
    liveProviderUnavailableRef.current = false;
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
    void publishIdle();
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

  useTauriListen<{ text: string }>("assistant-typed-message", (payload) =>
    sendAssistantTypedMessage(payload, isMainWindow, intl),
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
    if (!session || !strategy || stopGateRef.current.isHeld()) return null;
    const operation = recordingOperationRef.current;
    const isCurrent = () =>
      !stopGateRef.current.isHeld() &&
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
          // Through the phase sender, not the strategy: the reconciliation
          // heartbeat re-sends the newest phase the bookkeeper knows about, and
          // a write it never saw would let it repaint "recording" over a pause.
          await sendPhaseToPill("paused");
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
    sendPhaseToPill,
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
          await sendPhaseToPill("recording");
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
  }, [
    getRecordingControlTarget,
    intl,
    sendPhaseToPill,
    startUserRecordingTimers,
  ]);

  useTauriListen<void>("cancel-dictation", () => {
    if (!isMainWindow) return;
    void cancelDictationNow();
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
      // The same handler the shortcut uses, including its ownership check: the
      // take outlives the recording, and the prompt outlives both.
      cancelPromptedWork();
    }
  });

  useTauriListen<void>("on-click-dictate", () => {
    if (!isMainWindow) return;
    const log = lifecycleLogRef.current;
    // Read live rather than from the last render: a native click does not wait
    // for React to commit the stop that just released its gate, and a render
    // that is one frame behind used to turn that click into nothing.
    const intent = resolvePillBodyClickIntent({
      isMainWindow,
      isDictationInteractable: canAcceptDictationInput(),
      isPaused: isPausedRef.current,
    });
    if (intent === "ignore") {
      log.record("pill-click-received");
      // The whole ordering of the utterance that refused the click is on this
      // line, which is what a report of a dropped click needs.
      log.record("pill-click-rejected", "dictation-not-interactable");
      getLogger().warning(
        `Pill click ignored: dictation is still stopping, locked, or under review (${log.format()})`,
      );
      return;
    }
    if (intent === "resume") {
      // Resuming continues the recording that is paused, so the click belongs
      // to its trace and must not open a new attempt.
      log.record("pill-click-received");
      log.record("pill-click-accepted", `intent=${intent}`);
      logResumeFailure(resumeDictation());
      return;
    }
    // A toggle click starts a take when nothing is recording, and stops one
    // when something is. Only the starting click opens an attempt: opening one
    // on a stop click would take the trace away from the recording it ends.
    // The pill is already idle while the previous utterance is still finishing,
    // so without this the click that starts the next take was filed with the
    // utterance the user had just stopped.
    const startsRecording = getAppState().activeRecordingMode === null;
    if (startsRecording) log.beginAttempt();
    log.record("pill-click-received");
    // Scoped by the operation this click resolves to: the start that follows a
    // stop can arrive inside the debounce window the stop opened, and it is a
    // different press, not a repeat of it.
    const toggled = debouncedToggle(
      "dictation",
      dictationController,
      startsRecording ? "start" : "stop",
    );
    // A press the window drops is not an accepted one: the trace has to say so,
    // or a report of a click that did nothing blames the wrong stage.
    log.record(
      toggled ? "pill-click-accepted" : "pill-click-suppressed",
      `intent=${intent}`,
    );
  });

  useTauriListen<void>("on-click-agent-talk", () => {
    if (isMainWindow && canAcceptDictationInput()) {
      // Same scoping as the dictation click: a stop and the start after it are
      // two presses even when they share the debounce window.
      debouncedToggle(
        "agent",
        agentController,
        getAppState().activeRecordingMode === null ? "start" : "stop",
      );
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
    syncPillVisibility(pillVisibility).catch(console.error);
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
