import {
  Box,
  Button,
  Collapse,
  Stack,
  Typography,
  type Theme,
} from "@mui/material";
import {
  Check,
  Download,
  Pause,
  Play,
  Trash2,
  TriangleAlert,
} from "lucide-react";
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
import { ModelMark } from "./ModelMarks";
import { ModelProgressRing } from "./ModelProgressRing";
import { ModelScale } from "./ModelScale";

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
        downloaded: formatSize(progress.downloadedBytes, { compact: true }),
        total: formatSize(progress.totalBytes, { compact: true }),
      },
    );
  }
  if (progress && progress.downloadedBytes > 0) {
    return formatSize(progress.downloadedBytes, { compact: true });
  }
  return null;
};

/** The pill every row action uses, so the four states cannot drift apart. */
const actionPillSx = {
  borderRadius: 999,
  minWidth: 0,
  px: 2,
  height: 32,
  fontSize: 13,
  fontWeight: 600,
  lineHeight: 1,
  textTransform: "none",
  boxShadow: "none",
  "& .MuiButton-startIcon": { mr: 0.75, ml: 0 },
} as const;

const ModelFailureToggle = ({
  open,
  onToggle,
  id,
}: {
  open: boolean;
  onToggle: () => void;
  id: string;
}) => (
  <Button
    size="small"
    variant="text"
    color="inherit"
    aria-expanded={open}
    aria-controls={id}
    onClick={onToggle}
    sx={{
      minWidth: 0,
      p: 0,
      ml: 0.5,
      typography: "caption",
      color: "inherit",
      textDecoration: "underline",
      textUnderlineOffset: "2px",
    }}
  >
    {open ? (
      <FormattedMessage defaultMessage="Hide details" />
    ) : (
      <FormattedMessage defaultMessage="Details" />
    )}
  </Button>
);

const ModelFailureMessage = ({
  message,
  id,
  open,
}: {
  message: string;
  id: string;
  open: boolean;
}) => (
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
);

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
    sx={actionPillSx}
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
    sx={{ ...actionPillSx, color: "text.secondary" }}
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
    sx={actionPillSx}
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
    sx={actionPillSx}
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

/**
 * The control column. Fixed, so the action button and the size sit at the same
 * x on every row and the comparative columns to their left never shift.
 */
const CONTROLS_WIDTH = 216;
const SIZE_SLOT_WIDTH = 76;

/** The muted size of a model that is not transferring. */
const ModelSizeLabel = ({ label }: { label: string }) => (
  <Stack
    direction="row"
    spacing={0.5}
    sx={{
      alignItems: "center",
      justifyContent: "flex-end",
      width: SIZE_SLOT_WIDTH,
      color: "text.secondary",
      whiteSpace: "nowrap",
      fontVariantNumeric: "tabular-nums",
      flexShrink: 0,
    }}
  >
    <Download size={14} strokeWidth={1.9} aria-hidden="true" />
    <Typography variant="caption" sx={{ color: "inherit" }}>
      {label}
    </Typography>
  </Stack>
);

const ModelRowHeading = ({
  name,
  recommended,
  selectedRing,
  note,
  fitLevel,
}: {
  name: string;
  recommended: boolean;
  selectedRing: boolean;
  note: React.ReactNode;
  fitLevel: ModelFit["level"] | undefined;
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
          bgcolor: "action.hover",
          borderRadius: 999,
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
    {note && (
      <Box
        component="span"
        sx={{
          display: "inline-flex",
          alignItems: "center",
          gap: 0.5,
          fontSize: 11,
          lineHeight: 1.6,
          color: fitLevel === "discouraged" ? "error.main" : "warning.main",
        }}
      >
        <TriangleAlert size={13} strokeWidth={1.9} aria-hidden="true" />
        {note}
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

/**
 * The secondary line under a model's name.
 *
 * It leads with the state the sidecar reported and then the facts that decide
 * whether the model suits this machine: the acceleration it can use, the runtime
 * that loads it, and the languages it covers. During a transfer the bytes stand
 * in for those facts, so the row keeps one line in every state.
 */
const ModelRowDetail = ({
  status,
  statusKind,
  failure,
  detail,
  trailing,
}: {
  status: React.ReactNode;
  statusKind: LocalModelPresentation["kind"];
  failure: string | null;
  detail: string;
  trailing?: React.ReactNode;
}) => (
  <Typography
    variant="caption"
    sx={{
      color: "text.secondary",
      overflowWrap: "anywhere",
      fontVariantNumeric: "tabular-nums",
    }}
  >
    {status && (
      <>
        <Box component="span" sx={{ color: statusColor(failure, statusKind) }}>
          {status}
        </Box>
        <Box component="span" aria-hidden="true">
          {" · "}
        </Box>
      </>
    )}
    <span>{detail}</span>
    {trailing}
  </Typography>
);

const ModelRowIdentity = ({
  name,
  description,
  detail,
  status,
  statusKind,
  failure,
  recommended,
  selectedRing,
  note,
  fitLevel,
  trailing,
}: {
  name: string;
  description: string;
  detail: string;
  status: React.ReactNode;
  statusKind: LocalModelPresentation["kind"];
  failure: string | null;
  recommended: boolean;
  selectedRing: boolean;
  note: React.ReactNode;
  fitLevel: ModelFit["level"] | undefined;
  trailing?: React.ReactNode;
}) => (
  <Stack spacing={0.25} sx={{ minWidth: 0 }}>
    <ModelRowHeading
      name={name}
      recommended={recommended}
      selectedRing={selectedRing}
      note={note}
      fitLevel={fitLevel}
    />
    <Typography
      variant="caption"
      sx={{ color: "text.secondary", overflowWrap: "anywhere" }}
    >
      {description}
    </Typography>
    <ModelRowDetail
      status={status}
      statusKind={statusKind}
      failure={failure}
      detail={detail}
      trailing={trailing}
    />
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

/** The row frame. Kept out of the component so the JSX stays one shape. */
const rowFrameSx = (selectedRing: boolean, compact: boolean) => (t: Theme) => ({
  border: 1,
  borderColor: "divider",
  borderRadius: 1,
  overflow: "hidden",
  containerType: "inline-size" as const,
  px: 2,
  py: compact ? 1 : 1.25,
  transition: cssTransition("border-color"),
  ...(selectedRing ? selectedOutlineSx(t) : null),
});

/** The muted line under a row: transfer bytes while moving, facts otherwise. */
const rowDetail = (
  entry: LocalModelCatalogueEntry,
  presentation: LocalModelPresentation,
  intl: IntlShape,
  gpu: { gpuAvailable: boolean; gpuSelected: boolean },
): string => {
  const transfer = formatTransferBytes(rowFlags(presentation).progress, intl);
  if (transfer) {
    return transfer;
  }
  return [
    intl.formatMessage(getModelAcceleration(entry, gpu)),
    entry.runtimeLabel,
    intl.formatMessage(entry.languages),
  ].join(" · ");
};

/** The failure disclosure, or nothing when the row has not failed. */
const ModelRowFailure = ({
  failure,
  id,
  open,
}: {
  failure: string | null;
  id: string;
  open: boolean;
}) => {
  if (!failure) {
    return null;
  }
  return (
    <Box sx={{ color: "text.secondary", pl: 5.5 }}>
      <ModelFailureMessage message={failure} id={id} open={open} />
    </Box>
  );
};

/**
 * The two comparative columns. They drop out under a 700 px container, because
 * a squeezed scale reads as a shorter bar rather than a smaller row.
 */
const ModelRowScales = ({
  entry,
  compact,
}: {
  entry: LocalModelCatalogueEntry;
  compact: boolean;
}) => {
  const intl = useIntl();
  if (compact) {
    return null;
  }
  const description = intl.formatMessage({
    defaultMessage:
      "Relative ranking from each model's documented strengths. Not a benchmark.",
  });
  return (
    <Stack
      direction="row"
      spacing={1.5}
      sx={{
        alignItems: "flex-end",
        flexShrink: 0,
        display: "none",
        "@container (min-width: 700px)": { display: "flex" },
      }}
    >
      <ModelScale
        label={intl.formatMessage({ defaultMessage: "Speed" })}
        value={entry.speed}
        description={description}
      />
      <ModelScale
        label={intl.formatMessage({ defaultMessage: "Accuracy" })}
        value={entry.accuracy}
        description={description}
      />
    </Stack>
  );
};

/** The size slot and the per-model action buttons, at one fixed width. */
const ModelRowControls = ({
  compact,
  name,
  sizeLabel,
  presentation,
  progress,
  showProgress,
  actions,
}: {
  compact: boolean;
  name: string;
  sizeLabel: string;
  presentation: LocalModelPresentation;
  progress: ModelDownloadProgress | null;
  showProgress: boolean;
  actions: React.ReactNode;
}) => {
  const intl = useIntl();
  return (
    <Stack
      direction="row"
      spacing={1.5}
      sx={{
        alignItems: "center",
        justifyContent: "flex-end",
        flexShrink: 0,
        ...(compact ? null : { width: CONTROLS_WIDTH }),
      }}
    >
      {showProgress ? (
        <ModelProgressRing
          percent={progress?.percent ?? null}
          label={intl.formatMessage(
            { defaultMessage: "Download progress for {model}" },
            { model: name },
          )}
          paused={presentation.kind === "paused"}
        />
      ) : (
        <ModelSizeLabel label={sizeLabel} />
      )}
      <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
        {actions}
      </Stack>
    </Stack>
  );
};

/**
 * Everything between the frame and the failure line. Separated from `ModelRow`
 * so the frame owns the state and this owns the layout.
 */
const ModelRowContent = ({
  entry,
  presentation,
  active,
  fit,
  recommended,
  compact,
  gpu,
  failureOpen,
  detailsId,
  onToggleFailure,
  onSelect,
  actions,
}: {
  entry: LocalModelCatalogueEntry;
  presentation: LocalModelPresentation;
  active: boolean;
  fit: ModelFit | null;
  recommended: boolean;
  compact: boolean;
  gpu: { gpuAvailable: boolean; gpuSelected: boolean };
  failureOpen: boolean;
  detailsId: string;
  onToggleFailure: () => void;
  onSelect: (model: LocalWhisperModel) => void;
  actions: React.ReactNode;
}) => {
  const intl = useIntl();
  const { selectable, selectedRing, progress, showProgress } =
    rowFlags(presentation);
  const name = intl.formatMessage(entry.name);
  const failure = failureMessage(presentation);
  const showFailureToggle = Boolean(failure) && !selectable;

  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
      <ModelMark family={entry.family} />

      <ModelRowSelectTarget
        selectable={selectable}
        label={intl.formatMessage(
          { defaultMessage: "Use {model}" },
          { model: name },
        )}
        onSelect={() => onSelect(entry.id)}
      >
        <ModelRowIdentity
          name={name}
          description={intl.formatMessage(entry.description)}
          detail={rowDetail(entry, presentation, intl, gpu)}
          status={statusText(presentation, active)}
          statusKind={presentation.kind}
          failure={failure}
          recommended={recommended}
          selectedRing={selectedRing}
          note={fitNote(fit)}
          fitLevel={fit?.level}
          trailing={
            showFailureToggle ? (
              <ModelFailureToggle
                open={failureOpen}
                onToggle={onToggleFailure}
                id={detailsId}
              />
            ) : null
          }
        />
      </ModelRowSelectTarget>

      <ModelRowScales entry={entry} compact={compact} />

      <ModelRowControls
        compact={compact}
        name={name}
        sizeLabel={formatModelSize(entry.size, intl)}
        presentation={presentation}
        progress={progress}
        showProgress={showProgress}
        actions={actions}
      />
    </Stack>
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
  const [failureOpen, setFailureOpen] = useState(false);
  const { selectedRing, busy } = rowFlags(presentation);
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

  return (
    <Box aria-busy={busy || undefined} sx={rowFrameSx(selectedRing, compact)}>
      <ModelRowContent
        entry={entry}
        presentation={presentation}
        active={active}
        fit={fit}
        recommended={recommended}
        compact={compact}
        gpu={{ gpuAvailable, gpuSelected }}
        failureOpen={failureOpen}
        detailsId={detailsId}
        onToggleFailure={() => setFailureOpen((value) => !value)}
        onSelect={onSelect}
        actions={renderActions(actionContext)}
      />
      <ModelRowFailure
        failure={failureMessage(presentation)}
        id={detailsId}
        open={failureOpen}
      />
    </Box>
  );
};
