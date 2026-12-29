import { Alert, Button, Stack } from "@mui/material";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import {
  cancelLocalTranscriptionModelDownload,
  deleteLocalTranscriptionModel,
  downloadLocalTranscriptionModel,
  pauseLocalTranscriptionModelDownload,
  refreshLocalTranscriptionDevices,
  refreshLocalTranscriptionModelStatuses,
  resumeLocalTranscriptionModelDownload,
  selectValidLocalTranscriptionFallbackModel,
  selectLocalTranscriptionModel,
} from "../../../actions/settings-local-transcription.actions";
import { setPreferredTranscriptionDevice } from "../../../actions/user.actions";
import {
  isLocalTranscriptionModelSelectable,
  type LocalTranscriptionModelManagementState,
  type LocalTranscriptionModelStatusMap,
  type SettingsTranscriptionState,
} from "../../../state/settings.state";
import { useAppStore } from "../../../store";
import { CPU_DEVICE_VALUE } from "../../../types/ai.types";
import { useSystemCapabilities } from "../../../hooks/system-capabilities.hooks";
import type { SystemCapabilities } from "../../../types/system-capabilities.types";
import { resolveLocalModelPresentation } from "../../../utils/local-model-presentation";
import {
  getHardwareSummary,
  getModelFit,
  getRecommendedModel,
} from "../../../utils/model-recommendation.utils";
import {
  normalizeLocalWhisperModel,
  type LocalWhisperModel,
} from "../../../utils/local-transcription.utils";
import { EmptyState } from "../../common/EmptyState";
import {
  filterModelCatalogue,
  LOCAL_MODEL_CATALOGUE,
  type LocalModelCatalogueEntry,
} from "./model-catalogue";
import { ModelCatalogueHeader } from "./ModelCatalogueHeader";
import { ModelRow } from "./ModelRow";

/**
 * The stored device, or the first available one when the saved id is no longer
 * offered (for example a GPU device on a machine whose GPU sidecar did not
 * start). The refresh action persists the same fallback, so the control and the
 * store agree.
 */
const resolveDeviceSelectValue = (
  transcription: SettingsTranscriptionState,
): string => {
  if (
    transcription.availableDevices.some(
      (device) => device.id === transcription.device,
    )
  ) {
    return transcription.device;
  }
  return transcription.availableDevices[0]?.id ?? CPU_DEVICE_VALUE;
};

/**
 * Picks a validated model when the saved one is not usable.
 *
 * Only a validated candidate may be chosen automatically. An unchecked model is
 * selectable by hand so it can be validated, but falling back to one would
 * validate it, reset the other candidate to unchecked, and let the next pass
 * pick that one again.
 *
 * The effect watches the two values that can change its mind rather than the
 * whole transcription slice, so a device switch or a download tick does not
 * start another scan, and the in-flight flag keeps a status read that arrives
 * mid-scan from starting a second one on top of it.
 */
const useValidModelFallback = (
  selectable: boolean,
  statusesLoaded: boolean,
  statuses: LocalTranscriptionModelStatusMap,
): void => {
  const scanInFlight = useRef(false);

  useEffect(() => {
    if (!statusesLoaded || selectable || scanInFlight.current) {
      return;
    }
    scanInFlight.current = true;
    selectValidLocalTranscriptionFallbackModel()
      .catch((error) => {
        console.error("Local transcription model fallback failed", error);
      })
      .finally(() => {
        scanInFlight.current = false;
      });
  }, [selectable, statusesLoaded, statuses]);
};

type ModelActions = {
  onSelect: (model: LocalWhisperModel) => void;
  onDownload: (model: LocalWhisperModel) => void;
  onPause: (model: LocalWhisperModel) => void;
  onResume: (model: LocalWhisperModel) => void;
  onCancel: (model: LocalWhisperModel) => void;
  onDelete: (model: LocalWhisperModel) => void;
};

const useModelActions = (): ModelActions => {
  const onSelect = useCallback((model: LocalWhisperModel) => {
    void selectLocalTranscriptionModel(model);
  }, []);
  const onDownload = useCallback((model: LocalWhisperModel) => {
    void downloadLocalTranscriptionModel(model);
  }, []);
  const onPause = useCallback((model: LocalWhisperModel) => {
    void pauseLocalTranscriptionModelDownload(model);
  }, []);
  const onResume = useCallback((model: LocalWhisperModel) => {
    void resumeLocalTranscriptionModelDownload(model);
  }, []);
  const onCancel = useCallback((model: LocalWhisperModel) => {
    void cancelLocalTranscriptionModelDownload(model);
  }, []);
  const onDelete = useCallback((model: LocalWhisperModel) => {
    void deleteLocalTranscriptionModel(model);
  }, []);
  return { onSelect, onDownload, onPause, onResume, onCancel, onDelete };
};

const ModelCatalogueList = ({
  entries,
  management,
  activeModel,
  capabilities,
  recommendedModel,
  compact,
  actions,
}: {
  entries: LocalModelCatalogueEntry[];
  management: LocalTranscriptionModelManagementState;
  activeModel: LocalWhisperModel;
  capabilities: SystemCapabilities | null;
  recommendedModel: LocalWhisperModel | null;
  compact: boolean;
  actions: ModelActions;
}) => (
  <Stack
    spacing="8px"
    sx={{ width: "100%", minWidth: 0, px: compact ? 0 : "38px" }}
  >
    {entries.map((entry) => {
      const active = entry.id === activeModel;
      return (
        <ModelRow
          key={entry.id}
          entry={entry}
          presentation={resolveLocalModelPresentation({
            status: management.modelStatuses[entry.id] ?? null,
            download: management.modelDownloads[entry.id],
            deleting: Boolean(management.modelDeletes[entry.id]),
            validating: Boolean(management.modelSelectionValidations[entry.id]),
            statusesLoaded: management.modelStatusesLoaded,
            active,
          })}
          fit={capabilities ? getModelFit(capabilities, entry.id) : null}
          recommended={entry.id === recommendedModel}
          compact={compact}
          {...actions}
        />
      );
    })}
  </Stack>
);

export type LocalModelManagerProps = {
  /** Tighter rows for the onboarding column. */
  compact?: boolean;
};

const retryStatuses = () => {
  void refreshLocalTranscriptionModelStatuses();
};

/**
 * Why the rows have no state, and the one control that retries the read.
 *
 * A failed status read is visible twice on purpose: the snackbar carries the
 * backend message for a bug report, and this stays on screen so the blank rows
 * are explained and recoverable without closing the dialog.
 */
const StatusUnavailableNotice = ({
  error,
  loaded,
}: {
  error: string | null;
  loaded: boolean;
}) => {
  if (!error || loaded) {
    return null;
  }
  return (
    <Alert
      severity="error"
      sx={{ boxShadow: "none", alignItems: "center" }}
      action={
        <Button color="inherit" size="small" onClick={retryStatuses}>
          <FormattedMessage defaultMessage="Retry" />
        </Button>
      }
    >
      <FormattedMessage defaultMessage="Could not read the local models." />
    </Alert>
  );
};

/**
 * The one local model catalogue. Settings and onboarding both render it, so a
 * download started in one context reports the same state in the other.
 */
export const LocalModelManager = ({
  compact = false,
}: LocalModelManagerProps) => {
  const intl = useIntl();
  const transcription = useAppStore((state) => state.settings.aiTranscription);
  const management = transcription.localModelManagement;
  const { capabilities, loading: capabilitiesLoading } =
    useSystemCapabilities(true);
  const [search, setSearch] = useState("");
  const actions = useModelActions();

  const activeModel = normalizeLocalWhisperModel(transcription.modelSize);
  const deviceValue = resolveDeviceSelectValue(transcription);

  useEffect(() => {
    void refreshLocalTranscriptionDevices();
  }, []);

  useEffect(() => {
    void refreshLocalTranscriptionModelStatuses();
  }, [transcription.device, activeModel]);

  useValidModelFallback(
    isLocalTranscriptionModelSelectable(transcription, activeModel),
    management.modelStatusesLoaded,
    management.modelStatuses,
  );

  const handleDeviceChange = useCallback((device: string) => {
    void setPreferredTranscriptionDevice(device).catch(() => {});
  }, []);

  const handleSearchChange = useCallback((value: string) => {
    setSearch(value);
  }, []);

  const entries = useMemo(
    () => filterModelCatalogue(LOCAL_MODEL_CATALOGUE, search, intl),
    [search, intl],
  );
  const recommendedModel = capabilities
    ? getRecommendedModel(capabilities)
    : null;

  return (
    <Stack spacing={2} sx={{ width: "100%", minWidth: 0 }}>
      <ModelCatalogueHeader
        search={search}
        onSearchChange={handleSearchChange}
        summary={getHardwareSummary(capabilities)}
        summaryLoading={capabilitiesLoading}
        devices={transcription.availableDevices}
        devicesLoading={transcription.availableDevicesLoading}
        device={deviceValue}
        onDeviceChange={handleDeviceChange}
        matchCount={entries.length}
        totalCount={LOCAL_MODEL_CATALOGUE.length}
      />

      <StatusUnavailableNotice
        error={management.modelStatusesError}
        loaded={management.modelStatusesLoaded}
      />

      {entries.length === 0 ? (
        <EmptyState
          density="compact"
          title={<FormattedMessage defaultMessage="No models match" />}
          description={
            <FormattedMessage
              defaultMessage="Nothing matches {query}."
              values={{ query: `"${search.trim()}"` }}
            />
          }
          action={{
            label: <FormattedMessage defaultMessage="Clear search" />,
            onClick: () => setSearch(""),
            variant: "outlined",
          }}
        />
      ) : (
        <ModelCatalogueList
          entries={entries}
          management={management}
          activeModel={activeModel}
          capabilities={capabilities}
          recommendedModel={recommendedModel}
          compact={compact}
          actions={actions}
        />
      )}
    </Stack>
  );
};
