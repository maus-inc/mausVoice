import {
  ApiKey,
  AppTarget,
  ChatMessage,
  Conversation,
  Hotkey,
  Member,
  Nullable,
  PairedRemoteDevice,
  RemoteReceiverStatus,
  Term,
  Tone,
  ToolInfo,
  ToolPermission,
  Transcription,
  User,
  UserPreferences,
} from "@maus-inc/types";
import { AuthUser } from "../types/auth.types";
import { Vector2 } from "../types/math.types";
import { OverlayPhase } from "../types/overlay.types";
import { PermissionMap } from "../types/permission.types";

import { AgentRunState } from "./agent.state";
import { HomeState, INITIAL_HOME_STATE } from "./home.state";
import { AutoLearnState, INITIAL_AUTO_LEARN_STATE } from "./auto-learn.state";
import { ChatState, INITIAL_CHAT_STATE } from "./chat.state";
import { DictionaryState, INITIAL_DICTIONARY_STATE } from "./dictionary.state";
import { INITIAL_LOCAL_STATE, LocalState } from "./local.state";
import { INITIAL_LOGIN_STATE, LoginState } from "./login.state";
import {
  INITIAL_ONBOARDING_STATE,
  type OnboardingState,
} from "./onboarding.state";
import { INITIAL_SETTINGS_STATE, SettingsState } from "./settings.state";
import {
  INITIAL_TONE_EDITOR_STATE,
  ToneEditorState,
} from "./tone-editor.state";
import { INITIAL_TONES_STATE, TonesState } from "./tones.state";
import {
  INITIAL_TRANSCRIPTIONS_STATE,
  TranscriptionsState,
} from "./transcriptions.state";
import { INITIAL_UPDATER_STATE, UpdaterState } from "./updater.state";
import type { VoiceTypingTipPromptState } from "./voice-typing-tip.state";
import {
  INITIAL_VOICE_ACTIVATION_RUNTIME_STATE,
  type VoiceActivationRuntimeState,
} from "./voice-activation.state";
import {
  INITIAL_VOICE_SAMPLE_DELETE_STATE,
  type VoiceSampleDeleteState,
} from "./voice-sample-delete.state";
import {
  INITIAL_VOQUILL_MIGRATION_STATE,
  type VoquillMigrationState,
} from "./voquill-migration.state";

export type SnackbarMode = "info" | "success" | "error";
export type SnackbarAction = {
  label: string;
  onClick: () => void;
  /** Optional deadline and focus handling for time-limited undo actions. */
  expiresAt?: number;
  focusOnShow?: boolean;
  onFocusReturn?: (undone: boolean) => void;
};
/**
 * One queued snackbar, with its own counter.
 *
 * `counter` rather than a synthetic id, because the emitter already dedupes on
 * the counter and the counter is what survives a StrictMode remount.
 */
export type SnackbarRequest = {
  counter: number;
  message: string;
  mode: SnackbarMode;
  duration: number;
  transitionDuration?: number;
  action?: SnackbarAction;
  /** Opt into a scrollable compact layout for long, persistent notices. */
  compactScrollable?: boolean;
};
export type HotkeyStrategy = "listener" | "bridge";
export type PasteKeybindSupport = "disabled" | "per-app" | "global";

// Mirrors the Rust `HealthState` (platform::keyboard). Grounded in the child listener's
// actual grab/listen outcome, not in OS permission state.
export type KeyboardListenerHealth =
  | "starting"
  | "connected"
  | "healthy_grab"
  | "grab_failed"
  | "fallback_starting"
  | "degraded_listen_fallback"
  | "failed"
  | "stopped";

export type StreamingToolCall = {
  toolCallId: string;
  toolName: string;
  done: boolean;
};

export type StreamingMessageState = {
  toolCalls: StreamingToolCall[];
  reasoning: string;
  isStreaming: boolean;
};

export type RecordingMode = "dictate" | "agent";

export type AssistantInputMode = "voice" | "type";

export type AppState = VoiceSampleDeleteState & {
  initialized: boolean;
  auth: Nullable<AuthUser>;
  authSessionNonce: number;
  keysHeld: string[];
  isRecordingHotkey: boolean;
  activeRecordingMode: Nullable<RecordingMode>;
  dictationLanguageOverride: Nullable<string>;
  overlayPhase: OverlayPhase;
  audioLevels: number[];
  permissions: PermissionMap;
  confettiCounter: number;
  userPrefs: Nullable<UserPreferences>;
  localStorageCache: Record<string, unknown>;

  memberById: Record<string, Member>;
  userById: Record<string, User>;
  /** First tenant the signed-in user belongs to, with their role and seat
   * status on it. Null if the user has no tenants. */
  termById: Record<string, Term>;
  appTargetById: Record<string, AppTarget>;
  pairedRemoteDeviceById: Record<string, PairedRemoteDevice>;
  remoteReceiverStatus: Nullable<RemoteReceiverStatus>;
  transcriptionById: Record<string, Transcription>;
  hotkeyById: Record<string, Hotkey>;
  apiKeyById: Record<string, ApiKey>;
  toneById: Record<string, Tone>;
  conversationById: Record<string, Conversation>;
  chatMessageById: Record<string, ChatMessage>;
  chatMessageIdsByConversationId: Record<string, string[]>;
  toolInfoById: Record<string, ToolInfo>;
  toolPermissionById: Record<string, ToolPermission>;
  agentStateByConversationId: Record<string, AgentRunState>;
  // Entries exist only while their message is streaming. Missing IDs are normal.
  streamingMessageById: Partial<Record<string, StreamingMessageState>>;

  local: LocalState;
  onboarding: OnboardingState;
  transcriptions: TranscriptionsState;
  dictionary: DictionaryState;
  autoLearn: AutoLearnState;
  tones: TonesState;
  toneEditor: ToneEditorState;
  settings: SettingsState;
  updater: UpdaterState;
  voquillMigration: VoquillMigrationState;
  /** Live voice activation worker handles. Not persisted; see the slice. */
  voiceActivationRuntime: VoiceActivationRuntimeState;
  login: LoginState;
  pillConversationId: Nullable<string>;
  assistantInputMode: AssistantInputMode;
  /**
   * Transcript currently shown on the native pill for review before insert.
   * Only the review at the head of the queue is published here; the rest wait
   * in `pill-review.actions`.
   */
  pendingPillReview: Nullable<{ id: string; text: string }>;
  /**
   * Bumped when a recovery episode replaced the pill process. The overlay sync
   * pushes assistant state only when its slice changes, so without a bump a
   * review that was open on the replaced process stays hidden until the next
   * store change or its five-minute expiry.
   */
  pillResyncRevision: number;
  /**
   * Active sustained-typing voice tip prompt, kept transient outside `local` so
   * appearance and the 10-second "No thanks" reveal never write localStorage.
   */
  voiceTypingTipPrompt: Nullable<VoiceTypingTipPromptState>;
  home: HomeState;
  chat: ChatState;

  /**
   * Every snackbar request in the order it was made, each with the counter
   * value the emitter uses to tell a new request from a re-render.
   *
   * A single `snackbarMessage` slot was not enough. React batches, so two
   * messages raised in one tick left the state holding only the second, and
   * `SnackbarEmitter` -- which re-runs on the counter rather than per message --
   * showed only that one. The first was never displayed and never would be: a
   * message that loses the race is not delayed, it is dropped. It is a queue
   * because the requests are not interchangeable -- "Saved" followed by
   * "Upload failed" must not resolve to "Saved".
   */
  snackbarRequests: SnackbarRequest[];
  /** Mirrors the newest request, for the readers that only care about that. */
  snackbarMessage?: string;
  snackbarCounter: number;
  snackbarMode: SnackbarMode;
  snackbarDuration: number;
  snackbarTransitionDuration?: number;
  snackbarAction?: SnackbarAction;

  /** Accumulated dictation segments while no editable target was focused.
   *  Drained on the first editable-focus event or on transcription completion.
   *  Cleared at session start — never carried across sessions. */
  dictationBacklog: string[];
  /** Monotonically incremented each time a new dictation session begins.
   *  Any code reading the backlog must verify the nonce hasn't advanced
   *  (i.e. a new session started) before acting on stale backlog data. */
  dictationBacklogNonce: number;
  /** Which utterance the backlog is leased to, or null when nobody holds it.
   *  Two takes can overlap, so the buffer is only readable or writable by the
   *  take that claimed it. Lives with the buffer and the nonce so a claim or a
   *  release can change all three in one write. */
  dictationBacklogOwner: Nullable<string>;

  overlayCursor: Nullable<Vector2>;
  hotkeyTriggers: Record<string, number>;
  hotkeyStrategy: Nullable<HotkeyStrategy>;
  keyboardListenerHealth: KeyboardListenerHealth;
  supportsAppDetection: boolean;
  supportsPasteKeybinds: PasteKeybindSupport;
};

export const INITIAL_APP_STATE: AppState = {
  ...INITIAL_VOICE_SAMPLE_DELETE_STATE,
  userPrefs: null,
  isRecordingHotkey: false,
  activeRecordingMode: null,
  dictationLanguageOverride: null,
  localStorageCache: {},
  memberById: {},
  userById: {},
  termById: {},
  appTargetById: {},
  pairedRemoteDeviceById: {},
  remoteReceiverStatus: null,
  transcriptionById: {},
  apiKeyById: {},
  toneById: {},
  conversationById: {},
  chatMessageById: {},
  chatMessageIdsByConversationId: {},
  toolInfoById: {},
  toolPermissionById: {},
  agentStateByConversationId: {},
  streamingMessageById: {},
  overlayPhase: "idle",
  audioLevels: [],
  permissions: {
    microphone: null,
    accessibility: null,
  },
  hotkeyById: {},
  auth: null,
  authSessionNonce: 0,
  confettiCounter: 0,
  keysHeld: [],
  initialized: false,
  snackbarRequests: [],
  snackbarCounter: 0,
  snackbarMode: "info",
  snackbarDuration: 3000,
  snackbarTransitionDuration: undefined,
  dictationBacklog: [],
  dictationBacklogNonce: 0,
  dictationBacklogOwner: null,
  overlayCursor: null,
  hotkeyTriggers: {},
  hotkeyStrategy: null,
  keyboardListenerHealth: "stopped",
  supportsAppDetection: true,
  supportsPasteKeybinds: "disabled",
  pillConversationId: null,
  assistantInputMode: "voice",
  pendingPillReview: null,
  pillResyncRevision: 0,
  voiceTypingTipPrompt: null,
  home: INITIAL_HOME_STATE,
  local: INITIAL_LOCAL_STATE,
  chat: INITIAL_CHAT_STATE,
  onboarding: INITIAL_ONBOARDING_STATE,
  transcriptions: INITIAL_TRANSCRIPTIONS_STATE,
  dictionary: INITIAL_DICTIONARY_STATE,
  autoLearn: INITIAL_AUTO_LEARN_STATE,
  tones: INITIAL_TONES_STATE,
  toneEditor: INITIAL_TONE_EDITOR_STATE,
  settings: INITIAL_SETTINGS_STATE,
  updater: INITIAL_UPDATER_STATE,
  voquillMigration: INITIAL_VOQUILL_MIGRATION_STATE,
  voiceActivationRuntime: INITIAL_VOICE_ACTIVATION_RUNTIME_STATE,
  login: INITIAL_LOGIN_STATE,
};
