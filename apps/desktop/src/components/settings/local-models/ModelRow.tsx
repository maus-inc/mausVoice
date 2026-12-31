import {
  Box,
  Button,
  ButtonBase,
  Collapse,
  Menu,
  MenuItem,
  Stack,
  Tooltip,
  Typography,
  type Theme,
} from "@mui/material";
import { Check, Crown, Download, Trash2, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import {
  isLocalModelActionable,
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
import { ModelScale, SCALE_BAR_WIDTH, SCALE_LABEL_GAP } from "./ModelScale";

/**
 * The row draws two facts around the name and one control column, so the
 * measurements below are the board's: a pill tall enough for a 19px name over a
 * 12.5px purpose, an 18px action pill, and a fixed comparison column so the two
 * scales and the action button sit at one x down the whole catalogue.
 */
const ROW_MARK_SIZE = 26;
const ROW_HEIGHT = 66;
const ACTION_HEIGHT = 31;
/**
 * The state or size column, at the width the boards give it. Every word the
 * column prints is one short label, which is what keeps the size text and the
 * action button on the board's x instead of a slot sized for the longest
 * sentence the backend could produce.
 */
const SIZE_SLOT_WIDTH = 72;
/**
 * One px. The board's chain from the pill's right edge is 75 pill, 1 gap, 72
 * size slot, 9 grid gap, which lands its accuracy bar at 157. A 2 px gap put
 * every comparison anchor 1 px out.
 */
const CONTROLS_GAP = 1;
/** The board's pill width, and the width a row reserves while it has no action. */
const ACTION_PILL_WIDTH = 75;
/** 72 size slot + 1 gap + 75 pill, the board's control column. */
const CONTROLS_COLUMN_WIDTH =
  SIZE_SLOT_WIDTH + CONTROLS_GAP + ACTION_PILL_WIDTH;
/**
 * The two scales, measured from the board by pixel run: a 37 px "Speed" label,
 * an 8 px gap, a 36 px bar, 19 px to the next label, a 58 px "Accuracy" label,
 * its 8 px gap and its bar. The label hugs its own bar and the 19 px sits
 * between the columns, so one gap cannot serve both.
 */
const SPEED_LABEL_WIDTH = 37;
const ACCURACY_LABEL_WIDTH = 58;
const SCALES_GAP = 19;
const COMPARISON_COLUMN_WIDTH =
  SPEED_LABEL_WIDTH +
  SCALE_LABEL_GAP +
  SCALE_BAR_WIDTH +
  SCALES_GAP +
  ACCURACY_LABEL_WIDTH +
  SCALE_LABEL_GAP +
  SCALE_BAR_WIDTH;
/**
 * Every anchor below is a distance from the pill's right edge, read off the
 * board's own pixels: a 75 px pill, a 2 px gap to the 72 px size slot, and the
 * 9 px grid gap. That chain puts the accuracy bar 157 px out,
 * its label 201, the speed bar 278 and its label 322, and the four numbers in
 * `ModelScale` add the rest. The size slot is 72 px because the board prints
 * "Downloading..." in full and truncating it would break the comparison.
 */
const COMPARISON_TRAILING_GAP = 0;
const ROW_COLUMN_GAP = "9px";
/** The board insets the mark 15 px and the pill 15 px from the row edge. */
const ROW_PADDING_LEFT = "14px";
const ROW_PADDING_RIGHT = "14px";

/**
 * The keyboard ring for the row's controls, drawn by the select button on the
 * identity block and by each action pill beside it. It keys on the native
 * pseudo-class so a plain button and an MUI Button draw the same ring, and it
 * draws in `text.primary` because a contained pill's `currentColor` is the ink
 * on its own fill, which is the row surface's colour once the ring sits
 * outside it.
 */
const rowFocusRingSx = {
  "&:focus-visible": {
    outline: "2px solid",
    outlineColor: "text.primary",
    outlineOffset: 2,
  },
} as const;

/** The pill every row action uses, so the four states cannot drift apart. */
const actionPillSx = {
  ...rowFocusRingSx,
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
      ...rowFocusRingSx,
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
    // The pill already says "Starting" while no fraction has arrived.
    case "pending":
      return null;
    case "downloading":
      return <FormattedMessage defaultMessage="Downloading..." />;
    case "paused":
      return <FormattedMessage defaultMessage="Paused" />;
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

/**
 * A transfer's one control, drawn as the boards draw it: an outlined pill
 * holding a ring and the percentage. The pill opens the transfer menu, so pause,
 * resume and cancel sit behind it instead of crowding the row with glyphs the
 * boards do not show.
 */
const TransferControl = ({
  presentation,
  entry,
  onPause,
  onResume,
  onCancel,
}: Pick<
  ActionContext,
  "presentation" | "entry" | "onPause" | "onResume" | "onCancel"
>) => {
  const intl = useIntl();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const paused = presentation.kind === "paused";
  const progress =
    presentation.kind === "downloading" || paused
      ? presentation.progress
      : null;
  const percent = progress?.percent ?? null;
  const model = intl.formatMessage(entry.name);
  const label =
    percent == null
      ? intl.formatMessage(
          { defaultMessage: "Download options for {model}, starting" },
          { model },
        )
      : intl.formatMessage(
          { defaultMessage: "Download options for {model}, {percent}% done" },
          { model, percent },
        );
  const close = () => setAnchor(null);

  return (
    <>
      <Tooltip title={<FormattedMessage defaultMessage="Download options" />}>
        <ButtonBase
          onClick={(event) => setAnchor(event.currentTarget)}
          aria-haspopup="menu"
          aria-expanded={anchor ? true : undefined}
          aria-label={label}
          sx={{
            display: "inline-flex",
            alignItems: "center",
            gap: "4px",
            height: ACTION_HEIGHT,
            minWidth: ACTION_PILL_WIDTH,
            px: "8px",
            borderRadius: 999,
            border: 1,
            borderColor: paused ? "divider" : "text.primary",
            color: paused ? "text.secondary" : "text.primary",
            flexShrink: 0,
            ...rowFocusRingSx,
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
        </ButtonBase>
      </Tooltip>
      <Box component="span" sx={visuallyHidden} aria-live="polite">
        {percent == null ? null : `${Math.round(percent / 10) * 10}%`}
      </Box>
      <Menu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={close}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <MenuItem
          onClick={() => {
            close();
            if (paused) onResume(entry.id);
            else onPause(entry.id);
          }}
        >
          {paused ? (
            <FormattedMessage defaultMessage="Resume download" />
          ) : (
            <FormattedMessage defaultMessage="Pause download" />
          )}
        </MenuItem>
        <MenuItem
          onClick={() => {
            close();
            onCancel(entry.id);
          }}
        >
          <FormattedMessage defaultMessage="Cancel download" />
        </MenuItem>
      </Menu>
    </>
  );
};

const transferActions = (ctx: ActionContext): React.ReactNode =>
  ctx.presentation.kind === "pending" ||
  ctx.presentation.kind === "downloading" ||
  ctx.presentation.kind === "paused" ? (
    <TransferControl
      presentation={ctx.presentation}
      entry={ctx.entry}
      onPause={ctx.onPause}
      onResume={ctx.onResume}
      onCancel={ctx.onCancel}
    />
  ) : null;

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
        borderRadius: 999,
        // The family mark sits in its own grid column, and it belongs to the
        // model rather than to an action, so the button reaches back over that
        // column: the negative margin and matching padding cancel out, leaving
        // the text where the grid put it while the mark becomes part of the
        // control and inside its keyboard ring.
        ml: `calc(-1 * (${ROW_MARK_SIZE}px + ${ROW_COLUMN_GAP}))`,
        pl: `calc(${ROW_MARK_SIZE}px + ${ROW_COLUMN_GAP})`,
        ...rowFocusRingSx,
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
  pl: ROW_PADDING_LEFT,
  pr: ROW_PADDING_RIGHT,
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
          justifyContent: showSize ? "flex-end" : "flex-start",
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
          sx={{
            fontSize: 10,
            lineHeight: 1,
            color: "inherit",
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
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
