import { Box, Stack, Typography } from "@mui/material";
import {
  Check,
  CornerDownLeft,
  Cpu,
  Lock,
  Mic,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { highlight, ink } from "../../styles/palette";
import { RADIUS_CONTROL, RADIUS_INPUT, RADIUS_PILL } from "../../styles/radii";
import { hairline } from "../../styles/shadows";
import { ProviderLogo } from "../common/provider-logos/ProviderLogo";
import { getOnboardingStageCardSx } from "./onboarding-styles";

export type CredentialsStatus = "empty" | "unsaved" | "reentry" | "connected";

const MINI_WAVE_BARS = [0.32, 0.65, 1, 0.78, 0.44, 0.88, 0.54, 0.36];

const PipelineConnector = ({
  isDark,
  tone = "neutral",
}: {
  isDark: boolean;
  tone?: "neutral" | "success" | "warning" | "error";
}) => {
  const lineColor =
    tone === "success"
      ? "success.main"
      : tone === "warning"
        ? "warning.main"
        : tone === "error"
          ? "error.main"
          : isDark
            ? highlight(0.14)
            : ink(0.14);

  return (
    <Box
      aria-hidden="true"
      sx={{
        ml: "17px",
        width: "1px",
        height: 22,
        bgcolor: lineColor,
        opacity: tone === "neutral" ? 1 : 0.45,
      }}
    />
  );
};

const MiniAcousticBars = ({
  isDark,
  emphasized = false,
}: {
  isDark: boolean;
  emphasized?: boolean;
}) => (
  <Stack
    direction="row"
    spacing="2.5px"
    aria-hidden="true"
    sx={{ alignItems: "center", height: 22, flexShrink: 0 }}
  >
    {MINI_WAVE_BARS.map((ratio, i) => (
      <Box
        key={i}
        sx={{
          width: 2.5,
          height: Math.max(5, Math.round(ratio * 20)),
          borderRadius: RADIUS_PILL,
          bgcolor: emphasized
            ? "success.main"
            : isDark
              ? highlight(0.55)
              : ink(0.48),
          opacity: emphasized ? 0.55 + ratio * 0.45 : 0.4 + ratio * 0.45,
        }}
      />
    ))}
  </Stack>
);

const PipelineNodeIcon = ({
  isDark,
  children,
  accent,
}: {
  isDark: boolean;
  children: React.ReactNode;
  accent?: "success" | "warning" | "error";
}) => (
  <Box
    aria-hidden="true"
    sx={{
      width: 36,
      height: 36,
      borderRadius: RADIUS_CONTROL,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
      bgcolor: isDark ? highlight(0.055) : ink(0.045),
      border: isDark ? hairline.dark(0.09) : hairline.light(0.075),
      color: accent ? `${accent}.main` : "text.primary",
    }}
  >
    {children}
  </Box>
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

export const ProcessingWireframe = ({
  mode,
  modelTier,
  isStreaming,
}: {
  mode: "local" | "api";
  modelTier: "fast" | "balanced" | "accurate";
  isStreaming: boolean;
}) => {
  const isDark = useIsDarkMode();
  const intl = useIntl();
  const isLocal = mode === "local";
  const tier = getTierProfile(modelTier, intl);

  const ariaLabel = isLocal
    ? intl.formatMessage({
        defaultMessage:
          "Speech flows from microphone to on-device model inside a private boundary, then to your cursor",
      })
    : intl.formatMessage({
        defaultMessage:
          "Speech flows from microphone through an encrypted uplink to your API provider, then to your cursor",
      });

  return (
    <Box
      role="img"
      aria-label={ariaLabel}
      sx={{
        width: "100%",
        maxWidth: 372,
        p: 3,
        ...getOnboardingStageCardSx(isDark),
      }}
    >
      <Stack spacing={0}>
        {/* Source: Microphone */}
        <Stack
          direction="row"
          spacing={1.75}
          sx={{ alignItems: "center", justifyContent: "space-between" }}
        >
          <Stack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "center", minWidth: 0 }}
          >
            <PipelineNodeIcon isDark={isDark}>
              <Mic size={16} strokeWidth={1.9} />
            </PipelineNodeIcon>
            <Box sx={{ minWidth: 0 }}>
              <Typography
                variant="body2"
                sx={{ fontWeight: 560, lineHeight: 1.25 }}
              >
                <FormattedMessage defaultMessage="Microphone" />
              </Typography>
              <Typography
                variant="caption"
                sx={{ color: "text.secondary", lineHeight: 1.35 }}
              >
                <FormattedMessage defaultMessage="Voice input" />
              </Typography>
            </Box>
          </Stack>
          <MiniAcousticBars isDark={isDark} emphasized={isLocal} />
        </Stack>

        <PipelineConnector
          isDark={isDark}
          tone={isLocal ? "success" : "neutral"}
        />

        {/* Processing engine */}
        <Stack
          direction="row"
          spacing={1.75}
          sx={{ alignItems: "center", justifyContent: "space-between" }}
        >
          <Stack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "center", minWidth: 0 }}
          >
            <PipelineNodeIcon
              isDark={isDark}
              accent={isLocal ? "success" : undefined}
            >
              {isLocal ? (
                <ShieldCheck size={16} strokeWidth={1.9} />
              ) : (
                <Cpu size={16} strokeWidth={1.9} />
              )}
            </PipelineNodeIcon>
            <Box sx={{ minWidth: 0 }}>
              <Typography
                variant="body2"
                sx={{ fontWeight: 560, lineHeight: 1.25 }}
              >
                {isLocal ? (
                  <FormattedMessage defaultMessage="On device" />
                ) : (
                  <FormattedMessage defaultMessage="Your own API key" />
                )}
              </Typography>
              <Typography
                variant="caption"
                sx={{ color: "text.secondary", lineHeight: 1.35 }}
              >
                {isLocal ? (
                  <FormattedMessage defaultMessage="Audio stays private" />
                ) : isStreaming ? (
                  <FormattedMessage defaultMessage="Live streaming" />
                ) : (
                  <FormattedMessage defaultMessage="Batch transcription" />
                )}
              </Typography>
            </Box>
          </Stack>

          {isLocal ? (
            <Stack
              direction="row"
              spacing={0.5}
              sx={{ alignItems: "center", flexShrink: 0 }}
            >
              <Typography
                variant="caption"
                sx={{
                  fontFamily: "var(--font-data)",
                  fontVariantNumeric: "tabular-nums",
                  color: "text.secondary",
                }}
              >
                {tier.label}
              </Typography>
              <Stack direction="row" spacing="2px" aria-hidden="true">
                {[1, 2, 3, 4].map((pip) => (
                  <Box
                    key={pip}
                    sx={{
                      width: 3,
                      height: 10,
                      borderRadius: RADIUS_PILL,
                      bgcolor:
                        pip <= tier.bars
                          ? isDark
                            ? highlight(0.84)
                            : ink(0.78)
                          : isDark
                            ? highlight(0.14)
                            : ink(0.14),
                    }}
                  />
                ))}
              </Stack>
            </Stack>
          ) : (
            <Typography
              variant="caption"
              sx={{
                fontFamily: "var(--font-data)",
                color: "text.secondary",
                flexShrink: 0,
              }}
            >
              HTTPS
            </Typography>
          )}
        </Stack>

        <PipelineConnector
          isDark={isDark}
          tone={isLocal ? "success" : "neutral"}
        />

        {/* Destination: Active cursor */}
        <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
          <PipelineNodeIcon isDark={isDark}>
            <CornerDownLeft size={16} strokeWidth={1.9} />
          </PipelineNodeIcon>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography
              variant="body2"
              sx={{ fontWeight: 560, lineHeight: 1.25 }}
            >
              <FormattedMessage defaultMessage="Active app" />
            </Typography>
            <Stack
              direction="row"
              spacing={0.5}
              aria-hidden="true"
              sx={{ alignItems: "center", mt: 0.65 }}
            >
              <Box
                sx={{
                  height: 6,
                  width: "54%",
                  borderRadius: RADIUS_PILL,
                  bgcolor: isDark ? highlight(0.24) : ink(0.2),
                }}
              />
              <Box
                sx={{
                  height: 6,
                  width: "24%",
                  borderRadius: RADIUS_PILL,
                  bgcolor: isDark ? highlight(0.16) : ink(0.13),
                }}
              />
              <Box
                sx={{
                  width: 1.5,
                  height: 12,
                  borderRadius: RADIUS_PILL,
                  bgcolor: "text.primary",
                }}
              />
            </Stack>
          </Box>
        </Stack>
      </Stack>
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

export const CredentialsWireframe = ({
  provider,
  status,
}: {
  provider: "deepgram" | "groq";
  status: CredentialsStatus;
}) => {
  const isDark = useIsDarkMode();
  const intl = useIntl();
  const isDeepgram = provider === "deepgram";
  const spec = getCredentialsStatusSpec(status, isDark);
  const accent = spec.tone === "neutral" ? undefined : spec.tone;

  return (
    <Box
      role="img"
      aria-label={resolveCredentialsAriaLabel(intl, provider, status)}
      sx={{
        width: "100%",
        maxWidth: 372,
        p: 3,
        ...getOnboardingStageCardSx(isDark),
      }}
    >
      <Stack spacing={0}>
        {/* Local encrypted vault */}
        <Stack
          direction="row"
          spacing={1.5}
          sx={{ alignItems: "center", justifyContent: "space-between" }}
        >
          <Stack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "center", minWidth: 0 }}
          >
            <PipelineNodeIcon isDark={isDark} accent={accent}>
              <Lock size={16} strokeWidth={1.9} />
            </PipelineNodeIcon>
            <Box sx={{ minWidth: 0 }}>
              <Typography
                variant="body2"
                sx={{ fontWeight: 560, lineHeight: 1.25 }}
              >
                <FormattedMessage defaultMessage="On device" />
              </Typography>
              <Typography
                variant="caption"
                sx={{
                  fontFamily: "var(--font-data)",
                  color: "text.secondary",
                  lineHeight: 1.35,
                }}
              >
                XChaCha20-Poly1305
              </Typography>
            </Box>
          </Stack>
        </Stack>

        <PipelineConnector isDark={isDark} tone={spec.tone} />

        {/* Direct provider endpoint */}
        <Stack
          direction="row"
          spacing={1.5}
          sx={{
            alignItems: "center",
            justifyContent: "space-between",
            borderRadius: RADIUS_INPUT,
          }}
        >
          <Stack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "center", minWidth: 0 }}
          >
            <PipelineNodeIcon isDark={isDark}>
              <ProviderLogo provider={provider} size={18} />
            </PipelineNodeIcon>
            <Box sx={{ minWidth: 0 }}>
              <Typography
                variant="body2"
                sx={{ fontWeight: 560, lineHeight: 1.25 }}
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

          <Stack
            direction="row"
            spacing={0.5}
            sx={{
              alignItems: "center",
              color: spec.color,
              flexShrink: 0,
            }}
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
        </Stack>
      </Stack>
    </Box>
  );
};
