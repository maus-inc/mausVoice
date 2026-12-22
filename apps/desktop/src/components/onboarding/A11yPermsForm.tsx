import { Keyboard } from "lucide-react";
import { Alert, Button } from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useState } from "react";
import { FormattedMessage } from "react-intl";
import { useAppStore } from "../../store";
import { trackButtonClick } from "../../utils/analytics.utils";
import {
  checkAccessibilityPermission,
  requestAccessibilityPermission,
} from "../../utils/permission.utils";
import { PermissionOnboardingStep } from "./PermissionOnboardingStep";

const renderA11yErrorLabel = (error: string) => (
  <FormattedMessage
    defaultMessage="Could not check accessibility permission: {error}"
    values={{ error }}
  />
);

type A11yListenerRetryAlertProps = {
  isAuthorized: boolean;
  reportError: (message: string) => void;
  listenerHealth: string;
  retryingListener: boolean;
  onRetryListener: (reportError: (message: string) => void) => void;
};

const A11yListenerRetryAlert = ({
  isAuthorized,
  reportError,
  listenerHealth,
  retryingListener,
  onRetryListener,
}: A11yListenerRetryAlertProps) => {
  const showListenerRetry =
    isAuthorized &&
    (listenerHealth === "failed" || listenerHealth === "grab_failed");
  if (!showListenerRetry) return null;
  return (
    <Alert
      severity="warning"
      sx={{ boxShadow: "none" }}
      action={
        <Button
          color="inherit"
          size="small"
          disabled={retryingListener}
          onClick={() => onRetryListener(reportError)}
        >
          <FormattedMessage defaultMessage="Retry" />
        </Button>
      }
    >
      <FormattedMessage defaultMessage="Accessibility is granted, but the keyboard listener is not running yet. Retry to reconnect global shortcuts." />
    </Alert>
  );
};

export const A11yPermsForm = () => {
  const [retryingListener, setRetryingListener] = useState(false);
  const listenerHealth = useAppStore((state) => state.keyboardListenerHealth);

  const handleRetryListener = useCallback(
    async (reportError: (message: string) => void) => {
      if (retryingListener) return;
      trackButtonClick("onboarding_a11y_retry_listener");
      setRetryingListener(true);
      try {
        await invoke("retry_key_listener");
      } catch (error) {
        console.error("Failed to retry keyboard listener", error);
        reportError(error instanceof Error ? error.message : String(error));
      } finally {
        setRetryingListener(false);
      }
    },
    [retryingListener],
  );

  const renderExtraAlert = useCallback(
    ({
      isAuthorized,
      reportError,
    }: {
      isAuthorized: boolean;
      reportError: (message: string) => void;
    }) => (
      <A11yListenerRetryAlert
        isAuthorized={isAuthorized}
        reportError={reportError}
        listenerHealth={listenerHealth}
        retryingListener={retryingListener}
        onRetryListener={(report) => void handleRetryListener(report)}
      />
    ),
    [handleRetryListener, listenerHealth, retryingListener],
  );

  return (
    <PermissionOnboardingStep
      permissionKey="accessibility"
      pageKey="a11yPerms"
      nextPage="keybindings"
      icon={Keyboard}
      sectionLabel={<FormattedMessage defaultMessage="Accessibility" />}
      previewEnabledLabel={
        <FormattedMessage defaultMessage="Global shortcut ready" />
      }
      previewWaitingLabel={
        <FormattedMessage defaultMessage="Needed for global shortcut" />
      }
      title={<FormattedMessage defaultMessage="Enable accessibility" />}
      subtitle={
        <FormattedMessage defaultMessage="mausVoice uses Accessibility to listen for your global shortcut and insert finished text into whichever app is focused." />
      }
      skipLabel={<FormattedMessage defaultMessage="Skip for now" />}
      deniedMessage={
        <FormattedMessage defaultMessage="Accessibility access is off. Enable mausVoice under System Settings, Privacy & Security, Accessibility, then select Check again." />
      }
      restrictedMessage={
        <FormattedMessage defaultMessage="Accessibility access is restricted by system policy on this device. You can still skip this step for now and finish setup later." />
      }
      errorLabel={renderA11yErrorLabel}
      analyticsPrefix="onboarding_a11y"
      requestPermission={requestAccessibilityPermission}
      checkPermission={checkAccessibilityPermission}
      extraAlert={renderExtraAlert}
    />
  );
};
