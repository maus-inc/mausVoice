import type { VoquillMigrationReport } from "@maus-inc/desktop-native-apis";
import type { Transcription } from "@maus-inc/types";
import { countWords } from "@maus-inc/utilities";
import type { DailyWordActivity } from "../types/home.types";
import { dateFromLocalDateKey, toLocalDateKey } from "../utils/date.utils";
import { toLocalUser } from "../repos/user.repo";
import { toLocalTranscription } from "../repos/transcription.repo";
import { BACKUP_PROGRESS_EVENT } from "../repos/backup.repo";
import { toLocalPreferences } from "../repos/preferences.repo";
import { getAppState, produceAppState, setAppState } from "../store";
import { LOCAL_USER_ID } from "../utils/user.utils";
import { getPendingTranscriptionDeleteIds } from "../utils/pending-transcription-delete";
import { applyTranscriptionRetention } from "../utils/transcription-retention";
import {
  beginPendingHistoryEntry,
  finishPendingHistoryEntry,
  registerStoredTranscription,
} from "../state/transcriptions.state";
import { PreviewOperationError } from "./PreviewOperationError";
import { emit } from "./tauri/event";
import {
  EMPTY_PREVIEW_DATA,
  createPreviewScenario,
  isPreviewScenarioId,
  scenarioForPath,
  type PreviewData,
  type PreviewScenarioId,
} from "./scenarios";
import { ADDITIONAL_LANGUAGE_HOTKEY_PREFIX } from "../utils/keyboard.utils";

/**
 * A finished dictation the preview can insert in place. It is long enough to
 * move every Home total and give the speed card a new sample.
 */
const dictatedTranscript =
  "The onboarding review landed well. The microphone check now feels optional, and the practice prompt gives people a reason to try dictation before they commit. We should keep the hotkey step early, because the floating pill makes more sense once someone knows how to summon it. The empty state reads cleanly, the heading is tighter, and the primary action is obvious. Next we need to check the history page after a few real dictations, especially the long transcript that overflows the card. The show more control should stay reachable by keyboard, and the audio player should not steal focus when the page loads. On the settings side, the new tone picker is easier to scan, but the helper text under the model selector still repeats the label. Let's cut that line and let the selector stand on its own. The migration banner should only appear when a report exists, and the dismissal should persist for the session. Finally, the release dialog needs a smaller illustration on narrow windows so the buttons stay above the fold.";

/**
 * Error returned when a page asks the browser preview to perform a privileged
 * desktop operation. Keeping this explicit is safer than implying that audio,
 * accessibility, files, or external programs were touched.
 *
 * Defined in its own module so the low-level Tauri stubs can raise it without
 * importing this file, and re-exported here so there is still one import path
 * and `instanceof` keeps working for app code and the runtime's own tests.
 */
export { PreviewOperationError };

/**
 * System commands the preview accepts and answers with `undefined`.
 *
 * They are the write-side and lifecycle commands a page fires to make the
 * desktop look busy: pausing a recording, moving the pill, quitting, opening a
 * folder. None of them can be honoured without the native app, and none of them
 * reports a value, so `invokeSystem` answers them from this list rather than
 * spending a `case` arm apiece. A command that is NOT here and returns nothing
 * useful either is a privileged operation, and still raises
 * `PreviewOperationError` — this list is an acknowledgement set, not a
 * silent-success catch-all.
 */
const iconSvg = encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" rx="18" fill="#6264a7"/><path d="M18 30h44v22H18z" fill="#fff" opacity=".9"/><circle cx="30" cy="41" r="5" fill="#6264a7"/></svg>',
);

// Safe, deterministic desktop-information and configuration responses. Each one
// answers the same way on every call, so they are one table rather than a case
// arm each in `invokeSystem`.
const SYSTEM_CONSTANT_RESULTS: Record<string, unknown> = {
  request_microphone_permission: {
    kind: "microphone",
    state: "authorized",
    promptShown: true,
  },
  request_accessibility_permission: {
    kind: "accessibility",
    state: "authorized",
    promptShown: true,
  },
  get_version: "0.1.6-preview",
  get_identifier: "com.mausvoice.preview",
  get_hotkey_strategy: "bridge",
  get_key_listener_health: "healthy_grab",
  supports_app_detection: true,
  supports_paste_keybinds: "per-app",
  get_system_capabilities: { ramGb: 8, cpuCores: 8, gpus: [] },
  get_system_volume: 0.7,
  set_system_volume: undefined,
  check_app_location_writable: true,
  get_keyboard_language: "en",
  list_microphones: [
    { label: "Preview microphone", isDefault: true, caution: false },
  ],
  list_gpus: [],
  storage_get_download_url: `data:image/svg+xml,${iconSvg}`,
  run_native_setup: "success",
  export_diagnostics: true,
  export_transcription: true,
};

const SYSTEM_NO_OP_COMMANDS = new Set([
  "notify_pill_style_info",
  "open_app_settings",
  "pause_recording",
  "quit_app",
  "remote_sender_disconnect",
  "reset_key_listener_state",
  "reset_native_setup",
  "restart_app",
  "restart_key_listener",
  "resume_recording",
  "retry_key_listener",
  "set_auto_launch",
  "set_dashboard_menu_labels",
  "set_interaction_chime_enabled",
  "set_interaction_feedback_volume",
  "set_menu_icon",
  "set_phase",
  "set_pill_loading_indicator",
  "set_pill_placement",
  "set_pill_visibility",
  "set_pill_visibility_menu_state",
  "set_pill_window_size",
  "set_register_app_label",
  "set_reset_pill_position_enabled",
  "set_tray_language_menu",
  "set_tray_title",
  "set_tray_visible",
  "show_in_folder",
  "show_notification",
  "start_key_listener",
  "stop_key_listener",
  "sync_compositor_hotkeys",
  "sync_hotkey_combos",
]);

/**
 * Answers for the recorder admission commands the preview has to accept so the
 * dictation and microphone pages can run their real call sequence. None of them
 * produces audio in a browser, and the desktop contract only requires that the
 * admission handshake completes.
 */
const RECORDING_COMMAND_RESULTS: Record<string, unknown> = {
  recording_generation: 1,
  start_recording: { sampleRate: 16_000 },
  stop_recording: { samples: [], sampleRate: 16_000 },
  acknowledge_recording: undefined,
  claim_browser_recording: undefined,
  discard_recording: undefined,
  pause_recording: undefined,
  release_browser_recording: undefined,
  resume_recording: undefined,
};

const TRANSCRIPTION_HISTORY_COMMANDS = new Set([
  "transcription_list",
  "transcription_create",
  "transcription_update",
  "transcription_append_warnings",
  "transcription_delete",
  "transcription_audio_load",
  "transcription_load_audio",
  "transcription_import_audio",
  "purge_stale_transcription_audio",
]);
const CONVERSATION_HISTORY_COMMANDS = new Set([
  "conversation_list",
  "conversation_create",
  "conversation_update",
  "conversation_delete",
  "chat_message_list",
  "chat_message_create",
  "chat_message_update",
  "chat_message_delete_many",
]);

type WireRecord = Record<string, unknown>;
type PreviewUsageEvent = {
  localDate: string;
  wordCount: number;
  source: "live" | "backfill";
};
type UsageEventInput = {
  eventId: string;
  localDate: string;
  wordCount: number;
};
type ActivityCorrection = {
  oldDate: string;
  oldTotal: number;
  newDateTotal: number;
};
type PreviewDatabase = {
  user: WireRecord | null;
  preferences: WireRecord | null;
  terms: Map<string, WireRecord>;
  apiKeys: Map<string, WireRecord>;
  tones: Map<string, WireRecord>;
  hotkeys: Map<string, WireRecord>;
  appTargets: Map<string, WireRecord>;
  transcriptions: Map<string, WireRecord>;
  dailyActivity: Map<string, number>;
  dailyActivityEvents: Map<string, PreviewUsageEvent>;
  conversations: Map<string, WireRecord>;
  chatMessages: Map<string, WireRecord>;
  voquillMigrationReport: VoquillMigrationReport | null;
  receiverEnabled: boolean;
};

const clone = <T>(value: T): T => structuredClone(value);
const resolveBackfillEntry = (
  id: string,
  transcription: WireRecord,
  recorded: Map<string, unknown>,
  startDate: string,
  endDate: string,
): { localDate: string; wordCount: number } | null => {
  const transcript = transcription.transcript;
  if (
    typeof transcript !== "string" ||
    transcript === "[Transcription Failed]"
  ) {
    return null;
  }
  if (
    id.trim() === "" ||
    recorded.has(id) ||
    transcription.remoteStatus === "received"
  ) {
    return null;
  }
  const { timestamp } = transcription;
  if (!isSafeInteger(timestamp)) return null;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.valueOf())) return null;
  const localDate = toLocalDateKey(date);
  if (localDate < startDate || localDate > endDate) return null;
  return { localDate, wordCount: countWords(transcript) };
};

const isSafeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value);

const asRecord = (value: unknown): WireRecord => value as WireRecord;

const PREVIEW_BATCH_TERM_FIELDS = {
  id: "string",
  createdAt: "number",
  createdByUserId: "string",
  sourceValue: "string",
  destinationValue: "string",
  isReplacement: "boolean",
  isDeleted: "boolean",
} as const;

// Match the native Term shape before mutating any preview rows.
const isPreviewBatchTerm = (value: unknown): value is WireRecord => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const term = asRecord(value);
  const matchesFields = Object.entries(PREVIEW_BATCH_TERM_FIELDS).every(
    ([field, type]) => typeof term[field] === type,
  );
  return matchesFields && isSafeInteger(term.createdAt);
};
const isDenseStringArray = (value: unknown): value is string[] => {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index) || typeof value[index] !== "string") {
      return false;
    }
  }
  return true;
};

const getWarningAppendArgs = (
  args: WireRecord,
): { id: string; warnings: string[] } => {
  if (typeof args.id !== "string") {
    throw new TypeError("transcription_append_warnings requires a string id");
  }
  if (!isDenseStringArray(args.warnings)) {
    throw new TypeError(
      "transcription_append_warnings requires an array of strings",
    );
  }
  return { id: args.id, warnings: args.warnings };
};

const getStoredWarnings = (transcription: WireRecord): string[] =>
  isDenseStringArray(transcription.warnings) ? transcription.warnings : [];

const isValidLocalDateKey = (value: string): boolean => {
  try {
    dateFromLocalDateKey(value);
    return true;
  } catch {
    return false;
  }
};

const parseUsageEventInput = (args: WireRecord): UsageEventInput => {
  const { eventId, localDate, wordCount } = args;
  if (
    typeof eventId !== "string" ||
    eventId.trim() === "" ||
    typeof localDate !== "string" ||
    !isValidLocalDateKey(localDate) ||
    typeof wordCount !== "number" ||
    !Number.isSafeInteger(wordCount) ||
    wordCount <= 0
  ) {
    throw new TypeError("Invalid usage event");
  }
  return { eventId, localDate, wordCount };
};

const getActivityCorrection = (
  existing: PreviewUsageEvent | undefined,
  event: UsageEventInput,
  dailyActivity: Map<string, number>,
): ActivityCorrection | undefined => {
  if (
    !existing ||
    (existing.localDate === event.localDate &&
      existing.wordCount === event.wordCount)
  ) {
    return undefined;
  }

  const oldTotal =
    (dailyActivity.get(existing.localDate) ?? 0) - existing.wordCount;
  const targetBase =
    existing.localDate === event.localDate
      ? oldTotal
      : (dailyActivity.get(event.localDate) ?? 0);
  const newDateTotal = targetBase + event.wordCount;
  if (
    !Number.isSafeInteger(oldTotal) ||
    oldTotal < 0 ||
    !Number.isSafeInteger(newDateTotal)
  ) {
    throw new RangeError("Daily activity aggregate is inconsistent");
  }

  return { oldDate: existing.localDate, oldTotal, newDateTotal };
};

type UsageTotals = {
  wordsTotal: number;
  wordsThisMonth: number;
  wordsThisMonthMonth?: string | null;
};

/**
 * An event dated in an older month must not roll the profile back. A delayed
 * save can complete after the next month's first dictation, so the profile
 * keeps its current month and monthly count and only the running total grows.
 */
const addWordsToUsageTotals = (
  totals: UsageTotals,
  month: string,
  wordCount: number,
): Required<UsageTotals> => {
  const profileMonth = totals.wordsThisMonthMonth ?? "";
  const wordsTotal = totals.wordsTotal + wordCount;
  if (profileMonth > month) {
    return {
      wordsTotal,
      wordsThisMonth: totals.wordsThisMonth,
      wordsThisMonthMonth: profileMonth,
    };
  }
  return {
    wordsTotal,
    wordsThisMonth:
      profileMonth === month ? totals.wordsThisMonth + wordCount : wordCount,
    wordsThisMonthMonth: month,
  };
};

const getUpdatedUsageTotals = (
  user: WireRecord,
  event: UsageEventInput,
): Pick<
  WireRecord,
  "wordsTotal" | "wordsThisMonth" | "wordsThisMonthMonth"
> => {
  const monthValue = user.wordsThisMonthMonth;
  if (
    monthValue !== null &&
    monthValue !== undefined &&
    typeof monthValue !== "string"
  ) {
    throw new TypeError("Expected a string profile month");
  }
  const totals = addWordsToUsageTotals(
    {
      wordsTotal: Number(user.wordsTotal ?? 0),
      wordsThisMonth: Number(user.wordsThisMonth ?? 0),
      wordsThisMonthMonth: monthValue,
    },
    event.localDate.slice(0, 7),
    event.wordCount,
  );
  if (
    !Number.isSafeInteger(totals.wordsTotal) ||
    !Number.isSafeInteger(totals.wordsThisMonth)
  ) {
    throw new RangeError("Usage totals exceed the safe-integer range");
  }
  return totals;
};

const toLocalTerm = (term: PreviewData["terms"][number]): WireRecord => ({
  id: term.id,
  createdAt: new Date(term.createdAt).valueOf(),
  createdByUserId: LOCAL_USER_ID,
  sourceValue: term.sourceValue,
  destinationValue: term.destinationValue,
  isReplacement: term.isReplacement,
  isDeleted: false,
});

const toLocalTone = (tone: PreviewData["customTones"][number]): WireRecord => ({
  id: tone.id,
  name: tone.name,
  promptTemplate: tone.promptTemplate,
  createdAt: tone.createdAt,
  sortOrder: tone.sortOrder,
  category: tone.category ?? null,
  outputLength: tone.outputLength ?? null,
  exampleInputOutput: tone.exampleInputOutput ?? null,
});

const toLocalApiKeyCredentialFields = (
  apiKey: PreviewData["apiKeys"][number],
): WireRecord => ({
  credentialStatus: apiKey.credentialStatus ?? "usable",
  credentialIssue: apiKey.credentialIssue ?? null,
});

const toLocalApiKey = (apiKey: PreviewData["apiKeys"][number]): WireRecord => ({
  id: apiKey.id,
  name: apiKey.name,
  provider: apiKey.provider,
  createdAt: new Date(apiKey.createdAt).valueOf(),
  keySuffix: apiKey.keySuffix ?? null,
  keyFull: apiKey.keyFull ?? null,
  ...toLocalApiKeyCredentialFields(apiKey),
  transcriptionModel: apiKey.transcriptionModel ?? null,
  postProcessingModel: apiKey.postProcessingModel ?? null,
  openRouterConfig: apiKey.openRouterConfig
    ? JSON.stringify(apiKey.openRouterConfig)
    : null,
  baseUrl: apiKey.baseUrl ?? null,
  azureRegion: apiKey.azureRegion ?? null,
  includeV1Path: apiKey.includeV1Path ?? null,
  transcriptionPath: apiKey.transcriptionPath ?? null,
});

const toLocalConversation = (
  conversation: PreviewData["conversations"][number],
): WireRecord => ({
  ...conversation,
  createdAt: new Date(conversation.createdAt).valueOf(),
  updatedAt: new Date(conversation.updatedAt).valueOf(),
});

const toLocalChatMessage = (
  message: PreviewData["chatMessages"][number],
): WireRecord => ({
  ...message,
  createdAt: new Date(message.createdAt).valueOf(),
  metadata: message.metadata ? JSON.stringify(message.metadata) : null,
});

const createDailyActivityEvents = (
  data: PreviewData,
): Map<string, PreviewUsageEvent> => {
  // Scenario aggregates already include their saved history. Pre-populate the
  // ledger for those rows so the first dashboard load does not add them again;
  // a later live meter can still replace an estimated count in the aggregate.
  const events = new Map<string, PreviewUsageEvent>();
  for (const transcription of data.transcriptions) {
    if (
      transcription.remoteStatus === "received" ||
      transcription.transcript === "[Transcription Failed]"
    ) {
      continue;
    }
    const createdAt = new Date(transcription.createdAt);
    if (!Number.isFinite(createdAt.valueOf())) continue;
    events.set(transcription.id, {
      localDate: toLocalDateKey(createdAt),
      wordCount: countWords(transcription.transcript),
      source: "backfill",
    });
  }
  return events;
};

const toDatabase = (data: PreviewData): PreviewDatabase => ({
  user: data.user ? toLocalUser(data.user) : null,
  preferences: data.preferences
    ? asRecord(toLocalPreferences(data.preferences))
    : null,
  terms: new Map(data.terms.map((term) => [term.id, toLocalTerm(term)])),
  apiKeys: new Map(data.apiKeys.map((key) => [key.id, toLocalApiKey(key)])),
  tones: new Map(data.customTones.map((tone) => [tone.id, toLocalTone(tone)])),
  hotkeys: new Map(
    data.hotkeys.map((hotkey) => [hotkey.id, clone(hotkey) as WireRecord]),
  ),
  appTargets: new Map(
    data.appTargets.map((target) => [target.id, clone(target) as WireRecord]),
  ),
  transcriptions: new Map(
    data.transcriptions.map((transcription) => [
      transcription.id,
      toLocalTranscription(transcription),
    ]),
  ),
  dailyActivity: new Map(
    data.dailyActivity.map((entry) => [entry.localDate, entry.wordCount]),
  ),
  dailyActivityEvents: createDailyActivityEvents(data),
  conversations: new Map(
    data.conversations.map((conversation) => [
      conversation.id,
      toLocalConversation(conversation),
    ]),
  ),
  chatMessages: new Map(
    data.chatMessages.map((message) => [
      message.id,
      toLocalChatMessage(message),
    ]),
  ),
  voquillMigrationReport: data.voquillMigrationReport
    ? clone(data.voquillMigrationReport)
    : null,
  receiverEnabled: false,
});

const getList = (records: Map<string, WireRecord>): WireRecord[] =>
  [...records.values()].map(clone);

const getStringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

/**
 * How many persisted transcriptions the mock database keeps. It mirrors the
 * native retention window so the preview shows the same History the app does;
 * the value is duplicated rather than imported because the native build owns it.
 */
export const PREVIEW_RETENTION_WINDOW = 20;

/** How long the preview holds a simulated save in flight for a capture. */
export const PREVIEW_IN_FLIGHT_SAVE_MS = 6000;

type PreviewDictationRow = {
  id: string;
  storeTranscription: Transcription;
  localDate: string;
  addedWords: number;
};

// SQLite compares ids with binary collation, so both the retention pass and the
// list order compare code units rather than using a locale-aware order.
const compareIds = (left: string, right: string): number => {
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

const compareTranscriptionsOldestFirst = (
  a: WireRecord,
  b: WireRecord,
): number =>
  Number(a.timestamp) - Number(b.timestamp) ||
  compareIds(String(a.id), String(b.id));

/**
 * The nullable `api_key_update` columns, in the wire casing the request uses.
 * Each one is written through `CASE WHEN ?n IS NOT NULL THEN ?n ELSE <column>
 * END` on the desktop, so a request that omits the key, or sends it as null,
 * leaves the stored value untouched.
 */
const NULL_GUARDED_API_KEY_FIELDS = [
  "name",
  "keySuffix",
  "transcriptionModel",
  "postProcessingModel",
  "openRouterConfig",
  "baseUrl",
  "azureRegion",
  "includeV1Path",
] as const;

const PREVIEW_BACKUP_ARCHIVE_PATH =
  "/Users/preview/Documents/mausVoice-backup.mvbackup";
const PREVIEW_BACKUP_PHRASE = "preview archive phrase";
const PREVIEW_BACKUP_COUNTS = {
  transcriptions: 128,
  recordings: 126,
  missingRecordings: 2,
  dictionaryTerms: 34,
  tones: 6,
  apiKeys: 3,
  conversations: 12,
  chatMessages: 48,
  pairedDevices: 1,
  appTargets: 5,
  hotkeys: 8,
  dailyActivityDays: 21,
};
const PREVIEW_BACKUP_INCLUDED = {
  database: true,
  frontend: true,
  recordings: true,
  assets: true,
  models: true,
  credentials: true,
};
const PREVIEW_BACKUP_CREATE_STAGES = [
  ["preparing", 0, 320],
  ["database", 12, 320],
  ["recordings", 38, 320],
  ["assets", 58, 320],
  ["models", 74, 320],
  ["credentials", 86, 320],
  ["encrypting", 94, 320],
  ["verifying", 100, 320],
] as const;
const PREVIEW_BACKUP_INSPECT_STAGES = [
  ["decrypting", 40, 250],
  ["decrypting", 100, 350],
  ["validating", 100, 250],
] as const;
const PREVIEW_BACKUP_RESTORE_STAGES = [
  ["restoring", 0, 700],
  ["restoring", 35, 700],
  ["restoring", 70, 700],
  ["restoring", 100, 700],
] as const;

// Ollama tags and Azure deployment names read differently on screen, so each
// catalog shape answers with names that belong to it.
const PREVIEW_OLLAMA_MODELS = [
  "llama3.2:3b",
  "qwen2.5:7b",
  "mistral-small:latest",
];

const PREVIEW_AZURE_DEPLOYMENTS = ["gpt-4o-mini", "gpt-4.1-mini", "o4-mini"];

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

const stripTrailingSlashes = (path: string): string => {
  let end = path.length;
  while (end > 0 && path[end - 1] === "/") end -= 1;
  return path.slice(0, end);
};

// Each catalog path answers with the shape its own provider returns, so the
// Ollama and OpenAI Compatible pickers never look like the same source.
const PREVIEW_MODEL_CATALOGS: [
  matches: (path: string) => boolean,
  body: unknown,
][] = [
  [
    (path) => path === "/api/tags",
    { models: PREVIEW_OLLAMA_MODELS.map((name) => ({ name })) },
  ],
  [
    (path) => path === "/openai/models",
    { data: PREVIEW_AZURE_DEPLOYMENTS.map((id) => ({ id })) },
  ],
  [
    (path) => path === "/v1/models" || path.endsWith("/models"),
    { data: PREVIEW_OLLAMA_MODELS.map((id) => ({ id })) },
  ],
  [(path) => path === "", { status: "ok" }],
];

const previewCatalogBody = (path: string): unknown => {
  const catalog = PREVIEW_MODEL_CATALOGS.find(([matches]) => matches(path));
  if (!catalog) throw new PreviewOperationError("network provider request");
  return catalog[1];
};

class PreviewRuntime {
  private database: PreviewDatabase = toDatabase(
    createPreviewScenario("populated").data,
  );
  private scenario: PreviewScenarioId = "populated";
  private writeGeneration = 0;
  private backupCancelled = false;
  private backupRestoreState: "running" | "pending" | null = null;
  private readonly inFlightSaveTimers = new Set<
    ReturnType<typeof setTimeout>
  >();

  reset(scenario: PreviewScenarioId): void {
    this.writeGeneration += 1;
    this.backupRestoreState = null;
    for (const timer of this.inFlightSaveTimers) {
      globalThis.clearTimeout(timer);
    }
    this.inFlightSaveTimers.clear();
    const snapshot = createPreviewScenario(scenario);
    this.scenario = scenario;
    this.database = toDatabase(snapshot.data);
    // Replace every volatile branch, preserving no content from a previous
    // scenario. The Zustand persistence layer only stores `local`, which uses
    // the dedicated preview storage key.
    setAppState(clone(snapshot.state), true);
  }

  getScenario(): PreviewScenarioId {
    return this.scenario;
  }

  private hasControlCharacter(value: string): boolean {
    for (const ch of value) {
      const code = ch.codePointAt(0);
      if (
        code !== undefined &&
        (code <= 0x1f || (code >= 0x7f && code <= 0x9f))
      ) {
        return true;
      }
    }
    return false;
  }

  private isKeylessProvider(provider: unknown): boolean {
    return (
      provider === "ollama" ||
      provider === "speaches" ||
      provider === "openai-compatible"
    );
  }

  private isValidHttpEndpoint(value: unknown): boolean {
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    if (!trimmed) return false;
    try {
      const parsed = new URL(trimmed);
      return (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.hostname.length > 0 &&
        parsed.username.length === 0 &&
        parsed.password.length === 0
      );
    } catch {
      return false;
    }
  }

  private resolveAzureStructureIssue(
    baseUrl: string,
    azureRegion: string,
  ): "missing_endpoint" | "missing_region" | null {
    if (baseUrl.length > 0) {
      return this.isValidHttpEndpoint(baseUrl) ? null : "missing_endpoint";
    }
    return azureRegion.length > 0 ? null : "missing_region";
  }

  private resolveProviderStructureIssue(
    apiKey: WireRecord,
  ): "missing_endpoint" | "missing_region" | null {
    const baseUrl =
      typeof apiKey.baseUrl === "string" ? apiKey.baseUrl.trim() : "";
    if (apiKey.provider === "openai-compatible") {
      return this.isValidHttpEndpoint(baseUrl) ? null : "missing_endpoint";
    }
    if (apiKey.provider === "azure") {
      const azureRegion =
        typeof apiKey.azureRegion === "string" ? apiKey.azureRegion.trim() : "";
      return this.resolveAzureStructureIssue(baseUrl, azureRegion);
    }
    return null;
  }

  private applyProviderStructureStatus(apiKey: WireRecord): void {
    const issue = this.resolveProviderStructureIssue(apiKey);
    apiKey.credentialStatus = issue ? "invalid_format" : "usable";
    apiKey.credentialIssue = issue;
  }

  private applyPreviewApiKeySecret(
    apiKey: WireRecord,
    rawKey: string,
    treatEmptyAsOmitted: boolean,
  ): void {
    const trimmedKey = rawKey.trim();
    if (trimmedKey.length > 0) {
      // Do not keep an entered secret in the preview's mock transport.
      apiKey.keyFull = null;
      apiKey.keySuffix = "…preview";
      if (this.hasControlCharacter(rawKey) || trimmedKey !== rawKey) {
        apiKey.credentialStatus = "invalid_format";
        apiKey.credentialIssue = "invalid_key_format";
        return;
      }
      this.applyProviderStructureStatus(apiKey);
      return;
    }
    if (this.isKeylessProvider(apiKey.provider)) {
      apiKey.keyFull = "";
      apiKey.keySuffix = null;
      this.applyProviderStructureStatus(apiKey);
      return;
    }
    if (!treatEmptyAsOmitted || rawKey.length > 0) {
      apiKey.keyFull = null;
      apiKey.keySuffix = null;
      apiKey.credentialStatus = "needs_reentry";
      apiKey.credentialIssue = "missing_key";
    }
  }

  private syncUpdatedApiKeyCredentials(
    apiKey: WireRecord,
    request: WireRecord,
  ): void {
    if (typeof request.key === "string") {
      this.applyPreviewApiKeySecret(apiKey, request.key, true);
      if (request.key !== "" || this.isKeylessProvider(apiKey.provider)) {
        return;
      }
    }
    if (
      apiKey.credentialStatus !== "needs_reentry" &&
      apiKey.credentialIssue !== "invalid_key_format"
    ) {
      this.applyProviderStructureStatus(apiKey);
    }
  }

  /**
   * Applies the same omit-versus-clear semantics the desktop statement uses, so
   * the preview cannot diverge from the real transport on a column the caller
   * never mentioned.
   */
  private updateApiKey(args: WireRecord): WireRecord {
    const request = asRecord(args.request);
    const previous = this.database.apiKeys.get(String(request.id));
    if (!previous) throw new Error("API key not found.");
    // The desktop statement writes every nullable column through
    // `CASE WHEN ?n IS NOT NULL THEN ?n ELSE <column> END`, so a missing or
    // null field means "leave what is stored alone". Spreading the raw request
    // would instead wipe a value the caller never mentioned.
    const apiKey: WireRecord = { ...previous };
    for (const field of NULL_GUARDED_API_KEY_FIELDS) {
      const value = request[field];
      if (value !== null && value !== undefined) {
        apiKey[field] = value;
      }
    }
    this.syncUpdatedApiKeyCredentials(apiKey, request);
    // `transcription_path` is the one column the desktop statement gates on a
    // separate boolean rather than on null, so it keeps its own handling.
    // `update_api_key` computes the stored value before the statement runs: an
    // explicit `clear_transcription_path` of true wins outright, a supplied
    // path is trimmed and an empty or whitespace-only result clears the
    // column, and a path that was never mentioned leaves the column alone.
    if (request.clearTranscriptionPath === true) {
      apiKey.transcriptionPath = null;
    } else if (typeof request.transcriptionPath === "string") {
      const trimmed = request.transcriptionPath.trim();
      apiKey.transcriptionPath = trimmed === "" ? null : trimmed;
    }
    this.database.apiKeys.set(String(apiKey.id), apiKey);
    return clone(apiKey);
  }

  /**
   * Mirrors Tauri's `invoke`, which is always promise-returning, so this keeps a
   * promise signature even though the mock dispatch below is synchronous:
   * `invokePreviewCommand` chains `.then(...)` and pages `await` the result.
   * Deferring the dispatch is also what keeps a rejected command an async
   * rejection rather than a synchronous throw.
   */
  invoke(command: string, args: WireRecord = {}): Promise<unknown> {
    return Promise.resolve().then(() => {
      if (
        command === "private_http_request" ||
        command === "openai_compatible_http_request"
      ) {
        return this.dispatchPrivateHttp(args);
      }
      return command.startsWith("backup_")
        ? this.dispatchBackup(command, args)
        : this.dispatch(command, args);
    });
  }

  private upsertUser(user: WireRecord): WireRecord {
    const existing = this.database.user;
    if (!existing) {
      this.database.user = user;
      return clone(user);
    }

    const existingMonth =
      typeof existing.wordsThisMonthMonth === "string"
        ? existing.wordsThisMonthMonth
        : null;
    const incomingMonth =
      typeof user.wordsThisMonthMonth === "string"
        ? user.wordsThisMonthMonth
        : null;
    const next: WireRecord = {
      ...user,
      wordsTotal: Math.max(
        Number(existing.wordsTotal ?? 0),
        Number(user.wordsTotal ?? 0),
      ),
    };

    if (
      existingMonth === null ||
      (incomingMonth !== null && incomingMonth > existingMonth)
    ) {
      next.wordsThisMonth = Number(user.wordsThisMonth ?? 0);
      next.wordsThisMonthMonth = incomingMonth;
    } else if (incomingMonth === existingMonth) {
      next.wordsThisMonth = Math.max(
        Number(existing.wordsThisMonth ?? 0),
        Number(user.wordsThisMonth ?? 0),
      );
      next.wordsThisMonthMonth = existingMonth;
    } else {
      next.wordsThisMonth = existing.wordsThisMonth;
      next.wordsThisMonthMonth = existingMonth;
    }

    this.database.user = next;
    return clone(next);
  }

  private dispatch(command: string, args: WireRecord): unknown {
    // The hotkey commands share one row store and one entry point, so they are
    // routed by prefix instead of spending five case arms here.
    if (command.startsWith("hotkey_")) {
      return this.invokeHotkeyCommand(command, args);
    }
    switch (command.split("_")[0]) {
      case "user":
        return this.dispatchUser(command, args);
      case "term":
        return this.dispatchTerm(command, args);
      case "tone":
        return this.dispatchTone(command, args);
      case "api":
        return this.dispatchApiKey(command, args);
      case "app":
        return this.dispatchAppTarget(command, args);
      case "daily":
        return this.listDailyActivity(args);
      case "voquill":
        return this.dispatchVoquillMigration(command);
      case "voice":
        return this.dispatchVoiceActivation(command);
      case "clear":
      case "complete":
        if (this.backupRestoreState !== null)
          throw new Error("Local data is being cleared");
        if (command.startsWith("clear_")) this.writeGeneration += 1;
        // The desktop command wipes the SQLite database and the managed audio
        // directory, and the settings dialog reloads the window straight after.
        // Emptying the preview's tables keeps that call sequence drivable from
        // the settings page; the reload then re-seeds the active scenario, which
        // is how every other reload in the preview behaves.
        this.database = toDatabase(EMPTY_PREVIEW_DATA);
        return undefined;
      default:
        return this.invokeHistory(command, args);
    }
  }

  private dispatchVoiceActivation(command: string): unknown {
    const handlers = new Map<string, () => unknown>([
      [
        "voice_activation_status",
        () =>
          this.database.preferences?.voiceActivationEnabled === true
            ? "Armed"
            : "Disabled",
      ],
      ["voice_activation_test_phrase", () => ({ heard: "", detected: false })],
      [
        "voice_activation_record_sample",
        () => ({ id: null, heard: "", detected: false, durationMs: 0 }),
      ],
      ["voice_activation_sample_audio", () => []],
      ["voice_activation_start", () => undefined],
      ["voice_activation_stop", () => undefined],
      ["voice_activation_decline", () => undefined],
      ["voice_activation_delete_sample", () => undefined],
    ]);
    const handler = handlers.get(command);
    if (!handler) throw new PreviewOperationError(command);
    return handler();
  }

  private dispatchUser(command: string, args: WireRecord): unknown {
    switch (command) {
      case "user_get_one":
        return clone(this.database.user);
      case "user_set_one":
        return this.upsertUser(clone(asRecord(args.user)));
      case "user_record_usage":
        return this.recordUsageWords(args);
      case "user_preferences_get":
        return clone(this.database.preferences);
      case "user_preferences_set": {
        const next = clone(asRecord(args.preferences));
        if (this.database.preferences) {
          next.expansionFlags = this.database.preferences.expansionFlags;
        }
        this.database.preferences = next;
        return clone(next);
      }
      case "user_preferences_set_expansion_flags":
        return this.updateExpansionFlags(args, false);
      case "user_preferences_compare_set_expansion_flags":
        return this.updateExpansionFlags(args, true);
      default:
        return this.invokeHistory(command, args);
    }
  }

  private assertWritable(generation: unknown): void {
    if (this.backupRestoreState !== null || generation !== this.writeGeneration)
      throw new Error("Local data is being cleared");
  }

  private assertUnusedTermIds(terms: WireRecord[]): void {
    const ids = terms.map((term) => String(term.id));
    const distinct = new Set(ids);
    const conflicts =
      distinct.size !== ids.length ||
      ids.some((id) => this.database.terms.has(id));
    if (conflicts) throw new Error("Term batch contains a conflicting ID");
  }

  private createTermBatch(args: WireRecord): WireRecord[] {
    this.assertWritable(args.generation);
    if (!Array.isArray(args.terms) || !args.terms.every(isPreviewBatchTerm))
      throw new Error("Invalid term batch");
    const terms = args.terms.map((term) => clone(asRecord(term)));
    this.assertUnusedTermIds(terms);
    for (const term of terms) this.database.terms.set(String(term.id), term);
    return clone(terms);
  }

  private dispatchTerm(command: string, args: WireRecord): unknown {
    const handlers: Record<string, (payload: WireRecord) => unknown> = {
      term_list: () =>
        getList(this.database.terms).filter((term) => term.isDeleted !== true),
      term_create_batch: (payload) => this.createTermBatch(payload),
      term_create: (payload) =>
        this.createTermBatch({ ...payload, terms: [payload.term] })[0],
      term_update: (payload) => this.updateTerm(payload),
      term_delete: (payload) => this.deleteTerm(payload),
    };
    const handler = handlers[command];
    return handler ? handler(args) : this.invokeHistory(command, args);
  }

  private updateTerm(args: WireRecord): unknown {
    this.assertWritable(args.generation);
    const term = clone(asRecord(args.term));
    const current = this.database.terms.get(String(term.id));
    if (!current || current.isDeleted === true)
      throw new Error("Term not found");
    this.database.terms.set(String(term.id), {
      ...current,
      sourceValue: term.sourceValue,
      destinationValue: term.destinationValue,
      isReplacement: term.isReplacement,
    });
    return clone({ ...term, isDeleted: false });
  }

  private deleteTerm(args: WireRecord): unknown {
    this.assertWritable(args.generation);
    const term = this.database.terms.get(String(args.id));
    if (term) term.isDeleted = true;
    return undefined;
  }

  private dispatchTone(command: string, args: WireRecord): unknown {
    switch (command) {
      case "tone_list":
        return getList(this.database.tones);
      case "tone_get":
        return clone(this.database.tones.get(String(args.id)) ?? null);
      case "tone_upsert": {
        const tone = clone(asRecord(args.tone));
        this.database.tones.set(String(tone.id), tone);
        return clone(tone);
      }
      case "tone_delete":
        this.database.tones.delete(String(args.id));
        return undefined;
      default:
        return this.invokeHistory(command, args);
    }
  }

  /**
   * Answers the loopback model-catalog probes the pickers make.
   *
   * `secureFetch` sends plaintext requests for user-configured endpoints
   * through `private_http_request`, and the preview has no host to reach, so
   * without this the Ollama and OpenAI Compatible model pickers stayed on their
   * spinner for ever and could not be inspected. Only loopback hosts and the
   * known catalog shapes are answered; anything else keeps the preview's rule
   * that provider traffic is never invented here.
   */
  private dispatchPrivateHttp(args: WireRecord): unknown {
    const path = this.loopbackCatalogPath(args);
    const body = previewCatalogBody(path);
    const encoded = btoa(JSON.stringify(body));
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      bodyBase64: encoded,
    };
  }

  private loopbackCatalogPath(args: WireRecord): string {
    const request = asRecord(args.request);
    const rawUrl = typeof request.url === "string" ? request.url : "";
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new PreviewOperationError("Invalid provider URL");
    }
    const loopback =
      url.protocol === "http:" && LOOPBACK_HOSTNAMES.has(url.hostname);
    if (!loopback) throw new PreviewOperationError("network provider request");
    return stripTrailingSlashes(url.pathname);
  }

  private dispatchApiKey(command: string, args: WireRecord): unknown {
    switch (command) {
      case "api_key_list":
        return getList(this.database.apiKeys);
      case "api_key_create": {
        const rawInput = asRecord(args.apiKey);
        const rawKey = typeof rawInput.key === "string" ? rawInput.key : "";
        const metadata = clone(rawInput);
        delete metadata.key;
        const apiKey: WireRecord = {
          ...metadata,
          createdAt: Date.now(),
          // The preview must not retain secrets pasted into a UI experiment.
          keySuffix: null,
          keyFull: null,
          credentialStatus: "usable",
          credentialIssue: null,
          transcriptionModel: rawInput.transcriptionModel ?? null,
          postProcessingModel: null,
          openRouterConfig: null,
        };
        this.applyPreviewApiKeySecret(apiKey, rawKey, false);
        this.database.apiKeys.set(String(apiKey.id), apiKey);
        return clone(apiKey);
      }
      case "api_key_update":
        return this.updateApiKey(args);
      case "api_key_delete":
        this.database.apiKeys.delete(String(args.id));
        return undefined;
      default:
        return this.invokeHistory(command, args);
    }
  }

  private buildVoquillMigrationReport(): VoquillMigrationReport {
    const base = this.database.voquillMigrationReport;
    if (!base) {
      return {
        schemaVersion: 1,
        status: "not_needed",
        legacyDetected: false,
        legacySourcePreserved: false,
        detectedAt: null,
        completedAt: null,
        dismissedAt: null,
        attemptCount: 0,
        databasePhase: "not_found",
        modelsPhase: "not_found",
        audioPhase: "not_found",
        storagePhase: "not_found",
        counts: {
          hasProfile: false,
          hasPreferences: false,
          transcriptions: 0,
          dictionaryTerms: 0,
          hotkeys: 0,
          tones: 0,
          appTargets: 0,
          providerEntries: 0,
          providersNeedingAttention: 0,
          localModelsMigrated: 0,
          audioFilesMigrated: 0,
          storageFilesMigrated: 0,
        },
        removedModesReset: [],
        issues: [],
        actionItems: [],
        canRetry: false,
      };
    }

    const report = clone(base);
    const reentryProviders = new Set<string>();
    let providersNeedingAttention = 0;
    for (const apiKey of this.database.apiKeys.values()) {
      const status = apiKey.credentialStatus ?? "usable";
      if (status !== "usable") {
        providersNeedingAttention += 1;
        if (typeof apiKey.provider === "string") {
          reentryProviders.add(apiKey.provider);
        }
      }
    }

    report.counts.providerEntries = this.database.apiKeys.size;
    report.counts.providersNeedingAttention = providersNeedingAttention;
    const actionItems: VoquillMigrationReport["actionItems"] = [];
    if (providersNeedingAttention > 0) {
      actionItems.push({
        kind: "reenter_api_keys",
        targetSection: "ai_models",
        count: providersNeedingAttention,
        providers: [...reentryProviders],
      });
    }
    if (report.removedModesReset.length > 0) {
      actionItems.push({
        kind: "review_removed_cloud_mode",
        targetSection: "ai_models",
        count: report.removedModesReset.length,
        providers: [],
      });
    }
    report.actionItems = actionItems;
    return report;
  }

  private dispatchVoquillMigration(command: string): VoquillMigrationReport {
    switch (command) {
      case "voquill_migration_status":
        return this.buildVoquillMigrationReport();
      case "voquill_migration_dismiss": {
        if (this.database.voquillMigrationReport) {
          this.database.voquillMigrationReport.dismissedAt =
            new Date().toISOString();
        }
        return this.buildVoquillMigrationReport();
      }
      case "voquill_migration_retry": {
        if (this.database.voquillMigrationReport) {
          this.database.voquillMigrationReport.attemptCount += 1;
        }
        return this.buildVoquillMigrationReport();
      }
      default:
        throw new Error(`Unsupported preview command: ${command}`);
    }
  }

  private dispatchAppTarget(command: string, args: WireRecord): unknown {
    switch (command) {
      case "app_target_list":
        return getList(this.database.appTargets);
      case "app_target_upsert": {
        const target: WireRecord = {
          ...asRecord(args.args),
          createdAt: new Date().toISOString(),
        };
        this.database.appTargets.set(String(target.id), target);
        return clone(target);
      }
      default:
        return this.invokeHistory(command, args);
    }
  }

  private backfillMissingActivity(startDate: string, endDate: string): void {
    for (const [id, transcription] of this.database.transcriptions) {
      const entry = resolveBackfillEntry(
        id,
        transcription,
        this.database.dailyActivityEvents,
        startDate,
        endDate,
      );
      if (!entry) continue;
      const { localDate, wordCount } = entry;
      const dailyTotal =
        (this.database.dailyActivity.get(localDate) ?? 0) + wordCount;
      if (
        !Number.isSafeInteger(wordCount) ||
        !Number.isSafeInteger(dailyTotal)
      ) {
        throw new RangeError(
          "Daily activity total exceeds the safe-integer range",
        );
      }
      this.database.dailyActivityEvents.set(id, {
        localDate,
        wordCount,
        source: "backfill",
      });
      if (wordCount > 0) {
        this.database.dailyActivity.set(localDate, dailyTotal);
      }
    }
  }

  private listDailyActivity(args: WireRecord): DailyWordActivity[] {
    const startDate = args.startDate;
    const endDate = args.endDate;
    if (
      typeof startDate !== "string" ||
      typeof endDate !== "string" ||
      !isValidLocalDateKey(startDate) ||
      !isValidLocalDateKey(endDate) ||
      startDate > endDate
    ) {
      throw new TypeError("Expected an ordered YYYY-MM-DD activity range");
    }
    this.backfillMissingActivity(startDate, endDate);
    return [...this.database.dailyActivity.entries()]
      .filter(([localDate]) => localDate >= startDate && localDate <= endDate)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([localDate, wordCount]) => ({ localDate, wordCount }));
  }

  private applyUsageEvent(
    event: UsageEventInput,
    existing: PreviewUsageEvent | undefined,
    correction: ActivityCorrection | undefined,
    dailyTotal: number,
  ): void {
    if (existing) {
      if (correction) {
        if (correction.oldTotal === 0) {
          this.database.dailyActivity.delete(correction.oldDate);
        } else {
          this.database.dailyActivity.set(
            correction.oldDate,
            correction.oldTotal,
          );
        }
        this.database.dailyActivity.set(
          event.localDate,
          correction.newDateTotal,
        );
      }
      existing.localDate = event.localDate;
      existing.wordCount = event.wordCount;
      existing.source = "live";
      return;
    }

    this.database.dailyActivityEvents.set(event.eventId, {
      localDate: event.localDate,
      wordCount: event.wordCount,
      source: "live",
    });
    this.database.dailyActivity.set(event.localDate, dailyTotal);
  }

  private recordTranscriptionUsage(transcription: WireRecord): void {
    const { id, transcript, timestamp, remoteStatus } = transcription;
    if (
      !this.database.user ||
      typeof id !== "string" ||
      id.trim() === "" ||
      typeof transcript !== "string" ||
      transcript === "[Transcription Failed]" ||
      remoteStatus === "received" ||
      typeof timestamp !== "number" ||
      !Number.isSafeInteger(timestamp)
    ) {
      return;
    }

    const date = new Date(timestamp);
    if (!Number.isFinite(date.valueOf())) return;
    const wordCount = countWords(transcript);
    if (wordCount === 0) return;

    this.recordUsageWords({
      eventId: id,
      localDate: toLocalDateKey(date),
      wordCount,
    });
  }

  private insertTranscription(
    transcription: WireRecord,
    protectedIds: readonly string[] = [],
  ): { transcription: WireRecord; evictedIds: string[] } {
    const id = String(transcription.id);
    if (this.database.transcriptions.has(id)) {
      throw new Error("Transcription already exists");
    }

    // Usage and history are committed together in the native transaction. The
    // preview performs validation and metering before its infallible Map insert.
    this.recordTranscriptionUsage(transcription);
    this.database.transcriptions.set(id, transcription);
    // The saved row is protected like the native command protects it, so a
    // backdated record is never deleted by the insert that created it.
    const evictedIds = this.evictTranscriptionsBeyondWindow([
      id,
      ...protectedIds,
    ]);
    return { transcription: clone(transcription), evictedIds };
  }

  /**
   * The mock database's copy of the native retention pass: delete the oldest
   * rows until `PREVIEW_RETENTION_WINDOW` remain, skipping protected ones. Kept
   * here rather than imported so the preview never claims to share a constant
   * with the Rust build that enforces it.
   */
  private evictTranscriptionsBeyondWindow(
    protectedIds: readonly string[],
  ): string[] {
    const excess = this.database.transcriptions.size - PREVIEW_RETENTION_WINDOW;
    if (excess <= 0) return [];

    const protectedSet = new Set(protectedIds);
    const oldestFirst = getList(this.database.transcriptions).sort(
      compareTranscriptionsOldestFirst,
    );
    const evictedIds: string[] = [];
    for (const row of oldestFirst) {
      if (evictedIds.length >= excess) break;
      const id = String(row.id);
      if (protectedSet.has(id)) continue;
      this.database.transcriptions.delete(id);
      evictedIds.push(id);
    }
    return evictedIds;
  }

  private buildDictation(createdAt: Date): PreviewDictationRow {
    const id = `preview-dictation-${createdAt.valueOf()}`;
    const storeTranscription: Transcription = {
      id,
      createdAt: createdAt.toISOString(),
      createdByUserId: LOCAL_USER_ID,
      transcript: dictatedTranscript,
      isDeleted: false,
      audio: { filePath: `preview://audio/${id}`, durationMs: 88_000 },
      recordingDurationMs: 88_000,
      modelSize: "small",
      inferenceDevice: "CPU",
      rawTranscript: dictatedTranscript,
      sanitizedTranscript: dictatedTranscript,
      transcriptionMode: "local",
      transcriptionDurationMs: 960,
    };
    return {
      id,
      storeTranscription,
      localDate: toLocalDateKey(createdAt),
      addedWords: countWords(dictatedTranscript),
    };
  }

  private landDictation(
    row: PreviewDictationRow,
    finishPending: boolean,
  ): void {
    const inserted = this.insertTranscription(
      toLocalTranscription(row.storeTranscription),
      getPendingTranscriptionDeleteIds(),
    );
    produceAppState((draft) => {
      registerStoredTranscription(draft, row.storeTranscription);
      if (finishPending) {
        finishPendingHistoryEntry(draft.transcriptions, row.id);
      }
      const user = draft.userById[LOCAL_USER_ID];
      if (user) {
        const totals = addWordsToUsageTotals(
          user,
          row.localDate.slice(0, 7),
          row.addedWords,
        );
        user.wordsTotal = totals.wordsTotal;
        user.wordsThisMonth = totals.wordsThisMonth;
        user.wordsThisMonthMonth = totals.wordsThisMonthMonth;
      }
      const existing = draft.home.dailyActivity.find(
        (entry) => entry.localDate === row.localDate,
      );
      if (existing) {
        existing.wordCount += row.addedWords;
      } else {
        draft.home.dailyActivity = [
          ...draft.home.dailyActivity,
          { localDate: row.localDate, wordCount: row.addedWords },
        ];
      }
    });
    applyTranscriptionRetention(inserted.evictedIds);
  }

  /**
   * Mirrors a finished dictation: the mock database meters the transcript, and
   * the store receives the row and the new totals in place. The Home snapshot is
   * untouched, so the metric odometer rolls instead of snapping.
   */
  simulateDictation(): void {
    this.landDictation(this.buildDictation(new Date()), false);
  }

  /**
   * Mirrors a dictation whose row write is still running: the pending History
   * entry is registered at once and the row lands after the hold, with the
   * entry dropped in the same store write that registers the id. That is the
   * production sequence `persistStoredRow` performs, slowed so a capture can
   * see both halves of it.
   */
  simulateInFlightSave(): void {
    const row = this.buildDictation(new Date());
    produceAppState((draft) => {
      beginPendingHistoryEntry(draft.transcriptions, {
        id: row.id,
        createdAt: row.storeTranscription.createdAt,
      });
    });
    const timer = globalThis.setTimeout(() => {
      this.inFlightSaveTimers.delete(timer);
      this.landDictation(row, true);
    }, PREVIEW_IN_FLIGHT_SAVE_MS);
    this.inFlightSaveTimers.add(timer);
  }

  private recordUsageWords(args: WireRecord): WireRecord {
    const event = parseUsageEventInput(args);
    const user = this.database.user;
    if (!user) throw new Error("User not found");

    const existing = this.database.dailyActivityEvents.get(event.eventId);
    if (existing?.source === "live") {
      if (
        existing.localDate !== event.localDate ||
        existing.wordCount !== event.wordCount
      ) {
        throw new Error(
          "Usage event id was already recorded with different data",
        );
      }
      return clone(user);
    }

    const correction = getActivityCorrection(
      existing,
      event,
      this.database.dailyActivity,
    );
    const updatedTotals = getUpdatedUsageTotals(user, event);
    const dailyTotal =
      (this.database.dailyActivity.get(event.localDate) ?? 0) + event.wordCount;
    if (!existing && !Number.isSafeInteger(dailyTotal)) {
      throw new RangeError("Usage totals exceed the safe-integer range");
    }

    this.applyUsageEvent(event, existing, correction, dailyTotal);
    this.database.user = { ...user, ...updatedTotals };
    return clone(this.database.user);
  }

  private updateExpansionFlags(
    args: WireRecord,
    compare: boolean,
  ): WireRecord | null {
    const input = asRecord(args.args);
    const flags = input?.flags;
    const expected = input?.expected;
    if (
      typeof flags !== "string" ||
      (compare && typeof expected !== "string")
    ) {
      throw new TypeError("Expected string expansion flag arguments");
    }
    const preferences = this.database.preferences;
    if (!preferences) {
      if (compare) return null;
      throw new Error("Preferences not found");
    }
    if (compare && (preferences.expansionFlags ?? "{}") !== expected)
      return null;
    preferences.expansionFlags = flags;
    return clone(preferences);
  }

  /** Every row of the group a replacement is about to rewrite, in the id order
   * the native command compares in. */
  private hotkeyGroup(prefix: string, includeDictate: boolean): WireRecord[] {
    return getList(this.database.hotkeys)
      .filter(
        (hotkey) =>
          (includeDictate && hotkey.actionName === "dictate") ||
          String(hotkey.actionName).startsWith(prefix),
      )
      .map(clone)
      .sort((left, right) => String(left.id).localeCompare(String(right.id)));
  }

  /** The native commands replace a group only if the caller still holds the
   * group it edited. A preview that accepted a stale snapshot would hide a
   * conflict the desktop build reports. */
  private assertHotkeyGroupUnchanged(
    prefix: string,
    includeDictate: boolean,
    expected: unknown,
  ): void {
    if (expected === undefined || expected === null) return;
    if (!Array.isArray(expected)) {
      throw new TypeError("Expected a hotkey list");
    }
    const wanted = (expected as WireRecord[])
      .map(clone)
      .sort((left, right) => String(left.id).localeCompare(String(right.id)));
    const fields = ({ id, actionName, keys }: WireRecord) => [
      id,
      actionName,
      keys,
    ];
    if (
      JSON.stringify(wanted.map(fields)) !==
      JSON.stringify(this.hotkeyGroup(prefix, includeDictate).map(fields))
    ) {
      throw new Error(
        includeDictate ? "DICTATION_HOTKEYS_CHANGED" : "STYLE_HOTKEYS_CHANGED",
      );
    }
  }

  /** The hotkey commands share one row store, so they share one entry point. */
  /** Reject a replacement the native command would reject, before it is written. */
  private assertDictationReplacement(
    primary: WireRecord,
    additional: WireRecord[],
  ): void {
    if (primary.actionName !== "dictate") {
      throw new Error("Invalid dictation hotkey");
    }
    for (const hotkey of additional) {
      const actionName = String(hotkey.actionName);
      const languageName =
        actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX) &&
        actionName.length > ADDITIONAL_LANGUAGE_HOTKEY_PREFIX.length;
      if (actionName !== "dictate" && !languageName) {
        throw new Error("Invalid replacement hotkey");
      }
      if (hotkey.id === primary.id) {
        throw new Error("Duplicate dictation hotkey id");
      }
    }
  }

  private invokeHotkeyCommand(command: string, args: WireRecord): unknown {
    switch (command) {
      case "hotkey_list":
        return getList(this.database.hotkeys);
      case "hotkey_save": {
        const hotkey = clone(asRecord(args.hotkey));
        this.database.hotkeys.set(String(hotkey.id), hotkey);
        return clone(hotkey);
      }
      case "hotkey_delete":
        this.database.hotkeys.delete(String(args.id));
        return undefined;
      case "hotkey_replace_style_hotkeys":
        return this.replaceStyleHotkeys(args);
      default:
        return this.replaceDictationLanguageHotkeys(args);
    }
  }

  private replaceStyleHotkeys(args: WireRecord): WireRecord[] {
    if (
      typeof args.prefix !== "string" ||
      !args.prefix ||
      !Array.isArray(args.hotkeys)
    ) {
      throw new TypeError("Expected a hotkey prefix and replacement list");
    }
    const prefix = args.prefix;
    this.assertHotkeyGroupUnchanged(prefix, false, args.expected);
    const hotkeys = (args.hotkeys as WireRecord[]).map(clone);
    const next = new Map(this.database.hotkeys);
    for (const [id, hotkey] of next) {
      if (String(hotkey.actionName).startsWith(prefix)) {
        next.delete(id);
      }
    }
    for (const hotkey of hotkeys) next.set(String(hotkey.id), hotkey);
    this.database.hotkeys = next;
    return clone(hotkeys);
  }

  /** The dictation group is the primary `dictate` shortcut plus the additional
   * language shortcuts, and a user may own more than one `dictate` row. The
   * replacement carries every row it keeps, so the group is deleted and
   * reinserted as a whole, in the order the native command uses. */
  private replaceDictationLanguageHotkeys(args: WireRecord): null {
    const primary = clone(asRecord(args.primary));
    const additional = Array.isArray(args.additional)
      ? (args.additional as WireRecord[]).map(clone)
      : [];
    this.assertDictationReplacement(primary, additional);
    this.assertHotkeyGroupUnchanged(
      ADDITIONAL_LANGUAGE_HOTKEY_PREFIX,
      true,
      args.expected,
    );
    const next = new Map(this.database.hotkeys);
    for (const [id, hotkey] of next) {
      if (
        hotkey.actionName === "dictate" ||
        String(hotkey.actionName).startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX)
      ) {
        next.delete(id);
      }
    }
    for (const hotkey of [primary, ...additional]) {
      next.set(String(hotkey.id), hotkey);
    }
    this.database.hotkeys = next;
    return null;
  }

  private invokeHistory(command: string, args: WireRecord): unknown {
    if (TRANSCRIPTION_HISTORY_COMMANDS.has(command)) {
      return this.invokeTranscriptionHistory(command, args);
    }
    if (CONVERSATION_HISTORY_COMMANDS.has(command)) {
      return this.invokeConversationHistory(command, args);
    }
    return this.invokeRemote(command, args);
  }

  private invokeTranscriptionHistory(
    command: string,
    args: WireRecord,
  ): unknown {
    const loadAudio = () => ({
      samples: Array.from({ length: 800 }, () => 0),
      sampleRate: 16_000,
    });
    const handlers: Record<string, () => unknown> = {
      transcription_list: () => {
        const limit = Number(args.limit ?? 20);
        const offset = Number(args.offset ?? 0);
        return getList(this.database.transcriptions)
          .sort((a, b) => compareTranscriptionsOldestFirst(b, a))
          .slice(offset, offset + limit);
      },
      transcription_create: () =>
        this.insertTranscription(
          clone(asRecord(args.transcription)),
          getStringList(args.protectedIds),
        ),
      transcription_update: () => {
        const transcription = clone(asRecord(args.transcription));
        this.database.transcriptions.set(
          String(transcription.id),
          transcription,
        );
        return clone(transcription);
      },
      transcription_append_warnings: () =>
        this.appendTranscriptionWarnings(args),
      transcription_delete: () => {
        this.database.transcriptions.delete(String(args.id));
        return undefined;
      },
      transcription_audio_load: loadAudio,
      transcription_load_audio: loadAudio,
      // There is no privileged OS file picker in a web preview. Returning
      // null follows the native cancellation contract without pretending a
      // local file was read.
      transcription_import_audio: () => null,
      // The preview keeps no managed audio, so the sweep only enforces the row
      // window, which is the part a mounted History list can observe.
      purge_stale_transcription_audio: () => ({
        evictedIds: this.evictTranscriptionsBeyondWindow(
          getStringList(args.protectedIds),
        ),
        clearedAudioIds: [],
      }),
    };
    const handler = handlers[command];
    return handler ? handler() : this.invokeRemote(command, args);
  }

  private appendTranscriptionWarnings(args: WireRecord): string[] {
    const { id, warnings } = getWarningAppendArgs(args);
    if (warnings.length === 0) return [];

    const transcription = this.database.transcriptions.get(id);
    if (!transcription) throw new Error("Transcription not found");
    const updatedWarnings = [...getStoredWarnings(transcription), ...warnings];
    this.database.transcriptions.set(id, {
      ...transcription,
      warnings: updatedWarnings,
    });
    return clone(updatedWarnings);
  }

  private invokeConversationHistory(
    command: string,
    args: WireRecord,
  ): unknown {
    const handlers: Record<string, () => unknown> = {
      conversation_list: () =>
        getList(this.database.conversations).sort(
          (a, b) => Number(b.updatedAt) - Number(a.updatedAt),
        ),
      conversation_create: () => this.saveConversation(args),
      conversation_update: () => this.saveConversation(args),
      conversation_delete: () => this.deleteConversation(args),
      chat_message_list: () =>
        getList(this.database.chatMessages)
          .filter((message) => message.conversationId === args.conversationId)
          .sort((a, b) => Number(a.createdAt) - Number(b.createdAt)),
      chat_message_create: () => this.saveChatMessage(args),
      chat_message_update: () => this.saveChatMessage(args),
      chat_message_delete_many: () => this.deleteChatMessages(args),
    };
    const handler = handlers[command];
    return handler ? handler() : this.invokeRemote(command, args);
  }

  private saveConversation(args: WireRecord): WireRecord {
    const conversation = clone(asRecord(args.conversation));
    this.database.conversations.set(String(conversation.id), conversation);
    return clone(conversation);
  }

  private deleteConversation(args: WireRecord): undefined {
    this.database.conversations.delete(String(args.id));
    for (const [id, message] of this.database.chatMessages) {
      if (message.conversationId === args.id) {
        this.database.chatMessages.delete(id);
      }
    }
    return undefined;
  }

  private saveChatMessage(args: WireRecord): WireRecord {
    const message = clone(asRecord(args.message));
    this.database.chatMessages.set(String(message.id), message);
    return clone(message);
  }

  private deleteChatMessages(args: WireRecord): undefined {
    for (const id of (args.ids as unknown[]) ?? []) {
      this.database.chatMessages.delete(String(id));
    }
    return undefined;
  }

  private invokeRemote(command: string, args: WireRecord): unknown {
    switch (command) {
      case "paired_remote_device_list":
        return [];
      case "paired_remote_device_upsert":
        // `paired-remote-device.repo.ts` sends `{ args: params }` and
        // `paired_remote_device_upsert` binds a parameter of that name, so the
        // device fields live under `args.args`. Reading `args.device` produced
        // undefined, and the pairing page in the browser preview could not show
        // the device it had just saved.
        return clone(asRecord(args.args));
      case "paired_remote_device_delete":
        return undefined;
      case "remote_receiver_status":
      case "remote_receiver_start":
      case "remote_receiver_stop": {
        if (command === "remote_receiver_start")
          this.database.receiverEnabled = true;
        if (command === "remote_receiver_stop")
          this.database.receiverEnabled = false;
        return {
          enabled: this.database.receiverEnabled,
          deviceId: "preview-browser",
          deviceName: "Browser preview",
          devicePlatform: "macos",
          listenAddress: null,
          port: null,
          pairingCode: "PREVIEW",
          lastSenderDeviceId: null,
          lastEventId: null,
          lastDeliveryStatus: null,
          lastDeliveryAt: null,
          lastError: null,
          lastTargetClassName: null,
          lastTargetTitle: null,
          lastTargetEditable: null,
        };
      }
      case "remote_sender_deliver_final_text":
        return undefined;

      default:
        return this.invokeSystem(command);
    }
  }

  /**
   * Capture-only backup backend. The real archive, encryption and restore work
   * live in Rust; this answers the same command shapes so the dialogs can be
   * recorded against the real components in the browser preview.
   */
  private dispatchBackup(command: string, args: WireRecord): unknown {
    const handlers: Record<string, () => unknown> = {
      backup_pick_destination: () => ({
        path: PREVIEW_BACKUP_ARCHIVE_PATH,
        replaceExisting: false,
      }),
      backup_pick_archive: () =>
        "/Users/preview/Downloads/mausVoice-backup.mvbackup",
      backup_create: () => this.createPreviewBackup(args),
      backup_inspect: () => this.inspectPreviewBackup(args),
      backup_restore: () => this.restorePreviewBackup(),
      backup_mark_restore_applied: () => null,
      backup_complete_restore: () => {
        if (this.backupRestoreState !== "pending")
          throw new Error("No restored profile is waiting to be completed");
        this.backupRestoreState = null;
        return null;
      },
      backup_abort_restore: () => {
        if (this.backupRestoreState === "running")
          throw new Error("A backup operation is already in progress");
        this.backupRestoreState = null;
        return null;
      },
      backup_recover_restore: () => "none",
      backup_cancel: () => {
        this.backupCancelled = true;
        return true;
      },
    };
    const handler = handlers[command];
    if (!handler) throw new PreviewOperationError(command);
    return handler();
  }

  private async runPreviewBackupStages(
    command: string,
    stages: readonly (readonly [string, number, number])[],
    cancelMessage: string,
    isCurrent: () => boolean = () => true,
  ): Promise<void> {
    const runStage = async (index: number): Promise<void> => {
      const stage = stages[index];
      if (!stage) return;
      const [name, processedBytes, delayMs] = stage;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (this.backupCancelled || !isCurrent()) {
        throw new Error(cancelMessage);
      }
      await emit(BACKUP_PROGRESS_EVENT, {
        operation: command,
        stage: name,
        processedBytes,
        totalBytes: 100,
      });
      await runStage(index + 1);
    };
    await runStage(0);
  }

  private async createPreviewBackup(args: WireRecord): Promise<unknown> {
    this.backupCancelled = false;
    const request = asRecord(args.request ?? {});
    const includeModels = request.includeModels !== false;
    await this.runPreviewBackupStages(
      "backup_create",
      includeModels
        ? PREVIEW_BACKUP_CREATE_STAGES
        : PREVIEW_BACKUP_CREATE_STAGES.filter(([stage]) => stage !== "models"),
      "The backup was cancelled.",
    );
    return {
      path:
        typeof request.destination === "string"
          ? request.destination
          : PREVIEW_BACKUP_ARCHIVE_PATH,
      sizeBytes: 1_284_112_384,
      counts: PREVIEW_BACKUP_COUNTS,
      included: { ...PREVIEW_BACKUP_INCLUDED, models: includeModels },
      warnings: ["2 recordings could not be found and were skipped."],
    };
  }

  private async inspectPreviewBackup(args: WireRecord): Promise<unknown> {
    this.backupCancelled = false;
    await this.runPreviewBackupStages(
      "backup_inspect",
      PREVIEW_BACKUP_INSPECT_STAGES,
      "The operation was cancelled.",
    );
    if (args.password !== PREVIEW_BACKUP_PHRASE) {
      throw new Error("The password is incorrect.");
    }
    return {
      formatVersion: 1,
      appVersion: "0.1.6",
      sourcePlatform: "macos",
      createdAt: "2026-12-07T05:00:00.000Z",
      included: PREVIEW_BACKUP_INCLUDED,
      counts: PREVIEW_BACKUP_COUNTS,
      databaseSchemaVersion: 12,
      databaseSchemaSupported: true,
      archiveSizeBytes: 1_284_112_384,
      archiveModifiedMs: 1_765_083_600_000,
      archiveSha256: "a".repeat(64),
      compatibilityWarnings: [
        "This backup was created by mausVoice 0.1.5. It will be upgraded when restored.",
      ],
      credentialIssues: [
        "OpenAI API key could not be decrypted and will need to be entered again.",
      ],
    };
  }

  private async restorePreviewBackup(): Promise<unknown> {
    if (this.backupRestoreState !== null)
      throw new Error("Local data is being cleared");
    this.backupRestoreState = "running";
    this.writeGeneration += 1;
    const generation = this.writeGeneration;
    this.backupCancelled = false;
    try {
      await this.runPreviewBackupStages(
        "backup_restore",
        PREVIEW_BACKUP_RESTORE_STAGES,
        "The operation was cancelled.",
        () => this.writeGeneration === generation,
      );
    } catch (error) {
      if (this.writeGeneration === generation) this.backupRestoreState = null;
      throw error;
    }
    if (this.writeGeneration !== generation)
      throw new Error("The operation was cancelled.");
    this.backupRestoreState = "pending";
    return {
      counts: PREVIEW_BACKUP_COUNTS,
      credentialsRestored: 2,
      credentialIssues: ["OpenAI API key could not be decrypted."],
      orphanRecordings: 0,
      frontendIncluded: false,
      frontendState: null,
      applicationStorage: null,
    };
  }

  private invokeSystem(command: string): unknown {
    // Dictionary writes model generation changes at preview clear/reset; the
    // hotkey stub still uses its fixed synthetic token.
    if (command === "get_local_data_write_generation") {
      if (this.backupRestoreState !== null)
        throw new Error("Local data is being cleared");
      return this.writeGeneration;
    }
    if (command === "get_hotkey_sync_generation") return 0;
    // These commands exist only so a page can drive the same call sequence
    // the desktop does. None of them reports anything back, so they share one
    // `undefined` answer; naming them in one list says what they are instead of
    // spending a case arm each.
    if (SYSTEM_NO_OP_COMMANDS.has(command)) return undefined;
    // The recorder admission commands answer the same way on every call, so
    // they share one lookup instead of a case arm each.
    if (command in RECORDING_COMMAND_RESULTS) {
      return clone(RECORDING_COMMAND_RESULTS[command]);
    }
    if (command === "check_microphone_permission") {
      return clone(getAppState().permissions.microphone);
    }
    if (command === "check_accessibility_permission") {
      return clone(getAppState().permissions.accessibility);
    }
    if (command in SYSTEM_CONSTANT_RESULTS) {
      return clone(SYSTEM_CONSTANT_RESULTS[command]);
    }
    throw new PreviewOperationError(command);
  }
}

const runtime = new PreviewRuntime();

export const applyPreviewScenario = (scenario: PreviewScenarioId): void => {
  runtime.reset(scenario);
};

export const getActivePreviewScenario = (): PreviewScenarioId =>
  runtime.getScenario();

export const simulateDictation = (): void => {
  runtime.simulateDictation();
};

export const simulateInFlightSave = (): void => {
  runtime.simulateInFlightSave();
};

export const invokePreviewCommand = <T>(
  command: string,
  args?: WireRecord,
): Promise<T> => runtime.invoke(command, args).then((value) => value as T);

export const previewScenarioFromLocation = (
  location: Location,
): PreviewScenarioId => {
  const explicitScenario = new URLSearchParams(location.search).get("scenario");
  return isPreviewScenarioId(explicitScenario)
    ? explicitScenario
    : scenarioForPath(location.pathname);
};
