import { RADIUS_CONTROL, RADIUS_PILL } from "../../styles/radii";
import {
  Check,
  ChevronRight,
  type LucideIcon,
  RefreshCw,
  ShieldAlert,
  TriangleAlert,
} from "lucide-react";
import { Alert, Box, Button, Stack, Typography } from "@mui/material";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { FormattedMessage } from "react-intl";
import {
  advanceResumedPermissionPage,
  goToOnboardingPage,
  markPrerequisite,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import type { OnboardingPageKey } from "../../state/onboarding.state";
import { produceAppState, useAppStore } from "../../store";
import { cssTransition, duration, easeOutQuint } from "../../styles/motion";
import { highlight, ink } from "../../styles/palette";
import { hairline } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import type { PermissionStatus } from "../../types/permission.types";
import { isPermissionAuthorized } from "../../utils/permission.utils";
import { getOnboardingStageCardSx } from "./onboarding-styles";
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

const SettingsTogglePreview = ({
  authorized,
  isDark,
}: {
  authorized: boolean;
  isDark: boolean;
}) => {
  const trackBg = isDark ? highlight(0.12) : ink(0.12);
  const trackBorder = isDark ? hairline.dark(0.08) : hairline.light(0.06);
  return (
    <Box
      aria-hidden="true"
      sx={{
        width: 42,
        height: 24,
        borderRadius: RADIUS_PILL,
        bgcolor: authorized ? "success.main" : trackBg,
        border: authorized ? "1px solid transparent" : trackBorder,
        position: "relative",
        flexShrink: 0,
        transition: cssTransition(
          "background-color, border-color",
          duration.base,
          easeOutQuint,
        ),
      }}
    >
      <Box
        sx={{
          position: "absolute",
          top: "2px",
          left: "2px",
          width: "18px",
          height: "18px",
          borderRadius: RADIUS_PILL,
          bgcolor: highlight(0.98),
          boxShadow: `0 1px 3px ${ink(0.26)}`,
          transform: authorized ? "translateX(18px)" : "translateX(0)",
          transition: cssTransition("transform", duration.base, easeOutQuint),
        }}
      />
    </Box>
  );
};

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
            bgcolor: isDark ? highlight(0.18) : ink(0.16),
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
      <Typography variant="caption" sx={{ fontSize: "0.72rem" }}>
        <FormattedMessage defaultMessage="System Settings" />
      </Typography>
      <ChevronRight size={11} strokeWidth={1.8} aria-hidden="true" />
      <Typography variant="caption" sx={{ fontSize: "0.72rem" }}>
        <FormattedMessage defaultMessage="Privacy & Security" />
      </Typography>
      <ChevronRight size={11} strokeWidth={1.8} aria-hidden="true" />
      <Typography
        variant="caption"
        sx={{
          fontSize: "0.72rem",
          color: "text.primary",
          fontWeight: 560,
        }}
      >
        {sectionLabel}
      </Typography>
    </Stack>
  </Stack>
);

const PermissionSettingsPreview = ({
  icon: Icon,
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
  return (
    <Box
      sx={{
        width: "100%",
        maxWidth: 420,
        overflow: "hidden",
        ...getOnboardingStageCardSx(isDark),
      }}
    >
      <SettingsWindowTitlebar sectionLabel={sectionLabel} isDark={isDark} />

      <Stack
        direction="row"
        spacing={1.75}
        sx={{
          alignItems: "center",
          justifyContent: "space-between",
          px: 2.5,
          py: 2.75,
        }}
      >
        <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
          <Box
            aria-hidden="true"
            sx={{
              width: 38,
              height: 38,
              borderRadius: RADIUS_CONTROL,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              bgcolor: isDark ? highlight(0.04) : ink(0.024),
              border: isDark ? hairline.dark(0.1) : hairline.light(0.08),
              color: "text.primary",
            }}
          >
            <Icon size={17} strokeWidth={1.75} />
          </Box>
          <Box>
            <Typography variant="body2" sx={{ fontWeight: 560 }}>
              mausVoice
            </Typography>
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              {authorized ? enabledLabel : waitingLabel}
            </Typography>
          </Box>
        </Stack>

        <SettingsTogglePreview authorized={authorized} isDark={isDark} />
      </Stack>
    </Box>
  );
};

const resolvePermissionStatus = (flags: {
  isAuthorized: boolean;
  isRestricted: boolean;
  isDenied: boolean;
  isUnavailable: boolean;
  isDark: boolean;
}) => {
  if (flags.isAuthorized) {
    return {
      dot: "success.main",
      color: "success.main",
      icon: <Check size={12} strokeWidth={2.2} aria-hidden="true" />,
      label: <FormattedMessage defaultMessage="Authorized" />,
    };
  }
  if (flags.isRestricted) {
    return {
      dot: "error.main",
      color: "error.main",
      icon: <ShieldAlert size={12} strokeWidth={2} aria-hidden="true" />,
      label: <FormattedMessage defaultMessage="Restricted" />,
    };
  }
  if (flags.isDenied) {
    return {
      dot: "warning.main",
      color: "warning.main",
      icon: <TriangleAlert size={12} strokeWidth={2} aria-hidden="true" />,
      label: <FormattedMessage defaultMessage="Denied" />,
    };
  }
  return {
    dot: flags.isDark ? highlight(0.28) : ink(0.28),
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
  const status = resolvePermissionStatus({
    isAuthorized,
    isRestricted,
    isDenied,
    isUnavailable,
    isDark,
  });

  return (
    <Stack
      direction="row"
      spacing={0.85}
      role="status"
      aria-live="polite"
      sx={{
        alignItems: "center",
        color: status.color,
        fontSize: "0.78rem",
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
          }}
        />
      )}
      <Typography
        variant="caption"
        sx={{ color: "inherit", fontSize: "inherit", fontWeight: "inherit" }}
      >
        {status.label}
      </Typography>
    </Stack>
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

  const runAction = useCallback(
    async (
      action: () => Promise<PermissionStatus>,
      setPending: (pending: boolean) => void,
      eventName: string,
      failureVerb: string,
    ) => {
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
        setPending(false);
      }
    },
    [permissionKey],
  );

  const handleAllow = useCallback(() => {
    if (requesting || isAuthorized || isRestricted) return;
    return runAction(
      requestPermission,
      setRequesting,
      `${analyticsPrefix}_allow_access`,
      "request",
    );
  }, [
    analyticsPrefix,
    isAuthorized,
    isRestricted,
    requestPermission,
    requesting,
    runAction,
  ]);

  const handleCheckAgain = useCallback(() => {
    if (checking) return;
    return runAction(
      checkPermission,
      setChecking,
      `${analyticsPrefix}_check_again`,
      "re-check",
    );
  }, [analyticsPrefix, checkPermission, checking, runAction]);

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
