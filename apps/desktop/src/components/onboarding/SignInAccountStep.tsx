import { ArrowRight, Mail } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  Stack,
  Typography,
} from "@mui/material";
import { useState } from "react";
import { FormattedMessage } from "react-intl";
import {
  goToOnboardingPage,
  setDidSignUpWithAccount,
} from "../../actions/onboarding.actions";
import { useAppStore } from "../../store";
import { trackButtonClick } from "../../utils/analytics.utils";
import { getShouldShowEmailForm } from "../../utils/login.utils";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { LoginForm } from "../login/LoginForm";
import { TermsNotice } from "../login/TermsNotice";
import { BackButton, OnboardingFormLayout } from "./OnboardingCommon";

type SignInAccountStepProps = {
  emailDialogOpen: boolean;
  onEmailDialogOpenChange: (open: boolean) => void;
};

export const SignInAccountStep = ({
  emailDialogOpen,
  onEmailDialogOpenChange,
}: SignInAccountStepProps) => {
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
        <Button
          onClick={handleClickLocalSetup}
          variant="text"
          endIcon={<ArrowRight size={16} strokeWidth={1.9} />}
          sx={{ color: "text.secondary", fontWeight: 500 }}
        >
          <FormattedMessage defaultMessage="Continue locally" />
        </Button>
      }
    >
      <Stack spacing={2}>
        <Typography
          component="h1"
          variant="h4"
          sx={{
            fontWeight: 600,
            letterSpacing: "-0.02em",
            pb: 0.5,
          }}
        >
          <FormattedMessage defaultMessage="Set up your profile" />
        </Typography>

        {showEmailButton && (
          <Button
            fullWidth
            variant="outlined"
            startIcon={<Mail size={17} strokeWidth={1.9} />}
            onClick={handleOpenEmailDialog}
            disabled={loginStatus === "loading"}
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
