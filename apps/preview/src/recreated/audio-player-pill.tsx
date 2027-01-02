/**
 * AudioPlayerPill — recreated.
 *
 * Why recreated: the real component loads audio bytes from the transcription
 * repo and plays via WebAudio (repos/actions chain unavailable in preview).
 * Layout, styles, and waveform-bar math are copied verbatim from
 * components/transcriptions/AudioPlayerPill.tsx + utils/audio-playback.utils,
 * while reusing the real AudioPlaybackButton (MetalChrome circle + springPop)
 * and AudioWaveformBars (GPU-composited translateX progress veil + reduced-motion):
 *  radius OVERLAY_RADIUS.pill · 1px divider border · level1 · px1 py0.25 gap1 · flex 0 1 236px ·
 *  minWidth 0 · maxWidth 236 (centered in card top row between time + Options) ·
 *  IconButton p0.5 · body2 secondary tnum duration minWidth 42 ·
 *  bars: width clamp 2–3, gap 2, count 24–120 (default 58),
 *  height 35+value*55%, radius spacing 0.25, primary.main fill,
 *  progress veil level1 @ .5, transform translateX(progress%) 150ms linear.
 * Playback is a simulated clock; the deterministic outline comes from a
 * seeded PRNG keyed by transcriptionId (the real buildWaveformOutline is
 * content-derived — flagged in the spec file).
 */
import { AudioPlaybackButton } from "@desktop/components/transcriptions/AudioPlaybackButton";
import { AudioWaveformBars } from "@desktop/components/transcriptions/AudioWaveformBars";
import { getScrubSeekForKey } from "@desktop/components/transcriptions/audio-pill-scrub";
import {
  DEFAULT_WAVEFORM_BAR_COUNT,
  MAX_COMPUTED_BAR_COUNT,
  MIN_COMPUTED_BAR_COUNT,
  MIN_WAVEFORM_BAR_VALUE,
  WAVEFORM_BAR_GAP,
  WAVEFORM_BAR_MAX_WIDTH,
  WAVEFORM_BAR_MIN_WIDTH,
  formatDuration,
} from "@desktop/utils/audio-playback.utils";
import { Box, Typography } from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { useIntl } from "react-intl";
import { useSpecValue } from "../lib/spec-store";
import { OVERLAY_RADIUS } from "@desktop/styles/overlay";

const seededOutline = (seed: string, count: number): number[] => {
  let h = 2166136261;
  for (const character of seed) {
    h ^= character.codePointAt(0) ?? 0;
    h = Math.imul(h, 16777619);
  }
  const rand = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
  return Array.from(
    { length: count },
    () => MIN_WAVEFORM_BAR_VALUE + rand() * (1 - MIN_WAVEFORM_BAR_VALUE),
  );
};

const useSimulatedPlayback = ({
  autoplay,
  durationMs,
  disabled,
}: {
  autoplay?: boolean;
  durationMs?: number | null;
  disabled?: boolean;
}) => {
  const [isPlaying, setIsPlaying] = useState(!!autoplay);
  const [progress, setProgress] = useState(0);
  const progressRef = useRef(0);
  const startedRef = useRef(0);
  const totalDurationMs = durationMs && durationMs > 0 ? durationMs : 30000;

  useEffect(() => {
    if (!isPlaying) return;
    const initialProgress = progressRef.current >= 1 ? 0 : progressRef.current;
    if (initialProgress !== progressRef.current) {
      progressRef.current = initialProgress;
      setProgress(initialProgress);
    }
    startedRef.current = performance.now() - initialProgress * totalDurationMs;
    let raf = 0;
    const tick = (now: number) => {
      const p = (now - startedRef.current) / totalDurationMs;
      if (p >= 1) {
        progressRef.current = 0;
        setProgress(0);
        setIsPlaying(false);
        return;
      }
      progressRef.current = p;
      setProgress(p);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, totalDurationMs]);

  const handleScrubKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.key === " ") {
      event.preventDefault();
      setIsPlaying((playing) => !playing);
      return;
    }
    const seek = getScrubSeekForKey(event.key, progressRef.current);
    if (seek === null) return;
    event.preventDefault();
    progressRef.current = seek;
    setProgress(seek);
    if (seek >= 1) {
      setIsPlaying(false);
      return;
    }
    startedRef.current = performance.now() - seek * totalDurationMs;
  };

  return { isPlaying, setIsPlaying, progress, handleScrubKeyDown };
};

export const AudioPlayerPillPreview = ({
  transcriptionId = "demo-transcription",
  durationMs = 42000,
  disabled,
  autoplay,
}: {
  transcriptionId?: string;
  durationMs?: number | null;
  disabled?: boolean;
  autoplay?: boolean;
}) => {
  const intl = useIntl();
  const maxWidth = useSpecValue("audio-player-pill", "max-width", 236);
  const { isPlaying, setIsPlaying, progress, handleScrubKeyDown } =
    useSimulatedPlayback({ autoplay, durationMs, disabled });
  const [waveformWidth, setWaveformWidth] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setWaveformWidth(el.getBoundingClientRect().width);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [transcriptionId]);

  const count = useMemo(() => {
    if (waveformWidth <= 0) return DEFAULT_WAVEFORM_BAR_COUNT;
    const approx = Math.floor(
      (waveformWidth + WAVEFORM_BAR_GAP) /
        (WAVEFORM_BAR_MIN_WIDTH + WAVEFORM_BAR_GAP),
    );
    return Math.max(
      MIN_COMPUTED_BAR_COUNT,
      Math.min(MAX_COMPUTED_BAR_COUNT, approx),
    );
  }, [waveformWidth]);

  const bars = useMemo(
    () => seededOutline(transcriptionId, count),
    [transcriptionId, count],
  );

  const barWidth = useMemo(() => {
    if (waveformWidth <= 0 || bars.length === 0) return WAVEFORM_BAR_MIN_WIDTH;
    const gaps = WAVEFORM_BAR_GAP * Math.max(bars.length - 1, 0);
    const per = Math.max(waveformWidth - gaps, 0) / bars.length;
    return Math.max(
      WAVEFORM_BAR_MIN_WIDTH,
      Math.min(WAVEFORM_BAR_MAX_WIDTH, per),
    );
  }, [bars.length, waveformWidth]);

  const progressPercent = Math.min(Math.max(progress, 0), 1) * 100;

  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        borderRadius: OVERLAY_RADIUS.pill,
        border: (theme) => `1px solid ${theme.palette.divider}`,
        backgroundColor: (theme) => theme.vars?.palette.level1,
        px: 1,
        py: 0.25,
        gap: 1,
        flex: "1 1 0",
        minWidth: 0,
        maxWidth,
      }}
    >
      <AudioPlaybackButton
        isPlaying={isPlaying}
        disabled={disabled}
        onClick={() => !disabled && setIsPlaying((p) => !p)}
      />
      <Typography
        variant="body2"
        sx={{
          color: "text.secondary",
          minWidth: 42,
          fontFeatureSettings: '"tnum"',
        }}
      >
        {formatDuration(durationMs)}
      </Typography>
      <Box
        ref={containerRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progressPercent)}
        aria-disabled={disabled || undefined}
        aria-label={intl.formatMessage({ defaultMessage: "Playback position" })}
        onKeyDown={handleScrubKeyDown}
        sx={{
          display: "flex",
          alignItems: "center",
          gap: `${WAVEFORM_BAR_GAP}px`,
          flex: 1,
          minWidth: 0,
          height: 22,
          mx: 0.5,
          position: "relative",
          overflow: "hidden",
          borderRadius: 0.5,
          "&:focus-visible": {
            outline: "2px solid",
            outlineColor: "primary.main",
            outlineOffset: 2,
          },
        }}
      >
        <AudioWaveformBars
          values={bars}
          barWidth={barWidth}
          progressPercent={progressPercent}
        />
      </Box>
    </Box>
  );
};
