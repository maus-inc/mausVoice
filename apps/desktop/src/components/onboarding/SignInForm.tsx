import { Lock, Monitor, User } from "lucide-react";
import { Box, Stack, Typography } from "@mui/material";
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
import { hairline } from "../../styles/shadows";
import { isPersonalUseEnabled } from "../../utils/personal-use.utils";
import { getMyUser } from "../../utils/user.utils";
import { DualPaneLayout, OnboardingStageCard } from "./OnboardingCommon";
import { SignInAccountStep } from "./SignInAccountStep";
import { SignInNameStep } from "./SignInNameStep";

const ProfilePreviewStage = () => {
  const isDark = useIsDarkMode();
  const firstName = useAppStore((state) => state.onboarding.firstName.trim());
  const fullName = useAppStore((state) => state.onboarding.name.trim());
  const greetingName = firstName || null;
  const initials = (fullName || firstName || "M")
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <OnboardingStageCard>
      <Stack spacing={2.5}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
          <Box
            aria-hidden="true"
            sx={{
              width: 40,
              height: 40,
              borderRadius: 999,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              bgcolor: "action.selected",
              color: "text.primary",
              fontWeight: 600,
              fontSize: "0.9rem",
              flexShrink: 0,
            }}
          >
            {fullName || firstName ? (
              initials
            ) : (
              <User size={18} strokeWidth={1.9} />
            )}
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography
              variant="h6"
              noWrap
              sx={{
                fontFamily: "var(--font-display)",
                fontWeight: 500,
                lineHeight: 1.2,
              }}
            >
              {greetingName ? (
                <FormattedMessage
                  defaultMessage="Welcome, {name}"
                  values={{ name: greetingName }}
                />
              ) : (
                <FormattedMessage defaultMessage="Welcome" />
              )}
            </Typography>
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              <FormattedMessage defaultMessage="Local profile on this computer" />
            </Typography>
          </Box>
        </Stack>

        <Stack
          spacing={1.25}
          sx={{
            pt: 2,
            borderTop: isDark ? hairline.dark(0.08) : hairline.light(0.08),
          }}
        >
          <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
            <Monitor size={15} strokeWidth={1.9} aria-hidden="true" />
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              <FormattedMessage defaultMessage="Settings and dictation history stay on this device." />
            </Typography>
          </Stack>
          <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
            <Lock size={15} strokeWidth={1.9} aria-hidden="true" />
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              <FormattedMessage defaultMessage="No mausVoice account or password is required." />
            </Typography>
          </Stack>
        </Stack>
      </Stack>
    </OnboardingStageCard>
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
