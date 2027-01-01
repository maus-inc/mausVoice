import { Box, Typography } from "@mui/material";
import { useCallback, useRef } from "react";
import { useIntl } from "react-intl";
import { useIntentWarmup } from "../../hooks/intent-warmup.hooks";
import { getTranscriptionRepo } from "../../repos";
import {
  formatDuration,
  WAVEFORM_BAR_GAP,
} from "../../utils/audio-playback.utils";
import { transcriptionAudioCache } from "../../utils/transcription-audio-cache";
import { inkVar } from "../../styles/palette";
import { AudioPlaybackButton } from "./AudioPlaybackButton";
import { AudioWaveformBars } from "./AudioWaveformBars";
import { useWaveformLayout } from "./audio-pill-geometry";
import {
  commitSeek,
  getScrubSeekForKey,
  useAudioPillDrag,
} from "./audio-pill-scrub";
import { useAudioPillPlayback } from "./use-audio-pill-playback";
import { OVERLAY_RADIUS } from "../../styles/overlay";

export type AudioPlayerPillProps = {
  transcriptionId: string;
  durationMs?: number | null;
  disabled?: boolean;
};

export const AudioPlayerPill = ({
  transcriptionId,
  durationMs,
  disabled,
}: AudioPlayerPillProps) => {
  const intl = useIntl();
  const waveformContainerRef = useRef<HTMLDivElement | null>(null);

  const playback = useAudioPillPlayback({ transcriptionId, disabled, intl });
  const { handlePointerDown } = useAudioPillDrag({
    transcriptionId,
    disabled,
    containerRef: waveformContainerRef,
    playback,
  });
  const waveform = useWaveformLayout({
    transcriptionId,
    durationMs,
    containerRef: waveformContainerRef,
  });

  // Hovering the pill warms the saved audio through the repository cache so
  // the first click starts from a warm read (the cache is TTL-bounded and
  // throttled; see transcription-audio-cache.ts).
  const warmAudio = useCallback(async () => {
    if (!disabled && transcriptionAudioCache.canWarm()) {
      await getTranscriptionRepo().loadTranscriptionAudio(transcriptionId);
    }
  }, [disabled, transcriptionId]);
  const warmup = useIntentWarmup(warmAudio, transcriptionId);

  const progressPercent =
    Math.min(Math.max(playback.playbackProgress, 0), 1) * 100;

  const handleScrubKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.key === " ") {
      event.preventDefault();
      void playback.togglePlayback();
      return;
    }
    const seek = getScrubSeekForKey(event.key, playback.progressRef.current);
    if (seek === null) return;
    event.preventDefault();
    commitSeek(seek, playback);
  };

  return (
    <Box
      {...warmup}
      aria-busy={playback.isLoading}
      sx={(theme) => ({
        display: "flex",
        alignItems: "center",
        borderRadius: OVERLAY_RADIUS.pill,
        backgroundColor: theme.vars?.palette.level2,
        height: 26,
        pl: 0.5,
        pr: 1.5,
        gap: 0.5,
        flex: "0 1 236px",
        maxWidth: 236,
        minWidth: 0,
      })}
    >
      <AudioPlaybackButton
        isPlaying={playback.isPlaying}
        isLoading={playback.isLoading}
        disabled={disabled}
        onClick={playback.togglePlayback}
      />
      <Box
        ref={waveformContainerRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progressPercent)}
        aria-disabled={disabled || undefined}
        aria-label={intl.formatMessage({ defaultMessage: "Playback position" })}
        onPointerDown={handlePointerDown}
        onKeyDown={handleScrubKeyDown}
        // 24px keeps the hit box at the WCAG 2.5.8 minimum even though the
        // card-wide details trigger sits beneath the pill.
        sx={{
          display: "flex",
          alignItems: "center",
          gap: `${WAVEFORM_BAR_GAP}px`,
          flex: 1,
          minWidth: 0,
          height: 24,
          mx: 0.5,
          position: "relative",
          overflow: "hidden",
          cursor: "pointer",
          touchAction: "none",
          userSelect: "none",
          borderRadius: 0.5,
          "&:focus-visible": {
            outline: "2px solid",
            outlineColor: "primary.main",
            outlineOffset: 2,
          },
        }}
      >
        <AudioWaveformBars
          values={waveform.bars}
          barWidth={waveform.barWidth}
          progressPercent={progressPercent}
        />
      </Box>
      <Typography
        component="span"
        sx={(theme) => ({
          fontSize: 12,
          lineHeight: 1,
          fontFeatureSettings: '"tnum"',
          minWidth: 28,
          color: inkVar(0.62),
          ...theme.applyStyles("dark", {
            color: inkVar(0.66),
          }),
        })}
      >
        {formatDuration(durationMs)}
      </Typography>
    </Box>
  );
};
