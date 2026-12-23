import { Button, Link, Stack } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { setMode, submitSignUp } from "../../actions/login.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { produceAppState, useAppStore } from "../../store";
import {
  getCanSubmitSignUp,
  getShouldShowEmailForm,
  getSignUpConfirmPasswordValidation,
  getSignUpEmailValidation,
  getSignUpPasswordValidation,
} from "../../utils/login.utils";
import { getOnboardingPrimaryButtonSx } from "../onboarding/onboarding-styles";
import { LoginEmailField, LoginPasswordField } from "./login-fields";

type SignUpFormProps = {
  hideModeSwitch?: boolean;
};

export const SignUpForm = ({ hideModeSwitch = false }: SignUpFormProps) => {
  const isDark = useIsDarkMode();
  const email = useAppStore((state) => state.login.email);
  const password = useAppStore((state) => state.login.password);
  const confirmPassword = useAppStore((state) => state.login.confirmPassword);
  const showEmailForm = useAppStore((state) => getShouldShowEmailForm(state));
  const canSubmit = useAppStore((state) => getCanSubmitSignUp(state));
  const emailValidation = useAppStore((state) =>
    getSignUpEmailValidation(state),
  );
  const passwordValidation = useAppStore((state) =>
    getSignUpPasswordValidation(state),
  );
  const confirmPasswordValidation = useAppStore((state) =>
    getSignUpConfirmPasswordValidation(state),
  );

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    await submitSignUp();
  };

  return (
    <Stack component="form" onSubmit={handleSubmit} spacing={2}>
      {showEmailForm && (
        <>
          <LoginEmailField
            value={email}
            error={emailValidation}
            onChange={(value) => {
              produceAppState((state) => {
                state.login.email = value;
              });
            }}
          />
          <LoginPasswordField
            label={<FormattedMessage defaultMessage="Password" />}
            value={password}
            autoComplete="new-password"
            error={passwordValidation}
            onChange={(value) => {
              produceAppState((state) => {
                state.login.password = value;
              });
            }}
          />
          <LoginPasswordField
            label={<FormattedMessage defaultMessage="Confirm password" />}
            value={confirmPassword}
            autoComplete="new-password"
            error={confirmPasswordValidation}
            onChange={(value) => {
              produceAppState((state) => {
                state.login.confirmPassword = value;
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
            <FormattedMessage defaultMessage="Create account" />
          </Button>
        </>
      )}

      {!hideModeSwitch && (
        <Link
          component="button"
          type="button"
          variant="caption"
          underline="hover"
          onClick={() => setMode("signIn")}
          sx={{
            alignSelf: "center",
            color: "text.secondary",
            "&:hover": { color: "text.primary" },
          }}
        >
          <FormattedMessage defaultMessage="Already have an account? Log in" />
        </Link>
      )}
    </Stack>
  );
};
