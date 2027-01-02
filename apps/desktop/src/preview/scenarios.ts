import type { VoquillMigrationReport } from "@maus-inc/desktop-native-apis";
import type {
  ApiKey,
  AppTarget,
  ChatMessage,
  Conversation,
  Hotkey,
  Term,
  Tone,
  Transcription,
  User,
  UserPreferences,
} from "@maus-inc/types";
import { countWords } from "@maus-inc/utilities";
import type { DailyWordActivity } from "../types/home.types";
import { toLocalDateKey, toLocalMonthKey } from "../utils/date.utils";
import { CURRENT_FEATURE_DATE } from "../utils/feature.utils";
import { INITIAL_APP_STATE, type AppState } from "../state/app.state";
import {
  INITIAL_UPDATER_STATE,
  type UpdaterState,
} from "../state/updater.state";
import { createDefaultPreferences } from "../actions/user.actions";
import { getDefaultSystemTones } from "../utils/tone.utils";
import {
  PERSONAL_GROQ_API_KEY_ID,
  PERSONAL_GROQ_API_KEY_NAME,
} from "../utils/personal-use.utils";
import { LOCAL_USER_ID } from "../utils/user.utils";

const PREVIEW_SCENARIOS = [
  "populated",
  "empty",
  "welcome",
  "onboarding",
  "permission-denied",
  "voquill-migration",
  "update-available",
  "update-downloading",
  "update-awaiting-install",
  "update-failed",
  "update-dialog-offer",
  "update-dialog-failed",
] as const;

export type PreviewScenarioId = (typeof PREVIEW_SCENARIOS)[number];

export type PreviewScenarioDefinition = {
  id: PreviewScenarioId;
  label: string;
  description: string;
};

export const PREVIEW_SCENARIO_DEFINITIONS: PreviewScenarioDefinition[] = [
  {
    id: "populated",
    label: "Populated workspace",
    description:
      "An onboarded person with representative history and settings.",
  },
  {
    id: "empty",
    label: "Empty workspace",
    description: "An onboarded person before they have created content.",
  },
  {
    id: "welcome",
    label: "First visit",
    description: "The unauthenticated welcome experience.",
  },
  {
    id: "onboarding",
    label: "Onboarding",
    description: "A signed-in person who has not finished setup.",
  },
  {
    id: "permission-denied",
    label: "Permission needed",
    description: "A dashboard workspace with the permissions dialog visible.",
  },
  {
    id: "voquill-migration",
    label: "Voquill migration",
    description:
      "A migrated Voquill workspace with API keys waiting to be re-entered.",
  },
  {
    id: "update-available",
    label: "Update available",
    description: "A newer release is offered and nothing has been downloaded.",
  },
  {
    id: "update-downloading",
    label: "Update downloading",
    description:
      "A transfer is 42 percent through a package with a reported length.",
  },
  {
    id: "update-awaiting-install",
    label: "Update ready to install",
    description: "The package is downloaded and waiting for an idle app.",
  },
  {
    id: "update-failed",
    label: "Update failed",
    description: "A finished transfer failed and kept its reason.",
  },
  {
    id: "update-dialog-offer",
    label: "Update dialog",
    description: "The release dialog for an offered update.",
  },
  {
    id: "update-dialog-failed",
    label: "Update dialog, failed",
    description: "The release dialog after the transfer failed.",
  },
];

export type PreviewData = {
  user: User | null;
  preferences: UserPreferences | null;
  terms: Term[];
  apiKeys: ApiKey[];
  customTones: Tone[];
  hotkeys: Hotkey[];
  appTargets: AppTarget[];
  transcriptions: Transcription[];
  dailyActivity: DailyWordActivity[];
  conversations: Conversation[];
  chatMessages: ChatMessage[];
  voquillMigrationReport?: VoquillMigrationReport | null;
};

/**
 * What is left of the preview database after a local-data wipe: nothing. The
 * desktop deletes the rows; the preview has no rows to keep.
 *
 * Declared beside the type it is an instance of, so the scenario that starts
 * empty and the wipe that returns to empty cannot disagree about what empty is.
 */
export const EMPTY_PREVIEW_DATA: PreviewData = {
  user: null,
  preferences: null,
  terms: [],
  apiKeys: [],
  customTones: [],
  hotkeys: [],
  appTargets: [],
  transcriptions: [],
  dailyActivity: [],
  conversations: [],
  chatMessages: [],
};

export type PreviewScenarioSnapshot = {
  state: AppState;
  data: PreviewData;
};

const PREVIEW_AUTH = {
  uid: LOCAL_USER_ID,
  email: "preview@mausvoice.local",
  displayName: "Morgan Lee",
  providers: ["preview"],
};

const previewNow = new Date();
const now = previewNow.toISOString();
const previewToday = toLocalDateKey(previewNow);
const previewMonth = toLocalMonthKey(previewNow);

const previewDateDaysAgo = (
  daysAgo: number,
  hour: number,
  minute: number,
): string => {
  const date = new Date(previewNow);
  date.setDate(date.getDate() - daysAgo);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
};

const createPreviewUser = (onboarded: boolean): User => ({
  id: LOCAL_USER_ID,
  createdAt: "2026-07-02T08:00:00.000Z",
  updatedAt: now,
  name: "Morgan Lee",
  bio: "Product designer and frequent voice-dictation user.",
  company: "Northstar Studio",
  title: "Product Designer",
  onboarded,
  onboardedAt: onboarded ? "2026-07-02T08:15:00.000Z" : null,
  timezone: "Africa/Lagos",
  preferredMicrophone: "Preview microphone",
  preferredLanguage: "en",
  wordsThisMonth: 12_840,
  wordsThisMonthMonth: previewMonth,
  wordsTotal: 84_120,
  playInteractionChime: true,
  interactionFeedbackVolume: 0.35,
  hasFinishedTutorial: onboarded,
  hasMigratedPreferredMicrophone: true,
  cohort: "preview",
  stylingMode: "manual",
  selectedToneId: "email",
  activeToneIds: ["default", "email", "notes"],
  streak: 12,
  streakRecordedAt: previewToday,
  referralSource: "Preview scenario",
});

const createPreviewPreferences = (): UserPreferences => ({
  ...createDefaultPreferences(),
  userId: LOCAL_USER_ID,
  transcriptionMode: "local",
  transcriptionDevice: "CPU",
  transcriptionModelSize: "small",
  postProcessingMode: "none",
  activeToneId: "default",
  gotStartedAt: null,
  preferredMicrophone: "Preview microphone",
  dictationPillVisibility: "while_active",
  pillPlacement: "bottom",
  spokenCommandsEnabled: true,
  voiceActivationEnabled: true,
});

const previewTerms: Term[] = [
  {
    id: "term-mausvoice",
    createdAt: "2026-09-08T13:05:00.000Z",
    sourceValue: "mouse voice",
    destinationValue: "mausVoice",
    isReplacement: true,
  },
  {
    id: "term-northstar",
    createdAt: "2026-09-06T09:00:00.000Z",
    sourceValue: "Northstar",
    destinationValue: "",
    isReplacement: false,
  },
  {
    id: "term-ux",
    createdAt: "2026-09-02T11:20:00.000Z",
    sourceValue: "UX",
    destinationValue: "",
    isReplacement: false,
  },
];

const previewApiKeys: ApiKey[] = [
  {
    id: "preview-openai-key",
    name: "OpenAI workspace key",
    provider: "openai",
    createdAt: "2026-08-14T09:00:00.000Z",
    keySuffix: "…preview",
    // This is deliberately not a credential. The browser preview never makes
    // provider requests and the UI only needs metadata to demonstrate states.
    keyFull: null,
    transcriptionModel: "gpt-4o-mini-transcribe",
    postProcessingModel: "gpt-4o-mini",
  },
];

const previewCustomTones: Tone[] = [
  {
    id: "meeting-notes",
    name: "Meeting notes",
    description: "Turn a spoken update into concise notes with next steps.",
    promptTemplate:
      "Turn this into concise meeting notes. Preserve decisions, owners, and next steps.",
    isSystem: false,
    createdAt: 1_725_780_000_000,
    sortOrder: 12,
    category: "notes",
    outputLength: "Short sections and bullets",
  },
];

const previewHotkeys: Hotkey[] = [
  { id: "dictate", actionName: "dictate", keys: ["Alt", "Space"] },
  { id: "agent", actionName: "agent", keys: ["Alt", "Enter"] },
  { id: "style-email", actionName: "style-email", keys: ["Alt", "E"] },
];

const previewAppTargets: AppTarget[] = [
  {
    id: "slack",
    name: "Slack",
    createdAt: "2026-08-20T09:00:00.000Z",
    toneId: "chat",
    iconPath: "preview://icons/slack",
    pasteKeybind: null,
    insertionMethod: null,
    typingSpeedMs: null,
  },
  {
    id: "notion",
    name: "Notion",
    createdAt: "2026-08-22T09:00:00.000Z",
    toneId: "notes",
    iconPath: "preview://icons/notion",
    pasteKeybind: "ctrl+v",
    insertionMethod: "paste",
    typingSpeedMs: null,
  },
];

const previewTranscriptions: Transcription[] = [
  {
    id: "transcription-brief",
    createdAt: previewDateDaysAgo(1, 8, 46),
    createdByUserId: LOCAL_USER_ID,
    // Long enough to exceed the 3-line clamp so the Show more/Show less
    // disclosure control is exercisable in the browser preview.
    transcript:
      "The new onboarding flow should make the microphone check feel optional until people are ready to try dictation. Walk them through picking a hotkey first, then show the floating pill and explain what each state means — idle, recording, thinking, and pasting. End with a short practice prompt they can repeat out loud, and only then mention the history page where every transcription lands with its audio attached.",
    isDeleted: false,
    audio: { filePath: "preview://audio/brief", durationMs: 12_500 },
    recordingDurationMs: 12_500,
    modelSize: "small",
    inferenceDevice: "CPU",
    rawTranscript:
      "The new onboarding flow should make the microphone check feel optional until people are ready to try dictation. Walk them through picking a hotkey first, then show the floating pill and explain what each state means — idle, recording, thinking, and pasting. End with a short practice prompt they can repeat out loud, and only then mention the history page where every transcription lands with its audio attached.",
    sanitizedTranscript:
      "The new onboarding flow should make the microphone check feel optional until people are ready to try dictation. Walk them through picking a hotkey first, then show the floating pill and explain what each state means — idle, recording, thinking, and pasting. End with a short practice prompt they can repeat out loud, and only then mention the history page where every transcription lands with its audio attached.",
    transcriptionMode: "local",
    transcriptionDurationMs: 960,
  },
  {
    id: "transcription-status",
    createdAt: previewDateDaysAgo(2, 15, 20),
    createdByUserId: LOCAL_USER_ID,
    transcript:
      "Design review: simplify the empty state, tighten the heading, and make the primary action more explicit.",
    isDeleted: false,
    audio: { filePath: "preview://audio/status", durationMs: 9_800 },
    modelSize: "small",
    inferenceDevice: "CPU",
    transcriptionMode: "local",
    transcriptionDurationMs: 720,
  },
  {
    id: "transcription-incomplete",
    createdAt: previewDateDaysAgo(3, 17, 5),
    createdByUserId: LOCAL_USER_ID,
    transcript:
      "Book the follow-up call for Tuesday morning and send the agenda to the whole team.",
    isDeleted: false,
    audio: { filePath: "preview://audio/incomplete", durationMs: 7_400 },
    modelSize: "nova-3",
    inferenceDevice: "API \u2022 Deepgram (Streaming)",
    transcriptionMode: "api",
    transcriptionDurationMs: 4_200,
    transcriptionPrompt: null,
    // A live provider that never confirmed the end of the recording. The row
    // keeps its text and says it may be short, which is the state issue #398
    // added; without a fixture here it can only be read in the tests.
    warnings: [
      "Deepgram did not report the end of the recording before this app stopped waiting, so the transcript may be missing the last words.",
    ],
  },
  {
    id: "transcription-email",
    createdAt: previewDateDaysAgo(4, 11, 10),
    createdByUserId: LOCAL_USER_ID,
    transcript:
      "Hi team, the prototype is ready for feedback. Please add comments before Thursday afternoon. Thanks, Morgan.",
    isDeleted: false,
    audio: { filePath: "preview://audio/email", durationMs: 14_100 },
    modelSize: "small",
    inferenceDevice: "CPU",
    transcriptionMode: "local",
    transcriptionDurationMs: 1_140,
  },
  {
    // Older row whose audio reference was cleared by managed-audio cleanup.
    // Kept so the row can be checked without a player and without a
    // Retranscribe entry in its menus.
    id: "transcription-no-audio",
    createdAt: previewDateDaysAgo(6, 9, 30),
    createdByUserId: LOCAL_USER_ID,
    transcript:
      "Remind the design team to review the new onboarding flow before Friday's review.",
    isDeleted: false,
    modelSize: "small",
    inferenceDevice: "CPU",
    transcriptionMode: "local",
    transcriptionDurationMs: 880,
  },
];

const previewConversations: Conversation[] = [
  {
    id: "conversation-design-review",
    title: "Plan a design review",
    createdAt: "2026-09-08T13:00:00.000Z",
    updatedAt: "2026-09-09T08:12:00.000Z",
  },
  {
    id: "conversation-release-notes",
    title: "Draft release notes",
    createdAt: "2026-09-06T10:00:00.000Z",
    updatedAt: "2026-09-06T10:22:00.000Z",
  },
];

const previewChatMessages: ChatMessage[] = [
  {
    id: "message-design-user",
    conversationId: "conversation-design-review",
    role: "user",
    content:
      "Create a short agenda for a design review of the new onboarding flow.",
    createdAt: "2026-09-09T08:10:00.000Z",
    metadata: null,
  },
  {
    id: "message-design-assistant",
    conversationId: "conversation-design-review",
    role: "assistant",
    content:
      "## Onboarding design review\n\n1. Revisit the first-run promise and primary action.\n2. Walk through microphone and accessibility permission states.\n3. Review empty, loading, and recovery states.\n4. Agree owners and the next prototype checkpoint.",
    createdAt: "2026-09-09T08:12:00.000Z",
    metadata: null,
  },
  {
    id: "message-release-user",
    conversationId: "conversation-release-notes",
    role: "user",
    content:
      "Draft concise release notes for an improved transcription history.",
    createdAt: "2026-09-06T10:20:00.000Z",
    metadata: null,
  },
];

const createPreviewDailyActivity = (): DailyWordActivity[] => {
  const offsetsAndCounts: Array<[number, number]> = [
    [0, 612],
    [1, 248],
    [2, 1_026],
    // Offset 3 carries the incomplete-finalization fixture below. Without an
    // entry here its word count is computed and then dropped, so History shows
    // the recording while Home activity does not.
    [3, 0],
    [4, 384],
    [6, 1_840],
    [8, 118],
    [11, 705],
    [14, 2_460],
    [18, 324],
    [22, 1_230],
    [27, 492],
    [32, 876],
    [38, 1_710],
    [45, 260],
    [53, 1_095],
    [62, 540],
    [74, 1_426],
    [88, 342],
    [103, 1_980],
    [121, 716],
    [147, 1_118],
    [176, 470],
    [204, 1_590],
    [232, 890],
    [261, 1_340],
    [291, 622],
    [322, 1_760],
    [350, 410],
  ];
  const transcriptionWordsByDate = new Map<string, number>();
  for (const transcription of previewTranscriptions) {
    if (
      transcription.remoteStatus === "received" ||
      transcription.transcript === "[Transcription Failed]"
    ) {
      continue;
    }
    const createdAt = new Date(transcription.createdAt);
    if (!Number.isFinite(createdAt.valueOf())) continue;
    const localDate = toLocalDateKey(createdAt);
    transcriptionWordsByDate.set(
      localDate,
      (transcriptionWordsByDate.get(localDate) ?? 0) +
        countWords(transcription.transcript),
    );
  }

  return offsetsAndCounts.map(([offset, wordCount]) => {
    const date = new Date(
      previewNow.getFullYear(),
      previewNow.getMonth(),
      previewNow.getDate(),
      12,
    );
    date.setDate(date.getDate() - offset);
    const localDate = toLocalDateKey(date);
    return {
      localDate,
      wordCount: wordCount + (transcriptionWordsByDate.get(localDate) ?? 0),
    };
  });
};

const clone = <T>(value: T): T => structuredClone(value);

const setCollectionsOnState = (state: AppState, data: PreviewData): void => {
  if (data.user) {
    state.userById[data.user.id] = clone(data.user);
  }
  for (const term of data.terms) state.termById[term.id] = clone(term);
  for (const apiKey of data.apiKeys)
    state.apiKeyById[apiKey.id] = clone(apiKey);
  for (const tone of getDefaultSystemTones())
    state.toneById[tone.id] = clone(tone);
  for (const tone of data.customTones) state.toneById[tone.id] = clone(tone);
  for (const hotkey of data.hotkeys)
    state.hotkeyById[hotkey.id] = clone(hotkey);
  for (const target of data.appTargets)
    state.appTargetById[target.id] = clone(target);
  for (const transcription of data.transcriptions) {
    state.transcriptionById[transcription.id] = clone(transcription);
  }
  for (const conversation of data.conversations) {
    state.conversationById[conversation.id] = clone(conversation);
  }
  for (const message of data.chatMessages) {
    state.chatMessageById[message.id] = clone(message);
    const ids =
      state.chatMessageIdsByConversationId[message.conversationId] ?? [];
    ids.push(message.id);
    state.chatMessageIdsByConversationId[message.conversationId] = ids;
  }

  state.dictionary.termIds = data.terms.map((term) => term.id);
  state.transcriptions.transcriptionIds = data.transcriptions.map(
    (transcription) => transcription.id,
  );
  state.home.dailyActivity = clone(data.dailyActivity);
  state.home.dailyActivityStatus = "success";
  state.chat.conversationIds = data.conversations.map(
    (conversation) => conversation.id,
  );
};

/**
 * One state of the update lifecycle, so every screen it reaches can be reviewed
 * without a release to download. The values match what the Rust side reports:
 * `bytesRid` only exists once a verified package is held, and a failure keeps
 * the version it concerns.
 */
const createPreviewUpdaterSeed = (
  status: UpdaterState["status"],
  overrides: Partial<UpdaterState> = {},
): UpdaterState => ({
  ...INITIAL_UPDATER_STATE,
  status,
  currentVersion: "0.1.6",
  availableVersion: "0.1.7",
  releaseDate: "2027-01-01T00:00:00.000Z",
  releaseNotes:
    "## What changed\n\n- The updater keeps running when the window closes.\n- Progress is reported in the sidebar.\n- A failed download keeps its reason.",
  downloadedBytes: null,
  totalBytes: null,
  downloadProgress: null,
  bytesRid: null,
  errorMessage: null,
  dialogOpen: false,
  ...overrides,
});

const downloadingUpdateSeed = createPreviewUpdaterSeed("downloading", {
  downloadedBytes: 880803,
  totalBytes: 2097152,
  downloadProgress: 0.42,
});

const awaitingInstallUpdateSeed = createPreviewUpdaterSeed("awaitingInstall", {
  downloadedBytes: 2097152,
  totalBytes: 2097152,
  downloadProgress: 1,
  bytesRid: 7,
});

const failedUpdateSeed = createPreviewUpdaterSeed("error", {
  errorMessage: "The downloaded package failed signature verification.",
});

const workspaceSnapshot = (
  data: Omit<PreviewData, "user" | "preferences">,
  options: { permissionsDenied?: boolean; updater?: UpdaterState } = {},
): PreviewScenarioSnapshot => {
  const user = createPreviewUser(true);
  const preferences = createPreviewPreferences();
  const state = clone(INITIAL_APP_STATE);
  state.initialized = true;
  // The browser preview has no native keyboard listener, so model the common
  // listener platform and its health rather than leaving both unknown: a
  // strategy without a live listener owns the global-shortcut rows but not the
  // ones built on a key stream, and previews exist to review rows. Health
  // follows the accessibility permission the scenario models, because that is
  // what the native side reports: with the hook able to install the child is
  // `healthy_grab`, and with accessibility denied it cannot install and the
  // child reports `grab_failed`. Seeding the denied scenario as healthy would
  // offer rows that a real machine hides.
  state.hotkeyStrategy = "listener";
  state.keyboardListenerHealth = options.permissionsDenied
    ? "grab_failed"
    : "healthy_grab";
  // Dashboard preview scenarios should show the dashboard, not the one-time
  // desktop release dialog. A dedicated scenario can opt into that UI later.
  state.local.featureSeenAt = CURRENT_FEATURE_DATE;
  state.auth = clone(PREVIEW_AUTH);
  state.userPrefs = clone(preferences);
  state.settings.elevationStartupPending = false;
  state.tones.selectedToneId = user.selectedToneId ?? null;
  state.settings.aiTranscription.mode = preferences.transcriptionMode;
  state.settings.aiTranscription.modelSize =
    preferences.transcriptionModelSize ??
    state.settings.aiTranscription.modelSize;
  state.settings.aiTranscription.device =
    preferences.transcriptionDevice ?? state.settings.aiTranscription.device;
  // AppSideEffects normally loads these desktop-wide collections. The preview
  // intentionally omits that native startup tree, so seed the settings slices
  // directly for routes that consume them before opening a dialog.
  if (options.updater) {
    state.updater = clone(options.updater);
  }
  state.settings.apiKeys = clone(data.apiKeys);
  state.settings.apiKeysStatus = "success";
  state.settings.hotkeyIds = data.hotkeys.map((hotkey) => hotkey.id);
  state.settings.hotkeysStatus = "success";
  state.settings.hotkeysHaveLoaded = true;
  state.permissions = options.permissionsDenied
    ? {
        microphone: {
          kind: "microphone",
          state: "denied",
          promptShown: true,
        },
        accessibility: {
          kind: "accessibility",
          state: "denied",
          promptShown: true,
        },
      }
    : {
        microphone: {
          kind: "microphone",
          state: "authorized",
          promptShown: true,
        },
        accessibility: {
          kind: "accessibility",
          state: "authorized",
          promptShown: true,
        },
      };

  const fullData: PreviewData = { user, preferences, ...data };
  setCollectionsOnState(state, fullData);
  return { state, data: fullData };
};

const populatedWorkspaceData = (): Omit<
  PreviewData,
  "user" | "preferences"
> => ({
  terms: clone(previewTerms),
  apiKeys: clone(previewApiKeys),
  customTones: clone(previewCustomTones),
  hotkeys: clone(previewHotkeys),
  appTargets: clone(previewAppTargets),
  transcriptions: clone(previewTranscriptions),
  dailyActivity: createPreviewDailyActivity(),
  conversations: clone(previewConversations),
  chatMessages: clone(previewChatMessages),
});

const populatedSnapshot = (): PreviewScenarioSnapshot =>
  workspaceSnapshot(populatedWorkspaceData());

const emptySnapshot = (): PreviewScenarioSnapshot =>
  workspaceSnapshot({
    terms: [],
    apiKeys: [],
    customTones: [],
    hotkeys: clone(previewHotkeys),
    appTargets: [],
    transcriptions: [],
    dailyActivity: [],
    conversations: [],
    chatMessages: [],
  });

const welcomeSnapshot = (): PreviewScenarioSnapshot => ({
  state: clone(INITIAL_APP_STATE),
  data: clone(EMPTY_PREVIEW_DATA),
});

const onboardingSnapshot = (): PreviewScenarioSnapshot => {
  const state = clone(INITIAL_APP_STATE);
  const user = createPreviewUser(false);
  const preferences = createPreviewPreferences();
  state.initialized = true;
  state.auth = clone(PREVIEW_AUTH);
  state.userById[user.id] = clone(user);
  state.userPrefs = clone(preferences);
  state.settings.elevationStartupPending = false;
  state.permissions = {
    microphone: {
      kind: "microphone",
      state: "not-determined",
      promptShown: false,
    },
    accessibility: {
      kind: "accessibility",
      state: "not-determined",
      promptShown: false,
    },
  };
  state.onboarding.currentPage = "signIn";
  return {
    state,
    data: {
      user,
      preferences,
      terms: [],
      apiKeys: [],
      customTones: [],
      hotkeys: clone(previewHotkeys),
      appTargets: [],
      transcriptions: [],
      dailyActivity: [],
      conversations: [],
      chatMessages: [],
    },
  };
};

const voquillMigrationApiKeys: ApiKey[] = [
  {
    id: PERSONAL_GROQ_API_KEY_ID,
    name: PERSONAL_GROQ_API_KEY_NAME,
    provider: "groq",
    createdAt: "2026-07-12T10:15:00.000Z",
    keySuffix: "…8k2m",
    keyFull: null,
    credentialStatus: "needs_reentry",
    credentialIssue: "legacy_encryption",
    transcriptionModel: "whisper-large-v3-turbo",
    postProcessingModel: null,
  },
  {
    id: "voquill-openai-key",
    name: "OpenAI (migrated)",
    provider: "openai",
    createdAt: "2026-07-14T16:40:00.000Z",
    keySuffix: "…4p9x",
    keyFull: null,
    credentialStatus: "needs_reentry",
    credentialIssue: "legacy_encryption",
    transcriptionModel: null,
    postProcessingModel: "gpt-4o-mini",
  },
  {
    id: "voquill-ollama-key",
    name: "Ollama local",
    provider: "ollama",
    createdAt: "2026-08-01T12:00:00.000Z",
    keySuffix: null,
    keyFull: null,
    credentialStatus: "usable",
    credentialIssue: null,
    baseUrl: "http://127.0.0.1:11434",
    postProcessingModel: "llama3.2",
  },
];

const voquillMigrationSnapshot = (): PreviewScenarioSnapshot => {
  const baseData = populatedWorkspaceData();
  const migratedApiKeys = clone(voquillMigrationApiKeys);
  const report: VoquillMigrationReport = {
    schemaVersion: 1,
    status: "completed",
    legacyDetected: true,
    legacySourcePreserved: true,
    detectedAt: now,
    completedAt: now,
    dismissedAt: null,
    attemptCount: 1,
    databasePhase: "migrated",
    modelsPhase: "migrated",
    audioPhase: "migrated",
    storagePhase: "not_found",
    counts: {
      hasProfile: true,
      hasPreferences: true,
      transcriptions: baseData.transcriptions.length,
      dictionaryTerms: baseData.terms.length,
      hotkeys: baseData.hotkeys.length,
      tones: baseData.customTones.length,
      appTargets: baseData.appTargets.length,
      providerEntries: migratedApiKeys.length,
      providersNeedingAttention: 2,
      localModelsMigrated: 1,
      audioFilesMigrated: 2,
      storageFilesMigrated: 0,
    },
    removedModesReset: ["cloud_transcription"],
    issues: [],
    actionItems: [
      {
        kind: "reenter_api_keys",
        targetSection: "ai_models",
        count: 2,
        providers: ["groq", "openai"],
      },
      {
        kind: "review_removed_cloud_mode",
        targetSection: "ai_models",
        count: 1,
        providers: [],
      },
    ],
    canRetry: false,
  };

  const snapshot = workspaceSnapshot({
    ...baseData,
    apiKeys: migratedApiKeys,
    voquillMigrationReport: report,
  });
  snapshot.state.settings.aiTranscription.selectedApiKeyId =
    PERSONAL_GROQ_API_KEY_ID;
  snapshot.state.settings.aiPostProcessing.selectedApiKeyId =
    "voquill-openai-key";
  snapshot.state.voquillMigration = {
    report: clone(report),
    status: "success",
    dismissing: false,
    dismissFailed: false,
    retrying: false,
    error: null,
  };
  return snapshot;
};

export const createPreviewScenario = (
  scenario: PreviewScenarioId,
): PreviewScenarioSnapshot => {
  switch (scenario) {
    case "empty":
      return emptySnapshot();
    case "welcome":
      return welcomeSnapshot();
    case "onboarding":
      return onboardingSnapshot();
    case "permission-denied":
      return workspaceSnapshot(populatedWorkspaceData(), {
        permissionsDenied: true,
      });
    case "voquill-migration":
      return voquillMigrationSnapshot();
    case "update-available":
      return workspaceSnapshot(populatedWorkspaceData(), {
        updater: createPreviewUpdaterSeed("available"),
      });
    case "update-downloading":
      return workspaceSnapshot(populatedWorkspaceData(), {
        updater: downloadingUpdateSeed,
      });
    case "update-awaiting-install":
      return workspaceSnapshot(populatedWorkspaceData(), {
        updater: awaitingInstallUpdateSeed,
      });
    case "update-failed":
      return workspaceSnapshot(populatedWorkspaceData(), {
        updater: failedUpdateSeed,
      });
    case "update-dialog-offer":
      return workspaceSnapshot(populatedWorkspaceData(), {
        updater: { ...createPreviewUpdaterSeed("available"), dialogOpen: true },
      });
    case "update-dialog-failed":
      return workspaceSnapshot(populatedWorkspaceData(), {
        updater: { ...failedUpdateSeed, dialogOpen: true },
      });
    case "populated":
    default:
      return populatedSnapshot();
  }
};

export const isPreviewScenarioId = (
  value: string | null,
): value is PreviewScenarioId =>
  value !== null && PREVIEW_SCENARIOS.includes(value as PreviewScenarioId);

export const scenarioForPath = (pathname: string): PreviewScenarioId => {
  if (pathname === "/welcome" || pathname === "/login") return "welcome";
  if (pathname === "/onboarding") return "onboarding";
  return "populated";
};
