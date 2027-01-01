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
import { useEffect, useId, useRef, useState } from "react";
import {
  defineMessage,
  FormattedMessage,
  useIntl,
  type IntlShape,
  type MessageDescriptor,
} from "react-intl";
import {
  isLocalModelActionable,
  type LocalModelPresentation,
} from "../../../utils/local-model-presentation";
import type { ModelFit } from "../../../utils/model-recommendation.utils";
import { cssTransition } from "../../../styles/motion";
import { RADIUS_PILL } from "../../../styles/radii";
import { selectedOutlineSx } from "../../../styles/selection";
import { visuallyHidden } from "../../../styles/a11y";
import { formatBytes } from "../../../utils/format-bytes.utils";
import type { LocalWhisperModel } from "../../../utils/local-transcription.utils";
import {
  formatModelSize,
  type LocalModelCatalogueEntry,
} from "./model-catalogue";
import { ModelMark } from "./ModelMarks";
import { ModelProgressRing } from "./ModelProgressRing";
import { ModelScale, SCALE_BAR_WIDTH, SCALE_LABEL_GAP } from "./ModelScale";

/**
 * The row draws two facts around the name and one control column: a card tall
 * enough for the name over its purpose, a 30px action, and fixed comparison and
 * control columns so the scales, the state and the action sit at one x down the
 * whole catalogue. Every number below is the board's own, measured on it: a
 * 713 px row with a 28 x 28 mark inset 15, a name at 58, a 30 px action pill
 * inset 16, and a corner curve of 21.
 */
const ROW_MARK_SIZE = 28;
const ROW_HEIGHT = 62;
const ROW_RADIUS = 21;
/** The board's 13 px name cap height, which is 18 px of type. */
const NAME_FONT_SIZE = 18;
/** The percentage inside a transfer pill, sized to the pill's 30 px height. */
const TRANSFER_PERCENT_FONT_SIZE = 12.5;
const ACTION_HEIGHT = 30;
/**
 * The state or size column. It holds the longest state the row prints,
 * "Downloading...", so no state word is cut short and the size keeps the same
 * x on every row.
 */
const SIZE_SLOT_WIDTH = 85;
const CONTROLS_GAP = 9;
/** A pill's floor, and the width a row reserves while it has no action. */
const ACTION_PILL_MIN_WIDTH = 75;
const ACTION_SLOT_WIDTH = 75;
/** The state slot, its gap and the action, so one right edge runs down the list. */
const CONTROLS_COLUMN_WIDTH =
  SIZE_SLOT_WIDTH + CONTROLS_GAP + ACTION_SLOT_WIDTH;
/** The same column with room to spare, so a longer state word is not cut. */
const CONTROLS_COLUMN_TRACK = `minmax(${CONTROLS_COLUMN_WIDTH}px, auto)`;
/**
 * The two scales. Each label is sized to its own word at the caption size and
 * sits 8 px from its bar; the 12 px between the two columns is wider than that,
 * so the pairs stay legible as pairs.
 */
const SPEED_LABEL_WIDTH = 37;
const ACCURACY_LABEL_WIDTH = 54;
const SCALES_GAP = 12;
const COMPARISON_COLUMN_WIDTH =
  SPEED_LABEL_WIDTH +
  SCALE_LABEL_GAP +
  SCALE_BAR_WIDTH +
  SCALES_GAP +
  ACCURACY_LABEL_WIDTH +
  SCALE_LABEL_GAP +
  SCALE_BAR_WIDTH;
/**
 * Every anchor below is a distance from the row's right padding: the action
 * slot, its gap to the state slot, and the 9 px grid gap before the scales.
 */
const COMPARISON_TRAILING_GAP = 0;
const ROW_COLUMN_GAP = "9px";
/**
 * The board insets the mark and the pill 15 px from the row edge. The border
 * carries one of those pixels, so the padding is the remainder.
 */
const ROW_PADDING_LEFT = "14px";
const ROW_PADDING_RIGHT = "15px";
/**
 * The board leaves 15 px between the mark and the name, 6 more than the grid
 * gap, so the mark's track carries the difference.
 */
const MARK_TRACK_WIDTH = ROW_MARK_SIZE + 6;

/**
 * The keyboard ring for the row's controls, drawn by the select button on the
 * identity block and by each action pill beside it. It keys on the native
 * pseudo-class so a plain button and an MUI Button draw the same ring, and it
 * draws in the chrome accent because the ring sits outside the control, where
 * a filled pill's `currentColor` would be the ink of its own fill.
 */
const rowFocusRingSx = {
  "&:focus-visible": {
    outline: "2px solid",
    outlineColor: "var(--app-focus-ring)",
    outlineOffset: 2,
  },
} as const;

/** The pill every row action uses, so the four states cannot drift apart. */
const actionPillSx = {
  ...rowFocusRingSx,
  borderRadius: RADIUS_PILL,
  minWidth: ACTION_PILL_MIN_WIDTH,
  px: "6px",
  height: ACTION_HEIGHT,
  typography: "labelSmall",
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
      // Caption line height is 23.25 px, and a button keeps it, so the
      // disclosure would stand a third taller than the 13 px text beside it and
      // grow the 62 px row. Matches the note line's own 1.3.
      lineHeight: 1.3,
      minHeight: 0,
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
  recovery,
}: {
  message: string | null;
  id: string;
  open: boolean;
  recovery: React.ReactNode;
}) =>
  message ? (
    <Collapse in={open}>
      <Box>
        <Typography
          id={id}
          component="pre"
          variant="caption"
          sx={{
            m: 0,
            maxHeight: 120,
            overflow: "auto",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            color: "text.secondary",
          }}
        >
          {message}
        </Typography>
        {recovery}
      </Box>
    </Collapse>
  ) : (
    // Nothing to disclose, so the recovery stands on its own rather than
    // waiting behind a Details toggle that has no text to open.
    <Box>{recovery}</Box>
  );

/**
 * The failure area under the row. It renders nothing when the failure has no
 * text and no recovery to offer, which keeps an empty padded box off the row.
 */
const ModelFailureArea = ({
  presentation,
  failure,
  id,
  open,
  actionContext,
}: {
  presentation: LocalModelPresentation;
  failure: { message: string | null } | null;
  id: string;
  open: boolean;
  actionContext: ActionContext;
}) => {
  if (!failure) {
    return null;
  }
  const recovery =
    presentation.kind === "validation-failed" &&
    !presentation.runtimeUnavailable ? (
      <RecoverableDownload {...actionContext} />
    ) : null;
  if (!failure.message && !recovery) {
    return null;
  }
  return (
    <Box sx={{ color: "text.secondary", pl: 6 }}>
      <ModelFailureMessage
        message={failure.message}
        id={id}
        open={open}
        recovery={recovery}
      />
    </Box>
  );
};

/**
 * The two labels the state table cannot hold, because which one applies depends
 * on whether the runtime itself refused the model.
 */
const RUNTIME_UNAVAILABLE_LABEL = defineMessage({
  defaultMessage: "Won't run",
});
const CHECK_FAILED_LABEL = defineMessage({ defaultMessage: "Check failed" });

/**
 * The one line that stands where the file size stands: the transfer and install
 * state of a row. A row prints either its size or its state, never both, which
 * is what keeps the right column one width in every state.
 *
 * The words live in one table because two readers print them: the column a
 * sighted user reads and the live region a screen reader hears when the state
 * changes.
 *
 * `pending` has no word on purpose, because the pill beside it already says
 * "Starting" until a fraction arrives.
 */
const STATE_LABEL: Partial<
  Record<LocalModelPresentation["kind"], MessageDescriptor>
> = {
  unknown: defineMessage({ defaultMessage: "Checking" }),
  verifying: defineMessage({ defaultMessage: "Verifying" }),
  downloading: defineMessage({ defaultMessage: "Downloading..." }),
  paused: defineMessage({ defaultMessage: "Paused" }),
  deleting: defineMessage({ defaultMessage: "Deleting..." }),
  "download-failed": defineMessage({ defaultMessage: "Failed" }),
  unchecked: defineMessage({ defaultMessage: "Unchecked" }),
  ready: defineMessage({ defaultMessage: "Downloaded" }),
};

const stateLabel = (
  presentation: LocalModelPresentation,
): MessageDescriptor | null => {
  if (presentation.kind === "validation-failed") {
    return presentation.runtimeUnavailable
      ? RUNTIME_UNAVAILABLE_LABEL
      : CHECK_FAILED_LABEL;
  }
  return STATE_LABEL[presentation.kind] ?? null;
};

const rowStateText = (
  presentation: LocalModelPresentation,
): React.ReactNode | null => {
  const label = stateLabel(presentation);
  return label ? <FormattedMessage {...label} /> : null;
};

/**
 * The sentence a row prints when this machine is a poor fit for the model. It
 * replaces the catalogue blurb in the same line rather than sitting behind a
 * glyph, because it is the one fact that differs between two people reading the
 * same list.
 */
const FIT_NOTE: Record<"caution" | "discouraged", MessageDescriptor> = {
  caution: defineMessage({
    defaultMessage: "May be slow on this device",
  }),
  discouraged: defineMessage({
    defaultMessage: "Too heavy for this device",
  }),
};

const fitNote = (fit: ModelFit | null): MessageDescriptor | null => {
  if (fit?.level === "caution" || fit?.level === "discouraged") {
    return FIT_NOTE[fit.level];
  }
  return null;
};

const renderDownloadLabel = (
  kind: LocalModelPresentation["kind"],
): React.ReactNode => {
  if (kind === "download-failed") {
    return <FormattedMessage defaultMessage="Retry" />;
  }
  return <FormattedMessage defaultMessage="Download" />;
};

/**
 * The failure a row carries, whether or not the backend recorded a reason. The
 * recovery lives with it, so a model that will not load with no error text
 * still offers the re-download that can replace it.
 */
const failureDetail = (
  presentation: LocalModelPresentation,
): { message: string | null } | null => {
  if (presentation.kind === "download-failed") {
    return { message: presentation.message };
  }
  if (presentation.kind === "validation-failed") {
    return { message: presentation.message };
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

/**
 * The board paints Delete in the error fill with a chalk label. On this scheme's
 * `error.main` that label reaches 3.26:1 at 12px, so the row uses the darker
 * step, which reaches 4.98:1 and holds on hover.
 */
const deletePillSx = (theme: Theme) => ({
  ...actionPillSx,
  ...theme.applyStyles("dark", {
    backgroundColor: theme.vars.palette.error.dark,
    "&:hover": { backgroundColor: theme.vars.palette.error.dark },
  }),
});

const deleteAction = ({ entry, onDelete, intl }: ActionContext) => {
  const label = intl.formatMessage(
    { defaultMessage: "Delete {model}" },
    { model: intl.formatMessage(entry.name) },
  );
  return (
    <Button
      size="small"
      variant="contained"
      color="error"
      aria-label={label}
      onClick={() => onDelete(entry.id)}
      startIcon={<Trash2 size={18} strokeWidth={1.9} aria-hidden="true" />}
      sx={deletePillSx}
    >
      <FormattedMessage defaultMessage="Delete" />
    </Button>
  );
};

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
  const formattedPercent =
    percent == null
      ? null
      : intl.formatNumber(percent / 100, { style: "percent" });
  const model = intl.formatMessage(entry.name);
  const label =
    formattedPercent == null
      ? intl.formatMessage(
          { defaultMessage: "Download options for {model}, starting" },
          { model },
        )
      : intl.formatMessage(
          { defaultMessage: "Download options for {model}, {percent} done" },
          { model, percent: formattedPercent },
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
            minWidth: ACTION_PILL_MIN_WIDTH,
            px: "8px",
            borderRadius: RADIUS_PILL,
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
              fontSize: TRANSFER_PERCENT_FONT_SIZE,
              fontWeight: 600,
              lineHeight: 1,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {formattedPercent ?? <FormattedMessage defaultMessage="Starting" />}
          </Typography>
        </ButtonBase>
      </Tooltip>
      <Menu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={close}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        {progress?.totalBytes != null ? (
          <MenuItem disabled sx={{ typography: "caption" }}>
            <FormattedMessage
              defaultMessage="Downloaded {done} of {total}"
              values={{
                done: formatBytes(progress.downloadedBytes),
                total: formatBytes(progress.totalBytes),
              }}
            />
          </MenuItem>
        ) : null}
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

/**
 * The recovery for a model that is on disk but will not load: download it
 * again, printed beside the error it answers rather than as a second pill.
 */
const RecoverableDownload = ({ entry, onDownload }: ActionContext) => (
  <Box>
    <Button
      size="small"
      variant="text"
      color="inherit"
      onClick={() => onDownload(entry.id)}
      sx={{
        minWidth: 0,
        p: 0,
        typography: "caption",
        color: "text.secondary",
        textDecoration: "underline",
        textUnderlineOffset: "2px",
        "&:hover": { bgcolor: "transparent", color: "text.primary" },
        ...rowFocusRingSx,
      }}
    >
      <FormattedMessage defaultMessage="Download again" />
    </Button>
  </Box>
);

const installedActions = (ctx: ActionContext): React.ReactNode => {
  switch (ctx.presentation.kind) {
    case "not-installed":
    case "download-failed":
      return downloadAction(ctx);
    case "ready":
    case "unchecked":
    case "validation-failed":
      // A model that is on disk and will not load keeps one pill. Retrying is
      // the recovery that answers the failure, so it sits in the failure block
      // beside the error instead of crowding a second pill into the column.
      return deleteAction(ctx);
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
    /** The board rings the active model and nothing else. */
    emphasised: presentation.kind === "ready" && presentation.active,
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
  label?: React.ReactNode;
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
    {label ? (
      <Box component="span" sx={visuallyHidden}>
        {label}
      </Box>
    ) : null}
  </Box>
);

/**
 * The name line: the model, and the glyphs that mark a fact about it. The
 * machine-fit warning and the selected check carry a word beneath them, so
 * their glyphs are decoration; a crown has no word anywhere, so it keeps one
 * only a screen reader can hear.
 */
const ModelNameLine = ({
  name,
  recommended,
  selected,
  hasNote,
  fitLevel,
}: {
  name: string;
  recommended: boolean;
  selected: boolean;
  hasNote: boolean;
  fitLevel: ModelFit["level"] | undefined;
}) => (
  <Stack
    direction="row"
    useFlexGap
    sx={{ alignItems: "center", gap: "6px", flexWrap: "nowrap", minWidth: 0 }}
  >
    <Typography
      component="span"
      variant="titleMedium"
      sx={{
        flex: "0 1 auto",
        minWidth: 0,
        fontSize: NAME_FONT_SIZE,
        lineHeight: 1.2,
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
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
    {hasNote && (
      <RowBadge
        ink={fitLevel === "discouraged" ? "error.main" : warningInk}
        label={null}
      >
        <TriangleAlert size={16} strokeWidth={1.9} aria-hidden="true" />
      </RowBadge>
    )}
    {selected && (
      <RowBadge
        ink="text.primary"
        label={<FormattedMessage defaultMessage="Selected" />}
      >
        <Check size={16} strokeWidth={1.9} aria-hidden="true" />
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
  noteText,
  recommended,
  selected,
  hasNote,
  fitLevel,
  selectable,
  selectLabel,
  onSelect,
  trailing,
}: {
  name: string;
  description: string;
  /** A fact about this machine, printed in place of the catalogue blurb. */
  noteText: string | null;
  recommended: boolean;
  selected: boolean;
  hasNote: boolean;
  fitLevel: ModelFit["level"] | undefined;
  selectable: boolean;
  selectLabel: string;
  onSelect: () => void;
  trailing?: React.ReactNode;
}) => {
  // The machine fits fewer models than the catalogue lists, so a warning about
  // this device outranks the blurb the catalogue repeats on every row. The
  // description stays searchable either way.
  const line = noteText ?? description;
  const content = (
    <Stack spacing="2px" sx={{ minWidth: 0 }}>
      <ModelNameLine
        name={name}
        recommended={recommended}
        selected={selected}
        hasNote={hasNote}
        fitLevel={fitLevel}
      />
      <Stack
        direction="row"
        useFlexGap
        spacing="6px"
        sx={{ alignItems: "baseline", minWidth: 0 }}
      >
        <Typography
          variant="bodySmall"
          component="p"
          sx={{
            m: 0,
            minWidth: 0,
            color: noteText ? "inherit" : "text.secondary",
            lineHeight: 1.3,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {line}
        </Typography>
        {trailing ? (
          // Flex, not the default block: a block wrapper inherits the line
          // box and stands 23.25 px tall around a 17 px control, which is
          // what pushed failure rows 3 px past every other row.
          <Box sx={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
            {trailing}
          </Box>
        ) : null}
      </Stack>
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
        borderRadius: RADIUS_PILL,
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
  borderRadius: `${ROW_RADIUS}px`,
  minHeight: compact ? 0 : ROW_HEIGHT,
  containerType: "inline-size" as const,
  pl: ROW_PADDING_LEFT,
  pr: ROW_PADDING_RIGHT,
  py: "8px",
  transition: cssTransition("background-color"),
  "&:hover": { backgroundColor: "action.hover" },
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
          width: "auto",
          minWidth: SIZE_SLOT_WIDTH,
          maxWidth: 132,
          flexShrink: 0,
          color: "text.primary",
          whiteSpace: "nowrap",
          fontVariantNumeric: "tabular-nums",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        <Typography
          component="span"
          variant="caption"
          sx={{ lineHeight: 1, color: "inherit", minWidth: 0 }}
        >
          {state}
        </Typography>
        {showSize && (
          <>
            <Download size={16} strokeWidth={1.9} aria-hidden="true" />
            <Typography
              component="span"
              variant="caption"
              sx={{ lineHeight: 1 }}
            >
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
        <Box sx={{ width: ACTION_SLOT_WIDTH, flexShrink: 0 }} />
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
  const failure = failureDetail(presentation);
  const showFailureToggle = Boolean(failure?.message) && !selectable;
  const note = fitNote(fit);
  const noteText = note ? intl.formatMessage(note) : null;

  return (
    <Box
      sx={{
        display: "grid",
        alignItems: "center",
        columnGap: ROW_COLUMN_GAP,
        gridTemplateColumns: `${MARK_TRACK_WIDTH}px minmax(0, 1fr) ${CONTROLS_COLUMN_TRACK}`,
        ...(compact
          ? null
          : {
              "@container (min-width: 660px)": {
                gridTemplateColumns: `${MARK_TRACK_WIDTH}px minmax(0, 1fr) ${COMPARISON_COLUMN_WIDTH + COMPARISON_TRAILING_GAP}px ${CONTROLS_COLUMN_TRACK}`,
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
        noteText={noteText}
        recommended={recommended}
        selected={selected}
        hasNote={noteText !== null}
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

/**
 * What a screen reader hears while a row works and when the work lands.
 *
 * Progress is bucketed to ten percent steps so a tick does not become a stream
 * of interruptions. A row that has not worked stays silent, because the first
 * status read moves every row from Checking to its stored state at once, and
 * ten announcements in one breath is noise rather than information.
 */
const useRowAnnouncement = (
  presentation: LocalModelPresentation,
  intl: ReturnType<typeof useIntl>,
): string | null => {
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const sawWork = useRef(false);
  const kind = presentation.kind;
  const percent =
    kind === "downloading" || kind === "paused"
      ? (presentation.progress?.percent ?? null)
      : null;
  const bucket = percent == null ? null : Math.round(percent / 10) * 10;
  const label = stateLabel(presentation);
  const word = label ? intl.formatMessage(label) : null;

  useEffect(() => {
    // Verification belongs to the transfer that preceded it, and a delete is
    // the same kind of short-lived work, so both speak and neither counts as
    // the row's resting state.
    const active =
      kind === "pending" ||
      kind === "downloading" ||
      kind === "paused" ||
      kind === "deleting" ||
      kind === "verifying";
    if (active) {
      sawWork.current = true;
      setAnnouncement(
        word && bucket != null
          ? `${word} ${intl.formatNumber(bucket / 100, { style: "percent" })}`
          : word,
      );
      return;
    }
    if (!sawWork.current) {
      return;
    }
    sawWork.current = false;
    setAnnouncement(word);
  }, [kind, bucket, word, intl]);

  return announcement;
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
  const failure = failureDetail(presentation);
  const { emphasised, busy } = rowFlags(presentation);
  const announcement = useRowAnnouncement(presentation, intl);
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
    <>
      <Box
        data-model-row={entry.id}
        data-model-state={presentation.kind}
        aria-busy={busy || undefined}
        sx={rowFrameSx(emphasised, compact)}
      >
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
        <ModelFailureArea
          presentation={presentation}
          failure={failure}
          id={detailsId}
          open={failureOpen}
          actionContext={actionContext}
        />
      </Box>
      {/* aria-busy defers every change inside the row, so the announcement
          has to sit beside it rather than under it. */}
      <Box component="span" sx={visuallyHidden} aria-live="polite">
        {announcement}
      </Box>
    </>
  );
};
