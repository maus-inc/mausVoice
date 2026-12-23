import { Box, Button, Stack, Typography, useTheme } from "@mui/material";
import { useEffect } from "react";
import { FormattedMessage } from "react-intl";
import { useNavigate } from "react-router-dom";
import { resetOnboarding } from "../../actions/onboarding.actions";
import { clearGotStartedAt } from "../../actions/user.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useAppStore } from "../../store";
import { cssTransition, duration } from "../../styles/motion";
import { RADIUS_CIRCLE, RADIUS_INPUT } from "../../styles/radii";
import { getShouldGoToOnboarding } from "../../utils/user.utils";
import { Logo } from "../common/Logo";
import { getOnboardingPrimaryButtonSx } from "../onboarding/onboarding-styles";
import { VectorField } from "./VectorField";

export default function WelcomePage() {
  const theme = useTheme();
  const isDark = useIsDarkMode();
  const nav = useNavigate();
  const shouldGotoOnboarding = useAppStore(getShouldGoToOnboarding);
  const bg = theme.vars?.palette.background.default;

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
          spacing={5}
          sx={{
            alignItems: "center",
            textAlign: "center",
            maxWidth: 420,
            width: "100%",
            position: "relative",
            backgroundColor: bg,
            boxShadow: `0 0 140px 140px ${bg}`,
            borderRadius: RADIUS_CIRCLE,
            p: 5,
          }}
        >
          <Stack spacing={2.25} sx={{ alignItems: "center" }}>
            <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
              <Logo width="3.5rem" height="3.5rem" />
              <Typography
                component="h1"
                sx={{
                  fontFamily: "var(--font-display)",
                  fontWeight: 400,
                  fontSize: { xs: "2.25rem", sm: "2.75rem" },
                  letterSpacing: "0.005em",
                  lineHeight: 1.05,
                  color: "text.primary",
                }}
              >
                mausVoice
              </Typography>
            </Stack>
            <Typography
              variant="body1"
              sx={{ color: "text.secondary", letterSpacing: "-0.005em" }}
            >
              <FormattedMessage defaultMessage="Voice is your new keyboard." />
            </Typography>
          </Stack>

          <Stack spacing={1.25} sx={{ width: "100%", maxWidth: 296 }}>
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
              fullWidth
              onClick={handleLogin}
              sx={{
                borderRadius: RADIUS_INPUT,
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
