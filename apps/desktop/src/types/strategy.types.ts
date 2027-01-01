import type { AppTarget, Nullable } from "@maus-inc/types";
import type {
  PostProcessMetadata,
  StoreTranscriptionOutput,
  TranscribeAudioMetadata,
} from "../actions/transcribe.actions";
import type { TextFieldInfo } from "./accessibility.types";
import type { ToastAction } from "./toast.types";
import type { StopRecordingResponse } from "./transcription-session.types";
import type { ToneSnapshot } from "../utils/dictation-style.utils";
import type { PipelineTrace } from "../utils/pipeline-trace";

export type StrategyValidationError = {
  title: string;
  body: string;
  action: Nullable<ToastAction>;
};

export type ReviewedTranscriptPersistenceInput = {
  transcript: string;
  sanitizedTranscript: string | null;
  postProcessMetadata: PostProcessMetadata;
  postProcessWarnings: string[];
};

export type HandleTranscriptParams = {
  rawTranscript: string;
  /**
   * The language this recording was transcribed in, as captured by the take.
   *
   * Finalization reads it from here instead of the live preference: a take that
   * outlives the pill can finish after the user changed the language for the
   * next recording, and the transcript it holds was produced in the old one.
   */
  languageCode?: string | null;
  processedTranscript?: string | null;
  serverPostProcessMetadata?: PostProcessMetadata;
  toneId: string | null;
  /**
   * The style this take captured, read at the same instant as `toneId`. The
   * snapshot carries its kind, its local profile, its cloud configuration and
   * its name, so finalization never resolves the id again: a profile can be
   * deleted, a style rebound, or another style can take the id while the take
   * is in flight, and none of those may change what this take runs.
   *
   * Absent only when the take has no capture, which is a fresh selection.
   */
  capturedTone?: ToneSnapshot;
  a11yInfo: TextFieldInfo | null;
  currentApp: AppTarget | null;
  loadingToken: symbol | null;
  audio: StopRecordingResponse;
  transcriptionMetadata: TranscribeAudioMetadata;
  transcriptionWarnings: string[];
  trace?: PipelineTrace | null;
  /**
   * Persists a reviewed Open edit and navigates to History. It returns false
   * when persistence is unavailable so the pill keeps the review intact.
   */
  persistReviewedTranscript?: (
    input: ReviewedTranscriptPersistenceInput,
  ) => Promise<boolean>;
  /**
   * Persists the History row the moment the transcript is final, so the write
   * runs while the output is still being delivered instead of queueing behind
   * the paste. Only used when delivery cannot change the stored text (no
   * review-before-insert, no remote target).
   */
  persistTranscriptNow?: (
    input: ReviewedTranscriptPersistenceInput,
  ) => Promise<StoreTranscriptionOutput>;
  /** Called while local simulated-typing output is pending, including any hands-free delay. */
  onSimulatedTypingStart?: () => void;
};

export type HandleTranscriptResult = {
  shouldContinue: boolean;
  transcript: string | null;
  sanitizedTranscript: string | null;
  postProcessMetadata: PostProcessMetadata;
  /**
   * Everything worth keeping on the History row, informational notices
   * included. A glossary truncation or a fallback style belongs here.
   */
  postProcessWarnings: string[];
  /**
   * Text the field or the paired device never took. Kept apart from
   * `postProcessWarnings` because a notice about styling is not a reason to
   * tell the person their words went missing, and a warning about missing
   * words must not wait for the History write to reach them.
   */
  deliveryWarnings: string[];
  remoteStatus?: "sent" | "received" | null;
  remoteDeviceId?: string | null;
  historyOwner?: HistoryOwner;
  /**
   * The already-started History write, when persistence ran concurrently with
   * delivery. The stop path must not write a second row; it may attach
   * truncation and retry side effects without awaiting this promise.
   */
  pendingPersistence?: Promise<StoreTranscriptionOutput>;
};

/**
 * Who owns the History row for an utterance once the strategy has handled it.
 *
 * A boolean cannot express this, because "nobody persisted it yet" and "the
 * review tried and failed" both read as false while needing opposite handling:
 * the first is the stop path's to write, the second belongs to the pill.
 */
export type HistoryOwner =
  /** Nobody has written the row, so the stop path must. The default. */
  | "stop-path"
  /** The review Open callback already wrote the row. */
  | "review"
  /**
   * The review Open callback tried and could not. The failure toast tells the
   * user the transcript is still on the pill to retry from, so the stop path
   * must not write it as well: that would contradict the promise and leave the
   * retry writing a duplicate row.
   */
  | "pill"
  /**
   * The strategy started the write itself, concurrently with delivery, and
   * handed the promise back on `pendingPersistence`. The stop path must not
   * write a second row, and must not wait for this write before going idle.
   */
  | "concurrent";
