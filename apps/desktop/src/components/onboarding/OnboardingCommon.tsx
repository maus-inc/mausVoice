import { RADIUS_CONTROL, RADIUS_PILL, RADIUS_STAGE } from "../../styles/radii";
import { ArrowLeft, ArrowRight } from "lucide-react";
import {
  Box,
  Button,
  ButtonBase,
  Stack,
  type SxProps,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { motion } from "framer-motion";
import { createContext, useContext, useId, useMemo, useState } from "react";
import { AnimatedStatusSwap } from "./AnimatedStatusSwap";
import { createPortal } from "react-dom";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { useNavigate } from "react-router-dom";
import {
  goBackOnboardingPage,
  goBackToOnboardingStep,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import type { OnboardingPageKey } from "../../state/onboarding.state";
import { getAppState } from "../../store";
import { visuallyHidden } from "../../styles/a11y";
import {
  cssTransition,
  duration,
  easeOutQuint,
  reducedMotionQuery,
  springSnappy,
} from "../../styles/motion";
import { highlight, ink } from "../../styles/palette";
import { trackButtonClick } from "../../utils/analytics.utils";
import { getOnboardingPrimaryButtonSx } from "./onboarding-styles";

type OnboardingFooterSlots = {
  backSlot: HTMLDivElement | null;
  actionsSlot: HTMLDivElement | null;
};

const OnboardingFooterContext = createContext<OnboardingFooterSlots | null>(
  null,
);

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
        "& .MuiButton-startIcon": {
          transition: cssTransition("transform", duration.fast, easeOutQuint),
        },
        "&:hover": { color: "text.primary", bgcolor: "transparent" },
        "&:hover .MuiButton-startIcon": { transform: "translateX(-2px)" },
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
        tabIndex={-1}
        data-onboarding-step-heading="true"
        sx={{
          fontSize: { xs: "1.625rem", sm: "2rem" },
          fontWeight: 560,
          letterSpacing: "-0.032em",
          lineHeight: 1.08,
          color: "text.primary",
          pb: subtitle ? 1.25 : 0,
          textWrap: "balance",
          "&:focus": { outline: "none" },
        }}
      >
        {title}
      </Typography>
      {subtitle && (
        <Typography
          component="div"
          sx={{
            fontSize: "0.9375rem",
            color: "text.secondary",
            lineHeight: 1.55,
            maxWidth: 460,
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
  const footer = useContext(OnboardingFooterContext);
  const thumb = isDark ? highlight(0.14) : ink(0.14);
  const thumbHover = isDark ? highlight(0.28) : ink(0.26);
  const useFooterBack = Boolean(footer?.backSlot && back);
  const useFooterActions = Boolean(footer?.actionsSlot && actions);

  return (
    <Stack
      sx={{
        flex: 1,
        minHeight: 0,
        width: "100%",
        justifyContent: "space-between",
      }}
    >
      {useFooterBack && footer?.backSlot && createPortal(back, footer.backSlot)}
      {!useFooterBack && back && (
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
          py: { xs: 1.5, md: 2.5 },
          "@media (max-height: 680px)": { py: 0.75 },
          pl: 0.25,
          pr: 1.75,
        }}
      >
        <Box sx={{ width: "100%", my: { xs: 0, md: "auto" } }}>{children}</Box>
      </Box>
      {useFooterActions &&
        footer?.actionsSlot &&
        createPortal(actions, footer.actionsSlot)}
      {!useFooterActions && actions && (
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
 * Open two-column layout proportioned vertically inside the viewport. A subtle
 * neutral studio spotlight grounds each step's artifact without boxing it in.
 */
const getStagePaneSurfaceSx = (isDark: boolean) => ({
  bgcolor: isDark ? highlight(0.018) : ink(0.024),
  backgroundImage: isDark
    ? `radial-gradient(ellipse 84% 72% at 50% 22%, ${highlight(0.058)} 0%, ${highlight(0.02)} 58%, ${highlight(0.01)} 100%)`
    : `radial-gradient(ellipse 82% 74% at 50% 20%, ${highlight(0.88)} 0%, ${ink(0.022)} 70%, ${ink(0.036)} 100%)`,
  borderRadius: RADIUS_STAGE,
  border: isDark ? `1px solid ${highlight(0.048)}` : `1px solid ${ink(0.045)}`,
  "@media (prefers-contrast: more)": {
    borderColor: isDark ? highlight(0.28) : ink(0.28),
  },
  "@media (forced-colors: active)": {
    border: "1px solid CanvasText",
  },
  boxShadow: isDark
    ? `inset 0 1px 0 ${highlight(0.06)}, inset 0 -1px 0 ${ink(0.4)}`
    : `inset 0 1px 0 ${highlight(0.75)}, inset 0 -1px 0 ${ink(0.03)}`,
});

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
}) => {
  const isDark = useIsDarkMode();

  return (
    <Box
      sx={{
        flex: stackBelowMd ? { xs: "0 0 auto", md: flexValue } : flexValue,
        display: stackBelowMd ? "flex" : { xs: "none", md: "flex" },
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        ...getStagePaneSurfaceSx(isDark),
        minWidth: 0,
        minHeight: stackBelowMd
          ? { xs: 256, md: "min(460px, 100%)" }
          : { md: "min(460px, 100%)" },
        maxHeight: { md: 580 },
        height: { md: "100%" },
        width: "100%",
        maxWidth: stackBelowMd ? { xs: 560, md: "none" } : undefined,
        mx: stackBelowMd ? { xs: "auto", md: 0 } : undefined,
        overflow: stackBelowMd ? { xs: "visible", md: "hidden" } : "hidden",
        p: { xs: 2.5, sm: 3, md: 3.5 },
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

const OnboardingFooterRail = ({
  setBackSlot,
  setActionsSlot,
}: {
  setBackSlot: (node: HTMLDivElement | null) => void;
  setActionsSlot: (node: HTMLDivElement | null) => void;
}) => (
  <Box
    sx={{
      display: { xs: "none", md: "flex" },
      alignItems: "center",
      justifyContent: "space-between",
      gap: 2,
      flexShrink: 0,
      width: "100%",
      minHeight: 72,
      py: 2,
      "@media (max-height: 680px)": { minHeight: 58, py: 1.25 },
    }}
  >
    <Box
      ref={setBackSlot}
      sx={{ display: "flex", alignItems: "center", gap: 1.25, minHeight: 36 }}
    />
    <Box
      ref={setActionsSlot}
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-end",
        flexWrap: "wrap",
        gap: 1.25,
        minHeight: 40,
      }}
    />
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
  const theme = useTheme();
  const isMdUp = useMediaQuery(theme.breakpoints.up("md"));
  const [backSlot, setBackSlot] = useState<HTMLDivElement | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null);
  const footerValue = useMemo(
    () => (isMdUp ? { backSlot, actionsSlot } : null),
    [isMdUp, backSlot, actionsSlot],
  );
  const leftFlex = stackBelowMd ? { xs: "0 0 auto", md: flex[0] } : flex[0];

  return (
    <OnboardingFooterContext.Provider value={footerValue}>
      <Box
        sx={{
          display: "flex",
          flexDirection: "column",
          width: "100%",
          maxWidth: 1120,
          height: "100%",
          mx: "auto",
          px: { xs: 2.5, sm: 4, md: 5 },
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        <Box
          sx={{
            flex: 1,
            display: "flex",
            flexDirection: stackBelowMd ? { xs: "column", md: "row" } : "row",
            alignItems: { xs: "stretch", md: "center" },
            justifyContent: { md: "center" },
            gap: stackBelowMd
              ? { xs: 2.5, md: 7, lg: 9 }
              : { xs: 0, md: 7, lg: 9 },
            width: "100%",
            pt: { xs: 1, sm: 1.5 },
            pb: { xs: 2.5, sm: 3, md: 1.5 },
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
                minHeight: { md: "min(440px, 100%)" },
                maxHeight: { md: 600 },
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

        <OnboardingFooterRail
          setBackSlot={setBackSlot}
          setActionsSlot={setActionsSlot}
        />
      </Box>
    </OnboardingFooterContext.Provider>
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
  if (isCurrent) return isDark ? highlight(0.94) : ink(0.92);
  if (isCompleted) return isDark ? highlight(0.44) : ink(0.42);
  return isDark ? highlight(0.18) : ink(0.16);
};

const StepBarFill = ({
  isCurrent,
  indicatorId,
  reducedMotion,
  currentColor,
}: {
  isCurrent: boolean;
  indicatorId: string;
  reducedMotion: boolean;
  currentColor: string;
}) =>
  isCurrent ? (
    <Box
      component={motion.span}
      layoutId={indicatorId}
      transition={reducedMotion ? { duration: 0 } : springSnappy}
      sx={{
        position: "absolute",
        inset: 0,
        borderRadius: RADIUS_PILL,
        bgcolor: currentColor,
        "@media (forced-colors: active)": {
          border: "1.5px solid Highlight",
        },
      }}
    />
  ) : null;

const getStepBarForcedColorsSx = (isCurrent: boolean, isCompleted: boolean) => {
  if (isCurrent) return undefined;
  return {
    border: isCompleted ? "1px solid CanvasText" : "1px solid GrayText",
  };
};

const StepSegment = ({
  step,
  label,
  isCurrent,
  isCompleted,
  canNavigate,
  isDark,
  reducedMotion,
  indicatorId,
}: {
  step: OnboardingPageKey;
  label: string;
  isCurrent: boolean;
  isCompleted: boolean;
  canNavigate: boolean;
  isDark: boolean;
  reducedMotion: boolean;
  indicatorId: string;
}) => {
  const trackColor = getStepBarColor(false, isCompleted, isDark);
  const currentColor = isDark ? highlight(0.94) : ink(0.92);
  const bar = (
    <Box
      component="span"
      aria-hidden="true"
      sx={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: isCurrent ? 28 : 10,
        height: 3,
        borderRadius: RADIUS_PILL,
        bgcolor: isCurrent ? "transparent" : trackColor,
        "@media (forced-colors: active)": getStepBarForcedColorsSx(
          isCurrent,
          isCompleted,
        ),
        transition: reducedMotion
          ? "none"
          : cssTransition(
              "background-color, width",
              duration.base,
              easeOutQuint,
            ),
      }}
    >
      <StepBarFill
        isCurrent={isCurrent}
        indicatorId={indicatorId}
        reducedMotion={reducedMotion}
        currentColor={currentColor}
      />
    </Box>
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
      title={label}
      sx={{
        py: 1,
        px: 0.25,
        display: "inline-flex",
        alignItems: "center",
      }}
    >
      <Box component="span" sx={visuallyHidden}>
        {label}
      </Box>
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
  const indicatorId = useId();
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
        pt: { xs: 1.5, sm: 2.25 },
        "@media (max-height: 680px)": { pt: 1.25 },
        flexShrink: 0,
      }}
    >
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: "1fr auto 1fr",
          alignItems: "center",
          gap: 2,
          minHeight: 32,
          pb: 1,
          "@media (max-height: 680px)": { minHeight: 26, pb: 0.75 },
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
                aria-current={isCurrent ? "step" : undefined}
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
                  indicatorId={`${indicatorId}-active-step`}
                />
              </Box>
            );
          })}
        </Box>

        <Box
          sx={{
            position: "relative",
            overflow: "hidden",
            display: "flex",
            justifyContent: "flex-end",
            minHeight: 20,
          }}
        >
          <AnimatedStatusSwap
            swapKey={currentPage}
            reducedMotion={reducedMotion}
            yOffset={5}
          >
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
          </AnimatedStatusSwap>
        </Box>
      </Box>
    </Box>
  );
};
