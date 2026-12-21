import {
  RADIUS_CARD,
  RADIUS_CONTROL,
  RADIUS_INPUT,
  RADIUS_PILL,
} from "../../styles/radii";
import { ArrowRight, HardDrive, Lock, Mic } from "lucide-react";
import { Box, Button, Stack, Typography, useMediaQuery } from "@mui/material";
import { motion } from "framer-motion";
import { useEffect } from "react";
import { FormattedMessage } from "react-intl";
import { useNavigate } from "react-router-dom";
import { resetOnboarding } from "../../actions/onboarding.actions";
import { clearGotStartedAt } from "../../actions/user.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useAppStore } from "../../store";
import {
  cssTransition,
  duration,
  easeOutQuint,
  fadeVariants,
  reducedMotionQuery,
} from "../../styles/motion";
import { highlight, ink, surfaceAlpha, surfaces } from "../../styles/palette";
import { flatCtaShadowSx, hairline } from "../../styles/shadows";
import { isPersonalUseEnabled } from "../../utils/personal-use.utils";
import { getShouldGoToOnboarding } from "../../utils/user.utils";
import { Logo } from "../common/Logo";
import { VectorField } from "./VectorField";

const PREVIEW_WAVE_BARS = [
  0.24, 0.42, 0.68, 0.48, 0.9, 0.62, 0.78, 0.36, 0.56, 0.3, 0.2,
] as const;

const CAPABILITIES = [
  {
    key: "local",
    icon: Lock,
    title: <FormattedMessage defaultMessage="On-device or your own key" />,
  },
  {
    key: "shortcut",
    icon: Mic,
    title: <FormattedMessage defaultMessage="Hold, speak, release" />,
  },
  {
    key: "private",
    icon: HardDrive,
    title: <FormattedMessage defaultMessage="No account required" />,
  },
] as const;

const LiveCapsulePreview = ({ isDark }: { isDark: boolean }) => (
  <Stack
    spacing={1.25}
    aria-hidden="true"
    sx={{
      width: "100%",
      maxWidth: 484,
      px: 2.5,
      py: 1.85,
      borderRadius: RADIUS_CARD,
      bgcolor: isDark
        ? surfaceAlpha(surfaces.dark.level1, 0.88)
        : surfaceAlpha(surfaces.light.level1, 0.96),
      border: isDark ? hairline.dark(0.11) : hairline.light(0.09),
      boxShadow: isDark
        ? `0 22px 48px -24px ${ink(0.85)}, inset 0 1px 0 ${highlight(0.08)}`
        : `0 18px 40px -24px ${ink(0.16)}, inset 0 1px 0 ${highlight(0.9)}`,
    }}
  >
    <Stack
      direction="row"
      spacing={1.25}
      sx={{ alignItems: "center", justifyContent: "space-between" }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
        <Box
          component="span"
          sx={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            minWidth: 26,
            height: 22,
            px: 0.75,
            borderRadius: RADIUS_CONTROL,
            fontFamily: "var(--font-pixel)",
            fontSize: "0.7rem",
            lineHeight: 1,
            color: "text.primary",
            bgcolor: isDark ? highlight(0.11) : ink(0.065),
            border: isDark ? hairline.dark(0.14) : hairline.light(0.12),
            boxShadow: isDark ? `0 1px 0 ${ink(0.7)}` : `0 1px 0 ${ink(0.1)}`,
          }}
        >
          Fn
        </Box>
        <Stack
          direction="row"
          spacing="2.5px"
          sx={{ alignItems: "center", height: 18 }}
        >
          {PREVIEW_WAVE_BARS.map((ratio, idx) => (
            <Box
              key={idx}
              sx={{
                width: 2.5,
                height: Math.max(4, Math.round(ratio * 16)),
                borderRadius: RADIUS_PILL,
                bgcolor:
                  idx >= 2 && idx <= 6
                    ? "success.main"
                    : isDark
                      ? highlight(0.4)
                      : ink(0.32),
              }}
            />
          ))}
        </Stack>
      </Stack>

      <Stack direction="row" spacing={0.55} sx={{ alignItems: "center" }}>
        <Box
          sx={{
            width: 6,
            height: 6,
            borderRadius: RADIUS_PILL,
            bgcolor: "success.main",
          }}
        />
        <Typography
          variant="caption"
          sx={{
            fontFamily: "var(--font-data)",
            fontSize: "0.68rem",
            color: "text.secondary",
          }}
        >
          <FormattedMessage defaultMessage="On device" />
        </Typography>
      </Stack>
    </Stack>

    <Typography
      variant="body2"
      sx={{
        textAlign: "left",
        fontSize: "0.9rem",
        fontWeight: 480,
        letterSpacing: "-0.01em",
        color: "text.primary",
        lineHeight: 1.45,
        pt: 0.75,
        borderTop: isDark ? hairline.dark(0.07) : hairline.light(0.06),
      }}
    >
      <FormattedMessage defaultMessage="Speak anywhere. Your words land right where your cursor is." />
      <Box
        component="span"
        sx={{
          display: "inline-block",
          width: 1.5,
          height: "0.95em",
          ml: 0.35,
          verticalAlign: "-0.12em",
          borderRadius: RADIUS_PILL,
          bgcolor: isDark ? highlight(0.75) : ink(0.72),
        }}
      />
    </Typography>
  </Stack>
);

const CapabilityStrip = () => (
  <Stack
    direction={{ xs: "column", sm: "row" }}
    spacing={{ xs: 1.25, sm: 2.5 }}
    sx={{
      alignItems: "center",
      justifyContent: "center",
      flexWrap: "wrap",
    }}
  >
    {CAPABILITIES.map(({ key, icon: Icon, title }) => (
      <Stack
        key={key}
        direction="row"
        spacing={0.75}
        sx={{ alignItems: "center", color: "text.secondary" }}
      >
        <Icon size={13} strokeWidth={1.85} aria-hidden="true" />
        <Typography
          variant="caption"
          sx={{
            fontSize: "0.75rem",
            fontWeight: 500,
            color: "text.secondary",
            whiteSpace: "nowrap",
          }}
        >
          {title}
        </Typography>
      </Stack>
    ))}
  </Stack>
);

export default function WelcomePage() {
  const nav = useNavigate();
  const isDark = useIsDarkMode();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const shouldGotoOnboarding = useAppStore(getShouldGoToOnboarding);
  const personalUse = isPersonalUseEnabled();

  const handleGetStarted = () => {
    resetOnboarding();
    nav("/onboarding");
  };

  const handleLogin = () => {
    resetOnboarding();
    nav("/login?mode=login");
  };

  useEffect(() => {
    if (shouldGotoOnboarding) {
      nav("/onboarding");
      void clearGotStartedAt().catch(() => {});
    }
  }, [shouldGotoOnboarding, nav]);

  const enterInitial = reducedMotion ? "hidden" : { opacity: 0, y: 10 };
  const enterAnimate = reducedMotion ? "shown" : { opacity: 1, y: 0 };
  const enterTransition = reducedMotion
    ? { duration: duration.fast }
    : { duration: duration.enter, ease: easeOutQuint };

  return (
    <Box
      component="main"
      sx={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        bgcolor: "background.default",
      }}
    >
      <VectorField />
      <Stack
        sx={{
          alignItems: "center",
          justifyContent: "center",
          position: "relative",
          zIndex: 1,
          height: "100%",
          width: "100%",
          overflowY: "auto",
          px: { xs: 3, sm: 5 },
          py: { xs: 4, sm: 6 },
        }}
      >
        <motion.div
          variants={reducedMotion ? fadeVariants : undefined}
          initial={enterInitial}
          animate={enterAnimate}
          transition={enterTransition}
          style={{ width: "100%", maxWidth: 560 }}
        >
          <Stack
            spacing={3.75}
            sx={{
              alignItems: "center",
              textAlign: "center",
              width: "100%",
            }}
          >
            <Stack spacing={2.25} sx={{ alignItems: "center" }}>
              <Box
                sx={{
                  display: "inline-flex",
                  borderRadius: RADIUS_CARD,
                  boxShadow: isDark
                    ? `0 20px 44px -14px ${ink(0.85)}, inset 0 1px 0 ${highlight(0.18)}`
                    : `0 18px 36px -14px ${ink(0.28)}`,
                }}
              >
                <Logo width="3.75rem" height="3.75rem" />
              </Box>
              <Stack spacing={0.9} sx={{ alignItems: "center" }}>
                <Typography
                  component="h1"
                  sx={{
                    fontFamily: "var(--font-display)",
                    fontSize: { xs: "2.6rem", sm: "3.25rem" },
                    fontWeight: 500,
                    letterSpacing: "-0.02em",
                    lineHeight: 1.04,
                    color: "text.primary",
                  }}
                >
                  mausVoice
                </Typography>
                <Typography
                  variant="body2"
                  sx={{
                    color: "text.secondary",
                    fontSize: "0.95rem",
                    lineHeight: 1.5,
                    maxWidth: 380,
                    textWrap: "balance",
                  }}
                >
                  <FormattedMessage defaultMessage="Run a private model on this computer or bring your own API key." />
                </Typography>
              </Stack>
            </Stack>

            <LiveCapsulePreview isDark={isDark} />

            <Stack
              spacing={1.5}
              sx={{ width: "100%", maxWidth: 280, alignItems: "center" }}
            >
              <Button
                variant="contained"
                size="large"
                fullWidth
                endIcon={<ArrowRight size={17} strokeWidth={1.9} />}
                onClick={handleGetStarted}
                sx={(theme) => ({
                  borderRadius: RADIUS_INPUT,
                  py: 1.25,
                  fontSize: "0.95rem",
                  fontWeight: 560,
                  letterSpacing: "-0.01em",
                  transition: cssTransition("transform", duration.instant),
                  ...flatCtaShadowSx(theme),
                  "&:active": {
                    boxShadow: "none",
                    transform: "scale(0.975)",
                  },
                })}
              >
                <FormattedMessage defaultMessage="Start setup" />
              </Button>
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                  textAlign: "center",
                  lineHeight: 1.45,
                  whiteSpace: { sm: "nowrap" },
                }}
              >
                <FormattedMessage defaultMessage="A few quick steps. Change anything later in Settings." />
              </Typography>
              {!personalUse && (
                <Button
                  variant="text"
                  size="small"
                  fullWidth
                  onClick={handleLogin}
                  sx={{ color: "text.secondary" }}
                >
                  <FormattedMessage defaultMessage="I already have an account" />
                </Button>
              )}
            </Stack>

            <CapabilityStrip />
          </Stack>
        </motion.div>
      </Stack>
    </Box>
  );
}
