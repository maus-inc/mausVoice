import { Box, Button, Chip, Divider, Stack, Typography } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import type { SystemStyleObject } from "@mui/system";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIntl } from "react-intl";
import { isEditableTarget, useContextMenu } from "../common/ContextMenu";
import { ink, onDark } from "../../styles/palette";
import { cssTransition, duration } from "../../styles/motion";
import { useAppStore } from "../../store";
import {
  selectIsRetranscribing,
  selectTranscription,
} from "./transcription-selectors";
import { openTranscriptionDetailsDialog } from "../../actions/transcriptions.actions";
import { formatShortTime } from "../../utils/date.utils";
import { TypographyWithMore } from "../common/TypographyWithMore";
import { AudioPlayerPill } from "./AudioPlayerPill";
import {
  TranscriptionOptionsMenu,
  useTranscriptionMenuItems,
} from "./TranscriptionOptionsMenu";
import {
  transcriptionCardSx,
  transcriptionDetailsTriggerSx,
  transcriptionDividerSx,
  transcriptClickLayerSx,
} from "./transcription-card.styles";

export type TranscriptionRowProps = {
  id: string;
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

const footerExpandSx = (theme: Theme): SystemStyleObject<Theme> => ({
  position: "relative",
  zIndex: 3,
  textTransform: "none",
  minWidth: 0,
  minHeight: 24,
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
      <Box
        sx={{
          position: "relative",
          zIndex: 3,
          display: "flex",
          alignItems: "center",
          flex: "0 1 236px",
          maxWidth: 236,
          minWidth: 0,
        }}
      >
        <AudioPlayerPill
          transcriptionId={id}
          durationMs={durationMs}
          disabled={isRetranscribing}
        />
      </Box>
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
      <Box sx={{ position: "relative", zIndex: 3, display: "inline-flex" }}>
        <TranscriptionOptionsMenu
          items={optionsItems}
          quickActions={quickActions}
          onOpenChange={onOpenChange}
        />
      </Box>
    </Box>
  </Stack>
);

/**
 * One focusable, native activation target for opening a row's details.
 *
 * Positioned over the card's non-action area as a sibling of every control
 * inside the card. Focusing itself on click makes sure MUI Dialog's focus trap
 * returns focus to this row's control when the dialog closes. `contextLabel`
 * appends the row's own date and time so assistive tech can tell rows apart.
 */
const CardDetailsTrigger = ({
  id,
  contextLabel,
}: {
  id: string;
  contextLabel?: string;
}) => {
  const intl = useIntl();
  const handleOpenDetails = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.currentTarget.focus({ preventScroll: true });
      openTranscriptionDetailsDialog(id);
    },
    [id],
  );
  const label = intl.formatMessage({ defaultMessage: "Transcription Details" });

  return (
    <Box
      component="button"
      type="button"
      data-details-trigger="true"
      aria-label={contextLabel ? `${label}: ${contextLabel}` : label}
      onClick={handleOpenDetails}
      sx={transcriptionDetailsTriggerSx}
    />
  );
};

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

  // The transcript layer sits above the details trigger so pointer drags stay
  // selectable. Only a plain click (no live selection) forwards to the one
  // native trigger, keeping a single activation path for opening details.
  // Forwarding waits out the double-click window and re-checks the selection
  // so click-to-open never steals a double-click word selection. Any later
  // pointer press or key cancels a pending forward, so a stale timer cannot
  // reopen details over Copy, Options or another row's own activation.
  const transcriptForwardTimer = useRef<number | null>(null);
  const transcriptForwardGuards = useRef<
    Array<{ type: string; fn: EventListener }>
  >([]);
  const cancelTranscriptForward = useCallback(() => {
    if (transcriptForwardTimer.current !== null) {
      window.clearTimeout(transcriptForwardTimer.current);
      transcriptForwardTimer.current = null;
    }
    for (const guard of transcriptForwardGuards.current) {
      document.removeEventListener(guard.type, guard.fn, true);
    }
    transcriptForwardGuards.current = [];
  }, []);
  useEffect(() => cancelTranscriptForward, [cancelTranscriptForward]);
  const handleTranscriptClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      const layer = event.currentTarget;
      cancelTranscriptForward();
      const onSupersedingInteraction = () => cancelTranscriptForward();
      for (const type of ["pointerdown", "keydown"]) {
        document.addEventListener(type, onSupersedingInteraction, true);
        transcriptForwardGuards.current.push({
          type,
          fn: onSupersedingInteraction,
        });
      }
      transcriptForwardTimer.current = window.setTimeout(() => {
        transcriptForwardTimer.current = null;
        for (const guard of transcriptForwardGuards.current) {
          document.removeEventListener(guard.type, guard.fn, true);
        }
        transcriptForwardGuards.current = [];
        const current = window.getSelection();
        if (current && !current.isCollapsed) return;
        layer
          .closest("[data-transcription-row]")
          ?.querySelector<HTMLButtonElement>("button[data-details-trigger]")
          ?.click();
      }, 300);
    },
    [cancelTranscriptForward],
  );

  const detailsContext = [dateLabel, timeLabel].filter(Boolean).join(" ");

  return (
    <Box
      component="div"
      data-transcription-row={id}
      onContextMenu={handleContextMenu}
    >
      <Box
        data-menu-open={menuOpen ? "true" : undefined}
        sx={transcriptionCardSx}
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
        <Box sx={transcriptClickLayerSx} onClick={handleTranscriptClick}>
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
        </Box>
        <TranscriptFooter
          dateLabel={dateLabel}
          isRemoteTranscript={isRemoteTranscript}
          isSentToRemote={isSentToRemote}
          transcriptOverflowing={transcriptOverflowing}
          transcriptExpanded={transcriptExpanded}
          onToggleExpanded={handleToggleExpanded}
          intl={intl}
        />
        <CardDetailsTrigger
          id={id}
          contextLabel={detailsContext || undefined}
        />
      </Box>
      <Divider sx={transcriptionDividerSx} />
      {ctxMenu.renderMenu()}
    </Box>
  );
};
