import { RADIUS_INPUT } from "../../styles/radii";
import { Box, InputLabel, Stack, TextField, Typography } from "@mui/material";
import { useEffect, useId, useRef } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import {
  goToOnboardingPage,
  setDidSignUpWithAccount,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import {
  applyOnboardingNameDraft,
  clearOnboardingLastName,
  createOnboardingNameDraft,
  isOnboardingNameDraftOwnedByAuth,
  updateOnboardingFirstName,
  updateOnboardingLastName,
} from "../../state/onboarding.state";
import { produceAppState, useAppStore } from "../../store";
import { highlight } from "../../styles/palette";
import { trackButtonClick } from "../../utils/analytics.utils";
import { isPersonalUseEnabled } from "../../utils/personal-use.utils";
import {
  OnboardingContinueButton,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";

type SignInAuth = NonNullable<ReturnType<typeof useAppStore.getState>["auth"]>;
type OnboardingDraft = Parameters<Parameters<typeof produceAppState>[0]>[0];

type NamePrefill = { source: string; apply: (draft: OnboardingDraft) => void };

/**
 * Decides which name a signed-in account starts with. Keyed by
 * (uid, kind, providerName) only, never on the draft value itself, because the
 * draft is mutated by user typing and keying on it would re-run the prefill on
 * every keystroke and clobber input.
 */
const decideNamePrefill = (
  auth: SignInAuth,
  draftValue: string,
  draftUserId: string | null,
): NamePrefill => {
  const draftBelongsToUser = isOnboardingNameDraftOwnedByAuth(
    draftUserId,
    auth.uid,
  );
  const hasUsableDraft = draftBelongsToUser && Boolean(draftValue);
  const providerName = auth.providers.includes("personal")
    ? ""
    : (auth.displayName ?? "");
  const prefillName = hasUsableDraft ? draftValue : providerName;
  const draftSource =
    draftUserId === auth.uid
      ? `owned-draft:${auth.uid}`
      : `ownerless-draft:${auth.uid}`;
  const source = hasUsableDraft
    ? draftSource
    : `provider:${auth.uid}:${providerName}`;

  const apply = (draft: OnboardingDraft) => {
    if (draftValue && !draftBelongsToUser) {
      const foreignDraftName = providerName.length > 0 ? providerName : "";
      applyOnboardingNameDraft(
        draft.onboarding,
        createOnboardingNameDraft(foreignDraftName),
      );
      draft.local.onboardingNameDraft = foreignDraftName;
      draft.local.onboardingNameDraftUserId =
        foreignDraftName.length > 0 ? auth.uid : null;
      return;
    }
    if (!prefillName) {
      applyOnboardingNameDraft(draft.onboarding, createOnboardingNameDraft(""));
      draft.local.onboardingNameDraft = "";
      draft.local.onboardingNameDraftUserId = null;
      return;
    }
    const nameDraft = createOnboardingNameDraft(prefillName);
    applyOnboardingNameDraft(draft.onboarding, nameDraft);
    draft.local.onboardingNameDraft = nameDraft.name;
    draft.local.onboardingNameDraftUserId = auth.uid;
  };

  return { source, apply };
};

export const SignInNameStep = () => {
  const intl = useIntl();
  const isDark = useIsDarkMode();
  const firstId = useId();
  const lastId = useId();
  const prefilledNameSource = useRef<string | null>(null);
  const firstNameRef = useRef<HTMLInputElement | null>(null);
  const inputSx = {
    "& .MuiOutlinedInput-root": {
      minHeight: 44,
      borderRadius: RADIUS_INPUT,
      bgcolor: isDark ? highlight(0.03) : "background.paper",
    },
  };

  useEffect(() => {
    firstNameRef.current?.focus();
  }, []);

  const auth = useAppStore((state) => state.auth);
  const isPersonalUse = isPersonalUseEnabled();
  const onboardingNameDraft = useAppStore(
    (state) => state.local.onboardingNameDraft,
  );
  const onboardingNameDraftUserId = useAppStore(
    (state) => state.local.onboardingNameDraftUserId,
  );
  const firstName = useAppStore((state) => state.onboarding.firstName);
  const lastName = useAppStore((state) => state.onboarding.lastName);

  useEffect(() => {
    if (!auth) {
      prefilledNameSource.current = null;
      return;
    }
    const prefill = decideNamePrefill(
      auth,
      onboardingNameDraft,
      onboardingNameDraftUserId,
    );
    if (prefilledNameSource.current === prefill.source) return;
    prefilledNameSource.current = prefill.source;
    produceAppState((draft) => {
      draft.local.onboardingSessionUserId = auth.uid;
      prefill.apply(draft);
    });
  }, [auth, onboardingNameDraft, onboardingNameDraftUserId]);

  const updateFirstName = (value: string) => {
    produceAppState((draft) => {
      const nameDraft = updateOnboardingFirstName(draft.onboarding, value);
      applyOnboardingNameDraft(draft.onboarding, nameDraft);
      draft.local.onboardingNameDraft = nameDraft.name;
      draft.local.onboardingNameDraftUserId = draft.auth?.uid ?? null;
      if (draft.auth?.uid) draft.local.onboardingSessionUserId = draft.auth.uid;
    });
  };

  const updateLastName = (value: string) => {
    produceAppState((draft) => {
      const nameDraft = updateOnboardingLastName(draft.onboarding, value);
      applyOnboardingNameDraft(draft.onboarding, nameDraft);
      draft.local.onboardingNameDraft = nameDraft.name;
      draft.local.onboardingNameDraftUserId = draft.auth?.uid ?? null;
      if (draft.auth?.uid) draft.local.onboardingSessionUserId = draft.auth.uid;
    });
  };

  const handleFirstNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    updateFirstName(e.target.value);
  };

  const handleFirstNameBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    updateFirstName(e.target.value.trim());
  };

  const handleLastNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    updateLastName(e.target.value);
  };

  const handleLastNameBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    const trimmed = e.target.value.trim();
    if (trimmed.length === 0) {
      produceAppState((draft) => {
        const released = clearOnboardingLastName(draft.onboarding);
        applyOnboardingNameDraft(draft.onboarding, released);
        draft.local.onboardingNameDraft = released.name;
        draft.local.onboardingNameDraftUserId = released.name
          ? (draft.auth?.uid ?? null)
          : null;
      });
      return;
    }
    updateLastName(trimmed);
  };

  const canContinue = firstName.trim() !== "";

  const handleContinue = () => {
    if (!canContinue) return;
    trackButtonClick("onboarding_continue_signed_in");
    setDidSignUpWithAccount(!isPersonalUse);
    goToOnboardingPage("chooseTranscription");
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    handleContinue();
  };

  return (
    <OnboardingFormLayout
      actions={
        <OnboardingContinueButton
          onClick={handleContinue}
          disabled={!canContinue}
        />
      }
    >
      <Box component="form" onSubmit={handleSubmit} noValidate>
        <Stack spacing={3.25}>
          <OnboardingFormHeader
            title={
              <FormattedMessage
                defaultMessage="What should we call you?"
                description="Welcome screen title prompting for the user's name"
              />
            }
            subtitle={
              <FormattedMessage
                defaultMessage="Used only for your local profile on this computer."
                description="Welcome screen subtitle explaining local profile name usage"
              />
            }
          />

          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: {
                xs: "1fr",
                sm: "repeat(2, minmax(0, 1fr))",
              },
              gap: 2,
            }}
          >
            <Stack spacing={0.75}>
              <InputLabel
                htmlFor={firstId}
                sx={{
                  typography: "labelSmall",
                  fontWeight: 560,
                  color: "text.primary",
                }}
              >
                <FormattedMessage defaultMessage="First name" />
              </InputLabel>
              <TextField
                id={firstId}
                variant="outlined"
                size="small"
                placeholder={intl.formatMessage({ defaultMessage: "Ada" })}
                value={firstName}
                onChange={handleFirstNameChange}
                onBlur={handleFirstNameBlur}
                required
                inputRef={firstNameRef}
                autoComplete="given-name"
                fullWidth
                sx={inputSx}
                slotProps={{
                  htmlInput: {
                    "data-mausvoice-ignore": "true",
                    maxLength: 80,
                  },
                }}
              />
            </Stack>

            <Stack spacing={0.75}>
              <InputLabel
                htmlFor={lastId}
                sx={{
                  typography: "labelSmall",
                  fontWeight: 560,
                  color: "text.primary",
                }}
              >
                <FormattedMessage defaultMessage="Last name" />{" "}
                <Typography
                  component="span"
                  variant="caption"
                  sx={{ color: "text.secondary", fontWeight: 400 }}
                >
                  <FormattedMessage defaultMessage="(optional)" />
                </Typography>
              </InputLabel>
              <TextField
                id={lastId}
                variant="outlined"
                size="small"
                placeholder={intl.formatMessage({ defaultMessage: "Lovelace" })}
                value={lastName}
                onChange={handleLastNameChange}
                onBlur={handleLastNameBlur}
                autoComplete="family-name"
                fullWidth
                sx={inputSx}
                slotProps={{
                  htmlInput: {
                    "data-mausvoice-ignore": "true",
                    maxLength: 80,
                  },
                }}
              />
            </Stack>
          </Box>

          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="Press Enter to continue." />
          </Typography>

          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </Stack>
      </Box>
    </OnboardingFormLayout>
  );
};
