import {
  RADIUS_CONTROL,
  RADIUS_INPUT,
  RADIUS_PILL,
  RADIUS_STAGE,
} from "../../styles/radii";
import { ArrowLeft, ArrowRight } from "lucide-react";
import {
  Box,
  Button,
  ButtonBase,
  Stack,
  type SxProps,
  Typography,
  useMediaQuery,
} from "@mui/material";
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
  duration,
  easeOutQuint,
  reducedMotionQuery,
} from "../../styles/motion";
import { highlight, ink, surfaceAlpha, surfaces } from "../../styles/palette";
import { hairline } from "../../styles/shadows";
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
      startIcon={<ArrowLeft size={15} strokeWidth={1.85} />}
      sx={{
        color: "text.secondary",
        fontWeight: 500,
        borderRadius: RADIUS_CONTROL,
        ml: -1,
        px: 1,
        minHeight: 30,
        transition: cssTransition("color", duration.fast),
        "&:hover": { color: "text.primary", bgcolor: "transparent" },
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
  hideActionsBelowMd?: boolean;
};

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
      endIcon={<ArrowRight size={16} strokeWidth={1.85} />}
      onClick={onClick}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      sx={{
        borderRadius: RADIUS_INPUT,
        px: 2.5,
        py: 1,
        fontWeight: 560,
        letterSpacing: "-0.01em",
        whiteSpace: "nowrap",
        boxShadow: "none",
        transition: cssTransition("transform", duration.instant),
        "&:hover": { boxShadow: "none" },
        "&:active": { transform: "scale(0.975)" },
      }}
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
    <Box sx={{ mb: 0.75 }}>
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
        component="h1"
        sx={{
          fontSize: { xs: "1.625rem", sm: "1.9rem" },
          fontWeight: 560,
          letterSpacing: "-0.03em",
          lineHeight: 1.12,
          color: "text.primary",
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
            fontSize: "0.92rem",
            lineHeight: 1.55,
            maxWidth: 460,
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
  hideActionsBelowMd = false,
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
          pt: { xs: 1.5, sm: 2.5, md: 3.5 },
          pb: 2,
          pl: 0.25,
          pr: 1.5,
        }}
      >
        <Box sx={{ width: "100%" }}>{children}</Box>
      </Box>
      {actions && (
        <Box
          sx={{
            flexShrink: 0,
            display: hideActionsBelowMd ? { xs: "none", md: "flex" } : "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            flexWrap: "wrap",
            gap: 1.25,
            pt: 1.75,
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
  narrowActions?: React.ReactNode;
  rightSx?: SxProps;
  flex?: [number | { xs: number; md: number }, number];
  stackBelowMd?: boolean;
};

/**
 * Open two-column studio layout. Left task column sits directly on the window
 * canvas with zero wrapper box; right stage provides one calm tonal plane with
 * subtle overhead studio light so hero objects breathe without nested frames.
 */
const resolveStageChrome = (isDark: boolean) => ({
  bgcolor: isDark
    ? surfaceAlpha(surfaces.dark.level1, 0.72)
    : surfaceAlpha(surfaces.light.level2, 0.58),
  backgroundImage: isDark
    ? `radial-gradient(75% 58% at 50% 18%, ${highlight(0.055)} 0%, transparent 72%)`
    : `radial-gradient(75% 58% at 50% 18%, ${highlight(0.85)} 0%, transparent 74%)`,
  border: isDark ? hairline.dark(0.055) : hairline.light(0.055),
});

const StagePane = ({
  children,
  flexValue,
  stackBelowMd,
  isDark,
  rightSx,
}: {
  children: React.ReactNode;
  flexValue: number;
  stackBelowMd: boolean;
  isDark: boolean;
  rightSx?: SxProps;
}) => {
  const chrome = resolveStageChrome(isDark);
  return (
    <Box
      sx={{
        flex: stackBelowMd ? { xs: "0 0 auto", md: flexValue } : flexValue,
        display: stackBelowMd ? "flex" : { xs: "none", md: "flex" },
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: RADIUS_STAGE,
        bgcolor: chrome.bgcolor,
        backgroundImage: chrome.backgroundImage,
        border: chrome.border,
        minWidth: 0,
        minHeight: stackBelowMd ? { xs: 220, md: 0 } : 0,
        width: "100%",
        maxWidth: stackBelowMd ? { xs: 560, md: "none" } : undefined,
        mx: stackBelowMd ? { xs: "auto", md: 0 } : undefined,
        overflow: stackBelowMd ? { xs: "visible", md: "hidden" } : "hidden",
        p: { xs: 2.5, sm: 3.5, md: 4 },
        "& img": {
          maxWidth: "100%",
          maxHeight: "100%",
          objectFit: "contain",
        },
        ...rightSx,
      }}
    >
      {children}
    </Box>
  );
};

export const DualPaneLayout = ({
  left,
  right,
  narrowActions,
  rightSx,
  flex = [1.02, 0.98],
  stackBelowMd = false,
}: DualPaneLayoutProps) => {
  const isDark = useIsDarkMode();
  const leftFlex = stackBelowMd ? { xs: "0 0 auto", md: flex[0] } : flex[0];

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: stackBelowMd ? { xs: "column", md: "row" } : "row",
        alignItems: "stretch",
        gap: stackBelowMd
          ? { xs: 2.5, md: 4.5, lg: 6 }
          : { xs: 0, md: 4.5, lg: 6 },
        width: "100%",
        maxWidth: 1120,
        height: "100%",
        mx: "auto",
        px: { xs: 2.5, sm: 4, md: 5 },
        pt: { xs: 1, sm: 1.5 },
        pb: { xs: 2.5, sm: 3.5 },
        minHeight: 0,
        overflowY: stackBelowMd ? { xs: "auto", md: "hidden" } : "hidden",
      }}
    >
      {left && (
        <Box
          sx={{
            flex: leftFlex,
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
        <StagePane
          flexValue={flex[1]}
          stackBelowMd={stackBelowMd}
          isDark={isDark}
          rightSx={rightSx}
        >
          {right}
        </StagePane>
      )}

      {stackBelowMd && narrowActions && (
        <Box
          sx={{
            display: { xs: "flex", md: "none" },
            alignItems: "center",
            justifyContent: "flex-end",
            flexWrap: "wrap",
            gap: 1.25,
            width: "100%",
            maxWidth: 560,
            mx: "auto",
            pt: 0.5,
            pb: 1.5,
            flexShrink: 0,
          }}
        >
          {narrowActions}
        </Box>
      )}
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

const getStepBarColor = (
  isCurrent: boolean,
  isCompleted: boolean,
  isDark: boolean,
): string => {
  if (isCurrent) return isDark ? highlight(0.9) : ink(0.88);
  if (isCompleted) return isDark ? highlight(0.38) : ink(0.36);
  return isDark ? highlight(0.14) : ink(0.13);
};

const StepSegment = ({
  step,
  label,
  isCurrent,
  isCompleted,
  canNavigate,
  isDark,
  reducedMotion,
}: {
  step: OnboardingPageKey;
  label: string;
  isCurrent: boolean;
  isCompleted: boolean;
  canNavigate: boolean;
  isDark: boolean;
  reducedMotion: boolean;
}) => {
  const barColor = getStepBarColor(isCurrent, isCompleted, isDark);
  const bar = (
    <Box
      component="span"
      aria-hidden="true"
      sx={{
        display: "inline-block",
        width: isCurrent ? 28 : 14,
        height: 3,
        borderRadius: RADIUS_PILL,
        bgcolor: barColor,
        transition: reducedMotion
          ? "none"
          : cssTransition("background-color", duration.base, easeOutQuint),
      }}
    />
  );

  if (canNavigate) {
    return (
      <ButtonBase
        onClick={() => {
          trackButtonClick(`onboarding_step_${step}`);
          goBackToOnboardingStep(step);
        }}
        aria-label={label}
        title={label}
        sx={{
          py: 1,
          px: 0.25,
          borderRadius: RADIUS_CONTROL,
          display: "inline-flex",
          alignItems: "center",
          "&:hover > span": {
            bgcolor: isDark ? highlight(0.65) : ink(0.62),
          },
          "&:focus-visible": {
            outline: isDark
              ? `2px solid ${highlight(0.75)}`
              : `2px solid ${ink(0.75)}`,
            outlineOffset: 2,
          },
        }}
      >
        <Box component="span" sx={{ display: "inline-flex" }}>
          {bar}
        </Box>
      </ButtonBase>
    );
  }

  return (
    <Box
      aria-current={isCurrent ? "step" : undefined}
      aria-label={label}
      title={label}
      sx={{
        py: 1,
        px: 0.25,
        display: "inline-flex",
        alignItems: "center",
      }}
    >
      {bar}
    </Box>
  );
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
  const currentLabel = getStepLabel(currentPage, intl);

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
        pt: { xs: 1.75, sm: 2.25 },
        pb: 0.75,
        flexShrink: 0,
      }}
    >
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: "1fr auto 1fr",
          alignItems: "center",
          gap: 2,
          minHeight: 28,
        }}
      >
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
            fontFamily: "var(--font-data)",
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
            fontSize: "0.73rem",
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
            display: "flex",
            alignItems: "center",
            gap: 0.5,
            listStyle: "none",
            m: 0,
            p: 0,
          }}
        >
          {steps.map((step, index) => {
            const isCurrent = step === currentPage;
            const isCompleted = index < currentIndex;
            const canNavigate = isCompleted && history.includes(step);
            return (
              <Box
                component="li"
                key={step}
                sx={{ display: "inline-flex", alignItems: "center" }}
              >
                <StepSegment
                  step={step}
                  label={getStepLabel(step, intl)}
                  isCurrent={isCurrent}
                  isCompleted={isCompleted}
                  canNavigate={canNavigate}
                  isDark={isDark}
                  reducedMotion={reducedMotion}
                />
              </Box>
            );
          })}
        </Box>

        <Typography
          variant="caption"
          sx={{
            color: "text.primary",
            fontWeight: 540,
            fontSize: "0.78rem",
            textAlign: "right",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {currentLabel}
        </Typography>
      </Box>
    </Box>
  );
};
