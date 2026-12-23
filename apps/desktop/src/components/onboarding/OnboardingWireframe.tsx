import {
  Box,
  ButtonBase,
  IconButton,
  Stack,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { motion } from "framer-motion";
import {
  Check,
  KeyRound,
  Lock,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import {
  cssTransition,
  duration,
  easeOutQuint,
  reducedMotionQuery,
} from "../../styles/motion";
import {
  highlight,
  ink,
  onDark,
  surfaceAlpha,
  surfaces,
} from "../../styles/palette";
import { RADIUS_CONTROL, RADIUS_INPUT, RADIUS_PILL } from "../../styles/radii";
import { hairline } from "../../styles/shadows";
import { ProviderLogo } from "../common/provider-logos/ProviderLogo";
import type { ProviderTransportScheme } from "../settings/api-key-provider-config";
import type { ApiKeyProvider } from "@maus-inc/types";
import { AnimatedStatusSwap } from "./AnimatedStatusSwap";
import {
  getOnboardingStageCardSx,
  getOnboardingStatusColors,
} from "./onboarding-styles";

export type CredentialsStatus = "empty" | "unsaved" | "reentry" | "connected";

type DemoPhase = "capturing" | "transcribing" | "done";

const CAPSULE_BAR_SPECS = [
  { rest: 0.34, active: 0.54, dur: "0.72s", delay: "0s" },
  { rest: 0.58, active: 0.9, dur: "0.62s", delay: "0.08s" },
  { rest: 0.82, active: 1.0, dur: "0.68s", delay: "0.14s" },
  { rest: 0.48, active: 0.82, dur: "0.58s", delay: "0.06s" },
  { rest: 0.96, active: 1.0, dur: "0.66s", delay: "0.18s" },
  { rest: 0.52, active: 0.86, dur: "0.64s", delay: "0.1s" },
  { rest: 0.74, active: 0.94, dur: "0.7s", delay: "0.16s" },
  { rest: 0.42, active: 0.68, dur: "0.6s", delay: "0.04s" },
  { rest: 0.28, active: 0.46, dur: "0.74s", delay: "0.12s" },
] as const;

const LOCAL_ACCENT_COLOR = "success.main";

const LiveCapsuleBars = ({
  emphasized,
  capturing,
  reducedMotion,
}: {
  emphasized: boolean;
  capturing: boolean;
  reducedMotion: boolean;
}) => (
  <Stack
    direction="row"
    spacing="3px"
    aria-hidden="true"
    sx={{
      alignItems: "center",
      height: 20,
      flexShrink: 0,
      "@keyframes capsuleWaveBar": {
        "0%, 100%": { transform: "scaleY(var(--bar-floor))" },
        "50%": { transform: "scaleY(var(--bar-peak))" },
      },
    }}
  >
    {CAPSULE_BAR_SPECS.map((bar, i) => {
      const peak = capturing ? bar.active : bar.rest;
      const floor = capturing
        ? Math.max(0.24, bar.rest * 0.44)
        : Math.max(0.2, bar.rest * 0.72);
      return (
        <Box
          key={i}
          style={
            {
              "--bar-floor": String(floor),
              "--bar-peak": String(peak),
            } as React.CSSProperties
          }
          sx={{
            width: 2.5,
            height: 18,
            borderRadius: RADIUS_PILL,
            bgcolor: emphasized ? LOCAL_ACCENT_COLOR : onDark(0.88),
            opacity: capturing ? 0.65 + peak * 0.35 : 0.5 + peak * 0.38,
            "@media (forced-colors: active)": {
              border: emphasized
                ? "1px solid Highlight"
                : "1px solid CanvasText",
            },
            transformOrigin: "center",
            transform: `scaleY(${peak})`,
            animation: reducedMotion
              ? "none"
              : `capsuleWaveBar ${capturing ? bar.dur : "2.1s"} ${bar.delay} ease-in-out infinite`,
          }}
        />
      );
    })}
  </Stack>
);

const useDictationDemoTimeline = ({
  mode,
  isStreaming,
  modelTier,
  provider,
  wordCount,
  reducedMotion,
  replayNonce,
}: {
  mode: "local" | "api";
  isStreaming: boolean;
  modelTier: "fast" | "balanced" | "accurate";
  provider: ApiKeyProvider | null;
  wordCount: number;
  reducedMotion: boolean;
  replayNonce: number;
}) => {
  const [phase, setPhase] = useState<DemoPhase>(
    reducedMotion ? "done" : "capturing",
  );
  const [revealedCount, setRevealedCount] = useState<number>(
    reducedMotion ? wordCount : 0,
  );

  useEffect(() => {
    if (reducedMotion) {
      setPhase("done");
      setRevealedCount(wordCount);
      return;
    }

    const timers: number[] = [];
    const schedule = (ms: number, fn: () => void) => {
      timers.push(window.setTimeout(fn, ms));
    };

    setPhase("capturing");
    setRevealedCount(0);

    if (mode === "api" && isStreaming) {
      const stepMs = 210;
      for (let i = 1; i <= wordCount; i++) {
        schedule(140 + (i - 1) * stepMs, () => setRevealedCount(i));
      }
      schedule(140 + wordCount * stepMs + 140, () => setPhase("done"));
    } else if (mode === "api") {
      schedule(820, () => setPhase("transcribing"));
      schedule(1160, () => {
        setRevealedCount(wordCount);
        setPhase("done");
      });
    } else {
      const stepMs = 95;
      schedule(480, () => setPhase("transcribing"));
      for (let i = 1; i <= wordCount; i++) {
        schedule(560 + (i - 1) * stepMs, () => setRevealedCount(i));
      }
      schedule(560 + wordCount * stepMs + 140, () => setPhase("done"));
    }

    return () => {
      for (const id of timers) window.clearTimeout(id);
    };
  }, [
    mode,
    isStreaming,
    modelTier,
    provider,
    wordCount,
    reducedMotion,
    replayNonce,
  ]);

  return { phase, revealedCount };
};

const getTierProfile = (
  modelTier: "fast" | "balanced" | "accurate",
  intl: ReturnType<typeof useIntl>,
) => {
  if (modelTier === "fast") {
    return { label: intl.formatMessage({ defaultMessage: "Fast" }), bars: 2 };
  }
  if (modelTier === "accurate") {
    return {
      label: intl.formatMessage({ defaultMessage: "Accurate" }),
      bars: 4,
    };
  }
  return { label: intl.formatMessage({ defaultMessage: "Balanced" }), bars: 3 };
};

const resolveProcessingAriaLabel = ({
  intl,
  isLocal,
  transportScheme,
}: {
  intl: ReturnType<typeof useIntl>;
  isLocal: boolean;
  transportScheme: ProviderTransportScheme;
}): string => {
  if (isLocal) {
    return intl.formatMessage({
      defaultMessage:
        "Speech flows from microphone to on-device model inside a private boundary, then to your cursor",
    });
  }
  if (transportScheme === "https") {
    return intl.formatMessage({
      defaultMessage:
        "Speech flows from microphone through an encrypted HTTPS connection to your API provider, then to your cursor",
    });
  }
  if (transportScheme === "http") {
    return intl.formatMessage({
      defaultMessage:
        "Speech flows from microphone over an unencrypted HTTP connection to your API provider, then to your cursor",
    });
  }
  return intl.formatMessage({
    defaultMessage:
      "Speech flows from microphone to your API provider, then to your cursor",
  });
};

const resolveCapsuleReadout = (
  isLocal: boolean,
  isStreaming: boolean,
  phase: DemoPhase,
  intl: ReturnType<typeof useIntl>,
): { key: string; label: string } => {
  if (phase === "transcribing") {
    return {
      key: "transcribing",
      label: intl.formatMessage({ defaultMessage: "Transcribing" }),
    };
  }
  if (phase === "capturing" && !isStreaming) {
    return {
      key: "listening",
      label: intl.formatMessage({ defaultMessage: "Listening" }),
    };
  }
  if (isLocal) {
    return {
      key: "local",
      label: intl.formatMessage({ defaultMessage: "On device" }),
    };
  }
  return isStreaming
    ? {
        key: "live",
        label: intl.formatMessage({ defaultMessage: "Live" }),
      }
    : {
        key: "batch",
        label: intl.formatMessage({ defaultMessage: "Batch" }),
      };
};

const getCapsuleButtonSx = ({
  isDark,
  isCapturing,
  reducedMotion,
}: {
  isDark: boolean;
  isCapturing: boolean;
  reducedMotion: boolean;
}) => ({
  display: "inline-flex",
  alignItems: "center",
  gap: 1.5,
  px: 2.4,
  py: 1.2,
  borderRadius: RADIUS_PILL,
  bgcolor: surfaceAlpha(surfaces.dark.level1, 0.96),
  color: onDark(0.92),
  userSelect: "none",
  border: `1px solid ${highlight(isCapturing ? 0.22 : 0.14)}`,
  boxShadow: isDark
    ? `inset 0 1px 0 ${highlight(0.12)}, 0 16px 36px -14px ${ink(0.9)}`
    : `inset 0 1px 0 ${highlight(0.16)}, 0 14px 30px -14px ${ink(0.32)}`,
  transition: cssTransition("transform, border-color", duration.fast),
  "&:hover": {
    borderColor: highlight(0.28),
  },
  "&:active": {
    transform: reducedMotion ? "none" : "scale(0.975)",
  },
  "&:focus-visible": {
    outline: isDark ? `2px solid ${highlight(0.75)}` : `2px solid ${ink(0.75)}`,
    outlineOffset: 3,
  },
});

const DictationCapsuleButton = ({
  isLocal,
  isStreaming,
  phase,
  isDark,
  reducedMotion,
  onReplay,
}: {
  isLocal: boolean;
  isStreaming: boolean;
  phase: DemoPhase;
  isDark: boolean;
  reducedMotion: boolean;
  onReplay: () => void;
}) => {
  const intl = useIntl();
  const isCapturing = phase === "capturing";
  const readout = resolveCapsuleReadout(isLocal, isStreaming, phase, intl);
  const tryAgainLabel = intl.formatMessage({ defaultMessage: "Try again" });

  return (
    <ButtonBase
      onClick={onReplay}
      aria-label={`${readout.label}: ${tryAgainLabel}`}
      sx={getCapsuleButtonSx({ isDark, isCapturing, reducedMotion })}
    >
      <Box
        aria-hidden="true"
        sx={{
          width: 7,
          height: 7,
          borderRadius: RADIUS_PILL,
          bgcolor: isLocal ? LOCAL_ACCENT_COLOR : onDark(0.86),
          "@media (forced-colors: active)": {
            border: isLocal ? "3px solid Highlight" : "3px solid CanvasText",
          },
          flexShrink: 0,
        }}
      />
      <LiveCapsuleBars
        emphasized={isLocal}
        capturing={isCapturing}
        reducedMotion={reducedMotion}
      />
      <Box sx={{ minWidth: 72, textAlign: "left" }}>
        <motion.div
          key={readout.key}
          initial={reducedMotion ? false : { opacity: 0.35, y: 2 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{
            duration: reducedMotion ? 0 : 0.16,
            ease: easeOutQuint,
          }}
        >
          <Typography
            variant="caption"
            sx={{
              display: "block",
              fontFamily: "var(--font-data)",
              fontWeight: 540,
              color: onDark(0.92),
              whiteSpace: "nowrap",
              letterSpacing: "0.01em",
            }}
          >
            {readout.label}
          </Typography>
        </motion.div>
      </Box>
    </ButtonBase>
  );
};

const OpticalDropLine = ({
  isLocal,
  capturing,
  isDark,
  reducedMotion,
}: {
  isLocal: boolean;
  capturing: boolean;
  isDark: boolean;
  reducedMotion: boolean;
}) => (
  <Box
    aria-hidden="true"
    sx={{
      width: "1px",
      height: 36,
      my: 0.75,
      bgcolor: isLocal
        ? LOCAL_ACCENT_COLOR
        : isDark
          ? highlight(0.28)
          : ink(0.28),
      opacity: capturing ? 0.6 : 0.22,
      transition: reducedMotion
        ? "none"
        : cssTransition(
            "opacity, background-color",
            duration.base,
            easeOutQuint,
          ),
    }}
  />
);

const InlineCaret = ({
  isDone,
  reducedMotion,
  leading = false,
}: {
  isDone: boolean;
  reducedMotion: boolean;
  leading?: boolean;
}) => (
  <Box
    component="span"
    aria-hidden="true"
    sx={{
      position: "absolute",
      top: "0.14em",
      bottom: "0.12em",
      width: "2px",
      ...(leading ? { left: "-5px" } : { right: "-4px" }),
      borderRadius: RADIUS_PILL,
      bgcolor: "text.primary",
      "@keyframes caretIdle": {
        "0%, 49%": { opacity: 1 },
        "50%, 100%": { opacity: 0.14 },
      },
      animation:
        reducedMotion || !isDone
          ? "none"
          : "caretIdle 1.15s steps(1, end) infinite",
      opacity: isDone ? 1 : 0.9,
    }}
  />
);

const TrailingCaret = ({
  index,
  isDone,
  reducedMotion,
}: {
  index: number;
  isDone: boolean;
  reducedMotion: boolean;
}) => (
  <motion.span
    key={`caret-${index}`}
    initial={reducedMotion ? false : { opacity: 0 }}
    animate={{ opacity: 1 }}
    transition={
      reducedMotion
        ? { duration: 0 }
        : { duration: 0.1, delay: 0.05, ease: easeOutQuint }
    }
  >
    <InlineCaret isDone={isDone} reducedMotion={reducedMotion} />
  </motion.span>
);

const DictatedWordToken = ({
  word,
  index,
  visible,
  isLast,
  hasLeadingCaret,
  hasTrailingCaret,
  isDone,
  reducedMotion,
}: {
  word: string;
  index: number;
  visible: boolean;
  isLast: boolean;
  hasLeadingCaret: boolean;
  hasTrailingCaret: boolean;
  isDone: boolean;
  reducedMotion: boolean;
}) => {
  const animateState = reducedMotion
    ? { opacity: visible ? 1 : 0 }
    : { opacity: visible ? 1 : 0, y: visible ? 0 : 2 };
  const wordTransition = {
    duration: reducedMotion ? 0 : 0.12,
    ease: easeOutQuint,
  };
  return (
    <span style={{ display: "inline-block" }}>
      <span style={{ position: "relative", display: "inline-block" }}>
        {hasLeadingCaret && (
          <InlineCaret isDone={isDone} reducedMotion={reducedMotion} leading />
        )}
        <motion.span
          initial={false}
          animate={animateState}
          transition={wordTransition}
          style={{ display: "inline-block" }}
        >
          {word}
        </motion.span>
        {hasTrailingCaret && (
          <TrailingCaret
            index={index}
            isDone={isDone}
            reducedMotion={reducedMotion}
          />
        )}
      </span>
      {!isLast ? "\u00A0" : ""}
    </span>
  );
};

const DictatedPhraseLine = ({
  words,
  revealedCount,
  isDone,
  reducedMotion,
}: {
  words: string[];
  revealedCount: number;
  isDone: boolean;
  reducedMotion: boolean;
}) => (
  <Box
    sx={{
      minHeight: 64,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      px: 1.5,
      maxWidth: 356,
      textAlign: "center",
    }}
  >
    <Typography
      component="p"
      sx={{
        fontSize: { md: "1.25rem", xs: "1.125rem" },
        fontWeight: 500,
        letterSpacing: "-0.022em",
        lineHeight: 1.42,
        color: "text.primary",
        textWrap: "balance",
      }}
    >
      {words.map((word, index) => (
        <DictatedWordToken
          key={`${index}-${word}`}
          word={word}
          index={index}
          visible={index < revealedCount}
          isLast={index === words.length - 1}
          hasLeadingCaret={revealedCount === 0 && index === 0}
          hasTrailingCaret={revealedCount > 0 && index === revealedCount - 1}
          isDone={isDone}
          reducedMotion={reducedMotion}
        />
      ))}
    </Typography>
  </Box>
);

const TransportBadge = ({
  isLocal,
  transportScheme,
  isDark,
}: {
  isLocal: boolean;
  transportScheme: ProviderTransportScheme;
  isDark: boolean;
}) => {
  const statusColors = getOnboardingStatusColors(isDark);
  if (isLocal) {
    return (
      <Stack
        direction="row"
        spacing={0.55}
        sx={{
          alignItems: "center",
          color: statusColors.success,
        }}
      >
        <ShieldCheck size={13} strokeWidth={1.9} aria-hidden="true" />
        <Typography
          variant="caption"
          sx={{
            fontFamily: "var(--font-data)",
            fontWeight: 560,
            color: "inherit",
            whiteSpace: "nowrap",
          }}
        >
          <FormattedMessage defaultMessage="Local only" />
        </Typography>
      </Stack>
    );
  }
  if (transportScheme === "https") {
    return (
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ alignItems: "center", color: "text.primary" }}
      >
        <Lock size={12} strokeWidth={1.9} aria-hidden="true" />
        <Typography
          variant="caption"
          sx={{ fontFamily: "var(--font-data)", fontWeight: 540 }}
        >
          HTTPS
        </Typography>
      </Stack>
    );
  }
  if (transportScheme === "http") {
    return (
      <Stack
        direction="row"
        spacing={0.5}
        sx={{
          alignItems: "center",
          color: statusColors.warningText,
        }}
      >
        <Box
          component="span"
          sx={{
            display: "inline-flex",
            color: statusColors.warningIcon,
          }}
        >
          <TriangleAlert size={12} strokeWidth={1.9} aria-hidden="true" />
        </Box>
        <Typography
          variant="caption"
          sx={{
            fontFamily: "var(--font-data)",
            fontWeight: 560,
            color: "inherit",
          }}
        >
          HTTP
        </Typography>
      </Stack>
    );
  }
  return null;
};

const TierGauge = ({
  label,
  bars,
  isDark,
}: {
  label: string;
  bars: number;
  isDark: boolean;
}) => (
  <Stack
    direction="row"
    spacing={0.65}
    sx={{ alignItems: "center", flexShrink: 0 }}
  >
    <Typography
      variant="caption"
      sx={{
        fontFamily: "var(--font-data)",
        fontVariantNumeric: "tabular-nums",
        color: "text.secondary",
        fontWeight: 520,
      }}
    >
      {label}
    </Typography>
    <Stack direction="row" spacing="2.5px" aria-hidden="true">
      {[1, 2, 3, 4].map((pip) => (
        <Box
          key={pip}
          sx={{
            width: 3,
            height: 9,
            borderRadius: RADIUS_PILL,
            bgcolor:
              pip <= bars
                ? isDark
                  ? highlight(0.84)
                  : ink(0.8)
                : isDark
                  ? highlight(0.14)
                  : ink(0.14),
            "@media (forced-colors: active)": {
              bgcolor: pip <= bars ? "CanvasText" : "transparent",
              border:
                pip <= bars ? "1px solid CanvasText" : "1px solid GrayText",
            },
          }}
        />
      ))}
    </Stack>
  </Stack>
);

const TelemetryReadout = ({
  isLocal,
  isStreaming,
  provider,
  providerName,
  transportScheme,
  tier,
  isDark,
}: {
  isLocal: boolean;
  isStreaming: boolean;
  provider: ApiKeyProvider | null;
  providerName: string | null;
  transportScheme: ProviderTransportScheme;
  tier: { label: string; bars: number };
  isDark: boolean;
}) => (
  <Stack
    direction="row"
    spacing={1.25}
    sx={{ alignItems: "center", flexWrap: "wrap", rowGap: 0.5 }}
  >
    {!isLocal && (
      <Stack
        direction="row"
        spacing={0.65}
        sx={{ alignItems: "center", minWidth: 0 }}
      >
        {provider && <ProviderLogo provider={provider} size={13} />}
        <Typography
          variant="caption"
          noWrap
          sx={{ fontWeight: 560, color: "text.primary" }}
        >
          {providerName ?? (
            <FormattedMessage defaultMessage="Your own API key" />
          )}
        </Typography>
      </Stack>
    )}
    <TransportBadge
      isLocal={isLocal}
      transportScheme={transportScheme}
      isDark={isDark}
    />
    {isLocal ? (
      <TierGauge label={tier.label} bars={tier.bars} isDark={isDark} />
    ) : (
      <Typography
        variant="caption"
        sx={{
          fontFamily: "var(--font-data)",
          color: "text.secondary",
          whiteSpace: "nowrap",
        }}
      >
        {isStreaming ? (
          <FormattedMessage defaultMessage="Live streaming" />
        ) : (
          <FormattedMessage defaultMessage="Batch transcription" />
        )}
      </Typography>
    )}
  </Stack>
);

const ProcessingTelemetryBar = ({
  isLocal,
  isStreaming,
  provider,
  providerName,
  transportScheme,
  tier,
  isDark,
  reducedMotion,
  onReplay,
}: {
  isLocal: boolean;
  isStreaming: boolean;
  provider: ApiKeyProvider | null;
  providerName: string | null;
  transportScheme: ProviderTransportScheme;
  tier: { label: string; bars: number };
  isDark: boolean;
  reducedMotion: boolean;
  onReplay: () => void;
}) => {
  const intl = useIntl();
  const swapKey = `${isLocal}-${isStreaming}-${provider ?? "none"}-${transportScheme ?? "unknown"}-${tier.label}`;
  return (
    <Stack
      direction="row"
      spacing={1.5}
      sx={{
        width: "100%",
        maxWidth: 368,
        pt: 2,
        borderTop: isDark ? hairline.dark(0.08) : hairline.light(0.08),
        alignItems: "center",
        justifyContent: "space-between",
      }}
    >
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <AnimatedStatusSwap
          swapKey={swapKey}
          reducedMotion={reducedMotion}
          yOffset={4}
        >
          <TelemetryReadout
            isLocal={isLocal}
            isStreaming={isStreaming}
            provider={provider}
            providerName={providerName}
            transportScheme={transportScheme}
            tier={tier}
            isDark={isDark}
          />
        </AnimatedStatusSwap>
      </Box>

      {!reducedMotion && (
        <IconButton
          size="small"
          onClick={onReplay}
          aria-label={intl.formatMessage({ defaultMessage: "Try again" })}
          sx={{
            color: "text.secondary",
            opacity: 0.6,
            flexShrink: 0,
            transition: cssTransition("opacity, transform", duration.fast),
            "&:hover": { opacity: 1, color: "text.primary" },
            "&:active": { transform: "rotate(-28deg)" },
          }}
        >
          <RotateCcw size={13} strokeWidth={1.9} />
        </IconButton>
      )}
    </Stack>
  );
};

export const ProcessingWireframe = ({
  mode,
  modelTier,
  isStreaming,
  provider = null,
  providerName = null,
  transportScheme = null,
}: {
  mode: "local" | "api";
  modelTier: "fast" | "balanced" | "accurate";
  isStreaming: boolean;
  provider?: ApiKeyProvider | null;
  providerName?: string | null;
  transportScheme?: ProviderTransportScheme;
}) => {
  const isDark = useIsDarkMode();
  const intl = useIntl();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const [replayNonce, setReplayNonce] = useState(0);
  const isLocal = mode === "local";
  const tier = getTierProfile(modelTier, intl);
  const samplePhrase = intl.formatMessage({
    defaultMessage: "Notes look good for Friday.",
  });
  const words = useMemo(() => samplePhrase.split(" "), [samplePhrase]);
  const { phase, revealedCount } = useDictationDemoTimeline({
    mode,
    isStreaming,
    modelTier,
    provider,
    wordCount: words.length,
    reducedMotion,
    replayNonce,
  });
  const triggerReplay = () => setReplayNonce((n) => n + 1);

  return (
    <Stack
      role="group"
      aria-label={resolveProcessingAriaLabel({
        intl,
        isLocal,
        transportScheme,
      })}
      sx={{
        width: "100%",
        maxWidth: 420,
        minHeight: 320,
        alignItems: "center",
        justifyContent: "space-between",
        py: 2,
      }}
    >
      <Box
        sx={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          width: "100%",
          py: 3,
        }}
      >
        <DictationCapsuleButton
          isLocal={isLocal}
          isStreaming={isStreaming}
          phase={phase}
          isDark={isDark}
          reducedMotion={reducedMotion}
          onReplay={triggerReplay}
        />
        <OpticalDropLine
          isLocal={isLocal}
          capturing={phase === "capturing"}
          isDark={isDark}
          reducedMotion={reducedMotion}
        />
        <DictatedPhraseLine
          words={words}
          revealedCount={revealedCount}
          isDone={phase === "done"}
          reducedMotion={reducedMotion}
        />
      </Box>

      <ProcessingTelemetryBar
        isLocal={isLocal}
        isStreaming={isStreaming}
        provider={provider}
        providerName={providerName}
        transportScheme={transportScheme}
        tier={tier}
        isDark={isDark}
        reducedMotion={reducedMotion}
        onReplay={triggerReplay}
      />
    </Stack>
  );
};

const resolveCredentialsAriaLabel = (
  intl: ReturnType<typeof useIntl>,
  provider: "deepgram" | "groq",
  status: CredentialsStatus,
): string => {
  if (status === "connected") {
    return provider === "deepgram"
      ? intl.formatMessage({
          defaultMessage:
            "API key stored locally connects directly to Deepgram live streaming",
        })
      : intl.formatMessage({
          defaultMessage:
            "API key stored locally connects directly to Groq batch transcription",
        });
  }
  if (status === "unsaved") {
    return provider === "deepgram"
      ? intl.formatMessage({
          defaultMessage:
            "Unsaved API key ready to connect directly to Deepgram live streaming",
        })
      : intl.formatMessage({
          defaultMessage:
            "Unsaved API key ready to connect directly to Groq batch transcription",
        });
  }
  if (status === "reentry") {
    return provider === "deepgram"
      ? intl.formatMessage({
          defaultMessage:
            "Stored Deepgram API key needs to be re-entered before connecting",
        })
      : intl.formatMessage({
          defaultMessage:
            "Stored Groq API key needs to be re-entered before connecting",
        });
  }
  return provider === "deepgram"
    ? intl.formatMessage({
        defaultMessage:
          "Add a Deepgram API key to connect directly for live streaming",
      })
    : intl.formatMessage({
        defaultMessage:
          "Add a Groq API key to connect directly for batch transcription",
      });
};

const getCredentialsStatusSpec = (
  status: CredentialsStatus,
  isDark: boolean,
) => {
  const statusColors = getOnboardingStatusColors(isDark);
  if (status === "connected") {
    return {
      tone: "success" as const,
      color: statusColors.success,
      icon: <Check size={13} strokeWidth={2.2} aria-hidden="true" />,
      label: <FormattedMessage defaultMessage="Connected" />,
    };
  }
  if (status === "unsaved") {
    return {
      tone: "success" as const,
      color: statusColors.success,
      icon: null,
      label: <FormattedMessage defaultMessage="Ready to save" />,
    };
  }
  if (status === "reentry") {
    return {
      tone: "warning" as const,
      color: statusColors.warningText,
      icon: (
        <Box
          component="span"
          sx={{
            display: "inline-flex",
            color: statusColors.warningIcon,
          }}
        >
          <TriangleAlert size={13} strokeWidth={1.9} aria-hidden="true" />
        </Box>
      ),
      label: <FormattedMessage defaultMessage="Needs re-entry" />,
    };
  }
  return {
    tone: "neutral" as const,
    color: isDark ? highlight(0.62) : ink(0.64),
    icon: null,
    label: <FormattedMessage defaultMessage="Not added" />,
  };
};

const CredentialsKeySlot = ({
  hasVisibleKey,
  keySuffix,
  isSuccess,
  isDark,
}: {
  hasVisibleKey: boolean;
  keySuffix: string | null;
  isSuccess: boolean;
  isDark: boolean;
}) => (
  <Box sx={{ px: 2.75, pb: 2.5 }}>
    <Stack
      direction="row"
      spacing={1.25}
      sx={{
        alignItems: "center",
        justifyContent: "space-between",
        px: 1.75,
        py: 1.35,
        borderRadius: RADIUS_INPUT,
        bgcolor: isDark ? highlight(0.03) : ink(0.03),
        border: isDark ? hairline.dark(0.075) : hairline.light(0.07),
      }}
    >
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: "center", minWidth: 0 }}
      >
        <KeyRound
          size={13}
          strokeWidth={1.9}
          aria-hidden="true"
          style={{ flexShrink: 0, opacity: hasVisibleKey ? 0.85 : 0.4 }}
        />
        <Typography
          variant="caption"
          noWrap
          sx={{
            fontFamily: "var(--font-data)",
            fontVariantNumeric: "tabular-nums",
            letterSpacing: "0.08em",
            color: hasVisibleKey ? "text.primary" : "text.secondary",
            fontWeight: hasVisibleKey ? 540 : 400,
            opacity: hasVisibleKey ? 1 : 0.55,
          }}
        >
          {hasVisibleKey ? `•••• •••• ${keySuffix}` : "•••• •••• ••••"}
        </Typography>
      </Stack>
      {isSuccess && (
        <Box
          aria-hidden="true"
          sx={{
            width: 6,
            height: 6,
            borderRadius: RADIUS_PILL,
            bgcolor: "success.main",
            flexShrink: 0,
          }}
        />
      )}
    </Stack>
  </Box>
);

const CredentialsSealFooter = ({
  isWarning,
  isDark,
}: {
  isWarning: boolean;
  isDark: boolean;
}) => (
  <Stack
    direction="row"
    spacing={1}
    sx={{
      alignItems: "center",
      justifyContent: "space-between",
      px: 2.75,
      py: 1.5,
      borderTop: isDark ? hairline.dark(0.065) : hairline.light(0.065),
      bgcolor: isDark ? highlight(0.014) : ink(0.016),
    }}
  >
    <Stack
      direction="row"
      spacing={0.75}
      sx={{
        alignItems: "center",
        color: isWarning ? "warning.main" : "text.secondary",
      }}
    >
      <Lock size={12} strokeWidth={1.9} aria-hidden="true" />
      <Typography
        variant="caption"
        sx={{ fontFamily: "var(--font-data)", color: "inherit" }}
      >
        XChaCha20-Poly1305
      </Typography>
    </Stack>
    <Typography variant="caption" sx={{ color: "text.secondary" }}>
      <FormattedMessage defaultMessage="On device" />
    </Typography>
  </Stack>
);

export const CredentialsWireframe = ({
  provider,
  status,
  keySuffix = null,
}: {
  provider: "deepgram" | "groq";
  status: CredentialsStatus;
  keySuffix?: string | null;
}) => {
  const isDark = useIsDarkMode();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const intl = useIntl();
  const isDeepgram = provider === "deepgram";
  const spec = getCredentialsStatusSpec(status, isDark);
  const hasVisibleKey =
    (status === "connected" || status === "unsaved") && Boolean(keySuffix);

  return (
    <Box
      role="img"
      aria-label={resolveCredentialsAriaLabel(intl, provider, status)}
      sx={{
        width: "100%",
        maxWidth: 384,
        overflow: "hidden",
        ...getOnboardingStageCardSx(isDark),
      }}
    >
      <Stack
        direction="row"
        spacing={1.5}
        sx={{ alignItems: "center", justifyContent: "space-between", p: 2.75 }}
      >
        <Stack
          direction="row"
          spacing={1.5}
          sx={{ alignItems: "center", minWidth: 0 }}
        >
          <Box
            aria-hidden="true"
            sx={{
              width: 38,
              height: 38,
              borderRadius: RADIUS_CONTROL,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              bgcolor: isDark ? highlight(0.055) : ink(0.045),
              border: isDark ? hairline.dark(0.09) : hairline.light(0.075),
            }}
          >
            <ProviderLogo provider={provider} size={20} />
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography
              variant="body2"
              sx={{ fontWeight: 600, lineHeight: 1.25 }}
            >
              {isDeepgram ? "Deepgram" : "Groq"}
            </Typography>
            <Typography
              variant="caption"
              sx={{ color: "text.secondary", lineHeight: 1.35 }}
            >
              {isDeepgram ? (
                <FormattedMessage defaultMessage="Live streaming" />
              ) : (
                <FormattedMessage defaultMessage="Batch transcription" />
              )}
            </Typography>
          </Box>
        </Stack>

        <AnimatedStatusSwap swapKey={status} reducedMotion={reducedMotion}>
          <Stack
            direction="row"
            spacing={0.5}
            sx={{ alignItems: "center", color: spec.color, flexShrink: 0 }}
          >
            {spec.icon}
            <Typography
              variant="caption"
              sx={{
                fontWeight: spec.tone === "neutral" ? 400 : 560,
                color: "inherit",
                whiteSpace: "nowrap",
              }}
            >
              {spec.label}
            </Typography>
          </Stack>
        </AnimatedStatusSwap>
      </Stack>

      <CredentialsKeySlot
        hasVisibleKey={hasVisibleKey}
        keySuffix={keySuffix}
        isSuccess={spec.tone === "success"}
        isDark={isDark}
      />
      <CredentialsSealFooter
        isWarning={spec.tone === "warning"}
        isDark={isDark}
      />
    </Box>
  );
};
