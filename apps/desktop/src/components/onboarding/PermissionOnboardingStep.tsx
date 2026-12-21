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
  OnboardingStageCard,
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
    <OnboardingStageCard>
      <Stack spacing={2}>
        <Stack
          direction="row"
          spacing={0.5}
          sx={{ alignItems: "center", color: "text.secondary" }}
        >
          <Typography variant="caption">
            <FormattedMessage defaultMessage="System Settings" />
          </Typography>
          <ChevronRight size={12} strokeWidth={1.9} aria-hidden="true" />
          <Typography variant="caption">
            <FormattedMessage defaultMessage="Privacy & Security" />
          </Typography>
          <ChevronRight size={12} strokeWidth={1.9} aria-hidden="true" />
          <Typography
            variant="caption"
            sx={{ color: "text.primary", fontWeight: 600 }}
          >
            {sectionLabel}
          </Typography>
        </Stack>

        <Stack
          direction="row"
          spacing={1.5}
          sx={{
            alignItems: "center",
            justifyContent: "space-between",
            p: 1.75,
            borderRadius: 2.5,
            bgcolor: "level1",
            border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
          }}
        >
          <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
            <Box
              aria-hidden="true"
              sx={{
                width: 32,
                height: 32,
                borderRadius: 1.75,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                bgcolor: "action.selected",
                color: "text.primary",
              }}
            >
              <Icon size={16} strokeWidth={1.9} />
            </Box>
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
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
              width: 38,
              height: 22,
              borderRadius: 999,
              bgcolor: authorized ? "success.main" : "action.selected",
              position: "relative",
              flexShrink: 0,
            }}
          >
            <Box
              sx={{
                position: "absolute",
                top: 3,
                left: authorized ? 19 : 3,
                width: 16,
                height: 16,
                borderRadius: 999,
                bgcolor: "background.paper",
              }}
            />
          </Box>
        </Stack>
      </Stack>
    </OnboardingStageCard>
  );
};

const PermissionStatusChip = ({
  isAuthorized,
  isRestricted,
  isDenied,
}: {
  isAuthorized: boolean;
  isRestricted: boolean;
  isDenied: boolean;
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
  return (
    <Chip
      size="small"
      variant="outlined"
      label={<FormattedMessage defaultMessage="Not granted yet" />}
    />
  );
};

export const PermissionOnboardingStep = ({
  permissionKey,
  pageKey,
  nextPage,
  icon,
  sectionLabel,
  previewEnabledLabel,
  previewWaitingLabel,
  title,
  subtitle,
  skipLabel,
  deniedMessage,
  restrictedMessage,
  errorLabel,
  analyticsPrefix,
  requestPermission,
  checkPermission,
  extraAlert,
}: PermissionOnboardingStepProps) => {
  const [requesting, setRequesting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const isResuming = useAppStore((state) => state.onboarding.isResuming);
  const permission = useAppStore((state) => state.permissions[permissionKey]);
  const state = permission?.state;
  const isAuthorized = isPermissionAuthorized(state);
  const isDenied = state === "denied";
  const isRestricted = state === "restricted";

  const runPermissionAction = useCallback(
    async ({
      action,
      setPending,
      eventName,
      failureVerb,
    }: {
      action: () => Promise<PermissionStatus>;
      setPending: (pending: boolean) => void;
      eventName: string;
      failureVerb: string;
    }) => {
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
    if (requesting || isAuthorized || isRestricted) {
      return;
    }
    return runPermissionAction({
      action: requestPermission,
      setPending: setRequesting,
      eventName: `${analyticsPrefix}_allow_access`,
      failureVerb: "request",
    });
  }, [
    analyticsPrefix,
    isAuthorized,
    isRestricted,
    requestPermission,
    requesting,
    runPermissionAction,
  ]);

  const handleCheckAgain = useCallback(() => {
    if (checking) return;
    return runPermissionAction({
      action: checkPermission,
      setPending: setChecking,
      eventName: `${analyticsPrefix}_check_again`,
      failureVerb: "re-check",
    });
  }, [analyticsPrefix, checkPermission, checking, runPermissionAction]);

  const handleContinue = () => {
    trackButtonClick(`${analyticsPrefix}_perms_continue`);
    markPrerequisite(permissionKey);
    goToOnboardingPage(nextPage);
  };

  const handleSkip = () => {
    trackButtonClick(`${analyticsPrefix}_perms_skip`);
    goToOnboardingPage(nextPage, "skip");
  };

  // A restored flow may skip granted permissions; Back must still revisit them.
  useEffect(() => {
    if (isAuthorized && isResuming) {
      advanceResumedPermissionPage(pageKey);
    }
  }, [isAuthorized, isResuming, pageKey]);

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          {/*
            Onboarding must never dead-end. When permission is not yet granted,
            Skip records a skip outcome distinctly from authorized Continue, and
            PermissionSideEffects keeps polling so access granted later applies
            without restarting.
          */}
          {!isAuthorized && (
            <Button onClick={handleSkip} sx={{ color: "text.secondary" }}>
              {skipLabel}
            </Button>
          )}
          <OnboardingContinueButton
            onClick={handleContinue}
            disabled={!isAuthorized}
          />
        </Stack>
      }
    >
      <Stack spacing={2.5}>
        <OnboardingFormHeader title={title} subtitle={subtitle} />

        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <PermissionStatusChip
            isAuthorized={isAuthorized}
            isRestricted={isRestricted}
            isDenied={isDenied}
          />
        </Stack>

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
            onAllow={() => void handleAllow()}
          />
          {!isAuthorized && (
            <Button
              size="small"
              variant="text"
              disabled={checking}
              startIcon={<RefreshCw size={14} strokeWidth={1.9} />}
              onClick={() => void handleCheckAgain()}
            >
              <FormattedMessage defaultMessage="Check again" />
            </Button>
          )}
        </Stack>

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

        {extraAlert?.({ isAuthorized, reportError: setRequestError })}

        {requestError && (
          <Alert severity="error" sx={{ boxShadow: "none" }}>
            {errorLabel(requestError)}
          </Alert>
        )}
      </Stack>
    </OnboardingFormLayout>
  );

  return (
    <DualPaneLayout
      left={form}
      right={
        <PermissionSettingsPreview
          icon={icon}
          sectionLabel={sectionLabel}
          authorized={isAuthorized}
          enabledLabel={previewEnabledLabel}
          waitingLabel={previewWaitingLabel}
        />
      }
    />
  );
};
