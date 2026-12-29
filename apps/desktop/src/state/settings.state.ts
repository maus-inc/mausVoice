import type { LocalStyleProfilesConfig } from "../utils/local-style/local-style.types";
import {
  ApiKey,
  ApiKeyProvider,
  OpenRouterModel,
  OpenRouterProvider,
} from "@maus-inc/types";
import type {
  LocalSidecarDevice,
  LocalSidecarDownloadSnapshot,
  LocalSidecarModelStatus,
} from "../sidecars";
import {
  isLocalModelUsable,
  resolveLocalModelPresentation,
} from "../utils/local-model-presentation";
import {
  LOCAL_WHISPER_MODELS,
  normalizeLocalWhisperModel,
  type LocalWhisperModel,
} from "../utils/local-transcription.utils";
import {
  type AgentMode,
  CPU_DEVICE_VALUE,
  DEFAULT_MODEL_SIZE,
  type PostProcessingMode,
  type TranscriptionMode,
} from "../types/ai.types";
import { ActionStatus } from "../types/state.types";
import {
  INITIAL_BACKUP_DIALOGS_STATE,
  type BackupDialogsState,
} from "./backup.state";

export type SettingsApiKeyProvider = ApiKeyProvider;

export type SettingsApiKey = ApiKey;

export type LocalTranscriptionModelStatusMap = Record<
  LocalWhisperModel,
  LocalSidecarModelStatus | null
>;

export type LocalTranscriptionModelManagementState = {
  modelStatuses: LocalTranscriptionModelStatusMap;
  modelStatusesLoading: boolean;
  modelStatusesLoaded: boolean;
  /**
   * Why the last status read failed, or null.
   *
   * A failed read leaves every row without a state, so the catalogue needs this
   * to explain the blank rows and offer a retry. Without it the panel sits on
   * "Checking status..." forever and the only way out is closing the dialog.
   */
  modelStatusesError: string | null;
  modelDownloads: Partial<
    Record<LocalWhisperModel, LocalSidecarDownloadSnapshot>
  >;
  modelDeletes: Partial<Record<LocalWhisperModel, boolean>>;
  /** A selection-triggered validation is running for this model. */
  modelSelectionValidations: Partial<Record<LocalWhisperModel, boolean>>;
};

export type SettingsTranscriptionState = {
  mode: TranscriptionMode | null;
  modelSize: string;
  device: string;
  availableDevices: LocalSidecarDevice[];
  availableDevicesLoading: boolean;
  selectedApiKeyId: string | null;
  gpuEnumerationEnabled: boolean;
  localModelManagement: LocalTranscriptionModelManagementState;
};

export type SettingsGenerativeState = {
  mode: PostProcessingMode | null;
  selectedApiKeyId: string | null;
};

export type SettingsAgentModeState = Omit<SettingsGenerativeState, "mode"> & {
  mode: AgentMode | null;
  openclawGatewayUrl: string | null;
  openclawToken: string | null;
};

export type SettingsState = {
  changePasswordDialogOpen: boolean;
  deleteAccountDialog: boolean;
  microphoneDialogOpen: boolean;
  audioDialogOpen: boolean;
  shortcutsDialogOpen: boolean;
  clearLocalDataDialogOpen: boolean;
  createBackupDialogOpen: boolean;
  restoreBackupDialogOpen: boolean;
  backupDialogs: BackupDialogsState;
  profileDialogOpen: boolean;
  aiTranscriptionDialogOpen: boolean;
  aiPostProcessingDialogOpen: boolean;
  agentModeDialogOpen: boolean;
  multiDeviceDialogOpen: boolean;
  dictationLanguageDialogOpen: boolean;
  styleHotkeysDialogOpen: boolean;
  appKeybindingsDialogOpen: boolean;
  elevationDeclinedDialogOpen: boolean;
  /**
   * True until the Windows startup-elevation gate resolves. Defaults true so
   * heavy init (auth, dashboard) cannot race ahead of the elevation check on
   * first paint; cleared immediately on non-Windows / non-main windows, or
   * once the UAC decision is settled (including "Launch normally").
   */
  elevationStartupPending: boolean;
  diagnosticsDialogOpen: boolean;
  aiTranscription: SettingsTranscriptionState;
  aiPostProcessing: SettingsGenerativeState;
  agentMode: SettingsAgentModeState;
  inDictationStyleSwitchingEnabled: boolean;
  hallucinationFilterEnabled: boolean;
  fastStyleShortDictationsEnabled: boolean;
  /** Local style profiles for the on-device writing engine. */
  localStyleProfiles: LocalStyleProfilesConfig;
  /**
   * Whether the stored profile payload could be read. An unreadable payload
   * reads as an empty config, and an empty config is not proof that a profile
   * was deleted, so every sweep checks this before it clears an assignment.
   */
  localStyleProfilesReadable: boolean;
  reviewBeforeInsert: boolean;
  agentEnabledTools: string[] | null;
  agentMaxIterations: number;
  agentPermissionTimeoutMs: number;
  apiKeys: SettingsApiKey[];
  apiKeysStatus: ActionStatus;
  hotkeyIds: string[];
  hotkeysStatus: ActionStatus;
  /** A complete snapshot has loaded in this renderer, including an empty one. */
  hotkeysHaveLoaded: boolean;
  hotkeysRequestId: string | null;
  autoLaunchEnabled: boolean;
  autoLaunchStatus: ActionStatus;
  openRouterModels: OpenRouterModel[];
  openRouterModelsStatus: ActionStatus;
  openRouterSearchQuery: string;
  openRouterProviders: OpenRouterProvider[];
  openRouterProvidersStatus: ActionStatus;
  /**
   * Whether the backend reports a capture stream held right now.
   *
   * `null` until it has been read. The switch reflects the preference; this
   * reflects the device, and the two disagree whenever an open failed.
   */
  microphoneHeld: boolean | null;
};

export const createEmptyLocalTranscriptionModelStatusMap =
  (): LocalTranscriptionModelStatusMap =>
    Object.fromEntries(
      LOCAL_WHISPER_MODELS.map((model) => [model, null]),
    ) as LocalTranscriptionModelStatusMap;

export const isLocalTranscriptionModelDownloadInProgress = (
  snapshot: LocalSidecarDownloadSnapshot | undefined,
): boolean => {
  return snapshot?.status === "pending" || snapshot?.status === "running";
};

export const isLocalTranscriptionModelSelectable = (
  transcription: SettingsTranscriptionState,
  model: LocalWhisperModel,
): boolean =>
  isLocalModelUsable(
    resolveLocalModelPresentation({
      status: transcription.localModelManagement.modelStatuses[model] ?? null,
      download: transcription.localModelManagement.modelDownloads[model],
      deleting: Boolean(transcription.localModelManagement.modelDeletes[model]),
      validating: Boolean(
        transcription.localModelManagement.modelSelectionValidations[model],
      ),
      statusesLoaded: transcription.localModelManagement.modelStatusesLoaded,
      active: normalizeLocalWhisperModel(transcription.modelSize) === model,
    }),
  );

export const INITIAL_SETTINGS_STATE: SettingsState = {
  changePasswordDialogOpen: false,
  deleteAccountDialog: false,
  microphoneDialogOpen: false,
  audioDialogOpen: false,
  shortcutsDialogOpen: false,
  clearLocalDataDialogOpen: false,
  createBackupDialogOpen: false,
  restoreBackupDialogOpen: false,
  backupDialogs: INITIAL_BACKUP_DIALOGS_STATE,
  profileDialogOpen: false,
  aiTranscriptionDialogOpen: false,
  aiPostProcessingDialogOpen: false,
  agentModeDialogOpen: false,
  multiDeviceDialogOpen: false,
  dictationLanguageDialogOpen: false,
  styleHotkeysDialogOpen: false,
  appKeybindingsDialogOpen: false,
  elevationDeclinedDialogOpen: false,
  elevationStartupPending: true,
  diagnosticsDialogOpen: false,
  aiTranscription: {
    mode: null,
    modelSize: DEFAULT_MODEL_SIZE,
    device: CPU_DEVICE_VALUE,
    availableDevices: [],
    availableDevicesLoading: false,
    selectedApiKeyId: null,
    gpuEnumerationEnabled: false,
    localModelManagement: {
      modelStatuses: createEmptyLocalTranscriptionModelStatusMap(),
      modelStatusesLoading: false,
      modelStatusesLoaded: false,
      modelStatusesError: null,
      modelDownloads: {},
      modelDeletes: {},
      modelSelectionValidations: {},
    },
  },
  aiPostProcessing: {
    mode: null,
    selectedApiKeyId: null,
  },
  agentMode: {
    mode: null,
    selectedApiKeyId: null,
    openclawGatewayUrl: null,
    openclawToken: null,
  },
  inDictationStyleSwitchingEnabled: false,
  hallucinationFilterEnabled: true,
  fastStyleShortDictationsEnabled: true,
  localStyleProfiles: { builtIn: {}, custom: [] },
  localStyleProfilesReadable: true,
  reviewBeforeInsert: false,
  agentEnabledTools: null,
  agentMaxIterations: 20,
  agentPermissionTimeoutMs: 60_000,
  apiKeys: [],
  apiKeysStatus: "idle",
  hotkeyIds: [],
  hotkeysStatus: "idle",
  hotkeysHaveLoaded: false,
  hotkeysRequestId: null,
  autoLaunchEnabled: false,
  autoLaunchStatus: "idle",
  openRouterModels: [],
  openRouterModelsStatus: "idle",
  openRouterSearchQuery: "",
  openRouterProviders: [],
  openRouterProvidersStatus: "idle",
  microphoneHeld: null,
};
