import { Box, Button, Stack, useMediaQuery } from "@mui/material";
import { ArrowLeft } from "lucide-react";
import { FormattedMessage } from "react-intl";
import { Link } from "react-router-dom";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useAppStore } from "../../store";
import {
  cssEase,
  cssTransition,
  duration,
  easeOutQuint,
  reducedMotionQuery,
} from "../../styles/motion";
import { RADIUS_CONTROL } from "../../styles/radii";
import { getOnboardingStageCardSx } from "../onboarding/onboarding-styles";
import { VectorField } from "../welcome/VectorField";
import { LoginForm } from "./LoginForm";

export default function LoginPage() {
  const isDark = useIsDarkMode();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const mode = useAppStore((state) => state.login.mode);
  const showExitBack = mode !== "resetPassword" && mode !== "passwordResetSent";

  return (
    <Box
      component="main"
      sx={{
        position: "relative",
        minHeight: "100%",
        width: "100%",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <VectorField />
      <Stack
        useFlexGap
        spacing={2.5}
        sx={{
          position: "relative",
          zIndex: 1,
          alignItems: "center",
          m: "auto",
          px: 2.5,
          py: { xs: 4, md: 6 },
          "@media (max-height: 700px)": { py: 2, gap: 1.5 },
          width: "100%",
          maxWidth: 440,
          "@keyframes loginCardSettle": {
            from: { opacity: 0.92, transform: "translateY(8px)" },
            to: { opacity: 1, transform: "translateY(0)" },
          },
          animation: reducedMotion
            ? "none"
            : `loginCardSettle 320ms ${cssEase(easeOutQuint)} both`,
        }}
      >
        <Box
          sx={{
            p: { xs: 3, sm: 4 },
            "@media (max-height: 700px)": { p: 2.5 },
            width: "100%",
            overflow: "hidden",
            ...getOnboardingStageCardSx(isDark),
          }}
        >
          <LoginForm />
        </Box>
        {showExitBack && (
          <Button
            component={Link}
            to="/"
            size="small"
            startIcon={<ArrowLeft size={15} strokeWidth={1.9} />}
            sx={{
              color: "text.secondary",
              fontWeight: 500,
              borderRadius: RADIUS_CONTROL,
              px: 1.5,
              minHeight: 32,
              userSelect: "none",
              transition: cssTransition("color", duration.fast),
              "& .MuiButton-startIcon": {
                transition: cssTransition(
                  "transform",
                  duration.fast,
                  easeOutQuint,
                ),
              },
              "&:hover": { color: "text.primary", bgcolor: "transparent" },
              "&:hover .MuiButton-startIcon": { transform: "translateX(-2px)" },
            }}
          >
            <FormattedMessage defaultMessage="Go back" />
          </Button>
        )}
      </Stack>
    </Box>
  );
}
