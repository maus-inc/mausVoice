import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import {
  Box,
  Button,
  ButtonBase,
  Stack,
  type SxProps,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { motion } from "framer-motion";
import { FormattedMessage, useIntl } from "react-intl";
import { useNavigate } from "react-router-dom";
import {
  goBackOnboardingPage,
  goBackToOnboardingStep,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import type { OnboardingPageKey } from "../../state/onboarding.state";
import { getAppState } from "../../store";
import {
  cssTransition,
  reducedMotionQuery,
  springSoft,
} from "../../styles/motion";
import { hairline, insetRim, premiumSurface } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";

export const BackButton = ({
  onClick,
  label,
}: {
  onClick?: () => void;
  label?: React.ReactNode;
}) => {
  const navigate = useNavigate();

  const handleClick = () => {
    trackButtonClick("onboarding_back");
    if (onClick) {
      onClick();
      return;
    }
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
      size="small"
      startIcon={<ArrowLeft size={16} strokeWidth={1.9} />}
      sx={{
        color: "text.secondary",
        fontWeight: 500,
        ml: -1,
        "&:hover": { color: "text.primary" },
      }}
    >
      {label ?? <FormattedMessage defaultMessage="Back" />}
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
  label,
  loading = false,
}: {
  onClick: () => void;
  disabled?: boolean;
  label?: React.ReactNode;
  loading?: boolean;
}) => {
  return (
    <Button
      variant="contained"
      endIcon={<ArrowRight size={17} strokeWidth={1.9} />}
      onClick={onClick}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {label ?? <FormattedMessage defaultMessage="Continue" />}
    </Button>
  );
};

export const OnboardingFormHeader = ({
  eyebrow,
  title,
  subtitle,
}: {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
}) => {
  return (
    <Box sx={{ mb: 0.5 }}>
      {eyebrow && (
        <Typography
          variant="caption"
          sx={{
            display: "block",
            color: "text.secondary",
            fontFamily: "var(--font-data)",
            fontVariantNumeric: "tabular-nums",
            letterSpacing: "0.02em",
            mb: 0.75,
          }}
        >
          {eyebrow}
        </Typography>
      )}
      <Typography
        variant="h4"
        // Each onboarding page renders only this title, and `OnboardingPage`
        // puts it straight inside a plain `Stack` with no other heading, so an
        // `h4` here was a skipped-level heading under no `h1`. `component` keeps
        // the h4 typography and its size while making the level correct.
        component="h1"
        sx={{
          fontWeight: 600,
          letterSpacing: "-0.02em",
          lineHeight: 1.15,
          pb: subtitle ? 1 : 0,
          textWrap: "balance",
        }}
      >
        {title}
      </Typography>
      {subtitle && (
        <Typography
          variant="body2"
          component="div"
          sx={{
            color: "text.secondary",
            lineHeight: 1.55,
            maxWidth: 480,
          }}
        >
          {subtitle}
        </Typography>
      )}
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
        width: "100%",
      }}
    >
      {back && (
        <Box
          sx={{
            flexShrink: 0,
            position: "relative",
            zIndex: 1,
            pb: 0.5,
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
      )}
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          scrollbarGutter: "stable",
          display: "flex",
          flexDirection: "column",
          py: { xs: 1.5, sm: 2.5 },
          px: 0.25,
        }}
      >
        <Box sx={{ my: "auto", width: "100%" }}>{children}</Box>
      </Box>
      {actions && (
        <Box
          sx={{
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            flexWrap: "wrap",
            gap: 1.25,
            pt: 1.5,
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
      )}
    </Stack>
  );
};

export type DualPaneLayoutProps = {
  left?: React.ReactNode;
  right?: React.ReactNode;
  rightSx?: SxProps;
  flex?: [number | { xs: number; md: number }, number];
  stackBelowMd?: boolean;
};

export const DualPaneLayout = ({
  left,
  right,
  rightSx,
  flex = [1.05, 0.95],
  stackBelowMd = false,
}: DualPaneLayoutProps) => {
  const isDarkTheme = useIsDarkMode();

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: stackBelowMd ? { xs: "column", md: "row" } : "row",
        alignItems: "stretch",
        gap: stackBelowMd ? { xs: 2.5, md: 4, lg: 5 } : { xs: 0, md: 4, lg: 5 },
        width: "100%",
        maxWidth: 1120,
        height: "100%",
        mx: "auto",
        px: { xs: 2.5, sm: 4, md: 5 },
        pt: { xs: 1.5, sm: 2 },
        pb: { xs: 2.5, sm: 3.5 },
        minHeight: 0,
        overflowY: stackBelowMd ? { xs: "auto", md: "hidden" } : "hidden",
      }}
    >
      {left && (
        <Box
          sx={{
            flex: stackBelowMd ? { xs: "0 0 auto", md: flex[0] } : flex[0],
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
            minWidth: 0,
            width: "100%",
            maxWidth: { xs: 560, md: "none" },
            mx: { xs: "auto", md: 0 },
          }}
        >
          {left}
        </Box>
      )}

      {right && (
        <Box
          sx={{
            flex: stackBelowMd ? { xs: "0 0 auto", md: flex[1] } : flex[1],
            display: stackBelowMd ? "flex" : { xs: "none", md: "flex" },
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 4,
            bgcolor: "level1",
            border: isDarkTheme ? hairline.dark(0.07) : hairline.light(0.07),
            boxShadow: isDarkTheme ? insetRim.dark : insetRim.light,
            minWidth: 0,
            minHeight: 0,
            width: "100%",
            maxWidth: stackBelowMd ? { xs: 560, md: "none" } : undefined,
            mx: stackBelowMd ? { xs: "auto", md: 0 } : undefined,
            overflow: stackBelowMd ? { xs: "visible", md: "hidden" } : "hidden",
            p: { xs: 2, sm: 3 },
            "& img": {
              maxWidth: "100%",
              maxHeight: "100%",
              objectFit: "contain",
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

export const OnboardingStageCard = ({
  children,
  sx,
}: {
  children: React.ReactNode;
  sx?: SxProps;
}) => {
  const isDark = useIsDarkMode();
  return (
    <Box
      sx={{
        width: "100%",
        maxWidth: 380,
        borderRadius: 3,
        bgcolor: "background.default",
        border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
        boxShadow: isDark
          ? premiumSurface.dark.rest
          : premiumSurface.light.rest,
        p: 3,
        ...sx,
      }}
    >
      {children}
    </Box>
  );
};

const getStepLabel = (
  page: OnboardingPageKey,
  intl: ReturnType<typeof useIntl>,
): string => {
  switch (page) {
    case "signIn":
      return intl.formatMessage({ defaultMessage: "Name" });
    case "chooseTranscription":
      return intl.formatMessage({ defaultMessage: "Processing" });
    case "personalCredentials":
      return intl.formatMessage({ defaultMessage: "API keys" });
    case "micPerms":
      return intl.formatMessage({ defaultMessage: "Microphone access" });
    case "a11yPerms":
      return intl.formatMessage({ defaultMessage: "Accessibility" });
    case "keybindings":
      return intl.formatMessage({ defaultMessage: "Shortcut" });
    case "micCheck":
      return intl.formatMessage({ defaultMessage: "Mic test" });
    case "tutorial":
      return intl.formatMessage({ defaultMessage: "Practice" });
    default:
      return intl.formatMessage({ defaultMessage: "Setup" });
  }
};

export const OnboardingProgress = ({
  steps,
  currentPage,
  history,
}: {
  steps: OnboardingPageKey[];
  currentPage: OnboardingPageKey;
  history: OnboardingPageKey[];
}) => {
  const intl = useIntl();
  const isDark = useIsDarkMode();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const currentIndex = Math.max(0, steps.indexOf(currentPage));
  const totalSteps = steps.length;
  const percent =
    totalSteps > 1 ? Math.round((currentIndex / (totalSteps - 1)) * 100) : 100;

  return (
    <Box
      component="nav"
      aria-label={intl.formatMessage({
        defaultMessage: "Onboarding progress",
      })}
      sx={{
        width: "100%",
        maxWidth: 1120,
        mx: "auto",
        px: { xs: 2.5, sm: 4, md: 5 },
        pt: { xs: 1.5, sm: 2.25 },
        pb: 1,
        flexShrink: 0,
      }}
    >
      <Stack spacing={1.25}>
        <Stack
          direction="row"
          spacing={2}
          sx={{ alignItems: "center", justifyContent: "space-between" }}
        >
          <Typography
            variant="caption"
            sx={{
              color: "text.secondary",
              fontFamily: "var(--font-data)",
              fontVariantNumeric: "tabular-nums",
              whiteSpace: "nowrap",
            }}
          >
            <FormattedMessage
              defaultMessage="Step {current} of {total}"
              values={{ current: currentIndex + 1, total: totalSteps }}
            />
          </Typography>

          <Box
            component="ol"
            sx={{
              display: { xs: "none", sm: "flex" },
              alignItems: "center",
              gap: 0.75,
              listStyle: "none",
              m: 0,
              p: 0,
              minWidth: 0,
              flexWrap: "wrap",
              justifyContent: "flex-end",
            }}
          >
            {steps.map((step, index) => {
              const isCurrent = step === currentPage;
              const isCompleted = index < currentIndex;
              const canJumpBack = isCompleted && history.includes(step);
              const label = getStepLabel(step, intl);

              return (
                <Box component="li" key={step}>
                  <ButtonBase
                    disabled={!canJumpBack}
                    aria-current={isCurrent ? "step" : undefined}
                    onClick={() => {
                      if (canJumpBack) {
                        trackButtonClick("onboarding_stepper_jump", {
                          target: step,
                        });
                        goBackToOnboardingStep(step);
                      }
                    }}
                    sx={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 0.5,
                      px: 1,
                      py: 0.35,
                      borderRadius: 999,
                      fontSize: "0.72rem",
                      fontWeight: isCurrent ? 600 : 500,
                      color: isCurrent
                        ? "text.primary"
                        : isCompleted
                          ? "text.secondary"
                          : "text.disabled",
                      bgcolor: isCurrent ? "action.selected" : "transparent",
                      transition: cssTransition("background-color"),
                      cursor: canJumpBack ? "pointer" : "default",
                      "&:hover": canJumpBack
                        ? { bgcolor: "action.hover", color: "text.primary" }
                        : undefined,
                    }}
                  >
                    {isCompleted && (
                      <Check size={11} strokeWidth={2.2} aria-hidden="true" />
                    )}
                    <span>{label}</span>
                  </ButtonBase>
                </Box>
              );
            })}
          </Box>

          <Typography
            variant="caption"
            sx={{
              display: { xs: "block", sm: "none" },
              fontWeight: 600,
              color: "text.primary",
            }}
          >
            {getStepLabel(currentPage, intl)}
          </Typography>
        </Stack>

        <Box
          role="progressbar"
          aria-valuenow={currentIndex + 1}
          aria-valuemin={1}
          aria-valuemax={totalSteps}
          aria-label={intl.formatMessage(
            {
              defaultMessage: "Setup progress: {percent}%",
            },
            { percent },
          )}
          sx={{
            position: "relative",
            width: "100%",
            height: 3,
            borderRadius: 999,
            bgcolor: isDark
              ? "rgba(242, 241, 238, 0.1)"
              : "rgba(28, 29, 32, 0.1)",
            overflow: "hidden",
          }}
        >
          <motion.div
            initial={false}
            animate={{
              scaleX: Math.max(0.06, (currentIndex + 1) / totalSteps),
            }}
            transition={reducedMotion ? { duration: 0 } : springSoft}
            style={{
              height: "100%",
              width: "100%",
              transformOrigin: "left center",
              backgroundColor: "var(--app-palette-text-primary)",
              borderRadius: 999,
            }}
          />
        </Box>
      </Stack>
    </Box>
  );
};
