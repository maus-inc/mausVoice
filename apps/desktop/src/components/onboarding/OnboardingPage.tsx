import { Box, Stack, useMediaQuery } from "@mui/material";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useMemo, useState, type ComponentType } from "react";
import {
  ensureOnboardingFlow,
  markOnboardingStepEntered,
  resumeOnboardingPage,
} from "../../actions/onboarding.actions";
import {
  getActiveOnboardingSteps,
  type OnboardingPageKey,
} from "../../state/onboarding.state";
import { useAppStore } from "../../store";
import {
  enterTransition,
  exitTransition,
  fadeVariants,
  reducedMotionQuery,
  riseVariants,
} from "../../styles/motion";
import { trackOnboardingStep } from "../../utils/analytics.utils";
import { isMacOS } from "../../utils/env.utils";
import { getEffectiveTranscriptionMode } from "../../utils/user.utils";
import { A11yPermsForm } from "./A11yPermsForm";
import { ChooseLlmForm } from "./ChooseLlmForm";
import { ChooseTranscriptionForm } from "./ChooseTranscriptionForm";
import { KeybindingsForm } from "./KeybindingsForm";
import { MicCheckForm } from "./MicCheckForm";
import { MicPermsForm } from "./MicPermsForm";
import { OnboardingProgress } from "./OnboardingCommon";
import { PersonalCredentialsForm } from "./PersonalCredentialsForm";
import { ReferralSourceForm } from "./ReferralSourceForm";
import { SignInForm } from "./SignInForm";
import { TutorialForm } from "./TutorialForm";
import { UnlockedProForm } from "./UnlockedProForm";
import { UserDetailsForm } from "./UserDetailsForm";

const PAGE_FORMS: Record<OnboardingPageKey, ComponentType> = {
  signIn: SignInForm,
  personalCredentials: PersonalCredentialsForm,
  chooseTranscription: ChooseTranscriptionForm,
  chooseLlm: ChooseLlmForm,
  userDetails: UserDetailsForm,
  referralSource: ReferralSourceForm,
  micPerms: MicPermsForm,
  a11yPerms: A11yPermsForm,
  keybindings: KeybindingsForm,
  micCheck: MicCheckForm,
  unlockedPro: UnlockedProForm,
  tutorial: TutorialForm,
};

const shouldIncludePersonalCredentials = (
  transcriptionMode: ReturnType<typeof getEffectiveTranscriptionMode>,
  currentPage: OnboardingPageKey,
  history: OnboardingPageKey[],
): boolean =>
  transcriptionMode === "api" ||
  currentPage === "personalCredentials" ||
  history.includes("personalCredentials");

const isOnboardingReady = (
  resumeCheckedNonce: number | null,
  authSessionNonce: number,
  authUid: string | undefined,
  initialized: boolean,
): boolean =>
  resumeCheckedNonce === authSessionNonce &&
  (authUid === undefined || initialized);

export default function OnboardingPage() {
  const currentPage = useAppStore((state) => state.onboarding.currentPage);
  const history = useAppStore((state) => state.onboarding.history);
  const transcriptionMode = useAppStore(getEffectiveTranscriptionMode);
  const authUid = useAppStore((state) => state.auth?.uid);
  const initialized = useAppStore((state) => state.initialized);
  const authSessionNonce = useAppStore((state) => state.authSessionNonce);
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const [resumeCheckedNonce, setResumeCheckedNonce] = useState<number | null>(
    null,
  );

  useEffect(() => {
    ensureOnboardingFlow();
    resumeOnboardingPage();
    setResumeCheckedNonce(authSessionNonce);
  }, [authSessionNonce, authUid, initialized]);

  useEffect(() => {
    markOnboardingStepEntered(currentPage);
    trackOnboardingStep(`v4_${currentPage}`);
  }, [currentPage]);

  const includePersonalCredentials = shouldIncludePersonalCredentials(
    transcriptionMode,
    currentPage,
    history,
  );

  const activeSteps = useMemo(
    () =>
      getActiveOnboardingSteps({
        isMac: isMacOS(),
        includePersonalCredentials,
      }),
    [includePersonalCredentials],
  );

  if (
    !isOnboardingReady(
      resumeCheckedNonce,
      authSessionNonce,
      authUid,
      initialized,
    )
  )
    return null;

  const PageForm = PAGE_FORMS[currentPage];
  const variants = reducedMotion ? fadeVariants : riseVariants;

  return (
    <Stack
      component="main"
      sx={{
        height: "100%",
        width: "100%",
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      <OnboardingProgress
        steps={activeSteps}
        currentPage={currentPage}
        history={history}
      />
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          width: "100%",
          position: "relative",
          overflow: "hidden",
        }}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={currentPage}
            variants={variants}
            initial="hidden"
            animate="shown"
            exit={{
              ...(variants.gone as Record<string, unknown>),
              transition: reducedMotion ? { duration: 0.08 } : exitTransition,
            }}
            transition={reducedMotion ? { duration: 0.1 } : enterTransition}
            style={{
              height: "100%",
              width: "100%",
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
            }}
          >
            <PageForm />
          </motion.div>
        </AnimatePresence>
      </Box>
    </Stack>
  );
}
