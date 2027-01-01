import { ArrowBack, ArrowForward } from "@mui/icons-material";
import { Box, Button, Stack, SxProps, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { useNavigate } from "react-router-dom";
import { tipStackInsetPadding } from "../../styles/tip-stack-inset";
import { goBackOnboardingPage } from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { getAppState } from "../../store";
import { trackButtonClick } from "../../utils/analytics.utils";
import { ScrollArea } from "../common/ScrollArea";

export const BackButton = () => {
  const navigate = useNavigate();

  const handleClick = () => {
    trackButtonClick("onboarding_back");
    const state = getAppState();
    const stack = state.onboarding.history;
    if (stack.length === 0) {
      navigate(-1);
    } else {
      goBackOnboardingPage();
    }
  };

  return (
    <Button
      onClick={handleClick}
      startIcon={<ArrowBack />}
      sx={{ color: "text.disabled", fontWeight: 400 }}
    >
      <FormattedMessage defaultMessage="Back" />
    </Button>
  );
};

export type OnboardingFormLayoutProps = {
  back?: React.ReactNode;
  children?: React.ReactNode;
  actions?: React.ReactNode;
};

// The fade strips below need a pseudo-element, and Emotion rejects an unquoted
// `content`: development throws on `''` and production emits `content:` with no
// value, which the CSS parser drops. An empty string has to be spelled quoted.
const EMPTY_PSEUDO_CONTENT = '""';

export const OnboardingContinueButton = ({
  onClick,
  disabled,
}: {
  onClick: () => void;
  disabled?: boolean;
}) => {
  return (
    <Button
      variant="contained"
      endIcon={<ArrowForward />}
      onClick={onClick}
      disabled={disabled}
    >
      <FormattedMessage defaultMessage="Continue" />
    </Button>
  );
};

export const OnboardingFormHeader = ({
  title,
  subtitle,
}: {
  title: React.ReactNode;
  subtitle: React.ReactNode;
}) => {
  return (
    <Box>
      <Typography
        variant="h4"
        // Each onboarding page renders only this title, and `OnboardingPage`
        // puts it straight inside a plain `Stack` with no other heading, so an
        // `h4` here was a skipped-level heading under no `h1`. `component` keeps
        // the h4 typography and its size while making the level correct.
        component="h1"
        sx={{
          fontWeight: 600,
          pb: 1,
        }}
      >
        {title}
      </Typography>
      <Typography
        variant="body1"
        sx={{
          color: "text.secondary",
        }}
      >
        {subtitle}
      </Typography>
    </Box>
  );
};

export const OnboardingFormLayout = ({
  back,
  children,
  actions,
}: OnboardingFormLayoutProps) => {
  return (
    <Stack
      sx={{
        flex: 1,
        minHeight: 0,
      }}
    >
      <Box
        sx={{
          flexShrink: 0,
          position: "relative",
          zIndex: 1,
          "&::after": {
            content: EMPTY_PSEUDO_CONTENT,
            position: "absolute",
            left: 0,
            right: 0,
            bottom: -16,
            height: 16,
            background: (theme) =>
              `linear-gradient(to bottom, ${theme.vars?.palette.background.default}, transparent)`,
            pointerEvents: "none",
          },
        }}
      >
        {back}
      </Box>
      <ScrollArea
        sx={{ flex: 1 }}
        viewportSx={{
          display: "flex",
          flexDirection: "column",
          pt: 2,
          // Onboarding pages scroll their own content, so the end padding is
          // what keeps the last block clear of a floating tip. The floor keeps
          // the page's own 16px clear of the footer fade when no tip is up.
          ...tipStackInsetPadding(16),
        }}
      >
        <Box sx={{ my: "auto" }}>{children}</Box>
      </ScrollArea>
      <Box
        sx={{
          flexShrink: 0,
          display: "flex",
          justifyContent: "flex-end",
          position: "relative",
          zIndex: 1,
          "&::before": {
            content: EMPTY_PSEUDO_CONTENT,
            position: "absolute",
            left: 0,
            right: 0,
            top: -16,
            height: 16,
            background: (theme) =>
              `linear-gradient(to top, ${theme.vars?.palette.background.default}, transparent)`,
            pointerEvents: "none",
          },
        }}
      >
        {actions}
      </Box>
    </Stack>
  );
};

export type DualPaneLayoutProps = {
  left?: React.ReactNode;
  right?: React.ReactNode;
  rightSx?: SxProps;
  flex?: [number | { xs: number; md: number }, number];
};

export const DualPaneLayout = ({
  left,
  right,
  rightSx,
  flex = [1, 1],
}: DualPaneLayoutProps) => {
  const isDarkTheme = useIsDarkMode();

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "row",
        alignItems: "stretch",
        gap: 5,
        width: "100%",
        height: "100%",
        p: 5,
        pt: 2,
      }}
    >
      {left && (
        <Box
          sx={{
            flex: flex[0],
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
            minWidth: 0,
          }}
        >
          {left}
        </Box>
      )}

      {right && (
        <Box
          sx={{
            flex: flex[1],
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 4,
            bgcolor: "level1",
            minWidth: 0,
            minHeight: 0,
            overflow: "hidden",
            p: 1,
            "& img": {
              maxWidth: "100%",
              maxHeight: "100%",
              objectFit: "contain",
              filter: isDarkTheme ? "invert(1) hue-rotate(185deg)" : "none",
            },
            ...rightSx,
          }}
        >
          {right}
        </Box>
      )}
    </Box>
  );
};
