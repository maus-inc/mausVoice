import { Box, Stack, useMediaQuery } from "@mui/material";
import { AnimatePresence, motion, type Transition } from "framer-motion";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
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
  duration,
  easeOutQuint,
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

const resolvePageTransition = (
  reducedMotion: boolean,
  isKeyboard: boolean,
  phase: "enter" | "exit",
) => {
  if (isKeyboard) return { duration: 0 };
  if (reducedMotion) return { duration: duration.instant };
  return {
    duration: phase === "enter" ? duration.enter : duration.exit,
    ease: easeOutQuint,
  };
};

const StepFocusAnchor = ({
  shouldFocus,
  children,
}: {
  shouldFocus: boolean;
  children: ReactNode;
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!shouldFocus) return;
    const container = containerRef.current;
    if (!container || typeof document === "undefined") return;
    if (container.contains(document.activeElement)) return;
    const heading = container.querySelector<HTMLElement>(
      '[data-onboarding-step-heading="true"], h1',
    );
    heading?.focus({ preventScroll: true });
  }, [shouldFocus]);

  return (
    <Box
      ref={containerRef}
      sx={{
        height: "100%",
        width: "100%",
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
      }}
    >
      {children}
    </Box>
  );
};

const OnboardingStepTransition = ({
  pageKey,
  reducedMotion,
  isKeyboard,
  shouldFocusOnMount,
  children,
}: {
  pageKey: OnboardingPageKey;
  reducedMotion: boolean;
  isKeyboard: boolean;
  shouldFocusOnMount: boolean;
  children: ReactNode;
}) => {
  const variants = reducedMotion ? fadeVariants : riseVariants;
  const pageVariants = useMemo(
    () => ({
      ...variants,
      gone: (exitTransition: Transition) => ({
        ...(variants.gone as Record<string, unknown>),
        transition: exitTransition,
      }),
    }),
    [variants],
  );
  const pageEnterTransition = resolvePageTransition(
    reducedMotion,
    isKeyboard,
    "enter",
  );
  const pageExitTransition = resolvePageTransition(
    reducedMotion,
    isKeyboard,
    "exit",
  );

  return (
    <AnimatePresence mode="wait" initial={false} custom={pageExitTransition}>
      <motion.div
        key={pageKey}
        variants={pageVariants}
        initial={isKeyboard ? false : "hidden"}
        animate="shown"
        exit="gone"
        transition={pageEnterTransition}
        style={{
          height: "100%",
          width: "100%",
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <StepFocusAnchor shouldFocus={shouldFocusOnMount}>
          {children}
        </StepFocusAnchor>
      </motion.div>
    </AnimatePresence>
  );
};

const useHasTransitionedStep = (
  ready: boolean,
  currentPage: OnboardingPageKey,
): boolean => {
  const initialPageRef = useRef<OnboardingPageKey | null>(null);
  const hasTransitionedRef = useRef(false);

  if (ready && initialPageRef.current === null) {
    initialPageRef.current = currentPage;
  }
  if (
    initialPageRef.current !== null &&
    currentPage !== initialPageRef.current
  ) {
    hasTransitionedRef.current = true;
  }

  return hasTransitionedRef.current;
};

export default function OnboardingPage() {
  const currentPage = useAppStore((state) => state.onboarding.currentPage);
  const history = useAppStore((state) => state.onboarding.history);
  const transcriptionMode = useAppStore(getEffectiveTranscriptionMode);
  const authUid = useAppStore((state) => state.auth?.uid);
  const initialized = useAppStore((state) => state.initialized);
  const authSessionNonce = useAppStore((state) => state.authSessionNonce);
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const lastNavigationWasKeyboard = useAppStore(
    (state) => state.onboarding.lastNavigationWasKeyboard,
  );
  const [resumeCheckedNonce, setResumeCheckedNonce] = useState<number | null>(
    null,
  );
  const hasTransitioned = useHasTransitionedStep(
    resumeCheckedNonce === authSessionNonce,
    currentPage,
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
        <OnboardingStepTransition
          pageKey={currentPage}
          reducedMotion={reducedMotion}
          isKeyboard={lastNavigationWasKeyboard}
          shouldFocusOnMount={hasTransitioned}
        >
          <PageForm />
        </OnboardingStepTransition>
      </Box>
    </Stack>
  );
}
