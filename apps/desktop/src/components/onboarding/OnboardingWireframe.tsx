import { Box, Stack, Typography, useMediaQuery } from "@mui/material";
import {
  Check,
  KeyRound,
  Lock,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { duration, reducedMotionQuery } from "../../styles/motion";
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
import { getOnboardingStageCardSx } from "./onboarding-styles";

export type CredentialsStatus = "empty" | "unsaved" | "reentry" | "connected";

const CAPSULE_BAR_SPECS = [
  { scale: 0.42, dur: "1.45s", delay: "0s" },
  { scale: 0.78, dur: "1.2s", delay: "0.14s" },
  { scale: 1.0, dur: "1.35s", delay: "0.28s" },
  { scale: 0.68, dur: "1.15s", delay: "0.18s" },
  { scale: 0.92, dur: "1.4s", delay: "0.34s" },
  { scale: 0.56, dur: "1.25s", delay: "0.08s" },
  { scale: 0.74, dur: "1.5s", delay: "0.22s" },
  { scale: 0.38, dur: "1.3s", delay: "0.12s" },
] as const;

const CAREFULLY_LOCAL_GREEN = "success.main";

const LiveCapsuleBars = ({
  emphasized,
  reducedMotion,
}: {
  emphasized: boolean;
  reducedMotion: boolean;
}) => (
  <Stack
    direction="row"
    spacing="2.5px"
    aria-hidden="true"
    sx={{ alignItems: "center", height: 18, flexShrink: 0 }}
  >
    {CAPSULE_BAR_SPECS.map((bar, i) => (
      <Box
        key={i}
        sx={{
          width: 2.5,
          height: 16,
          borderRadius: RADIUS_PILL,
          bgcolor: emphasized ? CAREFULLY_LOCAL_GREEN : onDark(0.76),
          opacity: emphasized
            ? 0.55 + bar.scale * 0.45
            : 0.45 + bar.scale * 0.4,
          transformOrigin: "center",
          transform: `scaleY(${bar.scale})`,
          "@keyframes capsuleWave": {
            "0%, 100%": {
              transform: `scaleY(${Math.max(0.28, bar.scale * 0.45)})`,
            },
            "50%": { transform: `scaleY(${bar.scale})` },
          },
          animation: reducedMotion
            ? "none"
            : `capsuleWave ${bar.dur} ${bar.delay} ease-in-out infinite`,
        }}
      />
    ))}
  </Stack>
);

const SpecRow = ({
  label,
  value,
  isDark,
  withBorder = true,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  isDark: boolean;
  withBorder?: boolean;
}) => (
  <Stack
    direction="row"
    spacing={2}
    sx={{
      alignItems: "center",
      justifyContent: "space-between",
      py: 1.25,
      borderTop: withBorder
        ? isDark
          ? hairline.dark(0.065)
          : hairline.light(0.065)
        : "none",
    }}
  >
    <Typography
      variant="caption"
      sx={{
        color: "text.secondary",
        letterSpacing: "0.01em",
        flexShrink: 0,
      }}
    >
      {label}
    </Typography>
    <Box sx={{ display: "flex", alignItems: "center", minWidth: 0 }}>
      {value}
    </Box>
  </Stack>
);

const getTierProfile = (
  modelTier: "fast" | "balanced" | "accurate",
  intl: ReturnType<typeof useIntl>,
) => {
  if (modelTier === "fast") {
    return {
      label: intl.formatMessage({ defaultMessage: "Fast" }),
      bars: 2,
    };
  }
  if (modelTier === "accurate") {
    return {
      label: intl.formatMessage({ defaultMessage: "Accurate" }),
      bars: 4,
    };
  }
  return {
    label: intl.formatMessage({ defaultMessage: "Balanced" }),
    bars: 3,
  };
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

const TransportValue = ({
  isLocal,
  transportScheme,
}: {
  isLocal: boolean;
  transportScheme: ProviderTransportScheme;
}) => {
  if (isLocal) {
    return (
      <Stack
        direction="row"
        spacing={0.55}
        sx={{ alignItems: "center", color: "success.main" }}
      >
        <ShieldCheck size={13} strokeWidth={1.9} aria-hidden="true" />
        <Typography
          variant="caption"
          sx={{
            fontFamily: "var(--font-data)",
            fontWeight: 560,
            color: "inherit",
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
        spacing={0.55}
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
        spacing={0.55}
        sx={{ alignItems: "center", color: "warning.main" }}
      >
        <TriangleAlert size={12} strokeWidth={1.9} aria-hidden="true" />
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

const ProcessingPillHeader = ({
  isLocal,
  isStreaming,
  isDark,
  reducedMotion,
}: {
  isLocal: boolean;
  isStreaming: boolean;
  isDark: boolean;
  reducedMotion: boolean;
}) => (
  <Box
    sx={{
      px: 3,
      pt: 3,
      pb: 2.5,
      display: "flex",
      justifyContent: "center",
      bgcolor: isDark ? highlight(0.018) : ink(0.022),
      borderBottom: isDark ? hairline.dark(0.065) : hairline.light(0.065),
    }}
  >
    <Stack
      direction="row"
      spacing={1.5}
      sx={{
        alignItems: "center",
        px: 2,
        py: 0.95,
        borderRadius: RADIUS_PILL,
        bgcolor: surfaceAlpha(surfaces.dark.level1, 0.96),
        color: onDark(0.92),
        border: `1px solid ${highlight(0.14)}`,
        boxShadow: isDark
          ? `inset 0 1px 0 ${highlight(0.1)}, 0 14px 32px -12px ${ink(0.85)}`
          : `inset 0 1px 0 ${highlight(0.14)}, 0 12px 28px -14px ${ink(0.32)}`,
      }}
    >
      <Box
        aria-hidden="true"
        sx={{
          width: 7,
          height: 7,
          borderRadius: RADIUS_PILL,
          bgcolor: isLocal ? CAREFULLY_LOCAL_GREEN : onDark(0.82),
          flexShrink: 0,
        }}
      />
      <LiveCapsuleBars emphasized={isLocal} reducedMotion={reducedMotion} />
      <Typography
        variant="caption"
        sx={{
          fontFamily: "var(--font-data)",
          fontWeight: 540,
          color: onDark(0.88),
          whiteSpace: "nowrap",
          letterSpacing: "0.01em",
        }}
      >
        {isLocal ? (
          <FormattedMessage defaultMessage="On device" />
        ) : isStreaming ? (
          <FormattedMessage defaultMessage="Live" />
        ) : (
          <FormattedMessage defaultMessage="Batch" />
        )}
      </Typography>
    </Stack>
  </Box>
);

const TierGaugeValue = ({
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
        color: "text.primary",
        fontWeight: 540,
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
            height: 10,
            borderRadius: RADIUS_PILL,
            bgcolor:
              pip <= bars
                ? isDark
                  ? highlight(0.86)
                  : ink(0.82)
                : isDark
                  ? highlight(0.14)
                  : ink(0.14),
          }}
        />
      ))}
    </Stack>
  </Stack>
);

const ProcessingEditorFooter = ({
  isDark,
  reducedMotion,
}: {
  isDark: boolean;
  reducedMotion: boolean;
}) => (
  <Box
    sx={{
      px: 3,
      py: 2,
      borderTop: isDark ? hairline.dark(0.065) : hairline.light(0.065),
      bgcolor: isDark ? highlight(0.014) : ink(0.016),
    }}
  >
    <Typography
      variant="caption"
      sx={{
        display: "block",
        color: "text.secondary",
        mb: 0.65,
        letterSpacing: "0.01em",
      }}
    >
      <FormattedMessage defaultMessage="Active app" />
    </Typography>
    <Stack direction="row" sx={{ alignItems: "center", minHeight: 22 }}>
      <Typography
        variant="body2"
        sx={{
          color: "text.primary",
          fontWeight: 480,
          letterSpacing: "-0.01em",
          lineHeight: 1.4,
        }}
      >
        <FormattedMessage defaultMessage="Notes look good for Friday." />
      </Typography>
      <Box
        aria-hidden="true"
        sx={{
          display: "inline-block",
          width: "1.5px",
          height: "15px",
          ml: "2px",
          borderRadius: RADIUS_PILL,
          bgcolor: "text.primary",
          "@keyframes caretBlink": {
            "0%, 49%": { opacity: 1 },
            "50%, 100%": { opacity: 0.14 },
          },
          animation: reducedMotion
            ? "none"
            : "caretBlink 1.15s steps(1, end) infinite",
        }}
      />
    </Stack>
  </Box>
);

const ProcessingProviderValue = ({
  isLocal,
  provider,
  providerName,
}: {
  isLocal: boolean;
  provider: ApiKeyProvider | null;
  providerName: string | null;
}) => (
  <Stack
    direction="row"
    spacing={0.75}
    sx={{ alignItems: "center", minWidth: 0 }}
  >
    {!isLocal && provider && <ProviderLogo provider={provider} size={14} />}
    <Typography
      variant="caption"
      noWrap
      sx={{ fontWeight: 580, color: "text.primary" }}
    >
      {isLocal ? (
        <FormattedMessage defaultMessage="Audio stays private" />
      ) : (
        (providerName ?? <FormattedMessage defaultMessage="Your own API key" />)
      )}
    </Typography>
  </Stack>
);

const ProcessingDeliveryValue = ({
  isLocal,
  isStreaming,
  tier,
  isDark,
}: {
  isLocal: boolean;
  isStreaming: boolean;
  tier: { label: string; bars: number };
  isDark: boolean;
}) =>
  isLocal ? (
    <TierGaugeValue label={tier.label} bars={tier.bars} isDark={isDark} />
  ) : (
    <Typography
      variant="caption"
      sx={{
        fontFamily: "var(--font-data)",
        color: "text.primary",
        fontWeight: 540,
      }}
    >
      {isStreaming ? (
        <FormattedMessage defaultMessage="Live streaming" />
      ) : (
        <FormattedMessage defaultMessage="Batch transcription" />
      )}
    </Typography>
  );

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
  const isLocal = mode === "local";
  const tier = getTierProfile(modelTier, intl);
  const showTransportRow = isLocal || transportScheme !== null;
  const swapKey = `${mode}-${modelTier}-${provider ?? "none"}-${transportScheme ?? "unknown"}-${isStreaming ? "live" : "batch"}`;

  return (
    <Box
      role="img"
      aria-label={resolveProcessingAriaLabel({
        intl,
        isLocal,
        transportScheme,
      })}
      sx={{
        width: "100%",
        maxWidth: 384,
        overflow: "hidden",
        ...getOnboardingStageCardSx(isDark),
      }}
    >
      <ProcessingPillHeader
        isLocal={isLocal}
        isStreaming={isStreaming}
        isDark={isDark}
        reducedMotion={reducedMotion}
      />

      <AnimatedStatusSwap
        swapKey={swapKey}
        reducedMotion={reducedMotion}
        yOffset={5}
        seconds={duration.base}
      >
        <Box sx={{ px: 3, py: 1.5 }}>
          <SpecRow
            isDark={isDark}
            withBorder={false}
            label={<FormattedMessage defaultMessage="Processing" />}
            value={
              <ProcessingProviderValue
                isLocal={isLocal}
                provider={provider}
                providerName={providerName}
              />
            }
          />

          {showTransportRow && (
            <SpecRow
              isDark={isDark}
              label={<FormattedMessage defaultMessage="Connection" />}
              value={
                <TransportValue
                  isLocal={isLocal}
                  transportScheme={transportScheme}
                />
              }
            />
          )}

          <SpecRow
            isDark={isDark}
            label={
              isLocal ? (
                <FormattedMessage defaultMessage="Profile" />
              ) : (
                <FormattedMessage defaultMessage="Delivery" />
              )
            }
            value={
              <ProcessingDeliveryValue
                isLocal={isLocal}
                isStreaming={isStreaming}
                tier={tier}
                isDark={isDark}
              />
            }
          />
        </Box>
      </AnimatedStatusSwap>

      <ProcessingEditorFooter isDark={isDark} reducedMotion={reducedMotion} />
    </Box>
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
  if (status === "connected") {
    return {
      tone: "success" as const,
      color: "success.main",
      icon: <Check size={13} strokeWidth={2.2} aria-hidden="true" />,
      label: <FormattedMessage defaultMessage="Connected" />,
    };
  }
  if (status === "unsaved") {
    return {
      tone: "success" as const,
      color: "success.main",
      icon: null,
      label: <FormattedMessage defaultMessage="Ready to save" />,
    };
  }
  if (status === "reentry") {
    return {
      tone: "warning" as const,
      color: "warning.main",
      icon: <TriangleAlert size={13} strokeWidth={1.9} aria-hidden="true" />,
      label: <FormattedMessage defaultMessage="Needs re-entry" />,
    };
  }
  return {
    tone: "neutral" as const,
    color: isDark ? highlight(0.56) : ink(0.54),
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
