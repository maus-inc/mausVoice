import { Box, Divider, Stack } from "@mui/material";
import { RADIUS_PILL } from "../../styles/radii";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import {
  TRANSCRIPT_FOOTER_HEIGHT,
  TRANSCRIPT_RESERVED_HEIGHT,
  TRANSCRIPT_SKELETON_BAR_GAP,
  TRANSCRIPT_SKELETON_BAR_HEIGHT,
  transcriptionCardSx,
  transcriptionDividerSx,
} from "./transcription-card.styles";

export type TranscriptionRowSkeletonProps = {
  firstLineWidth: string;
  secondLineWidth: string;
  thirdLineWidth?: string;
};

/**
 * One card-shaped placeholder with `TranscriptionRow`'s footprint.
 *
 * The header time, the pill-sized player, the options pill, three transcript
 * lines, the quiet footer and the thin divider sit in the same boxes the real
 * row paints. Three lines is the card's clamp, so the placeholder reserves the
 * tallest card and a swap replaces bars with text without moving the rows
 * below it. The initial-load skeleton and the incoming-save row share this
 * markup; the second one is the same shape the user is about to get, which is
 * why it must not drift into a separate design.
 */
export const TranscriptionRowSkeleton = ({
  firstLineWidth,
  secondLineWidth,
  thirdLineWidth = secondLineWidth,
}: TranscriptionRowSkeletonProps) => {
  const barSx = useSkeletonBarSx();
  return (
    <Box>
      <Box sx={[transcriptionCardSx, { pointerEvents: "none" }]}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
          <Box
            sx={{
              flex: "1 1 0px",
              minWidth: "max-content",
              display: "flex",
              alignItems: "center",
            }}
          >
            <Box sx={{ ...barSx, width: 48, height: 12 }} />
          </Box>
          <Box
            sx={{
              ...barSx,
              flex: "0 1 236px",
              maxWidth: 236,
              minWidth: 0,
              height: 26,
              borderRadius: RADIUS_PILL,
            }}
          />
          <Box
            sx={{
              flex: "1 1 0px",
              minWidth: "max-content",
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
            }}
          >
            <Box
              sx={{
                ...barSx,
                width: 82,
                height: 26,
                borderRadius: RADIUS_PILL,
                flexShrink: 0,
              }}
            />
          </Box>
        </Box>
        <Stack
          data-testid="transcript-reserve"
          spacing={`${TRANSCRIPT_SKELETON_BAR_GAP}px`}
          sx={{ mt: 0.75, minHeight: TRANSCRIPT_RESERVED_HEIGHT }}
        >
          <Box
            sx={{
              ...barSx,
              width: firstLineWidth,
              height: TRANSCRIPT_SKELETON_BAR_HEIGHT,
            }}
          />
          <Box
            sx={{
              ...barSx,
              width: secondLineWidth,
              height: TRANSCRIPT_SKELETON_BAR_HEIGHT,
            }}
          />
          <Box
            sx={{
              ...barSx,
              width: thirdLineWidth,
              height: TRANSCRIPT_SKELETON_BAR_HEIGHT,
            }}
          />
        </Stack>
        <Box
          data-testid="transcript-footer"
          sx={{
            display: "flex",
            alignItems: "center",
            mt: 0.75,
            justifyContent: "space-between",
            minHeight: TRANSCRIPT_FOOTER_HEIGHT,
          }}
        >
          <Box sx={{ ...barSx, width: 96, height: 12 }} />
          <Box
            sx={{ ...barSx, width: 72, height: 22, borderRadius: RADIUS_PILL }}
          />
        </Box>
      </Box>
      <Divider sx={transcriptionDividerSx} />
    </Box>
  );
};
