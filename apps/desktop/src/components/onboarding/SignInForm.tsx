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

const ProfileAvatar = ({
  displayName,
  isDark,
}: {
  displayName: string;
  isDark: boolean;
}) => (
  <Box
    aria-hidden="true"
    sx={{
      width: 68,
      height: 68,
      borderRadius: 999,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      bgcolor: isDark ? highlight(0.08) : highlight(0.92),
      border: isDark ? hairline.dark(0.1) : hairline.light(0.08),
      boxShadow: isDark
        ? `0 12px 28px -12px ${ink(0.65)}`
        : `0 10px 24px -12px ${ink(0.16)}`,
      color: "text.primary",
      fontWeight: 560,
      fontSize: "1.15rem",
      letterSpacing: "0.02em",
    }}
  >
    {displayName ? (
      getInitials(displayName)
    ) : (
      <User size={24} strokeWidth={1.65} />
    )}
  </Box>
);

const ProfilePreviewStage = () => {
  const isDark = useIsDarkMode();
  const firstName = useAppStore((state) => state.onboarding.firstName.trim());
  const fullName = useAppStore((state) => state.onboarding.name.trim());
  const displayName = fullName || firstName;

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
      <ProfileAvatar displayName={displayName} isDark={isDark} />

      <Stack
        spacing={0.75}
        sx={{ alignItems: "center", minWidth: 0, width: "100%" }}
      >
        <Typography
          sx={{
            fontFamily: "var(--font-display)",
            fontSize: { xs: "1.65rem", md: "2rem" },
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
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="Local profile on this computer" />
        </Typography>
      </Stack>

      <Stack
        spacing={1.25}
        sx={{
          pt: 2.5,
          width: "100%",
          borderTop: isDark ? hairline.dark(0.07) : hairline.light(0.07),
          alignItems: "center",
        }}
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <Monitor size={14} strokeWidth={1.75} aria-hidden="true" />
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="Settings and history stay on this device." />
          </Typography>
        </Stack>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <Lock size={14} strokeWidth={1.75} aria-hidden="true" />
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
