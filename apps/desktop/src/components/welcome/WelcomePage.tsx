import { RADIUS_CARD, RADIUS_INPUT } from "../../styles/radii";
import { HardDrive, Lock, Mic } from "lucide-react";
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
import { highlight, ink } from "../../styles/palette";
import { hairline } from "../../styles/shadows";
import { isPersonalUseEnabled } from "../../utils/personal-use.utils";
import { getShouldGoToOnboarding } from "../../utils/user.utils";
import { Logo } from "../common/Logo";
import { VectorField } from "./VectorField";

const HIGHLIGHTS = [
  {
    key: "local",
    icon: Lock,
    title: <FormattedMessage defaultMessage="On-device or your own key" />,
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
    icon: HardDrive,
    title: <FormattedMessage defaultMessage="No account required" />,
    detail: (
      <FormattedMessage defaultMessage="Settings and history stay locally on this computer." />
    ),
  },
] as const;

const WelcomeHighlights = ({ isDark }: { isDark: boolean }) => (
  <Stack
    spacing={0}
    sx={{
      width: "100%",
      maxWidth: 440,
      borderTop: isDark ? hairline.dark(0.08) : hairline.light(0.08),
    }}
  >
    {HIGHLIGHTS.map(({ key, icon: Icon, title, detail }) => (
      <Stack
        key={key}
        direction="row"
        spacing={2}
        sx={{
          alignItems: "flex-start",
          py: 1.75,
          borderBottom: isDark ? hairline.dark(0.06) : hairline.light(0.06),
        }}
      >
        <Box
          aria-hidden="true"
          sx={{
            mt: 0.35,
            color: "text.secondary",
            display: "inline-flex",
            flexShrink: 0,
          }}
        >
          <Icon size={16} strokeWidth={1.75} />
        </Box>
        <Box sx={{ minWidth: 0, textAlign: "left" }}>
          <Typography
            variant="body2"
            sx={{
              fontWeight: 560,
              letterSpacing: "-0.01em",
              color: "text.primary",
            }}
          >
            {title}
          </Typography>
          <Typography
            variant="caption"
            sx={{
              color: "text.secondary",
              display: "block",
              lineHeight: 1.45,
              mt: 0.25,
            }}
          >
            {detail}
          </Typography>
        </Box>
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
          style={{ width: "100%", maxWidth: 460 }}
        >
          <Stack
            spacing={4}
            sx={{
              alignItems: "center",
              textAlign: "center",
              width: "100%",
            }}
          >
            <Stack spacing={2} sx={{ alignItems: "center" }}>
              <Box
                sx={{
                  display: "inline-flex",
                  borderRadius: RADIUS_CARD,
                  boxShadow: isDark
                    ? `0 16px 40px -12px ${ink(0.75)}, inset 0 1px 0 ${highlight(0.14)}`
                    : `0 14px 36px -14px ${ink(0.24)}`,
                }}
              >
                <Logo width="3.5rem" height="3.5rem" />
              </Box>
              <Stack spacing={1} sx={{ alignItems: "center" }}>
                <Typography
                  component="h1"
                  sx={{
                    fontFamily: "var(--font-display)",
                    fontSize: { xs: "2.35rem", sm: "2.85rem" },
                    fontWeight: 500,
                    letterSpacing: "-0.02em",
                    lineHeight: 1.04,
                    color: "text.primary",
                  }}
                >
                  mausVoice
                </Typography>
                <Typography
                  variant="body1"
                  sx={{
                    color: "text.secondary",
                    fontSize: "0.98rem",
                    lineHeight: 1.5,
                    maxWidth: 340,
                    textWrap: "balance",
                  }}
                >
                  <FormattedMessage defaultMessage="Speak anywhere. Your words land right where your cursor is." />
                </Typography>
              </Stack>
            </Stack>

            <WelcomeHighlights isDark={isDark} />

            <Stack spacing={1.5} sx={{ width: "100%", maxWidth: 340 }}>
              <Button
                variant="contained"
                size="large"
                fullWidth
                onClick={handleGetStarted}
                sx={{
                  borderRadius: RADIUS_INPUT,
                  py: 1.35,
                  fontSize: "0.95rem",
                  fontWeight: 560,
                  letterSpacing: "-0.01em",
                  boxShadow: "none",
                  transition: cssTransition("transform", duration.instant),
                  "&:hover": { boxShadow: "none" },
                  "&:active": {
                    transform: "scale(0.975)",
                  },
                }}
              >
                <FormattedMessage defaultMessage="Start setup" />
              </Button>
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                  textAlign: "center",
                  lineHeight: 1.45,
                  textWrap: "balance",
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
          </Stack>
        </motion.div>
      </Stack>
    </Box>
  );
}
