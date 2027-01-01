import { Alert, Box, Button, Stack } from "@mui/material";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { defineMessage, FormattedMessage, useIntl } from "react-intl";
import { visuallyHidden } from "../../../styles/a11y";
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
import {
  filterModelCatalogue,
  LOCAL_MODEL_CATALOGUE,
  type LocalModelCatalogueEntry,
} from "./model-catalogue";
import {
  ModelCatalogueList,
  type ModelCatalogueItem,
} from "./ModelCatalogueList";
import { ModelCatalogueHeader } from "./ModelCatalogueHeader";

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
 * mid-scan from starting a second one on top of it. That guard used to drop the
 * arriving read instead of deferring it, which left a machine with no usable
 * model and nothing scheduled to look again. A read that lands mid-scan now
 * marks a rescan, and the loop repeats until the map it scanned is the map the
 * last read returned. The comparison is over the three facts the scan reads,
 * not the object, because a refresh that changes nothing would otherwise keep
 * the loop going.
 */
const COPY = {
  checking: defineMessage({
    defaultMessage: "Checking the local models.",
  }),
};

const fallbackScanSignature = (
  statuses: LocalTranscriptionModelStatusMap,
): string =>
  Object.values(statuses)
    .map((status) =>
      status
        ? `${Number(status.downloaded)}${Number(status.valid)}${Number(status.checked)}`
        : "-",
    )
    .join("");

const useValidModelFallback = (
  selectable: boolean,
  statusesLoaded: boolean,
  statuses: LocalTranscriptionModelStatusMap,
  defer: boolean,
): void => {
  const scanInFlight = useRef(false);
  const rescanPending = useRef(false);
  const latest = useRef({ selectable, statusesLoaded, statuses, defer });
  latest.current = { selectable, statusesLoaded, statuses, defer };

  useEffect(() => {
    // A delete makes the active model unusable while the request is open. The
    // fallback waits for the outcome: a delete that fails leaves the model
    // installed, and the selection must not have moved behind the user.
    if (!statusesLoaded || selectable || defer) {
      return;
    }
    if (scanInFlight.current) {
      rescanPending.current = true;
      return;
    }
    scanInFlight.current = true;
    void (async () => {
      let scanned = fallbackScanSignature(statuses);
      try {
        for (;;) {
          rescanPending.current = false;
          try {
            await selectValidLocalTranscriptionFallbackModel();
          } catch (error) {
            console.error("Local transcription model fallback failed", error);
          }
          // A delete that started mid-scan defers the fallback too, so the
          // loop cannot move the selection while its outcome is open. The
          // effect re-enters when `defer` clears and starts a fresh scan.
          if (
            !rescanPending.current ||
            latest.current.selectable ||
            latest.current.defer
          ) {
            return;
          }
          const next = fallbackScanSignature(latest.current.statuses);
          if (next === scanned) {
            return;
          }
          scanned = next;
        }
      } finally {
        scanInFlight.current = false;
      }
    })();
  }, [selectable, statusesLoaded, statuses, defer]);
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

const toCatalogueItems = ({
  entries,
  management,
  activeModel,
  capabilities,
  recommendedModel,
}: {
  entries: LocalModelCatalogueEntry[];
  management: LocalTranscriptionModelManagementState;
  activeModel: LocalWhisperModel;
  capabilities: SystemCapabilities | null;
  recommendedModel: LocalWhisperModel | null;
}): ModelCatalogueItem[] =>
  entries.map((entry) => ({
    entry,
    presentation: resolveLocalModelPresentation({
      status: management.modelStatuses[entry.id] ?? null,
      download: management.modelDownloads[entry.id],
      deleting: Boolean(management.modelDeletes[entry.id]),
      validating: Boolean(management.modelSelectionValidations[entry.id]),
      statusesLoaded: management.modelStatusesLoaded,
      active: entry.id === activeModel,
    }),
    fit: capabilities ? getModelFit(capabilities, entry.id) : null,
    recommended: entry.id === recommendedModel,
  }));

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
/**
 * Rows stay silent until the first read settles, so one region speaks for the
 * whole catalogue while that read is open. It stays mounted and empties on
 * settle, which is what makes the change announce. A read that failed is over,
 * so it empties there too and leaves the notice to say what happened.
 */
const CatalogueStatusRegion = ({ open }: { open: boolean }) => {
  const intl = useIntl();
  return (
    <Box component="span" role="status" sx={visuallyHidden}>
      {open ? intl.formatMessage(COPY.checking) : ""}
    </Box>
  );
};

export const LocalModelManager = ({
  compact = false,
}: LocalModelManagerProps) => {
  const intl = useIntl();
  const transcription = useAppStore((state) => state.settings.aiTranscription);
  const management = transcription.localModelManagement;
  const { capabilities, loading: capabilitiesLoading } =
    useSystemCapabilities(true);
  const [search, setSearch] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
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
    Boolean(management.modelDeletes[activeModel]),
  );

  const handleDeviceChange = useCallback((device: string) => {
    void setPreferredTranscriptionDevice(device).catch(() => {});
  }, []);

  const handleSearchChange = useCallback((value: string) => {
    setSearch(value);
  }, []);

  const handleClearSearch = useCallback(() => {
    setSearch("");
    // Both clear controls remove the element that held focus, so the field is
    // where focus lands rather than the top of the dialog.
    searchInputRef.current?.focus();
  }, []);

  const entries = useMemo(
    () => filterModelCatalogue(LOCAL_MODEL_CATALOGUE, search, intl),
    [search, intl],
  );
  const recommendedModel = capabilities
    ? getRecommendedModel(capabilities)
    : null;
  // A read that failed is over, so only an open read earns the checking word.
  const statusReadOpen =
    !management.modelStatusesLoaded && management.modelStatusesLoading;

  return (
    <Stack spacing={2} sx={{ width: "100%", minWidth: 0 }}>
      <ModelCatalogueHeader
        search={search}
        onSearchChange={handleSearchChange}
        onClearSearch={handleClearSearch}
        inputRef={searchInputRef}
        summary={getHardwareSummary(capabilities)}
        summaryLoading={capabilitiesLoading}
        devices={transcription.availableDevices}
        devicesLoading={transcription.availableDevicesLoading}
        device={deviceValue}
        onDeviceChange={handleDeviceChange}
        compact={compact}
        matchCount={entries.length}
        totalCount={LOCAL_MODEL_CATALOGUE.length}
      />

      <CatalogueStatusRegion open={statusReadOpen} />

      <StatusUnavailableNotice
        error={management.modelStatusesError}
        loaded={management.modelStatusesLoaded}
      />

      <ModelCatalogueList
        items={toCatalogueItems({
          entries,
          management,
          activeModel,
          capabilities,
          recommendedModel,
        })}
        actions={actions}
        compact={compact}
        search={search}
        onClearSearch={handleClearSearch}
      />
    </Stack>
  );
};
