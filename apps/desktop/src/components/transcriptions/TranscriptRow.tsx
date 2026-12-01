import { Box, Chip, Stack, Typography } from "@mui/material";
import { Calendar } from "lucide-react";
import { getRec } from "@maus-inc/utilities";
import { useCallback, useMemo } from "react";
import { useIntl } from "react-intl";
import { isEditableTarget, useContextMenu } from "../common/ContextMenu";
import { useAppStore } from "../../store";
import { formatShortTime } from "../../utils/date.utils";
import { TypographyWithMore } from "../common/TypographyWithMore";
import { AudioPlayerPill } from "./AudioPlayerPill";
import {
  TranscriptionOptionsMenu,
  useTranscriptionMenuItems,
} from "./TranscriptionOptionsMenu";
import { transcriptionCardSx } from "./transcription-card.styles";

export type TranscriptionRowProps = {
  id: string;
};

export const TranscriptionRow = ({ id }: TranscriptionRowProps) => {
  const intl = useIntl();
  const transcription = useAppStore((state) =>
    getRec(state.transcriptionById, id),
  );

  const isRetranscribing = useAppStore((state) =>
    state.transcriptions.retranscribingIds.includes(id),
  );
  const audioSnapshot = transcription?.audio;
  const isRemoteTranscript = transcription?.remoteStatus === "received";
  const isSentToRemote = transcription?.remoteStatus === "sent";

  const { optionsItems, contextMenuItems } = useTranscriptionMenuItems(id);
  const ctxMenu = useContextMenu();

  const createdAt = transcription?.createdAt;
  const { timeLabel, dateLabel } = useMemo(() => {
    if (!createdAt) return { timeLabel: "", dateLabel: "" };
    const parsed = new Date(createdAt);
    if (Number.isNaN(parsed.valueOf())) {
      return { timeLabel: "", dateLabel: "" };
    }
    return {
      timeLabel: formatShortTime(intl, createdAt),
      dateLabel: intl.formatDate(parsed, { dateStyle: "medium" }),
    };
  }, [createdAt, intl]);
  const hasDate = Boolean(timeLabel || dateLabel);

  const handleContextMenu = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      // Yield right-clicks on editable text to the provider's clipboard menu.
      if (isEditableTarget(event.target)) return;
      ctxMenu.handleContextMenu(event.nativeEvent, contextMenuItems);
    },
    [ctxMenu, contextMenuItems],
  );

  return (
    <Box
      component="div"
      data-transcription-row={id}
      onContextMenu={handleContextMenu}
      sx={{ mb: 1.5 }}
    >
      <Box sx={transcriptionCardSx}>
        <Stack
          direction="row"
          spacing={1.25}
          useFlexGap
          sx={{ alignItems: "center" }}
        >
          <Typography
            variant="subtitle2"
            component="span"
            sx={{
              color: "text.secondary",
              flexShrink: 0,
              fontFeatureSettings: '"tnum"',
            }}
          >
            {timeLabel}
          </Typography>
          {audioSnapshot ? (
            <AudioPlayerPill
              transcriptionId={id}
              durationMs={audioSnapshot.durationMs}
              disabled={isRetranscribing}
            />
          ) : null}
          <TranscriptionOptionsMenu items={optionsItems} />
        </Stack>
        <TypographyWithMore
          variant="body2"
          color="text.primary"
          maxLines={3}
          overlaySurface="level1"
          clampPaddingRight="104px"
          inlineToggleRight="12px"
          sx={{ mt: 1.25 }}
        >
          {transcription?.transcript}
        </TypographyWithMore>
        <Stack
          direction="row"
          spacing={1}
          sx={{
            alignItems: "center",
            mt: 1.25,
            flexWrap: "wrap",
            rowGap: 0.5,
          }}
        >
          {hasDate ? (
            <Stack
              direction="row"
              spacing={0.5}
              sx={{
                alignItems: "center",
                minWidth: 0,
                color: "text.secondary",
              }}
            >
              <Calendar size={14} strokeWidth={1.9} aria-hidden />
              <Typography
                variant="caption"
                component="span"
                sx={{ whiteSpace: "nowrap" }}
              >
                {dateLabel}
              </Typography>
            </Stack>
          ) : null}
          {isRemoteTranscript ? (
            <Chip
              size="small"
              variant="outlined"
              label={intl.formatMessage({ defaultMessage: "Remote" })}
            />
          ) : null}
          {isSentToRemote ? (
            <Chip
              size="small"
              variant="outlined"
              label={intl.formatMessage({ defaultMessage: "Sent" })}
            />
          ) : null}
        </Stack>
      </Box>
      {ctxMenu.renderMenu()}
    </Box>
  );
};
