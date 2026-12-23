import { RADIUS_PILL } from "../../styles/radii";
import { Lock, Monitor } from "lucide-react";
import { Box, Stack, Typography, useMediaQuery } from "@mui/material";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "react";
import { FormattedMessage } from "react-intl";
import {
  goToOnboardingPage,
  setDidSignUpWithAccount,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import {
  applyOnboardingNameDraft,
  createOnboardingNameDraft,
} from "../../state/onboarding.state";
import { produceAppState, useAppStore } from "../../store";
import {
  duration,
  easeOutQuint,
  reducedMotionQuery,
  springPop,
} from "../../styles/motion";
import { highlight, ink } from "../../styles/palette";
import { hairline } from "../../styles/shadows";
import { isPersonalUseEnabled } from "../../utils/personal-use.utils";
import { getMyUser } from "../../utils/user.utils";
import { DualPaneLayout } from "./OnboardingCommon";
import { SignInAccountStep } from "./SignInAccountStep";
import { SignInNameStep } from "./SignInNameStep";

const getInitials = (name: string): string =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

const AvatarEmblemBars = ({
  isDark,
  reducedMotion,
}: {
  isDark: boolean;
  reducedMotion: boolean;
}) => (
  <Stack
    direction="row"
    spacing="4px"
    sx={{ alignItems: "center", height: 28 }}
  >
    {[12, 24, 16].map((barHeight, i) => (
      <Box
        key={barHeight}
        sx={{
          width: 3,
          height: barHeight,
          borderRadius: RADIUS_PILL,
          bgcolor: isDark ? highlight(0.76) : ink(0.72),
          transformOrigin: "center",
          "@keyframes avatarBar": {
            "0%, 100%": { transform: "scaleY(0.72)" },
            "50%": { transform: "scaleY(1)" },
          },
          animation: reducedMotion
            ? "none"
            : `avatarBar ${1.8 + i * 0.25}s ${i * 0.16}s ease-in-out infinite`,
        }}
      />
    ))}
  </Stack>
);

const ProfileAvatar = ({
  displayName,
  isDark,
  reducedMotion,
}: {
  displayName: string;
  isDark: boolean;
  reducedMotion: boolean;
}) => {
  const initials = displayName ? getInitials(displayName) : "";
  const swapTransition = reducedMotion ? { duration: 0.08 } : springPop;

  return (
    <motion.div
      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
      animate={reducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
      transition={{ duration: reducedMotion ? 0.08 : 0.34, ease: easeOutQuint }}
    >
      <Box
        aria-hidden="true"
        sx={{
          width: 84,
          height: 84,
          borderRadius: RADIUS_PILL,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          bgcolor: isDark ? highlight(0.085) : "background.paper",
          border: isDark ? hairline.dark(0.14) : hairline.light(0.1),
          boxShadow: isDark
            ? `0 18px 40px -16px ${ink(0.85)}, inset 0 1px 0 ${highlight(0.14)}`
            : `0 16px 34px -16px ${ink(0.2)}, inset 0 1px 0 ${highlight(0.95)}`,
          color: "text.primary",
          typography: "headlineSmall",
          fontWeight: 560,
          letterSpacing: "0.02em",
          overflow: "hidden",
        }}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={initials ? "initials" : "emblem"}
            initial={
              reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.84 }
            }
            animate={reducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.88 }}
            transition={swapTransition}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {initials || (
              <AvatarEmblemBars isDark={isDark} reducedMotion={reducedMotion} />
            )}
          </motion.div>
        </AnimatePresence>
      </Box>
    </motion.div>
  );
};

const ProfilePreviewStage = () => {
  const isDark = useIsDarkMode();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const firstName = useAppStore((state) => state.onboarding.firstName.trim());
  const fullName = useAppStore((state) => state.onboarding.name.trim());
  const displayName = fullName || firstName;
  const greetingKey = firstName ? "named" : "empty";

  return (
    <Stack
      spacing={3.5}
      sx={{
        alignItems: "center",
        textAlign: "center",
        width: "100%",
        maxWidth: 340,
      }}
    >
      <ProfileAvatar
        displayName={displayName}
        isDark={isDark}
        reducedMotion={reducedMotion}
      />

      <Stack
        spacing={0.75}
        sx={{ alignItems: "center", minWidth: 0, width: "100%" }}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={greetingKey}
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={{
              duration: reducedMotion ? 0.08 : duration.base,
              ease: easeOutQuint,
            }}
            style={{ width: "100%" }}
          >
            <Typography
              sx={{
                fontFamily: "var(--font-display)",
                typography: { xs: "headlineSmall", md: "headlineLarge" },
                fontWeight: 500,
                lineHeight: 1.15,
                color: "text.primary",
                maxWidth: "100%",
                overflowWrap: "anywhere",
              }}
            >
              {firstName ? (
                <FormattedMessage
                  defaultMessage="Welcome, {name}"
                  values={{ name: firstName }}
                />
              ) : (
                <FormattedMessage defaultMessage="Welcome" />
              )}
            </Typography>
          </motion.div>
        </AnimatePresence>
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="Local profile on this computer" />
        </Typography>
      </Stack>

      <Stack
        spacing={1.25}
        sx={{
          pt: 2.5,
          width: "100%",
          maxWidth: 296,
          borderTop: isDark ? hairline.dark(0.07) : hairline.light(0.07),
          alignItems: "center",
        }}
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <Monitor size={14} strokeWidth={1.9} aria-hidden="true" />
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="Settings and history stay on this device." />
          </Typography>
        </Stack>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <Lock size={14} strokeWidth={1.9} aria-hidden="true" />
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="No mausVoice account or password required." />
          </Typography>
        </Stack>
      </Stack>
    </Stack>
  );
};

export const SignInForm = () => {
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);
  const auth = useAppStore((state) => state.auth);
  const isPersonalUse = isPersonalUseEnabled();
  const onboardingResumePage = useAppStore(
    (state) => state.local.onboardingResumePage,
  );
  const initialized = useAppStore((state) => state.initialized);
  const existingUser = useAppStore((state) => getMyUser(state));
  const existingName = existingUser?.name?.trim() ?? "";
  const autoAdvancedForSessionUserId = useAppStore(
    (state) => state.onboarding.autoAdvancedForSessionUserId,
  );

  useEffect(() => {
    if (!auth || !initialized || existingName === "") return;
    produceAppState((draft) => {
      const nameDraft = createOnboardingNameDraft(existingName);
      applyOnboardingNameDraft(draft.onboarding, nameDraft);
      draft.local.onboardingNameDraft = nameDraft.name;
      draft.local.onboardingNameDraftUserId = auth.uid;
      draft.local.onboardingSessionUserId = auth.uid;
    });
    if (onboardingResumePage && onboardingResumePage !== "signIn") return;
    if (autoAdvancedForSessionUserId === auth.uid) return;
    produceAppState((draft) => {
      draft.onboarding.autoAdvancedForSessionUserId = auth.uid;
    });
    setEmailDialogOpen(false);
    setDidSignUpWithAccount(!isPersonalUse);
    goToOnboardingPage("chooseTranscription");
  }, [
    auth,
    autoAdvancedForSessionUserId,
    existingName,
    initialized,
    isPersonalUse,
    onboardingResumePage,
  ]);

  const form = auth ? (
    <SignInNameStep />
  ) : (
    <SignInAccountStep
      emailDialogOpen={emailDialogOpen}
      onEmailDialogOpenChange={setEmailDialogOpen}
    />
  );

  return <DualPaneLayout left={form} right={<ProfilePreviewStage />} />;
};
