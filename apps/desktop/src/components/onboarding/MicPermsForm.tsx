import { Mic } from "lucide-react";
import { FormattedMessage } from "react-intl";
import { isMacOS } from "../../utils/env.utils";
import {
  checkMicrophonePermission,
  requestMicrophonePermission,
} from "../../utils/permission.utils";
import { PermissionOnboardingStep } from "./PermissionOnboardingStep";

const renderMicErrorLabel = (error: string) => (
  <FormattedMessage
    defaultMessage="Could not update microphone permission: {error}"
    values={{ error }}
  />
);

export const MicPermsForm = () => {
  const nextPage = isMacOS() ? "a11yPerms" : "keybindings";

  return (
    <PermissionOnboardingStep
      permissionKey="microphone"
      pageKey="micPerms"
      nextPage={nextPage}
      icon={Mic}
      sectionLabel={<FormattedMessage defaultMessage="Microphone" />}
      previewEnabledLabel={<FormattedMessage defaultMessage="Access enabled" />}
      previewWaitingLabel={
        <FormattedMessage defaultMessage="Waiting for toggle" />
      }
      title={<FormattedMessage defaultMessage="Allow microphone access" />}
      subtitle={
        <FormattedMessage defaultMessage="mausVoice only records while you actively start dictation. Your audio never runs in the background." />
      }
      skipLabel={<FormattedMessage defaultMessage="Set up later" />}
      deniedMessage={
        <FormattedMessage defaultMessage="Microphone access was denied. Enable mausVoice under System Settings, Privacy & Security, Microphone, then select Check again." />
      }
      restrictedMessage={
        <FormattedMessage defaultMessage="Microphone access is restricted by system policy on this device. Ask your device administrator to allow access for mausVoice, or continue setup and test later." />
      }
      errorLabel={renderMicErrorLabel}
      analyticsPrefix="onboarding_mic"
      requestPermission={requestMicrophonePermission}
      checkPermission={checkMicrophonePermission}
    />
  );
};
