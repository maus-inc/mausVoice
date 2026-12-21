import { Check, ExternalLink, Lock, TriangleAlert } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  Chip,
  Link,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useMemo, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { goToOnboardingPage } from "../../actions/onboarding.actions";
import {
  savePersonalDeepgramApiKey,
  savePersonalGroqApiKey,
} from "../../actions/personal-use.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useAppStore } from "../../store";
import { hairline } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import { apiKeyNeedsReentry, isApiKeyUsable } from "../../utils/api-key.utils";
import { isMacOS } from "../../utils/env.utils";
import { openExternalUrl } from "../../utils/open-url.utils";
import { findPersonalApiKey } from "../../utils/personal-use.utils";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { ProviderLogo } from "../common/provider-logos/ProviderLogo";
import {
  BackButton,
  DualPaneLayout,
  OnboardingContinueButton,
  OnboardingFormHeader,
  OnboardingFormLayout,
  OnboardingStageCard,
} from "./OnboardingCommon";

const ConsoleLink = ({
  url,
  children,
}: {
  url: string;
  children: React.ReactNode;
}) => (
  <Link
    component="button"
    type="button"
    variant="caption"
    onClick={() => openExternalUrl(url, "the provider console")}
    sx={{ alignSelf: "flex-start" }}
  >
    <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
      {children}
      <ExternalLink size={12} strokeWidth={1.9} aria-hidden="true" />
    </Stack>
  </Link>
);

const ProviderKeyStatusChip = ({
  usable,
  needsReentry,
  suffix,
}: {
  usable: boolean;
  needsReentry: boolean;
  suffix: string | null | undefined;
}) => {
  if (usable) {
    return (
      <Chip
        size="small"
        color="success"
        icon={<Check size={12} strokeWidth={2.2} />}
        label={
          suffix ? (
            <FormattedMessage
              defaultMessage="Connected ({suffix})"
              values={{ suffix }}
            />
          ) : (
            <FormattedMessage defaultMessage="Connected" />
          )
        }
      />
    );
  }
  if (needsReentry) {
    return (
      <Chip
        size="small"
        color="warning"
        icon={<TriangleAlert size={12} strokeWidth={2} />}
        label={<FormattedMessage defaultMessage="Re-enter key" />}
      />
    );
  }
  return (
    <Chip
      size="small"
      variant="outlined"
      label={<FormattedMessage defaultMessage="Not configured" />}
    />
  );
};

const CredentialsPreviewStage = () => {
  const isDark = useIsDarkMode();
  return (
    <OnboardingStageCard>
      <Stack spacing={2}>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <Lock size={16} strokeWidth={1.9} aria-hidden="true" />
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            <FormattedMessage defaultMessage="Stored only on this device" />
          </Typography>
        </Stack>
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="API keys are encrypted in local storage and sent directly to the provider you choose. mausVoice never proxies your audio or keys." />
        </Typography>
        <Stack
          spacing={1.25}
          sx={{
            pt: 1.5,
            borderTop: isDark ? hairline.dark(0.07) : hairline.light(0.07),
          }}
        >
          <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
            <ProviderLogo provider="deepgram" size={18} />
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                <FormattedMessage defaultMessage="Deepgram" />
              </Typography>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                <FormattedMessage defaultMessage="Streams audio as you speak for fast live results." />
              </Typography>
            </Box>
          </Stack>
          <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
            <ProviderLogo provider="groq" size={18} />
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                <FormattedMessage defaultMessage="Groq" />
              </Typography>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                <FormattedMessage defaultMessage="Handles batch transcription, AI post-processing, and Assistant Mode." />
              </Typography>
            </Box>
          </Stack>
        </Stack>
      </Stack>
    </OnboardingStageCard>
  );
};

export const PersonalCredentialsForm = () => {
  const intl = useIntl();
  const isDark = useIsDarkMode();
  const apiKeyById = useAppStore((state) => state.apiKeyById);

  const [groqKey, setGroqKey] = useState("");
  const [deepgramKey, setDeepgramKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discardDialogOpen, setDiscardDialogOpen] = useState(false);

  const allKeys = useMemo(() => Object.values(apiKeyById), [apiKeyById]);
  const existingDeepgram = useMemo(
    () => findPersonalApiKey(allKeys, "deepgram"),
    [allKeys],
  );
  const existingGroq = useMemo(
    () => findPersonalApiKey(allKeys, "groq"),
    [allKeys],
  );

  const deepgramUsable = isApiKeyUsable(existingDeepgram);
  const groqUsable = isApiKeyUsable(existingGroq);
  const hasExistingUsable = deepgramUsable || groqUsable;

  const trimmedGroq = groqKey.trim();
  const trimmedDeepgram = deepgramKey.trim();
  const hasUnsavedInput = Boolean(trimmedGroq || trimmedDeepgram);
  const canContinue = (hasUnsavedInput || hasExistingUsable) && !saving;

  const nextPage = isMacOS() ? "micPerms" : "keybindings";

  const handleSubmit = async () => {
    if (!canContinue) return;

    // If the user already has valid saved keys and left both fields blank,
    // reuse them without re-saving.
    if (!hasUnsavedInput && hasExistingUsable) {
      trackButtonClick("onboarding_personal_credentials_reuse_existing");
      goToOnboardingPage(nextPage);
      return;
    }

    trackButtonClick("onboarding_personal_credentials_save");
    setSaving(true);
    setError(null);

    try {
      if (trimmedGroq) {
        await savePersonalGroqApiKey(trimmedGroq);
      }
      if (trimmedDeepgram) {
        await savePersonalDeepgramApiKey(trimmedDeepgram);
      }
      goToOnboardingPage(nextPage);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : intl.formatMessage({
              defaultMessage: "Unable to save these API keys.",
            }),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = () => {
    if (hasUnsavedInput) {
      trackButtonClick("onboarding_open_skip_api_key_confirmation");
      setDiscardDialogOpen(true);
      return;
    }
    trackButtonClick("onboarding_personal_credentials_skip");
    goToOnboardingPage(nextPage, "skip");
  };

  const handleCancelSkip = () => {
    trackButtonClick("onboarding_cancel_skip_api_key_confirmation");
    setDiscardDialogOpen(false);
  };

  const handleConfirmSkip = () => {
    trackButtonClick("onboarding_personal_credentials_skip");
    setDiscardDialogOpen(false);
    goToOnboardingPage(nextPage, "skip");
  };

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <Button onClick={handleSkip} disabled={saving}>
            <FormattedMessage defaultMessage="Skip for now" />
          </Button>
          <OnboardingContinueButton
            onClick={() => void handleSubmit()}
            disabled={!canContinue}
            loading={saving}
            label={
              !hasUnsavedInput && hasExistingUsable ? (
                <FormattedMessage defaultMessage="Keep existing keys" />
              ) : (
                <FormattedMessage defaultMessage="Save and continue" />
              )
            }
          />
        </Stack>
      }
    >
      <Stack spacing={2.25}>
        <OnboardingFormHeader
          title={<FormattedMessage defaultMessage="Connect your API keys" />}
          subtitle={
            <FormattedMessage defaultMessage="Add a Deepgram key for live streaming transcription, a Groq key for batch transcription, AI post-processing, and Assistant Mode, or both. You can also skip and use local models." />
          }
        />

        {error && <Alert severity="error">{error}</Alert>}

        <Stack
          spacing={1}
          sx={{
            p: 2,
            borderRadius: 2.5,
            bgcolor: "level1",
            border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
          }}
        >
          <Stack
            direction="row"
            spacing={1}
            sx={{ alignItems: "center", justifyContent: "space-between" }}
          >
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <ProviderLogo provider="deepgram" size={16} />
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                <FormattedMessage defaultMessage="Deepgram" />
              </Typography>
            </Stack>
            <ProviderKeyStatusChip
              usable={deepgramUsable}
              needsReentry={apiKeyNeedsReentry(existingDeepgram)}
              suffix={existingDeepgram?.keySuffix}
            />
          </Stack>
          <TextField
            variant="outlined"
            size="small"
            type="password"
            label={<FormattedMessage defaultMessage="Deepgram API key" />}
            placeholder={
              deepgramUsable
                ? intl.formatMessage({
                    defaultMessage: "Leave blank to keep existing key",
                  })
                : intl.formatMessage({
                    defaultMessage: "Paste your Deepgram API key",
                  })
            }
            value={deepgramKey}
            onChange={(event) => setDeepgramKey(event.target.value)}
            autoComplete="off"
            slotProps={{
              inputLabel: { shrink: true },
              htmlInput: {
                "data-mausvoice-ignore": "true",
              },
            }}
          />
          <ConsoleLink url="https://console.deepgram.com/">
            <FormattedMessage defaultMessage="Grab your Deepgram API key" />
          </ConsoleLink>
        </Stack>

        <Stack
          spacing={1}
          sx={{
            p: 2,
            borderRadius: 2.5,
            bgcolor: "level1",
            border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
          }}
        >
          <Stack
            direction="row"
            spacing={1}
            sx={{ alignItems: "center", justifyContent: "space-between" }}
          >
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <ProviderLogo provider="groq" size={16} />
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                <FormattedMessage defaultMessage="Groq" />
              </Typography>
            </Stack>
            <ProviderKeyStatusChip
              usable={groqUsable}
              needsReentry={apiKeyNeedsReentry(existingGroq)}
              suffix={existingGroq?.keySuffix}
            />
          </Stack>
          <TextField
            variant="outlined"
            size="small"
            type="password"
            label={<FormattedMessage defaultMessage="Groq API key" />}
            placeholder={
              groqUsable
                ? intl.formatMessage({
                    defaultMessage: "Leave blank to keep existing key",
                  })
                : intl.formatMessage({ defaultMessage: "gsk_..." })
            }
            value={groqKey}
            onChange={(event) => setGroqKey(event.target.value)}
            autoComplete="off"
            slotProps={{
              inputLabel: { shrink: true },
              htmlInput: {
                "data-mausvoice-ignore": "true",
              },
            }}
          />
          <ConsoleLink url="https://console.groq.com/keys">
            <FormattedMessage defaultMessage="Grab your Groq API key" />
          </ConsoleLink>
        </Stack>

        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="When Deepgram is selected, audio streams to Deepgram as you speak. When Groq is selected, audio uploads in chunks as you pause and when you stop. Transcripts sent through Groq post-processing or Assistant Mode leave your device." />
        </Typography>
      </Stack>
    </OnboardingFormLayout>
  );

  return (
    <>
      <ConfirmDialog
        isOpen={discardDialogOpen}
        title={<FormattedMessage defaultMessage="Skip without saving?" />}
        content={
          <FormattedMessage defaultMessage="You entered an API key that has not been saved yet. Continuing will discard this input and you can add your keys later in Settings." />
        }
        onCancel={handleCancelSkip}
        onConfirm={handleConfirmSkip}
        cancelLabel={<FormattedMessage defaultMessage="Go back" />}
        confirmLabel={<FormattedMessage defaultMessage="Skip for now" />}
        cancelButtonProps={{ autoFocus: true }}
      />
      <DualPaneLayout left={form} right={<CredentialsPreviewStage />} />
    </>
  );
};
