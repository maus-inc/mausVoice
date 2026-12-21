import {
  Check,
  ChevronRight,
  Mic,
  RefreshCw,
  ShieldAlert,
  TriangleAlert,
} from "lucide-react";
import { Alert, Box, Button, Chip, Stack, Typography } from "@mui/material";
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
import { isMacOS } from "../../utils/env.utils";
import {
  checkMicrophonePermission,
  isPermissionAuthorized,
  requestMicrophonePermission,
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

const PermissionSettingsPreview = ({
  icon: Icon,
  sectionLabel,
  authorized,
}: {
  icon: typeof Mic;
  sectionLabel: React.ReactNode;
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
                {authorized ? (
                  <FormattedMessage defaultMessage="Access enabled" />
                ) : (
                  <FormattedMessage defaultMessage="Waiting for toggle" />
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

export const MicPermsForm = () => {
  const [requesting, setRequesting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const isResuming = useAppStore((state) => state.onboarding.isResuming);
  const micPermission = useAppStore((state) => state.permissions.microphone);
  const state = micPermission?.state;
  const isAuthorized = isPermissionAuthorized(state);
  const isDenied = state === "denied";
  const isRestricted = state === "restricted";
  const nextPage = isMacOS() ? "a11yPerms" : "keybindings";

  const handleAllow = useCallback(async () => {
    if (requesting || isAuthorized) {
      return;
    }

    trackButtonClick("onboarding_mic_allow_access");
    setRequesting(true);
    setRequestError(null);
    try {
      const result = await requestMicrophonePermission();
      produceAppState((draft) => {
        draft.permissions.microphone = result;
      });
    } catch (error) {
      console.error("Failed to request microphone permission", error);
      setRequestError(error instanceof Error ? error.message : String(error));
    } finally {
      setRequesting(false);
    }
  }, [requesting, isAuthorized]);

  const handleCheckAgain = useCallback(async () => {
    if (checking) return;
    trackButtonClick("onboarding_mic_check_again");
    setChecking(true);
    setRequestError(null);
    try {
      const result = await checkMicrophonePermission();
      produceAppState((draft) => {
        draft.permissions.microphone = result;
      });
    } catch (error) {
      console.error("Failed to re-check microphone permission", error);
      setRequestError(error instanceof Error ? error.message : String(error));
    } finally {
      setChecking(false);
    }
  }, [checking]);

  const handleContinue = () => {
    trackButtonClick("onboarding_mic_perms_continue");
    markPrerequisite("microphone");
    goToOnboardingPage(nextPage);
  };

  const handleSkip = () => {
    trackButtonClick("onboarding_mic_perms_skip");
    goToOnboardingPage(nextPage, "skip");
  };

  // A restored flow may skip granted permissions; Back must still revisit them.
  useEffect(() => {
    if (isAuthorized && isResuming) {
      advanceResumedPermissionPage("micPerms");
    }
  }, [isAuthorized, isResuming]);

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
          {!isAuthorized && (
            <Button onClick={handleSkip} sx={{ color: "text.secondary" }}>
              <FormattedMessage defaultMessage="Set up later" />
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
          title={<FormattedMessage defaultMessage="Allow microphone access" />}
          subtitle={
            <FormattedMessage defaultMessage="mausVoice only records while you actively start dictation. Your audio never runs in the background." />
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
            <FormattedMessage defaultMessage="Microphone access was denied. Enable mausVoice under System Settings, Privacy & Security, Microphone, then select Check again." />
          </Alert>
        )}

        {isRestricted && (
          <Alert severity="error" sx={{ boxShadow: "none" }}>
            <FormattedMessage defaultMessage="Microphone access is restricted by system policy on this device. Ask your device administrator to allow access for mausVoice, or continue setup and test later." />
          </Alert>
        )}

        {requestError && (
          <Alert severity="error" sx={{ boxShadow: "none" }}>
            <FormattedMessage
              defaultMessage="Could not update microphone permission: {error}"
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
      right={
        <PermissionSettingsPreview
          icon={Mic}
          sectionLabel={<FormattedMessage defaultMessage="Microphone" />}
          authorized={isAuthorized}
        />
      }
    />
  );
};
