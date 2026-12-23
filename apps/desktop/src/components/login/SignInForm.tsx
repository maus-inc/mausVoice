import { Button, Link, Stack } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { setMode, submitSignIn } from "../../actions/login.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { produceAppState, useAppStore } from "../../store";
import {
  getCanSubmitLogin,
  getShouldShowEmailForm,
} from "../../utils/login.utils";
import { getOnboardingPrimaryButtonSx } from "../onboarding/onboarding-styles";
import { LoginEmailField, LoginPasswordField } from "./login-fields";

type SignInFormProps = {
  hideModeSwitch?: boolean;
};

export const SignInForm = ({ hideModeSwitch = false }: SignInFormProps) => {
  const isDark = useIsDarkMode();
  const email = useAppStore((state) => state.login.email);
  const password = useAppStore((state) => state.login.password);
  const showEmailForm = useAppStore((state) => getShouldShowEmailForm(state));
  const canSubmit = useAppStore((state) => getCanSubmitLogin(state));

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    await submitSignIn();
  };

  return (
    <Stack component="form" onSubmit={handleSubmit} spacing={2}>
      {showEmailForm && (
        <>
          <LoginEmailField
            value={email}
            onChange={(value) => {
              produceAppState((state) => {
                state.login.email = value;
              });
            }}
          />
          <LoginPasswordField
            label={<FormattedMessage defaultMessage="Password" />}
            value={password}
            autoComplete="current-password"
            onChange={(value) => {
              produceAppState((state) => {
                state.login.password = value;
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
            <FormattedMessage defaultMessage="Log in" />
          </Button>

          <Stack
            direction="row"
            sx={{ justifyContent: "space-between", alignItems: "center" }}
          >
            <Link
              component="button"
              type="button"
              variant="caption"
              underline="hover"
              onClick={() => setMode("resetPassword")}
              sx={{
                color: "text.secondary",
                "&:hover": { color: "text.primary" },
              }}
            >
              <FormattedMessage defaultMessage="Forgot?" />
            </Link>
            {!hideModeSwitch && (
              <Link
                component="button"
                type="button"
                variant="caption"
                underline="hover"
                onClick={() => setMode("signUp")}
                sx={{
                  color: "text.secondary",
                  "&:hover": { color: "text.primary" },
                }}
              >
                <FormattedMessage defaultMessage="Create account" />
              </Link>
            )}
          </Stack>
        </>
      )}
    </Stack>
  );
};
