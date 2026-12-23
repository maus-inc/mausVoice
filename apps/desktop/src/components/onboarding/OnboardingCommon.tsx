import { RADIUS_CONTROL, RADIUS_PILL } from "../../styles/radii";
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
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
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
import { highlight, ink } from "../../styles/palette";
import { trackButtonClick } from "../../utils/analytics.utils";
import { getOnboardingPrimaryButtonSx } from "./onboarding-styles";

export const BackButton = ({
  onClick,
  label,
}: {
  onClick?: () => void;
  label?: React.ReactNode;
}) => {
  const navigate = useNavigate();

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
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
      goBackOnboardingPage({ isKeyboard: event.detail === 0 });
    }
  };

  return (
    <Button
      onClick={handleClick}
      size="small"
      startIcon={<ArrowLeft size={15} strokeWidth={1.9} />}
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
  const isDark = useIsDarkMode();
  return (
    <Button
      variant="contained"
      endIcon={<ArrowRight size={16} strokeWidth={1.9} />}
      onClick={onClick}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      sx={(theme) => getOnboardingPrimaryButtonSx(isDark, theme)}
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
        component="h1"
        sx={{
          typography: { xs: "headlineSmall", sm: "headlineMedium" },
          fontWeight: 580,
          letterSpacing: "-0.032em",
          lineHeight: 1.1,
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
            lineHeight: 1.55,
            maxWidth: 472,
            textWrap: "balance",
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
  const isDark = useIsDarkMode();
  const thumb = isDark ? highlight(0.14) : ink(0.14);
  const thumbHover = isDark ? highlight(0.28) : ink(0.26);

  return (
    <Stack
      sx={{
        flex: 1,
        minHeight: 0,
        width: "100%",
        justifyContent: "space-between",
      }}
    >
      {back && (
        <Box
          sx={{
            flexShrink: 0,
            position: "relative",
            zIndex: 1,
            pb: 1,
            "@media (max-height: 680px)": { pb: 0.5 },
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
          // Chromium >= 121 switches to the spec scrollbar renderer (with GTK
          // arrow buttons on Linux) whenever scrollbar-width/color are set,
          // ignoring ::-webkit-scrollbar. Gate them to engines without webkit
          // scrollbar pseudo-elements so Chromium keeps the 4px translucent pill.
          "@supports not selector(::-webkit-scrollbar)": {
            scrollbarWidth: "thin",
            scrollbarColor: `${thumb} transparent`,
          },
          "&::-webkit-scrollbar": { width: 4 },
          "&::-webkit-scrollbar-track": { background: "transparent" },
          "&::-webkit-scrollbar-thumb": {
            backgroundColor: thumb,
            borderRadius: RADIUS_PILL,
          },
          "&::-webkit-scrollbar-thumb:hover": {
            backgroundColor: thumbHover,
          },
          display: "flex",
          flexDirection: "column",
          py: { xs: 1.5, md: 2 },
          "@media (max-height: 680px)": { py: 0.75 },
          pl: 0.25,
          pr: 1.75,
        }}
      >
        <Box sx={{ width: "100%", my: { xs: 0, md: "auto" } }}>{children}</Box>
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
            "@media (max-height: 680px)": { pt: 1 },
            pb: 0.25,
            pr: 1.75,
            position: "relative",
            zIndex: 1,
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
 * Open two-column layout proportioned vertically inside the viewport. The right
 * pane stays transparent so each step's own card or object sits directly on
 * the app canvas rather than inside an extra rounded slab.
 */
const StagePane = ({
  children,
  flexValue,
  stackBelowMd,
  rightSx,
}: {
  children: React.ReactNode;
  flexValue: number;
  stackBelowMd: boolean;
  rightSx?: SxProps;
}) => (
  <Box
    sx={{
      flex: stackBelowMd ? { xs: "0 0 auto", md: flexValue } : flexValue,
      display: stackBelowMd ? "flex" : { xs: "none", md: "flex" },
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      bgcolor: "transparent",
      minWidth: 0,
      minHeight: stackBelowMd
        ? { xs: 240, md: "min(460px, 100%)" }
        : { md: "min(460px, 100%)" },
      maxHeight: { md: 580 },
      height: { md: "100%" },
      width: "100%",
      maxWidth: stackBelowMd ? { xs: 560, md: "none" } : undefined,
      mx: stackBelowMd ? { xs: "auto", md: 0 } : undefined,
      overflow: stackBelowMd ? { xs: "visible", md: "hidden" } : "hidden",
      p: { xs: 1.25, sm: 1.5, md: 1 },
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

export const DualPaneLayout = ({
  left,
  right,
  narrowActions,
  rightSx,
  flex = [1.02, 0.98],
  stackBelowMd = false,
}: DualPaneLayoutProps) => {
  const leftFlex = stackBelowMd ? { xs: "0 0 auto", md: flex[0] } : flex[0];

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: stackBelowMd ? { xs: "column", md: "row" } : "row",
        alignItems: { xs: "stretch", md: "center" },
        justifyContent: { md: "center" },
        gap: stackBelowMd ? { xs: 2.5, md: 6, lg: 8 } : { xs: 0, md: 6, lg: 8 },
        width: "100%",
        maxWidth: 1120,
        height: "100%",
        mx: "auto",
        px: { xs: 2.5, sm: 4, md: 5 },
        pt: { xs: 0.75, sm: 1 },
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
            minHeight: { md: "min(460px, 100%)" },
            maxHeight: { md: 580 },
            height: { md: "100%" },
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

const STEP_LABEL_MESSAGES = defineMessages({
  signIn: { defaultMessage: "Name" },
  chooseTranscription: { defaultMessage: "Processing" },
  personalCredentials: { defaultMessage: "API keys" },
  micPerms: { defaultMessage: "Microphone access" },
  a11yPerms: { defaultMessage: "Accessibility" },
  keybindings: { defaultMessage: "Shortcut" },
  micCheck: { defaultMessage: "Mic test" },
  tutorial: { defaultMessage: "Practice" },
  fallback: { defaultMessage: "Setup" },
});

const getStepLabel = (
  page: OnboardingPageKey,
  intl: ReturnType<typeof useIntl>,
): string => {
  const descriptor =
    page in STEP_LABEL_MESSAGES
      ? STEP_LABEL_MESSAGES[page as keyof typeof STEP_LABEL_MESSAGES]
      : STEP_LABEL_MESSAGES.fallback;
  return intl.formatMessage(descriptor);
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
        width: isCurrent ? 24 : 12,
        height: 2.5,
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
        onClick={(event) => {
          trackButtonClick(`onboarding_step_${step}`);
          goBackToOnboardingStep(step, { isKeyboard: event.detail === 0 });
        }}
        aria-label={label}
        title={label}
        sx={{
          minWidth: 24,
          minHeight: 24,
          px: 0.25,
          borderRadius: RADIUS_CONTROL,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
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
        pt: { xs: 1.5, sm: 2 },
        pb: 0.25,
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
          variant="labelSmall"
          sx={{
            color: "text.primary",
            fontWeight: 540,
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
