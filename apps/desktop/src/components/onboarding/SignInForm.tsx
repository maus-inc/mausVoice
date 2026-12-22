import { RADIUS_PILL } from "../../styles/radii";
import { Lock, Monitor } from "lucide-react";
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
      position: "relative",
      width: 96,
      height: 96,
      borderRadius: RADIUS_PILL,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      border: isDark ? hairline.dark(0.08) : hairline.light(0.07),
      background: isDark
        ? `radial-gradient(circle, ${highlight(0.06)} 0%, transparent 72%)`
        : `radial-gradient(circle, ${ink(0.04)} 0%, transparent 72%)`,
    }}
  >
    <Box
      sx={{
        width: 72,
        height: 72,
        borderRadius: RADIUS_PILL,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        bgcolor: isDark ? highlight(0.09) : "background.paper",
        border: isDark ? hairline.dark(0.14) : hairline.light(0.1),
        boxShadow: isDark
          ? `0 14px 32px -12px ${ink(0.75)}, inset 0 1px 0 ${highlight(0.12)}`
          : `0 12px 28px -14px ${ink(0.18)}, inset 0 1px 0 ${highlight(0.9)}`,
        color: "text.primary",
        typography: "titleMedium",
        fontWeight: 580,
        letterSpacing: "0.03em",
      }}
    >
      {displayName ? (
        getInitials(displayName)
      ) : (
        <Stack
          direction="row"
          spacing="4px"
          sx={{ alignItems: "center", height: 26 }}
        >
          {[12, 22, 16].map((barHeight) => (
            <Box
              key={barHeight}
              sx={{
                width: 3,
                height: barHeight,
                borderRadius: RADIUS_PILL,
                bgcolor: isDark ? highlight(0.72) : ink(0.68),
              }}
            />
          ))}
        </Stack>
      )}
    </Box>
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
