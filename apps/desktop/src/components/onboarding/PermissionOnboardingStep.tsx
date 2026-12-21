import { RADIUS_CARD, RADIUS_CONTROL, RADIUS_PILL } from "../../styles/radii";
import {
  Check,
  ChevronRight,
  type LucideIcon,
  RefreshCw,
  ShieldAlert,
  TriangleAlert,
} from "lucide-react";
import { Alert, Box, Button, Chip, Stack, Typography } from "@mui/material";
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
import { ink } from "../../styles/palette";
import { hairline } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import type { PermissionStatus } from "../../types/permission.types";
import { isPermissionAuthorized } from "../../utils/permission.utils";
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
    <Stack spacing={2.5} sx={{ width: "100%", maxWidth: 360 }}>
      <Stack
        direction="row"
        spacing={0.5}
        sx={{
          alignItems: "center",
          justifyContent: "center",
          color: "text.secondary",
          flexWrap: "wrap",
        }}
      >
        <Typography variant="caption">
          <FormattedMessage defaultMessage="System Settings" />
        </Typography>
        <ChevronRight size={12} strokeWidth={1.85} aria-hidden="true" />
        <Typography variant="caption">
          <FormattedMessage defaultMessage="Privacy & Security" />
        </Typography>
        <ChevronRight size={12} strokeWidth={1.85} aria-hidden="true" />
        <Typography
          variant="caption"
          sx={{ color: "text.primary", fontWeight: 560 }}
        >
          {sectionLabel}
        </Typography>
      </Stack>

      <Stack
        direction="row"
        spacing={1.75}
        sx={{
          alignItems: "center",
          justifyContent: "space-between",
          px: 2.25,
          py: 2,
          borderRadius: RADIUS_CARD,
          bgcolor: isDark ? "level1" : "background.paper",
          border: isDark ? hairline.dark(0.09) : hairline.light(0.08),
          boxShadow: isDark
            ? `0 18px 40px -20px ${ink(0.72)}`
            : `0 18px 42px -22px ${ink(0.16)}`,
        }}
      >
        <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
          <Box
            aria-hidden="true"
            sx={{
              width: 36,
              height: 36,
              borderRadius: RADIUS_CONTROL,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              bgcolor: "action.selected",
              color: "text.primary",
            }}
          >
            <Icon size={17} strokeWidth={1.8} />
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

        <Box
          aria-hidden="true"
          sx={{
            width: 40,
            height: 24,
            borderRadius: RADIUS_PILL,
            bgcolor: authorized ? "success.main" : "action.selected",
            position: "relative",
            flexShrink: 0,
            transition: cssTransition(
              "background-color",
              duration.base,
              easeOutQuint,
            ),
          }}
        >
          <Box
            sx={{
              position: "absolute",
              top: 3,
              left: 3,
              width: 18,
              height: 18,
              borderRadius: RADIUS_PILL,
              bgcolor: "background.paper",
              transform: authorized ? "translateX(16px)" : "translateX(0)",
              transition: cssTransition(
                "transform",
                duration.base,
                easeOutQuint,
              ),
            }}
          />
        </Box>
      </Stack>
    </Stack>
  );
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
  if (isAuthorized) {
    return (
      <Chip
        size="small"
        color="success"
        icon={<Check size={12} strokeWidth={2.2} />}
        label={<FormattedMessage defaultMessage="Authorized" />}
      />
    );
  }
  if (isRestricted) {
    return (
      <Chip
        size="small"
        color="error"
        icon={<ShieldAlert size={12} strokeWidth={2} />}
        label={<FormattedMessage defaultMessage="Restricted" />}
      />
    );
  }
  if (isDenied) {
    return (
      <Chip
        size="small"
        color="warning"
        icon={<TriangleAlert size={12} strokeWidth={2} />}
        label={<FormattedMessage defaultMessage="Denied" />}
      />
    );
  }
  if (isUnavailable) {
    return (
      <Chip
        size="small"
        variant="outlined"
        label={<FormattedMessage defaultMessage="Status unavailable" />}
      />
    );
  }
  return (
    <Chip
      size="small"
      variant="outlined"
      label={<FormattedMessage defaultMessage="Not granted yet" />}
    />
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

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={
        <PermissionStepActionsBar
          isAuthorized={isAuthorized}
          skipLabel={props.skipLabel}
          onSkip={handleSkip}
          onContinue={handleContinue}
        />
      }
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
    />
  );
};
