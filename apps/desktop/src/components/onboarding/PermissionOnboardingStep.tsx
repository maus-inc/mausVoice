import { RADIUS_CONTROL, RADIUS_PILL } from "../../styles/radii";
import {
  Check,
  ChevronRight,
  type LucideIcon,
  RefreshCw,
  ShieldAlert,
  TriangleAlert,
} from "lucide-react";
import {
  Alert,
  Box,
  Button,
  Stack,
  Typography,
  useMediaQuery,
} from "@mui/material";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { FormattedMessage } from "react-intl";
import {
  advanceResumedPermissionPage,
  goToOnboardingPage,
  markPrerequisite,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import type { OnboardingPageKey } from "../../state/onboarding.state";
import { produceAppState, useAppStore } from "../../store";
import {
  cssTransition,
  duration,
  easeOutQuint,
  reducedMotionQuery,
} from "../../styles/motion";
import { highlight, ink } from "../../styles/palette";
import { hairline } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import type { PermissionStatus } from "../../types/permission.types";
import { isPermissionAuthorized } from "../../utils/permission.utils";
import { Logo } from "../common/Logo";
import { getOnboardingStageCardSx } from "./onboarding-styles";
import { AnimatedStatusSwap } from "./AnimatedStatusSwap";
import {
  BackButton,
  DualPaneLayout,
  OnboardingContinueButton,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";
import { PermissionAccessButton } from "./PermissionAccessButton";

type PermissionKey = "microphone" | "accessibility";

type PermissionOnboardingStepProps = {
  permissionKey: PermissionKey;
  pageKey: "micPerms" | "a11yPerms";
  nextPage: OnboardingPageKey;
  icon: LucideIcon;
  sectionLabel: ReactNode;
  previewEnabledLabel: ReactNode;
  previewWaitingLabel: ReactNode;
  title: ReactNode;
  subtitle: ReactNode;
  skipLabel: ReactNode;
  deniedMessage: ReactNode;
  restrictedMessage: ReactNode;
  errorLabel: (error: string) => ReactNode;
  analyticsPrefix: "onboarding_mic" | "onboarding_a11y";
  requestPermission: () => Promise<PermissionStatus>;
  checkPermission: () => Promise<PermissionStatus>;
  extraAlert?: (context: {
    isAuthorized: boolean;
    reportError: (message: string) => void;
  }) => ReactNode;
};

const getToggleTrackSx = (authorized: boolean, isDark: boolean) => ({
  width: 42,
  height: 24,
  borderRadius: RADIUS_PILL,
  bgcolor: authorized ? "success.main" : isDark ? highlight(0.12) : ink(0.12),
  border: authorized
    ? "1px solid transparent"
    : isDark
      ? hairline.dark(0.08)
      : hairline.light(0.06),
  boxShadow: authorized
    ? `0 0 0 4px ${isDark ? highlight(0.05) : ink(0.04)}, 0 2px 8px -2px ${ink(0.24)}`
    : "none",
  position: "relative",
  flexShrink: 0,
  transition: cssTransition(
    "background-color, border-color, box-shadow",
    duration.base,
    easeOutQuint,
  ),
  "@media (forced-colors: active)": {
    border: authorized ? "2px solid Highlight" : "1px solid CanvasText",
  },
});

const getToggleThumbSx = (authorized: boolean) => ({
  position: "absolute",
  top: "2px",
  left: "2px",
  width: "18px",
  height: "18px",
  borderRadius: RADIUS_PILL,
  bgcolor: highlight(0.98),
  boxShadow: `inset 0 1px 0 ${highlight(1)}, 0 1px 3px ${ink(0.28)}, 0 0 0 0.5px ${ink(0.06)}`,
  transform: authorized ? "translateX(18px)" : "translateX(0)",
  transition: cssTransition("transform", duration.base, easeOutQuint),
  "@media (forced-colors: active)": {
    border: authorized ? "2px solid Highlight" : "2px solid CanvasText",
  },
});

const SettingsTogglePreview = ({
  authorized,
  isDark,
}: {
  authorized: boolean;
  isDark: boolean;
}) => (
  <Box aria-hidden="true" sx={getToggleTrackSx(authorized, isDark)}>
    <Box sx={getToggleThumbSx(authorized)} />
  </Box>
);

const SettingsWindowTitlebar = ({
  sectionLabel,
  isDark,
}: {
  sectionLabel: ReactNode;
  isDark: boolean;
}) => (
  <Stack
    direction="row"
    spacing={1.5}
    sx={{
      alignItems: "center",
      px: 2,
      py: 1.35,
      borderBottom: isDark ? hairline.dark(0.06) : hairline.light(0.06),
      bgcolor: isDark ? highlight(0.02) : ink(0.018),
    }}
  >
    <Stack direction="row" spacing="6px" aria-hidden="true">
      {[0, 1, 2].map((dot) => (
        <Box
          key={dot}
          sx={{
            width: "8px",
            height: "8px",
            borderRadius: RADIUS_PILL,
            bgcolor: isDark ? highlight(0.16) : ink(0.14),
            boxShadow: isDark
              ? `inset 0 1px 0 ${highlight(0.14)}`
              : `inset 0 1px 0 ${highlight(0.4)}`,
          }}
        />
      ))}
    </Stack>
    <Stack
      direction="row"
      spacing={0.45}
      sx={{
        alignItems: "center",
        color: "text.secondary",
        minWidth: 0,
        flexWrap: "wrap",
      }}
    >
      <Typography variant="caption">
        <FormattedMessage defaultMessage="System Settings" />
      </Typography>
      <ChevronRight size={11} strokeWidth={1.9} aria-hidden="true" />
      <Typography variant="caption">
        <FormattedMessage defaultMessage="Privacy & Security" />
      </Typography>
      <ChevronRight size={11} strokeWidth={1.9} aria-hidden="true" />
      <Typography
        variant="caption"
        sx={{
          color: "text.primary",
          fontWeight: 560,
        }}
      >
        {sectionLabel}
      </Typography>
    </Stack>
  </Stack>
);

const SettingsPreviewFillerRow = ({
  isDark,
  labelWidth,
  subWidth,
}: {
  isDark: boolean;
  labelWidth: number;
  subWidth: number;
}) => (
  <Stack
    direction="row"
    spacing={1.75}
    aria-hidden="true"
    sx={{
      alignItems: "center",
      justifyContent: "space-between",
      px: 2.5,
      py: 1.5,
      opacity: isDark ? 0.55 : 0.65,
    }}
  >
    <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
      <Box
        sx={{
          width: 28,
          height: 28,
          borderRadius: RADIUS_CONTROL,
          bgcolor: isDark ? highlight(0.06) : ink(0.055),
        }}
      />
      <Stack spacing={0.65}>
        <Box
          sx={{
            width: labelWidth,
            height: 7,
            borderRadius: RADIUS_PILL,
            bgcolor: isDark ? highlight(0.11) : ink(0.1),
          }}
        />
        <Box
          sx={{
            width: subWidth,
            height: 5,
            borderRadius: RADIUS_PILL,
            bgcolor: isDark ? highlight(0.06) : ink(0.06),
          }}
        />
      </Stack>
    </Stack>
    <Box
      sx={{
        width: 34,
        height: 19,
        borderRadius: RADIUS_PILL,
        bgcolor: isDark ? highlight(0.07) : ink(0.07),
        position: "relative",
        flexShrink: 0,
      }}
    >
      <Box
        sx={{
          position: "absolute",
          top: "2px",
          left: "2px",
          width: 15,
          height: 15,
          borderRadius: RADIUS_PILL,
          bgcolor: isDark ? highlight(0.28) : highlight(0.95),
        }}
      />
    </Box>
  </Stack>
);

const PermissionSettingsPreview = ({
  sectionLabel,
  authorized,
  enabledLabel,
  waitingLabel,
}: {
  icon: LucideIcon;
  sectionLabel: ReactNode;
  authorized: boolean;
  enabledLabel: ReactNode;
  waitingLabel: ReactNode;
}) => {
  const isDark = useIsDarkMode();
  const rowDivider = isDark ? hairline.dark(0.055) : hairline.light(0.055);
  const activeBg = isDark ? highlight(0.032) : ink(0.018);
  return (
    <Box
      sx={{
        width: "100%",
        maxWidth: 428,
        overflow: "hidden",
        ...getOnboardingStageCardSx(isDark),
      }}
    >
      <SettingsWindowTitlebar sectionLabel={sectionLabel} isDark={isDark} />

      <SettingsPreviewFillerRow
        isDark={isDark}
        labelWidth={76}
        subWidth={112}
      />

      <Stack
        direction="row"
        spacing={1.75}
        sx={{
          alignItems: "center",
          justifyContent: "space-between",
          px: 2.5,
          py: 2.25,
          bgcolor: activeBg,
          borderTop: rowDivider,
          borderBottom: rowDivider,
        }}
      >
        <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
          <Box
            aria-hidden="true"
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Logo width="2rem" height="2rem" />
          </Box>
          <Box>
            <Typography
              variant="body2"
              sx={{ fontWeight: 560, lineHeight: 1.3 }}
            >
              mausVoice
            </Typography>
            <Typography
              variant="caption"
              sx={{ color: "text.secondary", lineHeight: 1.35 }}
            >
              {authorized ? enabledLabel : waitingLabel}
            </Typography>
          </Box>
        </Stack>

        <SettingsTogglePreview authorized={authorized} isDark={isDark} />
      </Stack>

      <SettingsPreviewFillerRow isDark={isDark} labelWidth={62} subWidth={94} />
    </Box>
  );
};

const getPermissionToneColors = (isDark: boolean) => ({
  success: isDark ? "success.main" : "success.dark",
  warningIcon: isDark ? "warning.main" : "warning.dark",
  warningText: isDark ? "warning.main" : "text.primary",
  neutralDot: isDark ? highlight(0.28) : ink(0.28),
});

const resolvePermissionStatus = (flags: {
  isAuthorized: boolean;
  isRestricted: boolean;
  isDenied: boolean;
  isUnavailable: boolean;
  isDark: boolean;
}) => {
  const tone = getPermissionToneColors(flags.isDark);
  if (flags.isAuthorized) {
    return {
      dot: tone.success,
      color: tone.success,
      icon: <Check size={12} strokeWidth={1.9} aria-hidden="true" />,
      label: <FormattedMessage defaultMessage="Authorized" />,
    };
  }
  if (flags.isRestricted) {
    return {
      dot: "error.main",
      color: "error.main",
      icon: <ShieldAlert size={12} strokeWidth={1.9} aria-hidden="true" />,
      label: <FormattedMessage defaultMessage="Restricted" />,
    };
  }
  if (flags.isDenied) {
    return {
      dot: tone.warningIcon,
      color: tone.warningText,
      icon: (
        <Box
          component="span"
          sx={{ display: "inline-flex", color: tone.warningIcon }}
        >
          <TriangleAlert size={12} strokeWidth={1.9} aria-hidden="true" />
        </Box>
      ),
      label: <FormattedMessage defaultMessage="Denied" />,
    };
  }
  return {
    dot: tone.neutralDot,
    color: "text.secondary",
    icon: null,
    label: flags.isUnavailable ? (
      <FormattedMessage defaultMessage="Status unavailable" />
    ) : (
      <FormattedMessage defaultMessage="Not granted yet" />
    ),
  };
};

const PermissionStatusChip = ({
  isAuthorized,
  isRestricted,
  isDenied,
  isUnavailable,
}: {
  isAuthorized: boolean;
  isRestricted: boolean;
  isDenied: boolean;
  isUnavailable: boolean;
}) => {
  const isDark = useIsDarkMode();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const status = resolvePermissionStatus({
    isAuthorized,
    isRestricted,
    isDenied,
    isUnavailable,
    isDark,
  });
  const statusKey = isAuthorized
    ? "authorized"
    : isRestricted
      ? "restricted"
      : isDenied
        ? "denied"
        : isUnavailable
          ? "unavailable"
          : "waiting";

  return (
    <Box role="status" aria-live="polite" sx={{ minHeight: 20 }}>
      <AnimatedStatusSwap swapKey={statusKey} reducedMotion={reducedMotion}>
        <Stack
          direction="row"
          spacing={0.85}
          sx={{
            alignItems: "center",
            color: status.color,
            typography: "labelSmall",
            fontWeight: 540,
          }}
        >
          {status.icon ?? (
            <Box
              aria-hidden="true"
              sx={{
                width: "6px",
                height: "6px",
                borderRadius: RADIUS_PILL,
                bgcolor: status.dot,
                "@keyframes waitingPulse": {
                  "0%, 100%": { opacity: 1 },
                  "50%": { opacity: 0.35 },
                },
                animation:
                  reducedMotion || isUnavailable
                    ? "none"
                    : "waitingPulse 2.2s ease-in-out infinite",
              }}
            />
          )}
          <Typography
            variant="caption"
            sx={{
              color: "inherit",
              fontSize: "inherit",
              fontWeight: "inherit",
            }}
          >
            {status.label}
          </Typography>
        </Stack>
      </AnimatedStatusSwap>
    </Box>
  );
};

const PermissionFeedbackAlerts = ({
  isDenied,
  isRestricted,
  isUnavailable,
  deniedMessage,
  restrictedMessage,
  requestError,
  errorLabel,
  extraAlert,
}: {
  isDenied: boolean;
  isRestricted: boolean;
  isUnavailable: boolean;
  deniedMessage: React.ReactNode;
  restrictedMessage: React.ReactNode;
  requestError: string | null;
  errorLabel: (error: string) => React.ReactNode;
  extraAlert?: React.ReactNode;
}) => (
  <>
    {isDenied && (
      <Alert severity="warning" sx={{ boxShadow: "none" }}>
        {deniedMessage}
      </Alert>
    )}
    {isRestricted && (
      <Alert severity="error" sx={{ boxShadow: "none" }}>
        {restrictedMessage}
      </Alert>
    )}
    {isUnavailable && !requestError && (
      <Alert severity="info" sx={{ boxShadow: "none" }}>
        <FormattedMessage defaultMessage="Permission status could not be checked right now. Use Check again or continue and configure it later in System Settings." />
      </Alert>
    )}
    {extraAlert}
    {requestError && (
      <Alert severity="error" sx={{ boxShadow: "none" }}>
        {errorLabel(requestError)}
      </Alert>
    )}
  </>
);

const usePermissionStepActions = ({
  permissionKey,
  analyticsPrefix,
  isAuthorized,
  isRestricted,
  requestPermission,
  checkPermission,
}: {
  permissionKey: PermissionOnboardingStepProps["permissionKey"];
  analyticsPrefix: string;
  isAuthorized: boolean;
  isRestricted: boolean;
  requestPermission: () => Promise<PermissionStatus>;
  checkPermission: () => Promise<PermissionStatus>;
}) => {
  const [requesting, setRequesting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const actionInFlightRef = useRef(false);

  const runAction = useCallback(
    async (
      action: () => Promise<PermissionStatus>,
      setPending: (pending: boolean) => void,
      eventName: string,
      failureVerb: string,
    ) => {
      if (actionInFlightRef.current) return;
      actionInFlightRef.current = true;
      trackButtonClick(eventName);
      setPending(true);
      setRequestError(null);
      try {
        const result = await action();
        produceAppState((draft) => {
          draft.permissions[permissionKey] = result;
        });
      } catch (error) {
        console.error(
          `Failed to ${failureVerb} ${permissionKey} permission`,
          error,
        );
        setRequestError(error instanceof Error ? error.message : String(error));
      } finally {
        actionInFlightRef.current = false;
        setPending(false);
      }
    },
    [permissionKey],
  );

  const handleAllow = useCallback(() => {
    if (requesting || checking || isAuthorized || isRestricted) return;
    return runAction(
      requestPermission,
      setRequesting,
      `${analyticsPrefix}_allow_access`,
      "request",
    );
  }, [
    analyticsPrefix,
    checking,
    isAuthorized,
    isRestricted,
    requestPermission,
    requesting,
    runAction,
  ]);

  const handleCheckAgain = useCallback(() => {
    if (checking || requesting) return;
    return runAction(
      checkPermission,
      setChecking,
      `${analyticsPrefix}_check_again`,
      "re-check",
    );
  }, [analyticsPrefix, checkPermission, checking, requesting, runAction]);

  return {
    requesting,
    checking,
    requestError,
    setRequestError,
    handleAllow,
    handleCheckAgain,
  };
};

const PermissionStepActionsBar = ({
  isAuthorized,
  skipLabel,
  onSkip,
  onContinue,
}: {
  isAuthorized: boolean;
  skipLabel: React.ReactNode;
  onSkip: () => void;
  onContinue: () => void;
}) => (
  <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
    {/* Onboarding must never dead-end; Skip records a skip outcome distinctly. */}
    {!isAuthorized && (
      <Button onClick={onSkip} sx={{ color: "text.secondary" }}>
        {skipLabel}
      </Button>
    )}
    <OnboardingContinueButton onClick={onContinue} disabled={!isAuthorized} />
  </Stack>
);

const PermissionControlsRow = ({
  isAuthorized,
  requesting,
  checking,
  isDenied,
  isRestricted,
  onAllow,
  onCheckAgain,
}: {
  isAuthorized: boolean;
  requesting: boolean;
  checking: boolean;
  isDenied: boolean;
  isRestricted: boolean;
  onAllow: () => void;
  onCheckAgain: () => void;
}) => (
  <Stack
    direction="row"
    spacing={1.25}
    useFlexGap
    sx={{ flexWrap: "wrap", alignItems: "center" }}
  >
    <PermissionAccessButton
      isAuthorized={isAuthorized}
      requesting={requesting}
      isDenied={isDenied}
      isRestricted={isRestricted}
      onAllow={onAllow}
    />
    {!isAuthorized && (
      <Button
        size="small"
        variant="text"
        disabled={checking}
        startIcon={<RefreshCw size={14} strokeWidth={1.9} />}
        onClick={onCheckAgain}
      >
        <FormattedMessage defaultMessage="Check again" />
      </Button>
    )}
  </Stack>
);

export const PermissionOnboardingStep = (
  props: PermissionOnboardingStepProps,
) => {
  const isResuming = useAppStore((state) => state.onboarding.isResuming);
  const permission = useAppStore(
    (state) => state.permissions[props.permissionKey],
  );
  const state = permission?.state;
  const isAuthorized = isPermissionAuthorized(state);
  const isDenied = state === "denied";
  const isRestricted = state === "restricted";
  const isUnavailable = permission === null;
  const actions = usePermissionStepActions({
    permissionKey: props.permissionKey,
    analyticsPrefix: props.analyticsPrefix,
    isAuthorized,
    isRestricted,
    requestPermission: props.requestPermission,
    checkPermission: props.checkPermission,
  });

  useEffect(() => {
    if (isAuthorized && isResuming) advanceResumedPermissionPage(props.pageKey);
  }, [isAuthorized, isResuming, props.pageKey]);

  const handleContinue = () => {
    trackButtonClick(`${props.analyticsPrefix}_perms_continue`);
    markPrerequisite(props.permissionKey);
    goToOnboardingPage(props.nextPage);
  };
  const handleSkip = () => {
    trackButtonClick(`${props.analyticsPrefix}_perms_skip`);
    goToOnboardingPage(props.nextPage, "skip");
  };

  const stepActions = (
    <PermissionStepActionsBar
      isAuthorized={isAuthorized}
      skipLabel={props.skipLabel}
      onSkip={handleSkip}
      onContinue={handleContinue}
    />
  );

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={stepActions}
      hideActionsBelowMd
    >
      <Stack spacing={2.5}>
        <OnboardingFormHeader title={props.title} subtitle={props.subtitle} />
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <PermissionStatusChip
            isAuthorized={isAuthorized}
            isRestricted={isRestricted}
            isDenied={isDenied}
            isUnavailable={isUnavailable}
          />
        </Stack>
        <PermissionControlsRow
          isAuthorized={isAuthorized}
          requesting={actions.requesting}
          checking={actions.checking}
          isDenied={isDenied}
          isRestricted={isRestricted}
          onAllow={() => void actions.handleAllow()}
          onCheckAgain={() => void actions.handleCheckAgain()}
        />
        <PermissionFeedbackAlerts
          isDenied={isDenied}
          isRestricted={isRestricted}
          isUnavailable={isUnavailable}
          deniedMessage={props.deniedMessage}
          restrictedMessage={props.restrictedMessage}
          requestError={actions.requestError}
          errorLabel={props.errorLabel}
          extraAlert={props.extraAlert?.({
            isAuthorized,
            reportError: actions.setRequestError,
          })}
        />
      </Stack>
    </OnboardingFormLayout>
  );

  return (
    <DualPaneLayout
      flex={[0.96, 1.04]}
      left={form}
      right={
        <PermissionSettingsPreview
          icon={props.icon}
          sectionLabel={props.sectionLabel}
          authorized={isAuthorized}
          enabledLabel={props.previewEnabledLabel}
          waitingLabel={props.previewWaitingLabel}
        />
      }
      narrowActions={stepActions}
      stackBelowMd
    />
  );
};
