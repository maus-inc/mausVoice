import { Stack, Typography, useMediaQuery } from "@mui/material";
import { useState } from "react";
import { FormattedMessage } from "react-intl";
import { useSearchParams } from "react-router-dom";
import { useOnExit } from "../../hooks/helper.hooks";
import { useConsumeQueryParams } from "../../hooks/navigation.hooks";
import { INITIAL_LOGIN_STATE, LoginMode } from "../../state/login.state";
import { produceAppState, useAppStore } from "../../store";
import { reducedMotionQuery } from "../../styles/motion";
import { Logo } from "../common/Logo";
import { AnimatedStatusSwap } from "../onboarding/AnimatedStatusSwap";
import { ResetPasswordForm } from "./ResetPasswordForm";
import { ResetSentForm } from "./ResetSentForm";
import { SignInForm } from "./SignInForm";
import { SignUpForm } from "./SignUpForm";
import { TermsNotice } from "./TermsNotice";

const mapMode = (mode: string | null): LoginMode | null => {
  if (mode === "register") return "signUp";
  if (mode === "login") return "signIn";
  return null;
};

const useMode = () => {
  const stateMode = useAppStore((state) => state.login.mode);
  const [searchParams] = useSearchParams();
  const queryMode = mapMode(searchParams.get("mode"));
  return queryMode || stateMode;
};

type LoginFormProps = {
  hideModeSwitch?: boolean;
  defaultMode?: LoginMode;
};

const resolveHeading = (mode: LoginMode) => {
  if (mode === "signUp") return <FormattedMessage defaultMessage="Sign up" />;
  if (mode === "resetPassword") {
    return <FormattedMessage defaultMessage="Reset password" />;
  }
  if (mode === "passwordResetSent") {
    return <FormattedMessage defaultMessage="Email sent" />;
  }
  return <FormattedMessage defaultMessage="Sign in" />;
};

export const LoginForm = ({
  hideModeSwitch = false,
  defaultMode,
}: LoginFormProps) => {
  useState(() => {
    if (defaultMode) {
      produceAppState((draft) => {
        draft.login.mode = defaultMode;
      });
    }
  });

  const mode = useMode();
  const errorMessage = useAppStore((state) => state.login.errorMessage);
  const reducedMotion = useMediaQuery(reducedMotionQuery);

  useOnExit(() => {
    produceAppState((draft) => {
      draft.login = INITIAL_LOGIN_STATE;
    });
  });

  useConsumeQueryParams(["mode"], ([nextMode]) => {
    produceAppState((draft) => {
      const mapped = mapMode(nextMode);
      if (mapped) {
        draft.login.mode = mapped;
      }
    });
  });

  return (
    <Stack
      useFlexGap
      spacing={3}
      sx={{ "@media (max-height: 700px)": { gap: 2 } }}
    >
      <Stack spacing={1.25} sx={{ alignItems: "center", textAlign: "center" }}>
        <Logo width="2.25rem" height="2.25rem" />
        <AnimatedStatusSwap
          swapKey={mode}
          reducedMotion={reducedMotion}
          yOffset={4}
        >
          <Typography
            component="h1"
            sx={{
              fontSize: "1.375rem",
              fontWeight: 560,
              letterSpacing: "-0.025em",
              lineHeight: 1.15,
              color: "text.primary",
            }}
          >
            {resolveHeading(mode)}
          </Typography>
        </AnimatedStatusSwap>
      </Stack>

      <AnimatedStatusSwap
        swapKey={`form-${mode}`}
        reducedMotion={reducedMotion}
        yOffset={6}
      >
        {mode === "signIn" && <SignInForm />}
        {mode === "signUp" && <SignUpForm hideModeSwitch={hideModeSwitch} />}
        {mode === "resetPassword" && <ResetPasswordForm />}
        {mode === "passwordResetSent" && <ResetSentForm />}
      </AnimatedStatusSwap>

      <TermsNotice />

      {errorMessage && (
        <Typography
          role="alert"
          variant="caption"
          color="error"
          sx={{ textAlign: "center" }}
        >
          {errorMessage}
        </Typography>
      )}
    </Stack>
  );
};
