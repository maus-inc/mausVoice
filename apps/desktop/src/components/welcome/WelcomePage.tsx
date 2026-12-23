import {
  Box,
  Button,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useEffect } from "react";
import { FormattedMessage } from "react-intl";
import { useNavigate } from "react-router-dom";
import { resetOnboarding } from "../../actions/onboarding.actions";
import { clearGotStartedAt } from "../../actions/user.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useAppStore } from "../../store";
import {
  cssEase,
  cssTransition,
  duration,
  easeOutQuint,
  reducedMotionQuery,
} from "../../styles/motion";
import { RADIUS_INPUT } from "../../styles/radii";
import { getShouldGoToOnboarding } from "../../utils/user.utils";
import { Logo } from "../common/Logo";
import { getOnboardingPrimaryButtonSx } from "../onboarding/onboarding-styles";
import { VectorField } from "./VectorField";

const cssRiseSx = (reducedMotion: boolean, delayMs: number, yPx = 8) => ({
  "@keyframes welcomeSettle": {
    from: { opacity: 0.92, transform: `translateY(${yPx}px)` },
    to: { opacity: 1, transform: "translateY(0)" },
  },
  animation: reducedMotion
    ? "none"
    : `welcomeSettle 320ms ${delayMs}ms ${cssEase(easeOutQuint)} both`,
});

export default function WelcomePage() {
  const theme = useTheme();
  const isDark = useIsDarkMode();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const nav = useNavigate();
  const shouldGotoOnboarding = useAppStore(getShouldGoToOnboarding);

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
  }, [shouldGotoOnboarding]);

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
          minHeight: "100%",
          width: "100%",
          px: 3,
          py: 6,
        }}
      >
        <Stack
          spacing={4.5}
          sx={{
            alignItems: "center",
            textAlign: "center",
            maxWidth: 440,
            width: "100%",
          }}
        >
          <Stack spacing={2} sx={{ alignItems: "center" }}>
            <Stack
              direction="row"
              spacing={1.75}
              sx={{
                alignItems: "center",
                ...cssRiseSx(reducedMotion, 0, 10),
              }}
            >
              <Logo width="3.75rem" height="3.75rem" />
              <Typography
                component="h1"
                sx={{
                  fontFamily: "var(--font-display)",
                  fontWeight: 400,
                  fontSize: { xs: "2.5rem", sm: "3.25rem" },
                  letterSpacing: "0.005em",
                  lineHeight: 1.02,
                  color: "text.primary",
                }}
              >
                mausVoice
              </Typography>
            </Stack>
            <Typography
              sx={{
                fontSize: { xs: "1rem", sm: "1.0625rem" },
                lineHeight: 1.5,
                color: "text.secondary",
                letterSpacing: "-0.01em",
                ...cssRiseSx(reducedMotion, 45, 7),
              }}
            >
              <FormattedMessage defaultMessage="Voice is your new keyboard." />
            </Typography>
          </Stack>

          <Stack
            spacing={1.25}
            sx={{
              alignItems: "center",
              width: "100%",
              maxWidth: 264,
              ...cssRiseSx(reducedMotion, 90, 6),
            }}
          >
            <Button
              variant="contained"
              size="large"
              fullWidth
              onClick={handleGetStarted}
              sx={getOnboardingPrimaryButtonSx(isDark, theme)}
            >
              <FormattedMessage defaultMessage="Get started" />
            </Button>
            <Button
              variant="text"
              size="medium"
              onClick={handleLogin}
              sx={{
                borderRadius: RADIUS_INPUT,
                px: 2,
                color: "text.secondary",
                fontWeight: 500,
                transition: cssTransition("color", duration.fast),
                "&:hover": { color: "text.primary", bgcolor: "transparent" },
              }}
            >
              <FormattedMessage defaultMessage="I already have an account" />
            </Button>
          </Stack>
        </Stack>
      </Stack>
    </Box>
  );
}
