import type {
  AgentMode,
  DictationPillVisibility,
  Nullable,
  PillLoadingIndicator,
  PillLocateGestureModifier,
  PillPlacement,
  PillResetMonitorStrategy,
  PostProcessingMode,
  TranscriptionMode,
  UpdateChannel,
} from "./common.types";

export type VoiceActivationSensitivity = "low" | "balanced" | "high";

export type UserPreferences = {
  userId: string;
  transcriptionMode: Nullable<TranscriptionMode>;
  transcriptionApiKeyId: Nullable<string>;
  transcriptionDevice: Nullable<string>;
  transcriptionModelSize: Nullable<string>;
  postProcessingMode: Nullable<PostProcessingMode>;
  postProcessingApiKeyId: Nullable<string>;
  postProcessingOllamaUrl: Nullable<string>;
  postProcessingOllamaModel: Nullable<string>;
  activeToneId: Nullable<string>;
  gotStartedAt: Nullable<number>;
  gpuEnumerationEnabled: boolean;
  agentMode: Nullable<AgentMode>;
  agentModeApiKeyId: Nullable<string>;
  openclawGatewayUrl: Nullable<string>;
  openclawToken: Nullable<string>;
  lastSeenFeature: Nullable<string>;
  activeDictationLanguage: Nullable<string>;
  preferredMicrophone: Nullable<string>;
  ignoreUpdateDialog: boolean;
  incognitoModeEnabled: boolean;
  incognitoModeIncludeInStats: boolean;
  preserveAudioOnFailure: boolean;
  dictationLimitMinutes: number;
  dictationPillVisibility: DictationPillVisibility;
  realtimeOutputEnabled: boolean;
  remoteOutputEnabled: boolean;
  remoteTargetDeviceId: Nullable<string>;
  remoteReceiverPort: Nullable<number>;
  remoteReceiverAutoStart: boolean;
  dictationAudioDim: number;
  pasteKeybind: Nullable<string>;
  menuBarIconHidden: boolean;
  insertionMethod: Nullable<string>;
  typingSpeedMs: Nullable<number>;
  pillResetMonitorStrategy: PillResetMonitorStrategy;
  pillPlacement: PillPlacement;
  /** Update channel; beta offers prereleases and may lag back to stable. */
  updateChannel: UpdateChannel;
  alwaysRequestAdminOnStartup: boolean;
  /**
   * Start with the dashboard hidden, reachable from the tray.
   *
   * Independent of operating-system auto-launch: this decides whether the
   * dashboard appears when mausVoice launches, whoever launched it. The native
   * startup path reads it before the renderer loads, and shows the dashboard
   * anyway while `menuBarIconHidden` is on, because the tray is the only way
   * back in then.
   */
  startMinimized: boolean;
  handsFreeDelayMs: Nullable<number>;
  /** Optional opt-in for activation-key + arrow style cycling while dictating. */
  inDictationStyleSwitchingEnabled: boolean;
  /** Which modifier double-tap replays the pill outline; "none" disables it. */
  pillLocateGestureModifier: PillLocateGestureModifier;
  /** Loading indicator style for the native pill; "verbatim" is the default. */
  pillLoadingIndicator: PillLoadingIndicator;
  /**
   * Whether the native pill deforms against the window edges it meets. On by
   * default; off is the pill as it looked before the feature existed.
   */
  pillBoundaryDeformation: boolean;
  /** Suppress common silence hallucinations before post-processing. */
  hallucinationFilterEnabled: boolean;
  /**
   * Style a short English dictation on this device instead of paying a provider
   * round trip for it, so it is an optimization for requests that would
   * otherwise reach the provider. Only "api" mode consults it. "local" styles
   * every dictation on the device and leaves a language it cannot handle
   * unchanged, and "none" still applies the built-in rules of a style it
   * supports. A take promised on-device styling bypasses the check, because the
   * promise outranks the mode. A dictation that is not short, not English, or in
   * a tone without a local transform still takes the provider.
   */
  fastStyleShortDictationsEnabled: boolean;
  /**
   * JSON object of tone id -> local style profile overrides. Null keeps every
   * built-in style on its built-in profile.
   */
  localStyleProfiles: Nullable<string>;
  /** Review transcript text in the composer before inserting it. */
  reviewBeforeInsert: Nullable<boolean>;
  /** Tools enabled for agent mode; null means use the built-in registry defaults. */
  agentEnabledTools: Nullable<string[]>;
  /** Maximum agent loop iterations, clamped by the settings UI. */
  agentMaxIterations: number;
  /** Time allowed for a user permission response. */
  agentPermissionTimeoutMs: number;
  /** Deterministic "new line" / "scratch that" commands. Default on. */
  spokenCommandsEnabled: boolean;
  autoLearnDictionaryEnabled: boolean;
  autoLearnFromEditsEnabled: boolean;
  /** Opt-in to send the dictionary as ElevenLabs keyterms. Adds a 20% transcription surcharge, so it defaults to off and requires explicit acknowledgment. */
  elevenLabsKeytermsEnabled: boolean;
  /** JSON object of expansion feature-name -> boolean flag. */
  expansionFlags: string;
  /**
   * Hold the microphone open between dictations.
   *
   * Opening a capture device is the delay between a press and the first captured
   * sample, so a held device is what makes a press feel instant. The cost is the
   * operating system's microphone-in-use indicator, which stays lit for as long
   * as the device is held, so this is opt-in.
   */
  keepMicrophoneReady: boolean;
  /**
   * Seconds of audio from before the press to keep, so a word started early is
   * not clipped. Bounded to the range the recorder accepts.
   */
  microphonePrerollSeconds: number;
  /**
   * How long the device stays open after a dictation stops, in milliseconds.
   *
   * Zero closes it at stop and is the default: that is the only policy with no
   * microphone indicator between dictations, so a user who has not chosen a
   * linger gets none. A non-zero value makes a second press within the window
   * instant, at the cost of the indicator staying lit for that long after each
   * recording.
   */
  microphoneLingerMs: number;

  /**
   * Opt-in: recognise a start phrase while idle and a stop phrase while
   * dictating, entirely offline. Disabled by default because the microphone
   * stays active while armed.
   */
  voiceActivationEnabled: boolean;
  voiceActivationStartPhrase: Nullable<string>;
  voiceActivationStopPhrase: Nullable<string>;
  /** Simplified control; the engine thresholds stay internal. */
  voiceActivationSensitivity: VoiceActivationSensitivity;
  voiceActivationVisualFeedback: boolean;
  voiceActivationAudibleFeedback: boolean;
  /** Keep recorded samples on disk after configuration. */
  voiceActivationRetainSamples: boolean;
  /** JSON array of retained sample descriptors. */
  voiceActivationSamples: string;

  // deprecated
};
