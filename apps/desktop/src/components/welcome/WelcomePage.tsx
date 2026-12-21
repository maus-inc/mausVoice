import { Box, Button, Stack, Typography, useTheme } from "@mui/material";
import { useEffect } from "react";
import { FormattedMessage } from "react-intl";
import { useNavigate } from "react-router-dom";
import { resetOnboarding } from "../../actions/onboarding.actions";
import { clearGotStartedAt } from "../../actions/user.actions";
import { useAppStore } from "../../store";
import { getShouldGoToOnboarding } from "../../utils/user.utils";
import { Logo } from "../common/Logo";
import { VectorField } from "./VectorField";

export default function WelcomePage() {
  const theme = useTheme();
  const nav = useNavigate();
  const shouldGotoOnboarding = useAppStore(getShouldGoToOnboarding);

  const handleGetStarted = () => {
    resetOnboarding();
    nav("/onboarding");
  };

  useEffect(() => {
    if (shouldGotoOnboarding) {
      nav("/onboarding");
      void clearGotStartedAt().catch(() => {});
    }
  }, [shouldGotoOnboarding, nav]);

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
          spacing={6}
          sx={{
            alignItems: "center",
            textAlign: "center",
            maxWidth: 420,
            position: "relative",
            backgroundColor: theme.vars?.palette.background.default,
            boxShadow: `0 0 120px 120px ${theme.vars?.palette.background.default}`,
            borderRadius: 8,
            p: 4,
          }}
        >
          <Stack spacing={2} sx={{ alignItems: "center" }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <Logo width="4rem" height="4rem" />
              <Typography variant="h3" component="h1" sx={{ fontWeight: 700 }}>
                mausVoice
              </Typography>
            </Stack>
            <Typography variant="body1" sx={{ color: "text.secondary" }}>
              <FormattedMessage defaultMessage="Voice is your new keyboard." />
            </Typography>
          </Stack>

          <Stack spacing={1.5} sx={{ width: "100%" }}>
            <Button
              variant="contained"
              size="large"
              fullWidth
              onClick={handleGetStarted}
            >
              <FormattedMessage defaultMessage="Get started" />
            </Button>
          </Stack>
        </Stack>
      </Stack>
    </Box>
  );
}
