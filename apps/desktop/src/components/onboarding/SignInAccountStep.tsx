import { Mail } from "lucide-react";
import { Button, Dialog, DialogContent, Stack } from "@mui/material";
import { useState } from "react";
import { FormattedMessage } from "react-intl";
import {
  goToOnboardingPage,
  setDidSignUpWithAccount,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useAppStore } from "../../store";
import { highlight, ink } from "../../styles/palette";
import { RADIUS_INPUT } from "../../styles/radii";
import { hairline } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import { getShouldShowEmailForm } from "../../utils/login.utils";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { LoginForm } from "../login/LoginForm";
import { TermsNotice } from "../login/TermsNotice";
import {
  BackButton,
  OnboardingContinueButton,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";

type SignInAccountStepProps = {
  emailDialogOpen: boolean;
  onEmailDialogOpenChange: (open: boolean) => void;
};

export const SignInAccountStep = ({
  emailDialogOpen,
  onEmailDialogOpenChange,
}: SignInAccountStepProps) => {
  const isDark = useIsDarkMode();
  const [confirmLocalSetupOpen, setConfirmLocalSetupOpen] = useState(false);
  const loginStatus = useAppStore((state) => state.login.status);
  const showEmailButton = useAppStore((state) => getShouldShowEmailForm(state));

  const handleClickLocalSetup = () => {
    trackButtonClick("onboarding_local_setup");
    setConfirmLocalSetupOpen(true);
  };

  const handleConfirmLocalSetup = () => {
    trackButtonClick("onboarding_confirm_local_setup");
    setConfirmLocalSetupOpen(false);
    setDidSignUpWithAccount(false);
    goToOnboardingPage("chooseTranscription");
  };

  const handleCancelLocalSetup = () => {
    trackButtonClick("onboarding_cancel_local_setup");
    setConfirmLocalSetupOpen(false);
  };

  const handleOpenEmailDialog = () => {
    trackButtonClick("onboarding_sign_up_with_email");
    onEmailDialogOpenChange(true);
  };

  const handleCloseEmailDialog = () => {
    onEmailDialogOpenChange(false);
  };

  return (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={
        <OnboardingContinueButton
          onClick={handleClickLocalSetup}
          label={<FormattedMessage defaultMessage="Continue locally" />}
        />
      }
    >
      <Stack spacing={2.5} sx={{ maxWidth: 420 }}>
        <OnboardingFormHeader
          title={<FormattedMessage defaultMessage="Set up your profile" />}
          subtitle={
            <FormattedMessage defaultMessage="Start right away on this device, or create an email profile." />
          }
        />

        {showEmailButton && (
          <Button
            fullWidth
            variant="outlined"
            startIcon={<Mail size={16} strokeWidth={1.85} />}
            onClick={handleOpenEmailDialog}
            disabled={loginStatus === "loading"}
            sx={{
              minHeight: 44,
              borderRadius: RADIUS_INPUT,
              fontWeight: 540,
              color: "text.primary",
              bgcolor: isDark ? highlight(0.035) : "background.paper",
              border: isDark ? hairline.dark(0.14) : hairline.light(0.12),
              boxShadow: isDark
                ? `inset 0 1px 0 ${highlight(0.06)}`
                : `0 1px 2px ${ink(0.04)}`,
              "&:hover": {
                bgcolor: isDark ? highlight(0.07) : ink(0.025),
                border: isDark ? hairline.dark(0.24) : hairline.light(0.22),
              },
            }}
          >
            <FormattedMessage defaultMessage="Sign up with email" />
          </Button>
        )}

        <TermsNotice align="left" />
      </Stack>

      <Dialog
        open={emailDialogOpen}
        onClose={handleCloseEmailDialog}
        maxWidth="xs"
        fullWidth
      >
        <DialogContent>
          <LoginForm hideModeSwitch defaultMode="signUp" />
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        isOpen={confirmLocalSetupOpen}
        onCancel={handleCancelLocalSetup}
        onConfirm={handleConfirmLocalSetup}
        title={
          <FormattedMessage defaultMessage="Continue without an account?" />
        }
        content={
          <FormattedMessage defaultMessage="You can use local models on your device or connect your own provider API keys in the next step." />
        }
        confirmLabel={<FormattedMessage defaultMessage="Continue" />}
        cancelLabel={<FormattedMessage defaultMessage="Go back" />}
      />
    </OnboardingFormLayout>
  );
};
