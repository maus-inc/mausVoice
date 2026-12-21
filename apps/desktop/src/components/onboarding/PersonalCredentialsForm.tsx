import { RADIUS_CARD, RADIUS_INPUT, RADIUS_PILL } from "../../styles/radii";
import { Check, ExternalLink, Lock, TriangleAlert } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  InputLabel,
  Link,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useEffect, useId, useMemo, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { loadApiKeys } from "../../actions/api-key.actions";
import { goToOnboardingPage } from "../../actions/onboarding.actions";
import {
  configurePersonalDefaults,
  savePersonalDeepgramApiKey,
  savePersonalGroqApiKey,
} from "../../actions/personal-use.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useAppStore } from "../../store";
import { highlight, ink, surfaceAlpha, surfaces } from "../../styles/palette";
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
    underline="hover"
    onClick={() => openExternalUrl(url, "the provider console")}
    sx={{
      alignSelf: "flex-start",
      color: "text.secondary",
      "&:hover": { color: "text.primary" },
    }}
  >
    <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
      <span>{children}</span>
      <ExternalLink size={11} strokeWidth={1.85} aria-hidden="true" />
    </Stack>
  </Link>
);

const ProviderKeyStatus = ({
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
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ alignItems: "center", color: "success.main" }}
      >
        <Check size={13} strokeWidth={2.2} aria-hidden="true" />
        <Typography
          variant="caption"
          sx={{
            fontWeight: 540,
            fontFamily: "var(--font-data)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {suffix ? (
            <FormattedMessage
              defaultMessage="Connected ({suffix})"
              values={{ suffix }}
            />
          ) : (
            <FormattedMessage defaultMessage="Connected" />
          )}
        </Typography>
      </Stack>
    );
  }
  if (needsReentry) {
    return (
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ alignItems: "center", color: "warning.main" }}
      >
        <TriangleAlert size={13} strokeWidth={2} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 540 }}>
          <FormattedMessage defaultMessage="Re-enter key" />
        </Typography>
      </Stack>
    );
  }
  return (
    <Typography variant="caption" sx={{ color: "text.secondary" }}>
      <FormattedMessage defaultMessage="Not added" />
    </Typography>
  );
};

type ProviderKeySectionProps = {
  provider: "deepgram" | "groq";
  providerName: React.ReactNode;
  fieldLabel: React.ReactNode;
  usable: boolean;
  needsReentry: boolean;
  suffix?: string | null;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  consoleUrl: string;
  consoleLinkLabel: React.ReactNode;
  isDark: boolean;
  hasTopBorder?: boolean;
};

const ProviderKeySection = ({
  provider,
  providerName,
  fieldLabel,
  usable,
  needsReentry,
  suffix,
  value,
  onChange,
  placeholder,
  consoleUrl,
  consoleLinkLabel,
  isDark,
  hasTopBorder = false,
}: ProviderKeySectionProps) => {
  const inputId = useId();
  return (
    <Stack
      spacing={1.25}
      sx={{
        pt: hasTopBorder ? 2.5 : 0,
        borderTop: hasTopBorder
          ? isDark
            ? hairline.dark(0.08)
            : hairline.light(0.08)
          : "none",
      }}
    >
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: "center", justifyContent: "space-between" }}
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <ProviderLogo provider={provider} size={16} />
          <InputLabel
            htmlFor={inputId}
            sx={{
              fontSize: "0.84rem",
              fontWeight: 560,
              color: "text.primary",
            }}
          >
            {providerName}
          </InputLabel>
        </Stack>
        <ProviderKeyStatus
          usable={usable}
          needsReentry={needsReentry}
          suffix={suffix}
        />
      </Stack>

      <TextField
        id={inputId}
        variant="outlined"
        size="small"
        type="password"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="off"
        sx={{
          "& .MuiOutlinedInput-root": {
            borderRadius: RADIUS_INPUT,
          },
          "& input::placeholder": {
            fontFamily: "var(--font-data)",
            fontSize: "0.82rem",
            letterSpacing: "0.01em",
          },
        }}
        slotProps={{
          htmlInput: {
            "aria-label":
              typeof fieldLabel === "string" ? fieldLabel : providerName,
            "data-mausvoice-ignore": "true",
          },
        }}
      />

      <Stack
        direction="row"
        sx={{
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1.5,
        }}
      >
        <ConsoleLink url={consoleUrl}>{consoleLinkLabel}</ConsoleLink>
      </Stack>
    </Stack>
  );
};

const ProviderVaultRow = ({
  provider,
  name,
  summary,
  connected,
  isDark,
}: {
  provider: "deepgram" | "groq";
  name: React.ReactNode;
  summary: React.ReactNode;
  connected: boolean;
  isDark: boolean;
}) => (
  <Stack
    direction="row"
    spacing={1.5}
    sx={{
      alignItems: "flex-start",
      px: 1.75,
      py: 1.5,
      borderRadius: RADIUS_CARD,
      bgcolor: isDark ? highlight(0.035) : highlight(0.9),
      border: isDark ? hairline.dark(0.09) : hairline.light(0.075),
    }}
  >
    <Box
      sx={{
        width: 32,
        height: 32,
        borderRadius: RADIUS_INPUT,
        bgcolor: isDark ? highlight(0.07) : ink(0.045),
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        mt: 0.15,
      }}
    >
      <ProviderLogo provider={provider} size={17} />
    </Box>
    <Box sx={{ flex: 1, minWidth: 0 }}>
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: "center", justifyContent: "space-between", mb: 0.25 }}
      >
        <Typography variant="body2" sx={{ fontWeight: 560 }}>
          {name}
        </Typography>
        <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
          <Box
            aria-hidden="true"
            sx={{
              width: 6,
              height: 6,
              borderRadius: RADIUS_PILL,
              bgcolor: connected
                ? "success.main"
                : isDark
                  ? highlight(0.24)
                  : ink(0.2),
            }}
          />
          <Typography
            variant="caption"
            sx={{
              fontSize: "0.68rem",
              fontWeight: 520,
              color: connected ? "success.main" : "text.secondary",
            }}
          >
            {connected ? (
              <FormattedMessage defaultMessage="Connected" />
            ) : (
              <FormattedMessage defaultMessage="Not added" />
            )}
          </Typography>
        </Stack>
      </Stack>
      <Typography
        variant="caption"
        sx={{ color: "text.secondary", lineHeight: 1.45, display: "block" }}
      >
        {summary}
      </Typography>
    </Box>
  </Stack>
);

const CredentialsPreviewStage = ({
  deepgramReady,
  groqReady,
}: {
  deepgramReady: boolean;
  groqReady: boolean;
}) => {
  const isDark = useIsDarkMode();
  return (
    <Stack spacing={0} sx={{ width: "100%", maxWidth: 360 }}>
      <Stack
        direction="row"
        spacing={1.25}
        sx={{
          alignItems: "center",
          px: 1.75,
          py: 1.35,
          borderRadius: RADIUS_CARD,
          bgcolor: isDark
            ? surfaceAlpha(surfaces.dark.level2, 0.92)
            : highlight(0.95),
          border: isDark ? hairline.dark(0.13) : hairline.light(0.1),
        }}
      >
        <Box
          aria-hidden="true"
          sx={{
            width: 32,
            height: 32,
            borderRadius: RADIUS_INPUT,
            bgcolor: isDark ? highlight(0.08) : ink(0.055),
            color: "success.main",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <Lock size={15} strokeWidth={1.9} />
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography
            variant="body2"
            sx={{ fontWeight: 560, letterSpacing: "-0.01em" }}
          >
            <FormattedMessage defaultMessage="Stored only on this device" />
          </Typography>
          <Typography
            variant="caption"
            sx={{ color: "text.secondary", display: "block", lineHeight: 1.35 }}
          >
            <FormattedMessage defaultMessage="API keys stay in local encrypted storage and connect directly from your computer to the provider. mausVoice never proxies your audio or keys." />
          </Typography>
        </Box>
      </Stack>

      <Box
        aria-hidden="true"
        sx={{
          width: "1px",
          height: 20,
          alignSelf: "center",
          bgcolor: isDark ? highlight(0.18) : ink(0.16),
        }}
      />

      <Stack spacing={1.25}>
        <ProviderVaultRow
          provider="deepgram"
          name={<FormattedMessage defaultMessage="Deepgram" />}
          summary={
            <FormattedMessage defaultMessage="Streams audio live as you speak. Requires API credits, separate from consumer apps." />
          }
          connected={deepgramReady}
          isDark={isDark}
        />
        <ProviderVaultRow
          provider="groq"
          name={<FormattedMessage defaultMessage="Groq" />}
          summary={
            <FormattedMessage defaultMessage="Fast batch transcription, AI post-processing, and Assistant Mode." />
          }
          connected={groqReady}
          isDark={isDark}
        />
      </Stack>
    </Stack>
  );
};

const applyExistingApiKeys = async (
  nextPage: "micPerms" | "keybindings",
  intl: ReturnType<typeof useIntl>,
  setSaving: (v: boolean) => void,
  setError: (v: string | null) => void,
) => {
  trackButtonClick("onboarding_personal_credentials_reuse_existing");
  setSaving(true);
  setError(null);
  try {
    await configurePersonalDefaults();
    goToOnboardingPage(nextPage);
  } catch (err) {
    setError(
      err instanceof Error
        ? err.message
        : intl.formatMessage({
            defaultMessage: "Unable to apply your saved API keys.",
          }),
    );
  } finally {
    setSaving(false);
  }
};

const persistEnteredApiKeys = async (
  trimmedGroq: string,
  trimmedDeepgram: string,
  nextPage: "micPerms" | "keybindings",
  intl: ReturnType<typeof useIntl>,
  setSaving: (v: boolean) => void,
  setError: (v: string | null) => void,
) => {
  trackButtonClick("onboarding_personal_credentials_save");
  setSaving(true);
  setError(null);
  try {
    if (trimmedGroq) await savePersonalGroqApiKey(trimmedGroq);
    if (trimmedDeepgram) await savePersonalDeepgramApiKey(trimmedDeepgram);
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

const resolveCredentialsFlags = (
  existingDeepgram: ReturnType<typeof findPersonalApiKey>,
  existingGroq: ReturnType<typeof findPersonalApiKey>,
  groqKey: string,
  deepgramKey: string,
  saving: boolean,
) => {
  const deepgramUsable = isApiKeyUsable(existingDeepgram);
  const groqUsable = isApiKeyUsable(existingGroq);
  const hasExistingUsable = deepgramUsable || groqUsable;
  const trimmedGroq = groqKey.trim();
  const trimmedDeepgram = deepgramKey.trim();
  const hasUnsavedInput = Boolean(trimmedGroq || trimmedDeepgram);
  return {
    deepgramUsable,
    groqUsable,
    hasExistingUsable,
    trimmedGroq,
    trimmedDeepgram,
    hasUnsavedInput,
    canContinue: (hasUnsavedInput || hasExistingUsable) && !saving,
  };
};

const usePersonalCredentialsState = () => {
  const intl = useIntl();
  const apiKeyById = useAppStore((state) => state.apiKeyById);
  const apiKeysStatus = useAppStore((state) => state.settings.apiKeysStatus);
  const [groqKey, setGroqKey] = useState("");
  const [deepgramKey, setDeepgramKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discardDialogOpen, setDiscardDialogOpen] = useState(false);

  useEffect(() => {
    if (apiKeysStatus === "idle") void loadApiKeys();
  }, [apiKeysStatus]);

  const allKeys = useMemo(() => Object.values(apiKeyById), [apiKeyById]);
  const existingDeepgram = useMemo(
    () => findPersonalApiKey(allKeys, "deepgram"),
    [allKeys],
  );
  const existingGroq = useMemo(
    () => findPersonalApiKey(allKeys, "groq"),
    [allKeys],
  );
  const flags = resolveCredentialsFlags(
    existingDeepgram,
    existingGroq,
    groqKey,
    deepgramKey,
    saving,
  );
  const nextPage: "micPerms" | "keybindings" = isMacOS()
    ? "micPerms"
    : "keybindings";

  const handleSubmit = async () => {
    if (!flags.canContinue) return;
    if (!flags.hasUnsavedInput && flags.hasExistingUsable) {
      await applyExistingApiKeys(nextPage, intl, setSaving, setError);
      return;
    }
    await persistEnteredApiKeys(
      flags.trimmedGroq,
      flags.trimmedDeepgram,
      nextPage,
      intl,
      setSaving,
      setError,
    );
  };

  return {
    intl,
    groqKey,
    setGroqKey,
    deepgramKey,
    setDeepgramKey,
    saving,
    error,
    discardDialogOpen,
    setDiscardDialogOpen,
    existingDeepgram,
    existingGroq,
    ...flags,
    nextPage,
    handleSubmit,
  };
};

const CredentialsKeyFields = ({
  state,
  isDark,
}: {
  state: ReturnType<typeof usePersonalCredentialsState>;
  isDark: boolean;
}) => {
  const { intl, existingDeepgram, existingGroq, deepgramUsable, groqUsable } =
    state;
  const deepgramPlaceholder = deepgramUsable
    ? intl.formatMessage({ defaultMessage: "Leave blank to keep existing key" })
    : intl.formatMessage({ defaultMessage: "Paste Deepgram API key" });
  const groqPlaceholder = groqUsable
    ? intl.formatMessage({ defaultMessage: "Leave blank to keep existing key" })
    : intl.formatMessage({ defaultMessage: "gsk_..." });

  return (
    <>
      <ProviderKeySection
        provider="deepgram"
        providerName={<FormattedMessage defaultMessage="Deepgram" />}
        fieldLabel={intl.formatMessage({ defaultMessage: "Deepgram API key" })}
        usable={deepgramUsable}
        needsReentry={apiKeyNeedsReentry(existingDeepgram)}
        suffix={existingDeepgram?.keySuffix}
        value={state.deepgramKey}
        onChange={state.setDeepgramKey}
        placeholder={deepgramPlaceholder}
        consoleUrl="https://console.deepgram.com/"
        consoleLinkLabel={
          <FormattedMessage defaultMessage="Open Deepgram console" />
        }
        isDark={isDark}
      />
      <ProviderKeySection
        provider="groq"
        providerName={<FormattedMessage defaultMessage="Groq" />}
        fieldLabel={intl.formatMessage({ defaultMessage: "Groq API key" })}
        usable={groqUsable}
        needsReentry={apiKeyNeedsReentry(existingGroq)}
        suffix={existingGroq?.keySuffix}
        value={state.groqKey}
        onChange={state.setGroqKey}
        placeholder={groqPlaceholder}
        consoleUrl="https://console.groq.com/keys"
        consoleLinkLabel={
          <FormattedMessage defaultMessage="Open Groq console" />
        }
        isDark={isDark}
        hasTopBorder
      />
    </>
  );
};

export const PersonalCredentialsForm = () => {
  const isDark = useIsDarkMode();
  const state = usePersonalCredentialsState();
  const reusingExisting = !state.hasUnsavedInput && state.hasExistingUsable;

  const handleSkip = () => {
    if (state.hasUnsavedInput) {
      trackButtonClick("onboarding_open_skip_api_key_confirmation");
      state.setDiscardDialogOpen(true);
      return;
    }
    trackButtonClick("onboarding_personal_credentials_skip");
    goToOnboardingPage(state.nextPage, "skip");
  };

  const handleCancelSkip = () => {
    trackButtonClick("onboarding_cancel_skip_api_key_confirmation");
    state.setDiscardDialogOpen(false);
  };

  const handleConfirmSkip = () => {
    trackButtonClick("onboarding_personal_credentials_skip");
    state.setDiscardDialogOpen(false);
    goToOnboardingPage(state.nextPage, "skip");
  };

  const continueLabel = reusingExisting ? (
    <FormattedMessage defaultMessage="Keep existing keys" />
  ) : (
    <FormattedMessage defaultMessage="Save and continue" />
  );

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <Button
            onClick={handleSkip}
            disabled={state.saving}
            sx={{ color: "text.secondary" }}
          >
            <FormattedMessage defaultMessage="Skip for now" />
          </Button>
          <OnboardingContinueButton
            onClick={() => void state.handleSubmit()}
            disabled={!state.canContinue}
            loading={state.saving}
            label={continueLabel}
          />
        </Stack>
      }
    >
      <Stack spacing={2.75}>
        <OnboardingFormHeader
          title={<FormattedMessage defaultMessage="Connect your API keys" />}
          subtitle={
            <FormattedMessage defaultMessage="Add a Deepgram key for live streaming, a Groq key for fast chunks and post-processing, or both." />
          }
        />

        {state.error && <Alert severity="error">{state.error}</Alert>}

        <CredentialsKeyFields state={state} isDark={isDark} />

        {!state.hasUnsavedInput && !state.hasExistingUsable && (
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="Enter at least one key to save, or choose Skip for now to use a local model." />
          </Typography>
        )}

        <Typography
          variant="caption"
          sx={{ color: "text.secondary", lineHeight: 1.5 }}
        >
          <FormattedMessage defaultMessage="When Deepgram is selected, audio streams as you speak. When Groq is selected, audio uploads in chunks when you pause or stop." />
        </Typography>
      </Stack>
    </OnboardingFormLayout>
  );

  return (
    <>
      <ConfirmDialog
        isOpen={state.discardDialogOpen}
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
      <DualPaneLayout
        left={form}
        right={
          <CredentialsPreviewStage
            deepgramReady={
              state.deepgramUsable || Boolean(state.trimmedDeepgram)
            }
            groqReady={state.groqUsable || Boolean(state.trimmedGroq)}
          />
        }
      />
    </>
  );
};
