import { ArrowRight, Lock, Mic, Sparkles } from "lucide-react";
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
  duration,
  easeOutQuint,
  fadeVariants,
  reducedMotionQuery,
} from "../../styles/motion";
import { surfaceAlpha, surfaces } from "../../styles/palette";
import { hairline, premiumSurface } from "../../styles/shadows";
import { isPersonalUseEnabled } from "../../utils/personal-use.utils";
import { getShouldGoToOnboarding } from "../../utils/user.utils";
import { Logo } from "../common/Logo";
import { VectorField } from "./VectorField";

const HIGHLIGHTS = [
  {
    key: "local",
    icon: Lock,
    title: <FormattedMessage defaultMessage="On-device or your API key" />,
    detail: (
      <FormattedMessage defaultMessage="Run Whisper or Parakeet locally, or connect Deepgram and Groq." />
    ),
  },
  {
    key: "shortcut",
    icon: Mic,
    title: <FormattedMessage defaultMessage="Hold, speak, release" />,
    detail: (
      <FormattedMessage defaultMessage="Dictate straight into any app with one global shortcut." />
    ),
  },
  {
    key: "private",
    icon: Sparkles,
    title: <FormattedMessage defaultMessage="No account required" />,
    detail: (
      <FormattedMessage defaultMessage="Your settings and history live locally on this computer." />
    ),
  },
] as const;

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

  const cardSurface = isDark
    ? surfaceAlpha(surfaces.dark.level1, 0.88)
    : surfaceAlpha(surfaces.light.level1, 0.9);

  return (
    <Box
      component="main"
      sx={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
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
          px: { xs: 2, sm: 4 },
          py: { xs: 3, sm: 5 },
        }}
      >
        <motion.div
          variants={reducedMotion ? fadeVariants : undefined}
          initial={
            reducedMotion ? "hidden" : { opacity: 0, y: 12, scale: 0.985 }
          }
          animate={reducedMotion ? "shown" : { opacity: 1, y: 0, scale: 1 }}
          transition={
            reducedMotion
              ? { duration: duration.fast }
              : { duration: duration.enter, ease: easeOutQuint }
          }
          style={{ width: "100%", maxWidth: 460 }}
        >
          <Stack
            spacing={3.5}
            sx={{
              alignItems: "stretch",
              width: "100%",
              bgcolor: cardSurface,
              backdropFilter: "blur(18px)",
              border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
              boxShadow: isDark
                ? premiumSurface.dark.rest
                : premiumSurface.light.rest,
              borderRadius: 4,
              p: { xs: 3, sm: 4.5 },
            }}
          >
            <Stack
              spacing={1.5}
              sx={{ alignItems: "center", textAlign: "center" }}
            >
              <Stack
                direction="row"
                spacing={1.25}
                sx={{ alignItems: "center" }}
              >
                <Logo width="2.75rem" height="2.75rem" />
                <Typography
                  component="h1"
                  variant="h4"
                  sx={{
                    fontFamily: "var(--font-display)",
                    fontWeight: 500,
                    letterSpacing: "-0.01em",
                  }}
                >
                  mausVoice
                </Typography>
              </Stack>
              <Typography
                variant="body1"
                sx={{
                  color: "text.secondary",
                  maxWidth: 360,
                  textWrap: "balance",
                }}
              >
                <FormattedMessage defaultMessage="Fast voice dictation that runs on your device or with your own API keys." />
              </Typography>
            </Stack>

            <Stack
              spacing={0}
              sx={{
                borderRadius: 2.5,
                border: isDark ? hairline.dark(0.07) : hairline.light(0.07),
                bgcolor: isDark
                  ? surfaceAlpha(surfaces.dark.level0, 0.55)
                  : surfaceAlpha(surfaces.light.level0, 0.7),
                overflow: "hidden",
              }}
            >
              {HIGHLIGHTS.map(({ key, icon: Icon, title, detail }, index) => (
                <Stack
                  key={key}
                  direction="row"
                  spacing={1.75}
                  sx={{
                    alignItems: "flex-start",
                    px: 2,
                    py: 1.5,
                    borderTop:
                      index === 0
                        ? "none"
                        : isDark
                          ? hairline.dark(0.06)
                          : hairline.light(0.06),
                  }}
                >
                  <Box
                    aria-hidden="true"
                    sx={{
                      mt: 0.25,
                      color: "text.primary",
                      display: "inline-flex",
                      flexShrink: 0,
                    }}
                  >
                    <Icon size={17} strokeWidth={1.9} />
                  </Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {title}
                    </Typography>
                    <Typography
                      variant="caption"
                      sx={{ color: "text.secondary", display: "block" }}
                    >
                      {detail}
                    </Typography>
                  </Box>
                </Stack>
              ))}
            </Stack>

            <Stack spacing={1.25}>
              <Button
                variant="contained"
                size="large"
                fullWidth
                endIcon={<ArrowRight size={18} strokeWidth={1.9} />}
                onClick={handleGetStarted}
              >
                <FormattedMessage defaultMessage="Start setup" />
              </Button>
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                  textAlign: "center",
                }}
              >
                <FormattedMessage defaultMessage="Takes about two minutes. You can change everything later in Settings." />
              </Typography>
              {!personalUse && (
                <Button
                  variant="text"
                  size="small"
                  fullWidth
                  onClick={handleLogin}
                >
                  <FormattedMessage defaultMessage="I already have an account" />
                </Button>
              )}
            </Stack>
          </Stack>
        </motion.div>
      </Stack>
    </Box>
  );
}
