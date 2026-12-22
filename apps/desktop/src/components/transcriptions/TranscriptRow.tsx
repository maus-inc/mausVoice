import {
  Box,
  Button,
  ButtonBase,
  Chip,
  Divider,
  Stack,
  Typography,
} from "@mui/material";
import type { Theme } from "@mui/material/styles";
import { useCallback, useMemo, useState } from "react";
import { useIntl } from "react-intl";
import { openTranscriptionDetailsDialog } from "../../actions/transcriptions.actions";
import { isEditableTarget, useContextMenu } from "../common/ContextMenu";
import { ink, onDark } from "../../styles/palette";
import { cssTransition, duration } from "../../styles/motion";
import { useAppStore } from "../../store";
import {
  selectIsRetranscribing,
  selectTranscription,
} from "./transcription-selectors";
import { formatShortTime } from "../../utils/date.utils";
import { TypographyWithMore } from "../common/TypographyWithMore";
import { AudioPlayerPill } from "./AudioPlayerPill";
import {
  TranscriptionOptionsMenu,
  useTranscriptionMenuItems,
} from "./TranscriptionOptionsMenu";
import {
  transcriptionCardSx,
  transcriptionDividerSx,
} from "./transcription-card.styles";

export type TranscriptionRowProps = {
  id: string;
};

/**
 * Controls inside the card keep their own actions: a click that starts on
 * one of them (the player and its scrub slider, quick actions, the options
 * trigger, the expand toggle) must never also activate the card beneath
 * it. The transcript activator carries `role="button"` and contains only
 * text, so that one interactive match still counts as card activation.
 */
const INTERACTIVE_DESCENDANT_SELECTOR =
  'button, a, input, select, textarea, [contenteditable], [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="slider"], [role="textbox"], [role="combobox"], [role="searchbox"], [role="spinbutton"]';

const isCardActivationTarget = (
  target: EventTarget | null,
  currentTarget: HTMLElement,
): boolean => {
  if (!(target instanceof Element)) {
    return false;
  }
  const hit = target.closest(INTERACTIVE_DESCENDANT_SELECTOR);
  return hit === null || hit === currentTarget;
};

const resolveTimeAndDate = (
  intl: ReturnType<typeof useIntl>,
  createdAt: string | undefined,
): { timeLabel: string; dateLabel: string } => {
  if (!createdAt) return { timeLabel: "", dateLabel: "" };
  const parsed = new Date(createdAt);
  if (Number.isNaN(parsed.valueOf())) {
    return { timeLabel: "", dateLabel: "" };
  }
  return {
    timeLabel: formatShortTime(intl, createdAt),
    dateLabel: intl.formatDate(parsed, { dateStyle: "medium" }),
  };
};

const StatusChips = ({
  isRemoteTranscript,
  isSentToRemote,
  intl,
}: {
  isRemoteTranscript: boolean;
  isSentToRemote: boolean;
  intl: ReturnType<typeof useIntl>;
}) => {
  const chips = [
    ...(isRemoteTranscript
      ? [
          {
            id: "remote",
            label: intl.formatMessage({ defaultMessage: "Remote" }),
          },
        ]
      : []),
    ...(isSentToRemote
      ? [
          {
            id: "sent",
            label: intl.formatMessage({ defaultMessage: "Sent" }),
          },
        ]
      : []),
  ];
  if (chips.length === 0) {
    return null;
  }
  return (
    <>
      {chips.map(({ id, label }) => (
        <Chip
          key={id}
          size="small"
          variant="outlined"
          label={label}
          sx={{
            height: 24,
            fontSize: 11.5,
            fontWeight: 600,
            letterSpacing: "0.02em",
          }}
        />
      ))}
    </>
  );
};

const footerExpandSx = (theme: Theme) => ({
  textTransform: "none",
  minWidth: 0,
  minHeight: 20,
  py: 0,
  px: 0.5,
  fontSize: 12,
  fontWeight: theme.typography.fontWeightMedium,
  color: ink(0.62),
  textDecoration: "underline",
  textDecorationColor: "transparent",
  textUnderlineOffset: 3,
  transition: `${cssTransition("color")}, ${cssTransition("text-decoration-color")}, ${cssTransition("transform", duration.instant)}`,
  "&:hover": {
    color: ink(0.9),
    textDecorationColor: "currentColor",
  },
  "&:active": {
    transform: "scale(0.97)",
  },
  "&.Mui-focusVisible": {
    outline: "2px solid",
    outlineColor: theme.vars?.palette.chrome,
    outlineOffset: "2px",
  },
  ...theme.applyStyles("dark", {
    color: onDark(0.6),
    "&:hover": {
      color: onDark(0.95),
    },
  }),
});

const TranscriptFooter = ({
  dateLabel,
  isRemoteTranscript,
  isSentToRemote,
  transcriptOverflowing,
  transcriptExpanded,
  onToggleExpanded,
  intl,
}: {
  dateLabel: string;
  isRemoteTranscript: boolean;
  isSentToRemote: boolean;
  transcriptOverflowing: boolean;
  transcriptExpanded: boolean;
  onToggleExpanded: () => void;
  intl: ReturnType<typeof useIntl>;
}) => (
  <Stack
    direction="row"
    sx={{
      alignItems: "center",
      mt: 0.75,
      flexWrap: "wrap",
      rowGap: 0.5,
      columnGap: 1.5,
    }}
  >
    {dateLabel ? (
      <Typography
        component="span"
        sx={(theme) => ({
          fontSize: 12,
          lineHeight: 1.4,
          whiteSpace: "nowrap",
          color: ink(0.62),
          ...theme.applyStyles("dark", {
            color: onDark(0.54),
          }),
        })}
      >
        {dateLabel}
      </Typography>
    ) : null}
    <Stack
      direction="row"
      spacing={0.75}
      sx={{ alignItems: "center", marginLeft: "auto" }}
    >
      <StatusChips
        isRemoteTranscript={isRemoteTranscript}
        isSentToRemote={isSentToRemote}
        intl={intl}
      />
      {transcriptOverflowing ? (
        <Button
          variant="text"
          size="small"
          onClick={onToggleExpanded}
          sx={footerExpandSx}
        >
          {transcriptExpanded
            ? intl.formatMessage({ defaultMessage: "Show less" })
            : intl.formatMessage({ defaultMessage: "Show more" })}
        </Button>
      ) : null}
    </Stack>
  </Stack>
);

const TranscriptHeader = ({
  id,
  timeLabel,
  hasAudio,
  durationMs,
  isRetranscribing,
  optionsItems,
  quickActions,
  onOpenChange,
}: {
  id: string;
  timeLabel: string;
  hasAudio: boolean;
  durationMs?: number | null;
  isRetranscribing: boolean;
  optionsItems: ReturnType<typeof useTranscriptionMenuItems>["optionsItems"];
  quickActions: ReturnType<typeof useTranscriptionMenuItems>["quickActions"];
  onOpenChange: (isOpen: boolean) => void;
}) => (
  <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: "center" }}>
    <Box
      sx={{
        flex: "1 1 0px",
        minWidth: "max-content",
        display: "flex",
        alignItems: "center",
      }}
    >
      <Typography
        component="span"
        sx={(theme) => ({
          fontSize: 12,
          lineHeight: 1,
          fontWeight: theme.typography.fontWeightMedium,
          fontFeatureSettings: '"tnum"',
          whiteSpace: "nowrap",
          flexShrink: 0,
          color: ink(0.62),
          ...theme.applyStyles("dark", {
            color: onDark(0.66),
          }),
        })}
      >
        {timeLabel}
      </Typography>
    </Box>
    {hasAudio ? (
      <AudioPlayerPill
        transcriptionId={id}
        durationMs={durationMs}
        disabled={isRetranscribing}
      />
    ) : null}
    <Box
      sx={{
        flex: "1 1 0px",
        minWidth: "max-content",
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-end",
      }}
    >
      <TranscriptionOptionsMenu
        items={optionsItems}
        quickActions={quickActions}
        onOpenChange={onOpenChange}
      />
    </Box>
  </Stack>
);

export const TranscriptionRow = ({ id }: TranscriptionRowProps) => {
  const intl = useIntl();
  const transcription = useAppStore(selectTranscription(id));

  const isRetranscribing = useAppStore(selectIsRetranscribing(id));
  const audioSnapshot = transcription?.audio;
  const isRemoteTranscript = transcription?.remoteStatus === "received";
  const isSentToRemote = transcription?.remoteStatus === "sent";

  const { optionsItems, contextMenuItems, quickActions } =
    useTranscriptionMenuItems(id);
  const ctxMenu = useContextMenu();
  const [menuOpen, setMenuOpen] = useState(false);
  const [transcriptExpanded, setTranscriptExpanded] = useState(false);
  const [transcriptOverflowing, setTranscriptOverflowing] = useState(false);

  const createdAt = transcription?.createdAt;
  const { timeLabel, dateLabel } = useMemo(
    () => resolveTimeAndDate(intl, createdAt),
    [createdAt, intl],
  );

  const handleContextMenu = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      // Yield right-clicks on editable text to the provider's clipboard menu.
      if (isEditableTarget(event.target)) return;
      ctxMenu.handleContextMenu(event.nativeEvent, contextMenuItems);
    },
    [ctxMenu, contextMenuItems],
  );

  const handleToggleExpanded = useCallback(() => {
    setTranscriptExpanded((value) => !value);
  }, []);

  // A click while the options menu is open dismisses the menu first;
  // opening details too would bury the state the person picked from.
  const openDetails = useCallback(() => {
    if (menuOpen) {
      return;
    }
    openTranscriptionDetailsDialog(id);
  }, [id, menuOpen]);

  const handleCardClick = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (!isCardActivationTarget(event.target, event.currentTarget)) {
        return;
      }
      openDetails();
    },
    [openDetails],
  );

  const handleDetailsClick = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      event.stopPropagation();
      openDetails();
    },
    [openDetails],
  );

  const handleDetailsKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      // Only the activator's own focus activates it; Enter/Space on an
      // inner control belongs to that control's native activation.
      if (event.target !== event.currentTarget) {
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openDetails();
      }
    },
    [openDetails],
  );

  const transcriptPreview = transcription?.transcript?.trim().slice(0, 80);
  const detailsLabel = transcriptPreview
    ? intl.formatMessage(
        {
          defaultMessage:
            "Open transcription details from {date} at {time}: {preview}",
        },
        { date: dateLabel, time: timeLabel, preview: transcriptPreview },
      )
    : intl.formatMessage({ defaultMessage: "Open transcription details" });

  return (
    <Box
      component="div"
      data-transcription-row={id}
      onContextMenu={handleContextMenu}
    >
      <Box
        data-menu-open={menuOpen ? "true" : undefined}
        onClick={handleCardClick}
        sx={[transcriptionCardSx, { cursor: "pointer" }]}
      >
        <TranscriptHeader
          id={id}
          timeLabel={timeLabel}
          hasAudio={Boolean(audioSnapshot)}
          durationMs={audioSnapshot?.durationMs}
          isRetranscribing={isRetranscribing}
          optionsItems={optionsItems}
          quickActions={quickActions}
          onOpenChange={setMenuOpen}
        />
        <ButtonBase
          component="span"
          role="button"
          tabIndex={0}
          aria-label={detailsLabel}
          onClick={handleDetailsClick}
          onKeyDown={handleDetailsKeyDown}
          sx={(theme) => ({
            display: "block",
            width: "100%",
            textAlign: "left",
            borderRadius: 0.5,
            "&:focus-visible": {
              outline: "2px solid",
              outlineColor: theme.vars?.palette.chrome,
              outlineOffset: 2,
            },
          })}
        >
          <TypographyWithMore
            variant="body2"
            color="text.primary"
            maxLines={3}
            expanded={transcriptExpanded}
            onExpandedChange={setTranscriptExpanded}
            onOverflowChange={setTranscriptOverflowing}
            hideToggle
            sx={{ mt: 0.75, lineHeight: 1.36 }}
          >
            {transcription?.transcript}
          </TypographyWithMore>
        </ButtonBase>
        <TranscriptFooter
          dateLabel={dateLabel}
          isRemoteTranscript={isRemoteTranscript}
          isSentToRemote={isSentToRemote}
          transcriptOverflowing={transcriptOverflowing}
          transcriptExpanded={transcriptExpanded}
          onToggleExpanded={handleToggleExpanded}
          intl={intl}
        />
      </Box>
      <Divider sx={transcriptionDividerSx} />
      {ctxMenu.renderMenu()}
    </Box>
  );
};
