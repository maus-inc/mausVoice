import {
  Box,
  Button,
  Collapse,
  LinearProgress,
  Stack,
  Typography,
} from "@mui/material";
import { Check, Pause, Play, Trash2, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import {
  isLocalModelActionable,
  type ModelDownloadProgress,
  type LocalModelPresentation,
} from "../../../utils/local-model-presentation";
import type { ModelFit } from "../../../utils/model-recommendation.utils";
import { formatSize } from "../../../utils/format.utils";
import { cssTransition } from "../../../styles/motion";
import { selectedOutlineSx } from "../../../styles/selection";
import { settingGlyphProps } from "../setting-row-chassis";
import type { LocalWhisperModel } from "../../../utils/local-transcription.utils";
import {
  formatModelSize,
  getModelAcceleration,
  type LocalModelCatalogueEntry,
} from "./model-catalogue";

const statusColor = (
  failure: string | null,
  kind: LocalModelPresentation["kind"],
): string => {
  if (failure) {
    return "error.main";
  }
  return kind === "paused" ? "warning.main" : "text.secondary";
};

const formatTransferBytes = (
  progress: ModelDownloadProgress | null,
  intl: IntlShape,
): string | null => {
  if (progress?.totalBytes != null) {
    return intl.formatMessage(
      { defaultMessage: "{downloaded} of {total}" },
      {
        downloaded: formatSize(progress.downloadedBytes),
        total: formatSize(progress.totalBytes),
      },
    );
  }
  if (progress && progress.downloadedBytes > 0) {
    return formatSize(progress.downloadedBytes);
  }
  return null;
};

const ProgressLine = ({
  progress,
  label,
  paused,
}: {
  progress: ModelDownloadProgress | null;
  label: string;
  paused: boolean;
}) => {
  const intl = useIntl();
  const bytes = formatTransferBytes(progress, intl);

  return (
    <Stack spacing={0.5}>
      <LinearProgress
        color={paused ? "warning" : "primary"}
        variant={progress?.percent != null ? "determinate" : "indeterminate"}
        value={progress?.percent ?? undefined}
        aria-label={label}
        sx={{ borderRadius: 999, height: 4 }}
      />
      {(progress?.percent != null || bytes) && (
        <Typography
          variant="caption"
          color={paused ? "warning.main" : "text.secondary"}
          sx={{ fontVariantNumeric: "tabular-nums" }}
        >
          {[progress?.percent != null ? `${progress.percent}%` : null, bytes]
            .filter(Boolean)
            .join(" · ")}
        </Typography>
      )}
    </Stack>
  );
};

const ModelFailureDetails = ({
  message,
  id,
}: {
  message: string;
  id: string;
}) => {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        size="small"
        variant="text"
        color="inherit"
        aria-expanded={open}
        aria-controls={id}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        sx={{
          minWidth: 0,
          px: 0.5,
          py: 0,
          typography: "caption",
          color: "inherit",
        }}
      >
        {open ? (
          <FormattedMessage defaultMessage="Hide details" />
        ) : (
          <FormattedMessage defaultMessage="Details" />
        )}
      </Button>
      <Collapse in={open}>
        <Typography
          id={id}
          component="pre"
          variant="caption"
          sx={{
            m: 0,
            mt: 0.5,
            maxHeight: 120,
            overflow: "auto",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            color: "text.secondary",
          }}
        >
          {message}
        </Typography>
      </Collapse>
    </>
  );
};

const statusText = (
  presentation: LocalModelPresentation,
  active: boolean,
): React.ReactNode => {
  switch (presentation.kind) {
    case "unknown":
      return <FormattedMessage defaultMessage="Checking status..." />;
    case "not-installed":
      return active ? (
        <FormattedMessage defaultMessage="Selected, not installed" />
      ) : null;
    case "pending":
      return <FormattedMessage defaultMessage="Preparing download..." />;
    case "downloading":
      return <FormattedMessage defaultMessage="Downloading..." />;
    case "paused":
      return <FormattedMessage defaultMessage="Paused" />;
    case "verifying":
      return presentation.cause === "download" ? (
        <FormattedMessage defaultMessage="Checking the download..." />
      ) : (
        <FormattedMessage defaultMessage="Checking the model..." />
      );
    case "ready":
      return presentation.active ? (
        <FormattedMessage defaultMessage="Selected" />
      ) : (
        <FormattedMessage defaultMessage="Downloaded" />
      );
    case "unchecked":
      return <FormattedMessage defaultMessage="Not checked yet." />;
    case "validation-failed":
      return presentation.runtimeUnavailable ? (
        <FormattedMessage defaultMessage="The local runtime could not load this model." />
      ) : (
        <FormattedMessage defaultMessage="Check failed" />
      );
    case "download-failed":
      return <FormattedMessage defaultMessage="Download failed" />;
    case "deleting":
      return <FormattedMessage defaultMessage="Deleting..." />;
  }
};

const fitNote = (fit: ModelFit | null): React.ReactNode => {
  if (fit?.level === "caution") {
    return <FormattedMessage defaultMessage="May be slow on this device" />;
  }
  if (fit?.level === "discouraged") {
    return <FormattedMessage defaultMessage="Too heavy for this device" />;
  }
  return null;
};

const renderDownloadLabel = (
  kind: LocalModelPresentation["kind"],
): React.ReactNode => {
  if (kind === "download-failed") {
    return <FormattedMessage defaultMessage="Retry" />;
  }
  if (kind === "validation-failed") {
    return <FormattedMessage defaultMessage="Download again" />;
  }
  return <FormattedMessage defaultMessage="Download" />;
};

const failureMessage = (
  presentation: LocalModelPresentation,
): string | null => {
  if (presentation.kind === "download-failed") {
    return presentation.message;
  }
  if (presentation.kind === "validation-failed") {
    return presentation.message;
  }
  return null;
};

export type ModelRowProps = {
  entry: LocalModelCatalogueEntry;
  presentation: LocalModelPresentation;
  /** This is the saved transcription model, installed or not. */
  active: boolean;
  fit: ModelFit | null;
  recommended: boolean;
  compact: boolean;
  gpuAvailable: boolean;
  gpuSelected: boolean;
  onSelect: (model: LocalWhisperModel) => void;
  onDownload: (model: LocalWhisperModel) => void;
  onPause: (model: LocalWhisperModel) => void;
  onResume: (model: LocalWhisperModel) => void;
  onCancel: (model: LocalWhisperModel) => void;
  onDelete: (model: LocalWhisperModel) => void;
};

const renderActions = ({
  entry,
  presentation,
  onDownload,
  onPause,
  onResume,
  onCancel,
  onDelete,
  intl,
}: Pick<
  ModelRowProps,
  | "entry"
  | "presentation"
  | "onDownload"
  | "onPause"
  | "onResume"
  | "onCancel"
  | "onDelete"
> & { intl: IntlShape }): React.ReactNode => {
  const model = entry.id;
  const modelName = intl.formatMessage(entry.name);
  const downloadLabel = renderDownloadLabel(presentation.kind);
  const downloadAction = (
    <Button
      size="small"
      variant="contained"
      onClick={() => onDownload(model)}
      aria-label={intl.formatMessage(
        { defaultMessage: "Download {model}" },
        { model: modelName },
      )}
    >
      {downloadLabel}
    </Button>
  );
  const cancelAction = (
    <Button
      size="small"
      variant="text"
      color="inherit"
      sx={{ color: "text.secondary" }}
      onClick={() => onCancel(model)}
      aria-label={intl.formatMessage(
        { defaultMessage: "Cancel {model} download" },
        { model: modelName },
      )}
    >
      <FormattedMessage defaultMessage="Cancel" />
    </Button>
  );
  const deleteAction = (
    <Button
      size="small"
      variant="outlined"
      color="error"
      startIcon={<Trash2 {...settingGlyphProps} size={16} aria-hidden="true" />}
      onClick={() => onDelete(model)}
      aria-label={intl.formatMessage(
        { defaultMessage: "Delete {model}" },
        { model: modelName },
      )}
    >
      <FormattedMessage defaultMessage="Delete" />
    </Button>
  );

  switch (presentation.kind) {
    case "unknown":
    case "verifying":
    case "deleting":
      return null;
    case "not-installed":
      return downloadAction;
    case "pending":
      return cancelAction;
    case "downloading":
      return (
        <>
          <Button
            size="small"
            variant="contained"
            startIcon={
              <Pause {...settingGlyphProps} size={16} aria-hidden="true" />
            }
            onClick={() => onPause(model)}
            aria-label={intl.formatMessage(
              { defaultMessage: "Pause {model} download" },
              { model: modelName },
            )}
          >
            <FormattedMessage defaultMessage="Pause" />
          </Button>
          {cancelAction}
        </>
      );
    case "paused":
      return (
        <>
          <Button
            size="small"
            variant="contained"
            startIcon={
              <Play {...settingGlyphProps} size={16} aria-hidden="true" />
            }
            onClick={() => onResume(model)}
            aria-label={intl.formatMessage(
              { defaultMessage: "Resume {model} download" },
              { model: modelName },
            )}
          >
            <FormattedMessage defaultMessage="Resume" />
          </Button>
          {cancelAction}
        </>
      );
    case "ready":
    case "unchecked":
      return deleteAction;
    case "download-failed":
      return downloadAction;
    case "validation-failed":
      return (
        <>
          {!presentation.runtimeUnavailable && downloadAction}
          {deleteAction}
        </>
      );
  }
};

/**
 * One catalogue row.
 *
 * The identity and metadata are a native button when the model can become
 * active, and plain content when it cannot, so the row is never a control that
 * does nothing. Download, pause, resume, cancel and delete are siblings of that
 * button rather than children, which is what keeps them from selecting the
 * model on the way to their own action.
 */
export const ModelRow = ({
  entry,
  presentation,
  active,
  fit,
  recommended,
  compact,
  gpuAvailable,
  gpuSelected,
  onSelect,
  onDownload,
  onPause,
  onResume,
  onCancel,
  onDelete,
}: ModelRowProps) => {
  const intl = useIntl();
  const detailsId = useId();

  const name = intl.formatMessage(entry.name);
  const description = intl.formatMessage(entry.description);
  const languages = intl.formatMessage(entry.languages);
  const acceleration = intl.formatMessage(
    getModelAcceleration(entry, { gpuAvailable, gpuSelected }),
  );
  const selectable = isLocalModelActionable(presentation);
  const selectedRing = presentation.kind === "ready" && presentation.active;
  const status = statusText(presentation, active);
  const note = fitNote(fit);
  const failure = failureMessage(presentation);
  const progress =
    presentation.kind === "downloading" || presentation.kind === "paused"
      ? presentation.progress
      : null;
  const showProgress =
    presentation.kind === "downloading" ||
    presentation.kind === "paused" ||
    presentation.kind === "pending" ||
    presentation.kind === "verifying";
  const busy =
    presentation.kind === "downloading" ||
    presentation.kind === "paused" ||
    presentation.kind === "pending" ||
    presentation.kind === "verifying" ||
    presentation.kind === "deleting";

  const identity = (
    <Stack spacing={0.25} sx={{ minWidth: 0 }}>
      <Stack
        direction="row"
        useFlexGap
        sx={{ alignItems: "center", gap: 0.75, flexWrap: "wrap" }}
      >
        <Typography
          variant="body1"
          sx={{ fontWeight: 600, overflowWrap: "anywhere", minWidth: 0 }}
        >
          {name}
        </Typography>
        {recommended && (
          <Box
            component="span"
            sx={{
              border: 1,
              borderColor: "divider",
              borderRadius: 0.5,
              px: 0.75,
              py: 0.125,
              fontSize: 11,
              lineHeight: 1.6,
              color: "text.secondary",
              whiteSpace: "nowrap",
            }}
          >
            <FormattedMessage defaultMessage="Recommended" />
          </Box>
        )}
        {selectedRing && (
          <Check
            size={16}
            strokeWidth={1.9}
            aria-hidden="true"
            style={{ flexShrink: 0 }}
          />
        )}
      </Stack>
      <Typography
        variant="caption"
        sx={{ color: "text.secondary", overflowWrap: "anywhere" }}
      >
        {description}
      </Typography>
      <Typography
        variant="caption"
        sx={{
          color: "text.secondary",
          overflowWrap: "anywhere",
          display: "flex",
          alignItems: "center",
          columnGap: 0.75,
          rowGap: 0.25,
          flexWrap: "wrap",
        }}
      >
        <span>{`${languages} · ${acceleration}`}</span>
        {note && (
          <Box
            component="span"
            sx={{
              display: "inline-flex",
              alignItems: "center",
              gap: 0.5,
              color:
                fit?.level === "discouraged" ? "error.main" : "warning.main",
            }}
          >
            <TriangleAlert size={14} strokeWidth={1.9} aria-hidden="true" />
            {note}
          </Box>
        )}
        {status && !showProgress && !failure && (
          <Box
            component="span"
            sx={{
              display: "inline-flex",
              alignItems: "center",
              gap: 0.5,
              color: "inherit",
            }}
          >
            <span aria-hidden="true">·</span>
            {status}
          </Box>
        )}
      </Typography>
      {status && (showProgress || failure) && (
        <Typography
          variant="caption"
          sx={{
            color: statusColor(failure, presentation.kind),
          }}
        >
          {status}
        </Typography>
      )}
      {failure && (
        <Box sx={{ color: "text.secondary" }}>
          <ModelFailureDetails message={failure} id={detailsId} />
        </Box>
      )}
    </Stack>
  );

  return (
    <Box
      aria-busy={busy || undefined}
      sx={(t) => ({
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        overflow: "hidden",
        px: 1.5,
        py: compact ? 0.75 : 1,
        transition: cssTransition("border-color"),
        ...(selectedRing ? selectedOutlineSx(t) : null),
      })}
    >
      <Stack spacing={showProgress ? 1 : 0}>
        <Stack
          direction="row"
          spacing={2}
          sx={{ alignItems: "center", justifyContent: "space-between" }}
        >
          {selectable ? (
            <Box
              component="button"
              type="button"
              aria-label={intl.formatMessage(
                { defaultMessage: "Use {model}" },
                { model: name },
              )}
              onClick={() => onSelect(entry.id)}
              sx={{
                appearance: "none",
                display: "block",
                flex: 1,
                minWidth: 0,
                m: -1,
                p: 1,
                border: 0,
                borderRadius: 0.75,
                background: "none",
                font: "inherit",
                color: "inherit",
                textAlign: "left",
                cursor: "pointer",
                transition: cssTransition("background-color"),
                "&:hover": { bgcolor: "action.hover" },
                "&:active": { bgcolor: "action.selected" },
                "@media (prefers-reduced-motion: reduce)": {
                  transition: "none",
                },
              }}
            >
              {identity}
            </Box>
          ) : (
            <Box sx={{ flex: 1, minWidth: 0, m: -1, p: 1 }}>{identity}</Box>
          )}

          <Stack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "center", flexShrink: 0 }}
          >
            <Typography
              variant="caption"
              sx={{
                color: "text.secondary",
                whiteSpace: "nowrap",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {formatModelSize(entry.size, intl)}
            </Typography>
            <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
              {renderActions({
                entry,
                presentation,
                onDownload,
                onPause,
                onResume,
                onCancel,
                onDelete,
                intl,
              })}
            </Stack>
          </Stack>
        </Stack>

        {showProgress && (
          <ProgressLine
            progress={progress}
            label={intl.formatMessage(
              { defaultMessage: "Download progress for {model}" },
              { model: name },
            )}
            paused={presentation.kind === "paused"}
          />
        )}
      </Stack>
    </Box>
  );
};
