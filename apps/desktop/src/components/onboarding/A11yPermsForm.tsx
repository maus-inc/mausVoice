import {
  Check,
  ChevronRight,
  Keyboard,
  RefreshCw,
  ShieldAlert,
  TriangleAlert,
} from "lucide-react";
import { Alert, Box, Button, Chip, Stack, Typography } from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { FormattedMessage } from "react-intl";
import {
  advanceResumedPermissionPage,
  goToOnboardingPage,
  markPrerequisite,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { produceAppState, useAppStore } from "../../store";
import { hairline } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import {
  checkAccessibilityPermission,
  isPermissionAuthorized,
  requestAccessibilityPermission,
} from "../../utils/permission.utils";
import {
  BackButton,
  DualPaneLayout,
  OnboardingContinueButton,
  OnboardingFormHeader,
  OnboardingFormLayout,
  OnboardingStageCard,
} from "./OnboardingCommon";
import { PermissionAccessButton } from "./PermissionAccessButton";

const AccessibilitySettingsPreview = ({
  authorized,
}: {
  authorized: boolean;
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
            <FormattedMessage defaultMessage="Accessibility" />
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
              <Keyboard size={16} strokeWidth={1.9} />
            </Box>
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                mausVoice
              </Typography>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                {authorized ? (
                  <FormattedMessage defaultMessage="Global shortcut ready" />
                ) : (
                  <FormattedMessage defaultMessage="Needed for global shortcut" />
                )}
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

export const A11yPermsForm = () => {
  const [requesting, setRequesting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [retryingListener, setRetryingListener] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const isResuming = useAppStore((state) => state.onboarding.isResuming);
  const a11yPermission = useAppStore(
    (state) => state.permissions.accessibility,
  );
  const listenerHealth = useAppStore((state) => state.keyboardListenerHealth);
  const state = a11yPermission?.state;
  const isAuthorized = isPermissionAuthorized(state);
  const isDenied = state === "denied";
  const isRestricted = state === "restricted";
  const showListenerRetry =
    isAuthorized &&
    (listenerHealth === "failed" || listenerHealth === "grab_failed");

  const handleAllow = useCallback(async () => {
    if (requesting || isAuthorized) {
      return;
    }

    trackButtonClick("onboarding_a11y_allow_access");
    setRequesting(true);
    setRequestError(null);
    try {
      const result = await requestAccessibilityPermission();
      produceAppState((draft) => {
        draft.permissions.accessibility = result;
      });
    } catch (error) {
      console.error("Failed to request accessibility permission", error);
      setRequestError(error instanceof Error ? error.message : String(error));
    } finally {
      setRequesting(false);
    }
  }, [requesting, isAuthorized]);

  const handleCheckAgain = useCallback(async () => {
    if (checking) return;
    trackButtonClick("onboarding_a11y_check_again");
    setChecking(true);
    setRequestError(null);
    try {
      const result = await checkAccessibilityPermission();
      produceAppState((draft) => {
        draft.permissions.accessibility = result;
      });
    } catch (error) {
      console.error("Failed to re-check accessibility permission", error);
      setRequestError(error instanceof Error ? error.message : String(error));
    } finally {
      setChecking(false);
    }
  }, [checking]);

  const handleRetryListener = useCallback(async () => {
    if (retryingListener) return;
    trackButtonClick("onboarding_a11y_retry_listener");
    setRetryingListener(true);
    try {
      await invoke("retry_key_listener");
    } catch (error) {
      console.error("Failed to retry keyboard listener", error);
      setRequestError(error instanceof Error ? error.message : String(error));
    } finally {
      setRetryingListener(false);
    }
  }, [retryingListener]);

  const handleContinue = () => {
    trackButtonClick("onboarding_a11y_perms_continue");
    markPrerequisite("accessibility");
    goToOnboardingPage("keybindings");
  };

  // A restored flow may skip granted permissions; Back must still revisit them.
  useEffect(() => {
    if (isAuthorized && isResuming) {
      advanceResumedPermissionPage("a11yPerms");
    }
  }, [isAuthorized, isResuming]);

  const handleSkip = () => {
    trackButtonClick("onboarding_a11y_perms_skip");
    goToOnboardingPage("keybindings", "skip");
  };

  const statusChip = isAuthorized ? (
    <Chip
      size="small"
      color="success"
      icon={<Check size={12} strokeWidth={2.2} />}
      label={<FormattedMessage defaultMessage="Authorized" />}
    />
  ) : isRestricted ? (
    <Chip
      size="small"
      color="error"
      icon={<ShieldAlert size={12} strokeWidth={2} />}
      label={<FormattedMessage defaultMessage="Restricted" />}
    />
  ) : isDenied ? (
    <Chip
      size="small"
      color="warning"
      icon={<TriangleAlert size={12} strokeWidth={2} />}
      label={<FormattedMessage defaultMessage="Denied" />}
    />
  ) : (
    <Chip
      size="small"
      variant="outlined"
      label={<FormattedMessage defaultMessage="Not granted yet" />}
    />
  );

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
              <FormattedMessage defaultMessage="Skip for now" />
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
        <OnboardingFormHeader
          title={<FormattedMessage defaultMessage="Enable accessibility" />}
          subtitle={
            <FormattedMessage defaultMessage="mausVoice uses Accessibility to listen for your global shortcut and insert finished text into whichever app is focused." />
          }
        />

        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          {statusChip}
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
            isDeniedOrRestricted={isDenied || isRestricted}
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
            <FormattedMessage defaultMessage="Accessibility access is off. Enable mausVoice under System Settings, Privacy & Security, Accessibility, then select Check again." />
          </Alert>
        )}

        {isRestricted && (
          <Alert severity="error" sx={{ boxShadow: "none" }}>
            <FormattedMessage defaultMessage="Accessibility access is restricted by system policy on this device. You can still skip this step for now and finish setup later." />
          </Alert>
        )}

        {showListenerRetry && (
          <Alert
            severity="warning"
            sx={{ boxShadow: "none" }}
            action={
              <Button
                color="inherit"
                size="small"
                disabled={retryingListener}
                onClick={() => void handleRetryListener()}
              >
                <FormattedMessage defaultMessage="Retry" />
              </Button>
            }
          >
            <FormattedMessage defaultMessage="Accessibility is granted, but the keyboard listener is not running yet. Retry to reconnect global shortcuts." />
          </Alert>
        )}

        {requestError && (
          <Alert severity="error" sx={{ boxShadow: "none" }}>
            <FormattedMessage
              defaultMessage="Could not check accessibility permission: {error}"
              values={{ error: requestError }}
            />
          </Alert>
        )}
      </Stack>
    </OnboardingFormLayout>
  );

  return (
    <DualPaneLayout
      left={form}
      right={<AccessibilitySettingsPreview authorized={isAuthorized} />}
    />
  );
};
