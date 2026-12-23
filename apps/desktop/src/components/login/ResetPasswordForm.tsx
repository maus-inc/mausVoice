import { Button, Stack, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { submitResetPassword } from "../../actions/login.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { produceAppState, useAppStore } from "../../store";
import { getCanSubmitResetPassword } from "../../utils/login.utils";
import { getOnboardingPrimaryButtonSx } from "../onboarding/onboarding-styles";
import { LoginBackToSignInButton, LoginEmailField } from "./login-fields";

export const ResetPasswordForm = () => {
  const isDark = useIsDarkMode();
  const email = useAppStore((state) => state.login.email);
  const canSubmit = useAppStore((state) => getCanSubmitResetPassword(state));

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    await submitResetPassword();
  };

  return (
    <Stack component="form" onSubmit={handleSubmit} spacing={2}>
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{ textAlign: "center", lineHeight: 1.5 }}
      >
        <FormattedMessage defaultMessage="Enter your email and we'll send a reset link." />
      </Typography>
      <LoginEmailField
        value={email}
        onChange={(value) => {
          produceAppState((state) => {
            state.login.email = value;
          });
        }}
      />
      <Button
        type="submit"
        variant="contained"
        fullWidth
        disabled={!canSubmit}
        sx={(theme) => ({
          mt: 0.5,
          ...getOnboardingPrimaryButtonSx(isDark, theme),
        })}
      >
        <FormattedMessage defaultMessage="Send reset link" />
      </Button>
      <LoginBackToSignInButton />
    </Stack>
  );
};
