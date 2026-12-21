import { RADIUS_CARD, RADIUS_INPUT, RADIUS_PILL } from "../../styles/radii";
import { Check, ExternalLink, Lock, TriangleAlert } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Link,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useEffect, useMemo, useState } from "react";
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
import { highlight, ink } from "../../styles/palette";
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

type PersonalProvider = "deepgram" | "groq";

type ProviderStatusKind = "connected" | "unsaved" | "reentry" | "empty";

const resolveProviderStatusKind = (
  usable: boolean,
  hasUnsaved: boolean,
  needsReentry: boolean,
): ProviderStatusKind => {
  if (usable) return "connected";
  if (hasUnsaved) return "unsaved";
  if (needsReentry) return "reentry";
  return "empty";
};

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

const ProviderStatusIndicator = ({
  status,
  suffix,
  isDark,
}: {
  status: ProviderStatusKind;
  suffix?: string | null;
  isDark: boolean;
}) => {
  if (status === "connected") {
    return (
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ alignItems: "center", color: "success.main", flexShrink: 0 }}
      >
        <Check size={12} strokeWidth={2.3} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 560 }}>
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
  if (status === "reentry") {
    return (
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ alignItems: "center", color: "warning.main", flexShrink: 0 }}
      >
        <TriangleAlert size={12} strokeWidth={2} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 560 }}>
          <FormattedMessage defaultMessage="Re-enter key" />
        </Typography>
      </Stack>
    );
  }
  if (status === "unsaved") {
    return (
      <Stack
        direction="row"
        spacing={0.6}
        sx={{ alignItems: "center", color: "text.primary", flexShrink: 0 }}
      >
        <Box
          aria-hidden="true"
          sx={{
            width: 6,
            height: 6,
            borderRadius: RADIUS_PILL,
            bgcolor: "warning.main",
          }}
        />
        <Typography variant="caption" sx={{ fontWeight: 540 }}>
          <FormattedMessage defaultMessage="Ready to save" />
        </Typography>
      </Stack>
    );
  }
  return (
    <Stack
      direction="row"
      spacing={0.6}
      sx={{ alignItems: "center", color: "text.secondary", flexShrink: 0 }}
    >
      <Box
        aria-hidden="true"
        sx={{
          width: 6,
          height: 6,
          borderRadius: RADIUS_PILL,
          bgcolor: isDark ? highlight(0.24) : ink(0.2),
        }}
      />
      <Typography variant="caption">
        <FormattedMessage defaultMessage="Not added" />
      </Typography>
    </Stack>
  );
};

const ProviderSummaryRow = ({
  provider,
  name,
  summary,
  status,
  suffix,
  selected,
  isDark,
  hasTopBorder,
  onSelect,
}: {
  provider: PersonalProvider;
  name: React.ReactNode;
  summary: React.ReactNode;
  status: ProviderStatusKind;
  suffix?: string | null;
  selected: boolean;
  isDark: boolean;
  hasTopBorder: boolean;
  onSelect: () => void;
}) => (
  <ButtonBase
    onClick={onSelect}
    aria-pressed={selected}
    sx={{
      width: "100%",
      display: "flex",
      alignItems: "center",
      gap: 1.5,
      textAlign: "left",
      py: 1.5,
      px: 1.5,
      borderRadius: RADIUS_INPUT,
      borderTop: hasTopBorder
        ? isDark
          ? hairline.dark(0.07)
          : hairline.light(0.07)
        : "none",
      bgcolor: selected
        ? isDark
          ? highlight(0.05)
          : ink(0.035)
        : "transparent",
      "&:hover": {
        bgcolor: isDark ? highlight(0.06) : ink(0.045),
      },
    }}
  >
    <Box
      sx={{
        width: 34,
        height: 34,
        borderRadius: RADIUS_INPUT,
        bgcolor: "level2",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <ProviderLogo provider={provider} size={18} />
    </Box>
    <Box sx={{ flex: 1, minWidth: 0 }}>
      <Typography variant="body2" sx={{ fontWeight: 560, lineHeight: 1.25 }}>
        {name}
      </Typography>
      <Typography
        variant="caption"
        sx={{
          color: "text.secondary",
          display: "block",
          mt: 0.25,
          lineHeight: 1.35,
        }}
      >
        {summary}
      </Typography>
    </Box>
    <ProviderStatusIndicator status={status} suffix={suffix} isDark={isDark} />
  </ButtonBase>
);

const CredentialsSummaryCard = ({
  selectedProvider,
  onSelectProvider,
  deepgramStatus,
  deepgramSuffix,
  groqStatus,
  groqSuffix,
}: {
  selectedProvider: PersonalProvider;
  onSelectProvider: (provider: PersonalProvider) => void;
  deepgramStatus: ProviderStatusKind;
  deepgramSuffix?: string | null;
  groqStatus: ProviderStatusKind;
  groqSuffix?: string | null;
}) => {
  const isDark = useIsDarkMode();
  return (
    <Box
      sx={{
        width: "100%",
        maxWidth: 388,
        borderRadius: RADIUS_CARD,
        bgcolor: "level1",
        border: isDark ? hairline.dark(0.08) : hairline.light(0.07),
        boxShadow: isDark
          ? `0 18px 40px -24px ${ink(0.75)}`
          : `0 16px 36px -24px ${ink(0.16)}`,
        p: 3,
      }}
    >
      <Stack spacing={2}>
        <Stack
          direction="row"
          spacing={1}
          sx={{ alignItems: "center", color: "text.secondary" }}
        >
          <Lock size={14} strokeWidth={1.9} aria-hidden="true" />
          <Typography variant="caption" sx={{ fontWeight: 540 }}>
            <FormattedMessage defaultMessage="Encrypted locally on this device" />
          </Typography>
        </Stack>

        <Stack spacing={0}>
          <ProviderSummaryRow
            provider="deepgram"
            name={<FormattedMessage defaultMessage="Deepgram" />}
            summary={
              <FormattedMessage defaultMessage="Live streaming transcription" />
            }
            status={deepgramStatus}
            suffix={deepgramSuffix}
            selected={selectedProvider === "deepgram"}
            isDark={isDark}
            hasTopBorder={false}
            onSelect={() => onSelectProvider("deepgram")}
          />
          <ProviderSummaryRow
            provider="groq"
            name={<FormattedMessage defaultMessage="Groq" />}
            summary={
              <FormattedMessage defaultMessage="Fast batch transcription & AI" />
            }
            status={groqStatus}
            suffix={groqSuffix}
            selected={selectedProvider === "groq"}
            isDark={isDark}
            hasTopBorder
            onSelect={() => onSelectProvider("groq")}
          />
        </Stack>

        <Stack
          direction="row"
          spacing={2}
          sx={{
            pt: 1.5,
            borderTop: isDark ? hairline.dark(0.07) : hairline.light(0.07),
            justifyContent: "space-between",
            flexWrap: "wrap",
          }}
        >
          <ConsoleLink url="https://console.deepgram.com/">
            <FormattedMessage defaultMessage="Open Deepgram console" />
          </ConsoleLink>
          <ConsoleLink url="https://console.groq.com/keys">
            <FormattedMessage defaultMessage="Open Groq console" />
          </ConsoleLink>
        </Stack>
      </Stack>
    </Box>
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
  const [selectedProvider, setSelectedProvider] =
    useState<PersonalProvider>("deepgram");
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
    selectedProvider,
    setSelectedProvider,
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

const ProviderKeyFields = ({
  state,
}: {
  state: ReturnType<typeof usePersonalCredentialsState>;
}) => {
  const { intl, selectedProvider } = state;
  const isDeepgram = selectedProvider === "deepgram";
  const isUsable = isDeepgram ? state.deepgramUsable : state.groqUsable;
  const activeValue = isDeepgram ? state.deepgramKey : state.groqKey;
  const setActiveValue = isDeepgram ? state.setDeepgramKey : state.setGroqKey;
  const fieldLabel = isDeepgram
    ? intl.formatMessage({ defaultMessage: "Deepgram API key" })
    : intl.formatMessage({ defaultMessage: "Groq API key" });
  const placeholder = isUsable
    ? intl.formatMessage({ defaultMessage: "Leave blank to keep existing key" })
    : isDeepgram
      ? intl.formatMessage({ defaultMessage: "Paste Deepgram API key" })
      : intl.formatMessage({ defaultMessage: "gsk_..." });

  return (
    <Stack spacing={2}>
      <TextField
        select
        fullWidth
        label={<FormattedMessage defaultMessage="Provider" />}
        value={selectedProvider}
        onChange={(event) =>
          state.setSelectedProvider(event.target.value as PersonalProvider)
        }
        disabled={state.saving}
      >
        <MenuItem value="deepgram">
          <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
            <ProviderLogo provider="deepgram" size={16} />
            <span>
              <FormattedMessage defaultMessage="Deepgram" />
            </span>
          </Stack>
        </MenuItem>
        <MenuItem value="groq">
          <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
            <ProviderLogo provider="groq" size={16} />
            <span>
              <FormattedMessage defaultMessage="Groq" />
            </span>
          </Stack>
        </MenuItem>
      </TextField>

      <Typography
        variant="body2"
        sx={{ color: "text.secondary", fontSize: "0.84rem", lineHeight: 1.5 }}
      >
        {isDeepgram ? (
          <FormattedMessage defaultMessage="Streams audio live as you speak. Requires Deepgram API credits." />
        ) : (
          <FormattedMessage defaultMessage="Fast batch transcription, AI post-processing, and Assistant Mode." />
        )}
      </Typography>

      <TextField
        fullWidth
        variant="outlined"
        type="password"
        label={fieldLabel}
        placeholder={placeholder}
        value={activeValue}
        onChange={(event) => setActiveValue(event.target.value)}
        autoComplete="off"
        disabled={state.saving}
        slotProps={{
          inputLabel: { shrink: true },
          htmlInput: {
            "data-mausvoice-ignore": "true",
          },
        }}
      />
    </Stack>
  );
};

export const PersonalCredentialsForm = () => {
  const state = usePersonalCredentialsState();
  const reusingExisting = !state.hasUnsavedInput && state.hasExistingUsable;
  const deepgramStatus = resolveProviderStatusKind(
    state.deepgramUsable,
    Boolean(state.trimmedDeepgram),
    apiKeyNeedsReentry(state.existingDeepgram),
  );
  const groqStatus = resolveProviderStatusKind(
    state.groqUsable,
    Boolean(state.trimmedGroq),
    apiKeyNeedsReentry(state.existingGroq),
  );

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
      <Stack spacing={3}>
        <OnboardingFormHeader
          title={<FormattedMessage defaultMessage="Connect your API keys" />}
          subtitle={
            <FormattedMessage defaultMessage="Select a provider and add your API key. You can switch and add both." />
          }
        />

        {state.error && <Alert severity="error">{state.error}</Alert>}

        <ProviderKeyFields state={state} />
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
          <CredentialsSummaryCard
            selectedProvider={state.selectedProvider}
            onSelectProvider={state.setSelectedProvider}
            deepgramStatus={deepgramStatus}
            deepgramSuffix={state.existingDeepgram?.keySuffix}
            groqStatus={groqStatus}
            groqSuffix={state.existingGroq?.keySuffix}
          />
        }
      />
    </>
  );
};
