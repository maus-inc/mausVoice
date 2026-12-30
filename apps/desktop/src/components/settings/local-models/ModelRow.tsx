import {
  Box,
  Button,
  Collapse,
  IconButton,
  Stack,
  Typography,
  type Theme,
} from "@mui/material";
import {
  Check,
  Crown,
  Download,
  Pause,
  Play,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { useId, useState } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import {
  isLocalModelActionable,
  type ModelDownloadProgress,
  type LocalModelPresentation,
} from "../../../utils/local-model-presentation";
import type { ModelFit } from "../../../utils/model-recommendation.utils";
import { cssTransition } from "../../../styles/motion";
import { selectedOutlineSx } from "../../../styles/selection";
import { visuallyHidden } from "../../../styles/a11y";
import type { LocalWhisperModel } from "../../../utils/local-transcription.utils";
import {
  formatModelSize,
  type LocalModelCatalogueEntry,
} from "./model-catalogue";
import { ModelMark } from "./ModelMarks";
import { ModelProgressRing } from "./ModelProgressRing";
import { ModelScale } from "./ModelScale";

/**
 * The row draws two facts around the name and one control column, so the
 * measurements below are the board's: a pill tall enough for a 19px name over a
 * 12.5px purpose, an 18px action pill, and a fixed comparison column so the two
 * scales and the action button sit at one x down the whole catalogue.
 */
const ROW_MARK_SIZE = 26;
const ROW_HEIGHT = 58;
const ACTION_HEIGHT = 28;
/**
 * The state or size column, at the width the boards give it. Every word the
 * column prints is one short label, which is what keeps the size text and the
 * action button on the board's x instead of a slot sized for the longest
 * sentence the backend could produce.
 */
const SIZE_SLOT_WIDTH = 58;
/** The space between the size and the action button inside the control column. */
const CONTROLS_GAP = 8;
/** The board's pill width, and the width a row reserves while it has no action. */
const ACTION_PILL_WIDTH = 74;
/** 58 size slot + 8 gap + 74 pill, the board's control column. */
const CONTROLS_COLUMN_WIDTH =
  SIZE_SLOT_WIDTH + CONTROLS_GAP + ACTION_PILL_WIDTH;
/**
 * The two scales, measured from the board: a 34 px "Speed" label, a 9 px gap,
 * a 34 px bar, 19 px between the columns, then a 58 px "Accuracy" label, its
 * gap and its bar.
 */
const SPEED_LABEL_WIDTH = 34;
const ACCURACY_LABEL_WIDTH = 58;
const SCALES_GAP = 19;
const COMPARISON_COLUMN_WIDTH =
  SPEED_LABEL_WIDTH + 9 + 34 + SCALES_GAP + ACCURACY_LABEL_WIDTH + 9 + 34;
/**
 * The board leaves 23 px between the accuracy bar and the size column. The grid
 * gap supplies 9 of it and the comparison cell carries the rest, so the two
 * gaps can differ without a second grid.
 */
const COMPARISON_TRAILING_GAP = 14;
const ROW_COLUMN_GAP = "9px";
const ROW_PADDING_X = "15px";
const ICON_BUTTON_SIZE = 26;

/** The pill every row action uses, so the four states cannot drift apart. */
const actionPillSx = {
  borderRadius: 999,
  minWidth: ACTION_PILL_WIDTH,
  px: "6px",
  height: ACTION_HEIGHT,
  fontSize: 12.5,
  fontWeight: 600,
  lineHeight: 1,
  textTransform: "none",
  boxShadow: "none",
  "& .MuiButton-startIcon": { mr: 0.75, ml: 0 },
} as const;

const transferIconButtonSx = {
  width: ICON_BUTTON_SIZE,
  height: ICON_BUTTON_SIZE,
  color: "text.secondary",
  "&:hover": { color: "text.primary" },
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
      color: "text.secondary",
      textDecoration: "underline",
      textUnderlineOffset: "2px",
      "&:hover": { bgcolor: "transparent", color: "text.primary" },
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

/**
 * The one line that stands where the file size stands: the transfer and install
 * state of a row. A row prints either its size or its state, never both, which
 * is what keeps the right column one width in every state.
 */
const rowStateText = (
  presentation: LocalModelPresentation,
): React.ReactNode | null => {
  switch (presentation.kind) {
    case "unknown":
      return <FormattedMessage defaultMessage="Checking" />;
    case "verifying":
      return <FormattedMessage defaultMessage="Verifying" />;
    // A transfer states its own progress in the pill beside these words, so
    // the line stays empty instead of writing the state twice.
    case "pending":
    case "downloading":
    case "paused":
      return null;
    case "deleting":
      return <FormattedMessage defaultMessage="Deleting..." />;
    case "download-failed":
      return <FormattedMessage defaultMessage="Failed" />;
    case "unchecked":
      return <FormattedMessage defaultMessage="Unchecked" />;
    case "validation-failed":
      return presentation.runtimeUnavailable ? (
        <FormattedMessage defaultMessage="Won't run" />
      ) : (
        <FormattedMessage defaultMessage="Check failed" />
      );
    case "ready":
      return <FormattedMessage defaultMessage="Downloaded" />;
    default:
      return null;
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
  fit: ModelFit | null;
  recommended: boolean;
  compact: boolean;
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
  <IconButton
    sx={transferIconButtonSx}
    onClick={() => onCancel(entry.id)}
    aria-label={intl.formatMessage(
      { defaultMessage: "Cancel {model} download" },
      { model: intl.formatMessage(entry.name) },
    )}
  >
    <X size={16} strokeWidth={1.9} aria-hidden="true" />
  </IconButton>
);

const deleteAction = ({ entry, onDelete, intl }: ActionContext) => (
  <Button
    size="small"
    variant="contained"
    color="error"
    sx={actionPillSx}
    startIcon={<Trash2 size={18} strokeWidth={1.9} aria-hidden="true" />}
    onClick={() => onDelete(entry.id)}
    aria-label={intl.formatMessage(
      { defaultMessage: "Delete {model}" },
      { model: intl.formatMessage(entry.name) },
    )}
  >
    <FormattedMessage defaultMessage="Delete" />
  </Button>
);

const pauseAction = ({ entry, onPause, intl }: ActionContext) => (
  <IconButton
    sx={transferIconButtonSx}
    onClick={() => onPause(entry.id)}
    aria-label={intl.formatMessage(
      { defaultMessage: "Pause {model} download" },
      { model: intl.formatMessage(entry.name) },
    )}
  >
    <Pause size={16} strokeWidth={1.9} aria-hidden="true" />
  </IconButton>
);

const resumeAction = ({ entry, onResume, intl }: ActionContext) => (
  <IconButton
    sx={transferIconButtonSx}
    onClick={() => onResume(entry.id)}
    aria-label={intl.formatMessage(
      { defaultMessage: "Resume {model} download" },
      { model: intl.formatMessage(entry.name) },
    )}
  >
    <Play size={16} strokeWidth={1.9} aria-hidden="true" />
  </IconButton>
);

/**
 * The transfer indicator, drawn as the boards draw it: an outlined pill holding
 * a ring and the percentage. It reports progress and is not a control, so the
 * pause, resume and cancel buttons beside it are the only things it sits near.
 */
const TransferIndicator = ({
  progress,
  label,
  paused,
}: {
  progress: ModelDownloadProgress;
  label: string;
  paused: boolean;
}) => {
  const intl = useIntl();
  const percent = progress.percent;
  return (
    <Box
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      aria-valuetext={
        percent == null
          ? intl.formatMessage({ defaultMessage: "Starting download" })
          : intl.formatMessage({ defaultMessage: "{percent}%" }, { percent })
      }
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        height: ACTION_HEIGHT,
        px: "10px",
        borderRadius: 999,
        border: 1,
        borderColor: paused ? "divider" : "text.primary",
        color: paused ? "text.secondary" : "text.primary",
        flexShrink: 0,
      }}
    >
      <ModelProgressRing percent={percent} />
      <Typography
        component="span"
        sx={{
          fontSize: 12.5,
          fontWeight: 600,
          lineHeight: 1,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {percent == null ? (
          <FormattedMessage defaultMessage="Starting" />
        ) : (
          `${percent}%`
        )}
      </Typography>
    </Box>
  );
};

const transferActions = (ctx: ActionContext): React.ReactNode => {
  switch (ctx.presentation.kind) {
    case "pending":
    case "downloading":
      return (
        <>
          <TransferIndicator
            progress={
              ctx.presentation.kind === "downloading"
                ? ctx.presentation.progress
                : { percent: null, downloadedBytes: 0, totalBytes: null }
            }
            label={ctx.intl.formatMessage(
              { defaultMessage: "Download progress for {model}" },
              { model: ctx.intl.formatMessage(ctx.entry.name) },
            )}
            paused={false}
          />
          {pauseAction(ctx)}
          {cancelAction(ctx)}
        </>
      );
    case "paused":
      return (
        <>
          <TransferIndicator
            progress={ctx.presentation.progress}
            label={ctx.intl.formatMessage(
              { defaultMessage: "Download progress for {model}" },
              { model: ctx.intl.formatMessage(ctx.entry.name) },
            )}
            paused
          />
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
    selected: presentation.kind === "ready" && presentation.active,
    /** A selected or moving row carries the board's bright outline. */
    emphasised:
      (presentation.kind === "ready" && presentation.active) ||
      transfer ||
      presentation.kind === "deleting",
    progress:
      presentation.kind === "downloading" || presentation.kind === "paused"
        ? presentation.progress
        : null,
    busy: transfer || verifying || presentation.kind === "deleting",
  };
};

/**
 * Warning ink at 3:1 or better on both surfaces. The light scheme's
 * `warning.main` (#ed6c02) reaches only about 3.1:1 on white, so the darker
 * step carries the icon there and the scheme's own main carries it on dark.
 */
const warningInk = (theme: Theme) =>
  theme.palette.mode === "light"
    ? theme.palette.warning.dark
    : theme.palette.warning.main;

/** A glyph that marks a fact about the model rather than carrying an action. */
const RowBadge = ({
  ink,
  label,
  children,
}: {
  ink: string | ((theme: Theme) => string);
  label: React.ReactNode;
  children: React.ReactNode;
}) => (
  <Box
    component="span"
    sx={{
      display: "inline-flex",
      alignItems: "center",
      flexShrink: 0,
      color: ink,
    }}
  >
    {children}
    <Box component="span" sx={visuallyHidden}>
      {label}
    </Box>
  </Box>
);

const ModelNameLine = ({
  name,
  recommended,
  selected,
  note,
  fitLevel,
}: {
  name: string;
  recommended: boolean;
  selected: boolean;
  note: React.ReactNode;
  fitLevel: ModelFit["level"] | undefined;
}) => (
  <Stack
    direction="row"
    useFlexGap
    sx={{ alignItems: "center", gap: "6px", flexWrap: "wrap", minWidth: 0 }}
  >
    <Typography
      component="span"
      sx={{
        fontSize: 19,
        lineHeight: "23px",
        fontWeight: 600,
        letterSpacing: "-0.01em",
        overflowWrap: "anywhere",
        minWidth: 0,
      }}
    >
      {name}
    </Typography>
    {recommended && (
      <RowBadge
        ink={warningInk}
        label={<FormattedMessage defaultMessage="Recommended" />}
      >
        <Crown size={16} strokeWidth={1.9} aria-hidden="true" />
      </RowBadge>
    )}
    {note && (
      <RowBadge
        ink={fitLevel === "discouraged" ? "error.main" : warningInk}
        label={note}
      >
        <TriangleAlert size={16} strokeWidth={1.9} aria-hidden="true" />
      </RowBadge>
    )}
    {selected && (
      <RowBadge
        ink="text.primary"
        label={<FormattedMessage defaultMessage="Selected" />}
      >
        <Check size={18} strokeWidth={1.9} aria-hidden="true" />
      </RowBadge>
    )}
  </Stack>
);

/**
 * The name and the one-line purpose, or the same content as a native button
 * when the model can become active. Download, pause, resume, cancel and delete
 * are siblings of that button rather than children, which is what keeps them
 * from selecting the model on the way to their own action.
 */
const ModelIdentity = ({
  name,
  description,
  recommended,
  selected,
  note,
  fitLevel,
  selectable,
  selectLabel,
  onSelect,
  trailing,
}: {
  name: string;
  description: string;
  recommended: boolean;
  selected: boolean;
  note: React.ReactNode;
  fitLevel: ModelFit["level"] | undefined;
  selectable: boolean;
  selectLabel: string;
  onSelect: () => void;
  trailing?: React.ReactNode;
}) => {
  const content = (
    <Stack spacing="3px" sx={{ minWidth: 0 }}>
      <ModelNameLine
        name={name}
        recommended={recommended}
        selected={selected}
        note={note}
        fitLevel={fitLevel}
      />
      <Typography
        variant="caption"
        component="p"
        sx={{
          m: 0,
          fontSize: 12,
          lineHeight: "16px",
          color: "text.secondary",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {description}
        {trailing}
      </Typography>
    </Stack>
  );

  if (!selectable) {
    return <Box sx={{ minWidth: 0 }}>{content}</Box>;
  }
  return (
    <Box
      component="button"
      type="button"
      aria-label={selectLabel}
      onClick={onSelect}
      sx={{
        appearance: "none",
        display: "block",
        minWidth: 0,
        p: 0,
        border: 0,
        background: "none",
        font: "inherit",
        color: "inherit",
        textAlign: "left",
        cursor: "pointer",
      }}
    >
      {content}
    </Box>
  );
};

/** The row frame. Kept out of the component so the JSX stays one shape. */
const rowFrameSx = (emphasised: boolean, compact: boolean) => (t: Theme) => ({
  border: 1,
  borderColor: "divider",
  borderRadius: 999,
  minHeight: compact ? 0 : ROW_HEIGHT,
  containerType: "inline-size" as const,
  px: ROW_PADDING_X,
  py: "7px",
  transition: cssTransition("border-color"),
  "&:hover": { borderColor: "text.disabled" },
  ...(emphasised ? selectedOutlineSx(t) : null),
});

/**
 * The two comparative columns. They drop out under a 700 px container, because
 * a squeezed scale reads as a shorter bar rather than a smaller row.
 */
const ModelRowScales = ({ entry }: { entry: LocalModelCatalogueEntry }) => {
  const intl = useIntl();
  const description = intl.formatMessage({
    defaultMessage:
      "Relative ranking from each model's documented strengths. Not a benchmark.",
  });
  return (
    <Stack
      direction="row"
      spacing={`${SCALES_GAP}px`}
      sx={{
        alignItems: "center",
        flexShrink: 0,
        pr: `${COMPARISON_TRAILING_GAP}px`,
        display: "none",
        "@container (min-width: 660px)": { display: "flex" },
      }}
    >
      <ModelScale
        label={intl.formatMessage({ defaultMessage: "Speed" })}
        value={entry.speed}
        labelWidth={SPEED_LABEL_WIDTH}
        description={description}
      />
      <ModelScale
        label={intl.formatMessage({ defaultMessage: "Accuracy" })}
        value={entry.accuracy}
        labelWidth={ACCURACY_LABEL_WIDTH}
        description={description}
      />
    </Stack>
  );
};

/**
 * The right column: the size before anything has started, the state while it
 * runs or after it lands, and the one action the state allows.
 */
const ModelRowControls = ({
  entry,
  presentation,
  actions,
}: {
  entry: LocalModelCatalogueEntry;
  presentation: LocalModelPresentation;
  actions: React.ReactNode;
}) => {
  const intl = useIntl();
  const state = rowStateText(presentation);
  // Only a model that is not on disk prints its size. Every other row prints a
  // state, and a transfer prints the percentage in its own pill.
  const showSize = state === null && presentation.kind === "not-installed";
  // A row that has nothing to do yet still reserves the pill's width, so the
  // size column and everything left of it keeps one x down the catalogue.
  const hasActions = actions !== null && actions !== undefined;

  return (
    <Stack
      direction="row"
      sx={{
        alignItems: "center",
        justifyContent: "flex-end",
        flexShrink: 0,
        gap: `${CONTROLS_GAP}px`,
      }}
    >
      <Stack
        direction="row"
        spacing="4px"
        sx={{
          alignItems: "center",
          justifyContent: "flex-end",
          width: SIZE_SLOT_WIDTH,
          flexShrink: 0,
          color: "text.primary",
          whiteSpace: "nowrap",
          fontVariantNumeric: "tabular-nums",
          overflow: "hidden",
        }}
      >
        <Typography
          component="span"
          sx={{ fontSize: 11, lineHeight: 1, color: "inherit" }}
        >
          {state}
        </Typography>
        {showSize && (
          <>
            <Download size={15} strokeWidth={1.9} aria-hidden="true" />
            <Typography component="span" sx={{ fontSize: 11.5, lineHeight: 1 }}>
              {formatModelSize(entry.size, intl)}
            </Typography>
          </>
        )}
      </Stack>
      {hasActions ? (
        <Stack
          direction="row"
          spacing="2px"
          sx={{
            alignItems: "center",
            justifyContent: "flex-end",
            minWidth: 0,
          }}
        >
          {actions}
        </Stack>
      ) : (
        <Box sx={{ width: ACTION_PILL_WIDTH, flexShrink: 0 }} />
      )}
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
  fit,
  recommended,
  compact,
  failureOpen,
  detailsId,
  onToggleFailure,
  onSelect,
  actions,
}: {
  entry: LocalModelCatalogueEntry;
  presentation: LocalModelPresentation;
  fit: ModelFit | null;
  recommended: boolean;
  compact: boolean;
  failureOpen: boolean;
  detailsId: string;
  onToggleFailure: () => void;
  onSelect: (model: LocalWhisperModel) => void;
  actions: React.ReactNode;
}) => {
  const intl = useIntl();
  const { selectable, selected } = rowFlags(presentation);
  const name = intl.formatMessage(entry.name);
  const failure = failureMessage(presentation);
  const showFailureToggle = Boolean(failure) && !selectable;

  return (
    <Box
      sx={{
        display: "grid",
        alignItems: "center",
        columnGap: ROW_COLUMN_GAP,
        gridTemplateColumns: `${ROW_MARK_SIZE}px minmax(0, 1fr) ${CONTROLS_COLUMN_WIDTH}px`,
        ...(compact
          ? null
          : {
              "@container (min-width: 660px)": {
                gridTemplateColumns: `${ROW_MARK_SIZE}px minmax(0, 1fr) ${COMPARISON_COLUMN_WIDTH + COMPARISON_TRAILING_GAP}px ${CONTROLS_COLUMN_WIDTH}px`,
              },
            }),
      }}
    >
      <Box
        sx={{
          width: ROW_MARK_SIZE,
          height: ROW_MARK_SIZE,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <ModelMark family={entry.family} size={ROW_MARK_SIZE} />
      </Box>

      <ModelIdentity
        name={name}
        description={intl.formatMessage(entry.description)}
        recommended={recommended}
        selected={selected}
        note={fitNote(fit)}
        fitLevel={fit?.level}
        selectable={selectable}
        selectLabel={intl.formatMessage(
          { defaultMessage: "Use {model}" },
          { model: name },
        )}
        onSelect={() => onSelect(entry.id)}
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

      {compact ? null : <ModelRowScales entry={entry} />}

      <ModelRowControls
        entry={entry}
        presentation={presentation}
        actions={actions}
      />
    </Box>
  );
};

export const ModelRow = ({
  entry,
  presentation,
  fit,
  recommended,
  compact,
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
  const { emphasised, busy } = rowFlags(presentation);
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
    <Box aria-busy={busy || undefined} sx={rowFrameSx(emphasised, compact)}>
      <ModelRowContent
        entry={entry}
        presentation={presentation}
        fit={fit}
        recommended={recommended}
        compact={compact}
        failureOpen={failureOpen}
        detailsId={detailsId}
        onToggleFailure={() => setFailureOpen((value) => !value)}
        onSelect={onSelect}
        actions={renderActions(actionContext)}
      />
      {failureMessage(presentation) && (
        <Box sx={{ color: "text.secondary", pl: 6 }}>
          <ModelFailureMessage
            message={failureMessage(presentation) ?? ""}
            id={detailsId}
            open={failureOpen}
          />
        </Box>
      )}
    </Box>
  );
};
