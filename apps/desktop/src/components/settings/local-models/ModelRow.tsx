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
  const percent = progress?.percent ?? null;
  const caption = [
    percent != null ? `${percent}%` : null,
    formatTransferBytes(progress, intl),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Stack spacing={0.5}>
      <LinearProgress
        color={paused ? "warning" : "primary"}
        variant={percent != null ? "determinate" : "indeterminate"}
        value={percent ?? undefined}
        aria-label={label}
        sx={{ borderRadius: 999, height: 4 }}
      />
      {caption && (
        <Typography
          variant="caption"
          color={paused ? "warning.main" : "text.secondary"}
          sx={{ fontVariantNumeric: "tabular-nums" }}
        >
          {caption}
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

const transferStatusText = (
  presentation: LocalModelPresentation,
): React.ReactNode | undefined => {
  switch (presentation.kind) {
    case "pending":
      return <FormattedMessage defaultMessage="Preparing download..." />;
    case "downloading":
      return <FormattedMessage defaultMessage="Downloading..." />;
    case "paused":
      return <FormattedMessage defaultMessage="Paused" />;
    case "download-failed":
      return <FormattedMessage defaultMessage="Download failed" />;
    case "deleting":
      return <FormattedMessage defaultMessage="Deleting..." />;
    default:
      return undefined;
  }
};

type CheckPhasePresentation = Extract<
  LocalModelPresentation,
  { kind: "unknown" | "not-installed" | "verifying" }
>;

type SettledPresentation = Extract<
  LocalModelPresentation,
  { kind: "ready" | "unchecked" | "validation-failed" }
>;

const checkPhaseStatusText = (
  presentation: CheckPhasePresentation,
  active: boolean,
): React.ReactNode => {
  if (presentation.kind === "unknown") {
    return <FormattedMessage defaultMessage="Checking status..." />;
  }
  if (presentation.kind === "verifying") {
    return presentation.cause === "download" ? (
      <FormattedMessage defaultMessage="Checking the download..." />
    ) : (
      <FormattedMessage defaultMessage="Checking the model..." />
    );
  }
  return active ? (
    <FormattedMessage defaultMessage="Selected, not installed" />
  ) : null;
};

const settledStatusText = (
  presentation: SettledPresentation,
): React.ReactNode => {
  if (presentation.kind === "ready") {
    return presentation.active ? (
      <FormattedMessage defaultMessage="Selected" />
    ) : (
      <FormattedMessage defaultMessage="Downloaded" />
    );
  }
  if (presentation.kind === "unchecked") {
    return <FormattedMessage defaultMessage="Not checked yet." />;
  }
  return presentation.runtimeUnavailable ? (
    <FormattedMessage defaultMessage="The local runtime could not load this model." />
  ) : (
    <FormattedMessage defaultMessage="Check failed" />
  );
};

const installStatusText = (
  presentation: LocalModelPresentation,
  active: boolean,
): React.ReactNode | undefined => {
  switch (presentation.kind) {
    case "unknown":
    case "not-installed":
    case "verifying":
      return checkPhaseStatusText(presentation, active);
    case "ready":
    case "unchecked":
    case "validation-failed":
      return settledStatusText(presentation);
    default:
      return undefined;
  }
};

const statusText = (
  presentation: LocalModelPresentation,
  active: boolean,
): React.ReactNode => {
  const transfer = transferStatusText(presentation);
  return transfer === undefined
    ? (installStatusText(presentation, active) ?? null)
    : transfer;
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

type ActionContext = Pick<
  ModelRowProps,
  | "entry"
  | "presentation"
  | "onDownload"
  | "onPause"
  | "onResume"
  | "onCancel"
  | "onDelete"
> & { intl: IntlShape };

const downloadAction = ({
  entry,
  presentation,
  onDownload,
  intl,
}: ActionContext) => (
  <Button
    size="small"
    variant="contained"
    onClick={() => onDownload(entry.id)}
    aria-label={intl.formatMessage(
      { defaultMessage: "Download {model}" },
      { model: intl.formatMessage(entry.name) },
    )}
  >
    {renderDownloadLabel(presentation.kind)}
  </Button>
);

const cancelAction = ({ entry, onCancel, intl }: ActionContext) => (
  <Button
    size="small"
    variant="text"
    color="inherit"
    sx={{ color: "text.secondary" }}
    onClick={() => onCancel(entry.id)}
    aria-label={intl.formatMessage(
      { defaultMessage: "Cancel {model} download" },
      { model: intl.formatMessage(entry.name) },
    )}
  >
    <FormattedMessage defaultMessage="Cancel" />
  </Button>
);

const deleteAction = ({ entry, onDelete, intl }: ActionContext) => (
  <Button
    size="small"
    variant="outlined"
    color="error"
    startIcon={<Trash2 {...settingGlyphProps} size={16} aria-hidden="true" />}
    onClick={() => onDelete(entry.id)}
    aria-label={intl.formatMessage(
      { defaultMessage: "Delete {model}" },
      { model: intl.formatMessage(entry.name) },
    )}
  >
    <FormattedMessage defaultMessage="Delete" />
  </Button>
);

const TransferButton = ({
  label,
  icon,
  onClick,
  children,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <Button
    size="small"
    variant="contained"
    startIcon={icon}
    onClick={onClick}
    aria-label={label}
  >
    {children}
  </Button>
);

const pauseAction = ({ entry, onPause, intl }: ActionContext) => (
  <TransferButton
    label={intl.formatMessage(
      { defaultMessage: "Pause {model} download" },
      { model: intl.formatMessage(entry.name) },
    )}
    icon={<Pause {...settingGlyphProps} size={16} aria-hidden="true" />}
    onClick={() => onPause(entry.id)}
  >
    <FormattedMessage defaultMessage="Pause" />
  </TransferButton>
);

const resumeAction = ({ entry, onResume, intl }: ActionContext) => (
  <TransferButton
    label={intl.formatMessage(
      { defaultMessage: "Resume {model} download" },
      { model: intl.formatMessage(entry.name) },
    )}
    icon={<Play {...settingGlyphProps} size={16} aria-hidden="true" />}
    onClick={() => onResume(entry.id)}
  >
    <FormattedMessage defaultMessage="Resume" />
  </TransferButton>
);

const transferActions = (ctx: ActionContext): React.ReactNode => {
  switch (ctx.presentation.kind) {
    case "pending":
      return cancelAction(ctx);
    case "downloading":
      return (
        <>
          {pauseAction(ctx)}
          {cancelAction(ctx)}
        </>
      );
    case "paused":
      return (
        <>
          {resumeAction(ctx)}
          {cancelAction(ctx)}
        </>
      );
    default:
      return null;
  }
};

const installedActions = (ctx: ActionContext): React.ReactNode => {
  switch (ctx.presentation.kind) {
    case "not-installed":
    case "download-failed":
      return downloadAction(ctx);
    case "ready":
    case "unchecked":
      return deleteAction(ctx);
    case "validation-failed":
      return (
        <>
          {!ctx.presentation.runtimeUnavailable && downloadAction(ctx)}
          {deleteAction(ctx)}
        </>
      );
    default:
      return null;
  }
};

const renderActions = (ctx: ActionContext): React.ReactNode =>
  transferActions(ctx) ?? installedActions(ctx);

const rowFlags = (presentation: LocalModelPresentation) => {
  const transfer =
    presentation.kind === "downloading" ||
    presentation.kind === "paused" ||
    presentation.kind === "pending";
  const verifying = presentation.kind === "verifying";
  return {
    selectable: isLocalModelActionable(presentation),
    selectedRing: presentation.kind === "ready" && presentation.active,
    progress:
      presentation.kind === "downloading" || presentation.kind === "paused"
        ? presentation.progress
        : null,
    showProgress: transfer || verifying,
    busy: transfer || verifying || presentation.kind === "deleting",
  };
};

const ModelRowHeading = ({
  name,
  recommended,
  selectedRing,
}: {
  name: string;
  recommended: boolean;
  selectedRing: boolean;
}) => (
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
);

const ModelRowFacts = ({
  languages,
  acceleration,
  note,
  fitLevel,
  status,
  showProgress,
  failure,
}: {
  languages: string;
  acceleration: string;
  note: React.ReactNode;
  fitLevel: ModelFit["level"] | undefined;
  status: React.ReactNode;
  showProgress: boolean;
  failure: string | null;
}) => (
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
          color: fitLevel === "discouraged" ? "error.main" : "warning.main",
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
);

const ModelRowIdentity = ({
  name,
  description,
  languages,
  acceleration,
  recommended,
  selectedRing,
  note,
  fitLevel,
  status,
  showProgress,
  failure,
  statusKind,
  detailsId,
}: {
  name: string;
  description: string;
  languages: string;
  acceleration: string;
  recommended: boolean;
  selectedRing: boolean;
  note: React.ReactNode;
  fitLevel: ModelFit["level"] | undefined;
  status: React.ReactNode;
  showProgress: boolean;
  failure: string | null;
  statusKind: LocalModelPresentation["kind"];
  detailsId: string;
}) => (
  <Stack spacing={0.25} sx={{ minWidth: 0 }}>
    <ModelRowHeading
      name={name}
      recommended={recommended}
      selectedRing={selectedRing}
    />
    <Typography
      variant="caption"
      sx={{ color: "text.secondary", overflowWrap: "anywhere" }}
    >
      {description}
    </Typography>
    <ModelRowFacts
      languages={languages}
      acceleration={acceleration}
      note={note}
      fitLevel={fitLevel}
      status={status}
      showProgress={showProgress}
      failure={failure}
    />
    {status && (showProgress || failure) && (
      <Typography
        variant="caption"
        sx={{ color: statusColor(failure, statusKind) }}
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

/**
 * One catalogue row.
 *
 * The identity and metadata are a native button when the model can become
 * active, and plain content when it cannot, so the row is never a control that
 * does nothing. Download, pause, resume, cancel and delete are siblings of that
 * button rather than children, which is what keeps them from selecting the
 * model on the way to their own action.
 */
const ModelRowSelectTarget = ({
  selectable,
  label,
  onSelect,
  children,
}: {
  selectable: boolean;
  label: string;
  onSelect: () => void;
  children: React.ReactNode;
}) => {
  if (!selectable) {
    return <Box sx={{ flex: 1, minWidth: 0, m: -1, p: 1 }}>{children}</Box>;
  }
  return (
    <Box
      component="button"
      type="button"
      aria-label={label}
      onClick={onSelect}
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
      {children}
    </Box>
  );
};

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
  const { selectable, selectedRing, progress, showProgress, busy } =
    rowFlags(presentation);

  const name = intl.formatMessage(entry.name);
  const actionContext: ActionContext = {
    entry,
    presentation,
    onDownload,
    onPause,
    onResume,
    onCancel,
    onDelete,
    intl,
  };

  const identity = (
    <ModelRowIdentity
      name={name}
      description={intl.formatMessage(entry.description)}
      languages={intl.formatMessage(entry.languages)}
      acceleration={intl.formatMessage(
        getModelAcceleration(entry, { gpuAvailable, gpuSelected }),
      )}
      recommended={recommended}
      selectedRing={selectedRing}
      note={fitNote(fit)}
      fitLevel={fit?.level}
      status={statusText(presentation, active)}
      showProgress={showProgress}
      failure={failureMessage(presentation)}
      statusKind={presentation.kind}
      detailsId={detailsId}
    />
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
          <ModelRowSelectTarget
            selectable={selectable}
            label={intl.formatMessage(
              { defaultMessage: "Use {model}" },
              { model: name },
            )}
            onSelect={() => onSelect(entry.id)}
          >
            {identity}
          </ModelRowSelectTarget>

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
              {renderActions(actionContext)}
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
