import { RADIUS_CONTROL, RADIUS_INPUT, RADIUS_PILL } from "../../styles/radii";
import {
  Check,
  ChevronDown,
  ExternalLink,
  Eye,
  EyeOff,
  TriangleAlert,
} from "lucide-react";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  IconButton,
  InputAdornment,
  InputLabel,
  Link,
  Menu,
  MenuItem,
  OutlinedInput,
  Stack,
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
import { cssTransition, duration } from "../../styles/motion";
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
import { CredentialsWireframe } from "./OnboardingWireframe";
import { getOnboardingStatusColors } from "./onboarding-styles";

type PersonalProvider = "deepgram" | "groq";

type ProviderStatusKind = "connected" | "unsaved" | "reentry" | "empty";

const resolveProviderStatusKind = (
  usable: boolean,
  hasUnsaved: boolean,
  needsReentry: boolean,
): ProviderStatusKind => {
  if (hasUnsaved) return "unsaved";
  if (usable) return "connected";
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
      minHeight: 24,
      display: "inline-flex",
      alignItems: "center",
      color: "text.secondary",
      "&:hover": { color: "text.primary" },
    }}
  >
    <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
      <span>{children}</span>
      <ExternalLink size={11} strokeWidth={1.9} aria-hidden="true" />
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
  const statusColors = getOnboardingStatusColors(isDark);
  if (status === "connected") {
    return (
      <Stack
        direction="row"
        spacing={0.5}
        sx={{
          alignItems: "center",
          color: statusColors.success,
          flexShrink: 0,
        }}
      >
        <Check size={12} strokeWidth={1.9} aria-hidden="true" />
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
        sx={{
          alignItems: "center",
          color: statusColors.warningText,
          flexShrink: 0,
        }}
      >
        <Box
          component="span"
          sx={{
            display: "inline-flex",
            color: statusColors.warningIcon,
          }}
        >
          <TriangleAlert size={12} strokeWidth={1.9} aria-hidden="true" />
        </Box>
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
    await configurePersonalDefaults();
    goToOnboardingPage(nextPage);
  } catch (err) {
    setError(
      err instanceof Error
        ? err.message
        : intl.formatMessage({
            defaultMessage: "Unable to save your API keys. Please try again.",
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
  const groqUsable = isApiKeyUsable(existingGroq);
  const deepgramUsable = isApiKeyUsable(existingDeepgram);
  const trimmedGroq = groqKey.trim();
  const trimmedDeepgram = deepgramKey.trim();
  const hasExistingUsable = groqUsable || deepgramUsable;
  const hasUnsavedInput = Boolean(trimmedGroq || trimmedDeepgram);
  return {
    groqUsable,
    deepgramUsable,
    trimmedGroq,
    trimmedDeepgram,
    hasExistingUsable,
    hasUnsavedInput,
    canContinue: (hasExistingUsable || hasUnsavedInput) && !saving,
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

const ProviderSwitcher = ({
  selectedProvider,
  status,
  suffix,
  disabled,
  isDark,
  onSelect,
}: {
  selectedProvider: PersonalProvider;
  status: ProviderStatusKind;
  suffix?: string | null;
  disabled: boolean;
  isDark: boolean;
  onSelect: (provider: PersonalProvider) => void;
}) => {
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const isOpen = Boolean(anchorEl);
  const isDeepgram = selectedProvider === "deepgram";

  const handleChoose = (provider: PersonalProvider) => {
    onSelect(provider);
    setAnchorEl(null);
  };

  return (
    <Stack
      direction="row"
      spacing={1.5}
      sx={{
        alignItems: "center",
        justifyContent: "space-between",
        pb: 1.5,
        borderBottom: isDark ? hairline.dark(0.08) : hairline.light(0.08),
      }}
    >
      <ButtonBase
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        disabled={disabled}
        onClick={(event) => setAnchorEl(event.currentTarget)}
        sx={{
          display: "inline-flex",
          alignItems: "center",
          gap: 1.1,
          px: 1.25,
          py: 0.7,
          borderRadius: RADIUS_INPUT,
          bgcolor: isDark ? highlight(0.06) : ink(0.045),
          border: isDark ? hairline.dark(0.1) : hairline.light(0.08),
          color: "text.primary",
          transition: cssTransition("background-color", duration.fast),
          "&:hover": {
            bgcolor: isDark ? highlight(0.1) : ink(0.075),
          },
        }}
      >
        <ProviderLogo provider={selectedProvider} size={18} />
        <Typography
          variant="body2"
          sx={{ fontWeight: 600, letterSpacing: "-0.01em" }}
        >
          {isDeepgram ? (
            <FormattedMessage defaultMessage="Deepgram" />
          ) : (
            <FormattedMessage defaultMessage="Groq" />
          )}
        </Typography>
        <ChevronDown
          size={14}
          strokeWidth={1.9}
          aria-hidden="true"
          style={{ opacity: 0.65 }}
        />
      </ButtonBase>

      <Menu
        id={menuId}
        anchorEl={anchorEl}
        open={isOpen}
        onClose={() => setAnchorEl(null)}
        slotProps={{
          paper: {
            sx: {
              mt: 0.75,
              minWidth: 260,
              borderRadius: RADIUS_INPUT,
            },
          },
        }}
      >
        <MenuItem
          selected={isDeepgram}
          onClick={() => handleChoose("deepgram")}
          sx={{ py: 1.1, gap: 1.25, alignItems: "flex-start" }}
        >
          <Box sx={{ pt: 0.25, display: "flex" }}>
            <ProviderLogo provider="deepgram" size={18} />
          </Box>
          <Box>
            <Typography variant="body2" sx={{ fontWeight: 580 }}>
              <FormattedMessage defaultMessage="Deepgram" />
            </Typography>
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              <FormattedMessage defaultMessage="Live streaming transcription" />
            </Typography>
          </Box>
        </MenuItem>
        <MenuItem
          selected={!isDeepgram}
          onClick={() => handleChoose("groq")}
          sx={{ py: 1.1, gap: 1.25, alignItems: "flex-start" }}
        >
          <Box sx={{ pt: 0.25, display: "flex" }}>
            <ProviderLogo provider="groq" size={18} />
          </Box>
          <Box>
            <Typography variant="body2" sx={{ fontWeight: 580 }}>
              <FormattedMessage defaultMessage="Groq" />
            </Typography>
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              <FormattedMessage defaultMessage="Fast batch transcription & AI" />
            </Typography>
          </Box>
        </MenuItem>
      </Menu>

      <ProviderStatusIndicator
        status={status}
        suffix={suffix}
        isDark={isDark}
      />
    </Stack>
  );
};

const resolveKeyFieldCopy = (
  state: ReturnType<typeof usePersonalCredentialsState>,
) => {
  const { intl, selectedProvider } = state;
  const isDeepgram = selectedProvider === "deepgram";
  const isUsable = isDeepgram ? state.deepgramUsable : state.groqUsable;
  const activeValue = isDeepgram ? state.deepgramKey : state.groqKey;
  const setActiveValue = isDeepgram ? state.setDeepgramKey : state.setGroqKey;
  const fieldLabel = isDeepgram
    ? intl.formatMessage({ defaultMessage: "Deepgram API key" })
    : intl.formatMessage({ defaultMessage: "Groq API key" });
  const unconfiguredPlaceholder = isDeepgram
    ? intl.formatMessage({ defaultMessage: "Paste Deepgram API key" })
    : intl.formatMessage({ defaultMessage: "gsk_..." });
  const placeholder = isUsable
    ? intl.formatMessage({ defaultMessage: "Leave blank to keep existing key" })
    : unconfiguredPlaceholder;
  return { isDeepgram, activeValue, setActiveValue, fieldLabel, placeholder };
};

const PROVIDER_META = {
  deepgram: {
    name: <FormattedMessage defaultMessage="Deepgram" />,
    description: (
      <FormattedMessage defaultMessage="Streams audio live as you speak. Requires Deepgram API credits." />
    ),
    consoleUrl: "https://console.deepgram.com/",
    consoleLabel: <FormattedMessage defaultMessage="Open Deepgram console" />,
  },
  groq: {
    name: <FormattedMessage defaultMessage="Groq" />,
    description: (
      <FormattedMessage defaultMessage="Fast batch transcription, AI post-processing, and Assistant Mode." />
    ),
    consoleUrl: "https://console.groq.com/keys",
    consoleLabel: <FormattedMessage defaultMessage="Open Groq console" />,
  },
} as const;

const ProviderKeyField = ({
  state,
  activeStatus,
  activeSuffix,
  isDark,
  showKey,
  onToggleShowKey,
  onSelectProvider,
  errorId,
}: {
  state: ReturnType<typeof usePersonalCredentialsState>;
  activeStatus: ProviderStatusKind;
  activeSuffix?: string | null;
  isDark: boolean;
  showKey: boolean;
  onToggleShowKey: () => void;
  onSelectProvider: (provider: PersonalProvider) => void;
  errorId?: string;
}) => {
  const { intl, selectedProvider } = state;
  const inputId = useId();
  const { activeValue, setActiveValue, fieldLabel, placeholder } =
    resolveKeyFieldCopy(state);
  const meta = PROVIDER_META[selectedProvider];
  const toggleAriaLabel = showKey
    ? intl.formatMessage({ defaultMessage: "Hide API key" })
    : intl.formatMessage({ defaultMessage: "Show API key" });

  return (
    <Stack spacing={2}>
      <ProviderSwitcher
        selectedProvider={selectedProvider}
        status={activeStatus}
        suffix={activeSuffix}
        disabled={state.saving}
        isDark={isDark}
        onSelect={onSelectProvider}
      />

      <Typography
        variant="body2"
        sx={{ color: "text.secondary", lineHeight: 1.5 }}
      >
        {meta.description}
      </Typography>

      <Stack spacing={0.85}>
        <InputLabel
          htmlFor={inputId}
          sx={{
            typography: "labelSmall",
            fontWeight: 540,
            color: "text.secondary",
          }}
        >
          {fieldLabel}
        </InputLabel>
        <OutlinedInput
          id={inputId}
          size="small"
          fullWidth
          type={showKey ? "text" : "password"}
          placeholder={placeholder}
          value={activeValue}
          onChange={(event) => setActiveValue(event.target.value)}
          autoComplete="off"
          disabled={state.saving}
          error={Boolean(state.error)}
          inputProps={{
            "data-mausvoice-ignore": "true",
            "aria-describedby": state.error && errorId ? errorId : undefined,
          }}
          endAdornment={
            <InputAdornment position="end">
              <IconButton
                size="small"
                edge="end"
                aria-label={toggleAriaLabel}
                onClick={onToggleShowKey}
                disabled={state.saving}
                sx={{ color: "text.secondary" }}
              >
                {showKey ? (
                  <EyeOff size={15} strokeWidth={1.9} />
                ) : (
                  <Eye size={15} strokeWidth={1.9} />
                )}
              </IconButton>
            </InputAdornment>
          }
          sx={{
            minHeight: 44,
            borderRadius: RADIUS_INPUT,
            fontFamily:
              activeValue.length > 0 || showKey
                ? "var(--font-data)"
                : undefined,
            typography: "body2",
            bgcolor: isDark ? highlight(0.03) : "background.paper",
          }}
        />
      </Stack>

      <ConsoleLink url={meta.consoleUrl}>{meta.consoleLabel}</ConsoleLink>
    </Stack>
  );
};

const SecondaryProviderRow = ({
  otherProvider,
  otherStatus,
  isDark,
  onSelectProvider,
}: {
  otherProvider: PersonalProvider;
  otherStatus: ProviderStatusKind;
  isDark: boolean;
  onSelectProvider: (provider: PersonalProvider) => void;
}) => {
  const meta = PROVIDER_META[otherProvider];
  return (
    <Stack
      spacing={0.85}
      sx={{
        pt: 1.75,
        borderTop: isDark ? hairline.dark(0.065) : hairline.light(0.065),
      }}
    >
      <Stack
        direction="row"
        spacing={1.5}
        sx={{
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          rowGap: 0.75,
        }}
      >
        <ButtonBase
          onClick={() => onSelectProvider(otherProvider)}
          sx={{
            display: "inline-flex",
            alignItems: "center",
            gap: 1,
            px: 0.75,
            py: 0.5,
            ml: -0.75,
            borderRadius: RADIUS_CONTROL,
            transition: cssTransition("background-color", duration.fast),
            "&:hover": {
              bgcolor: isDark ? highlight(0.06) : ink(0.045),
            },
            "&:focus-visible": {
              outline: isDark
                ? `2px solid ${highlight(0.75)}`
                : `2px solid ${ink(0.75)}`,
              outlineOffset: 2,
            },
          }}
        >
          <ProviderLogo provider={otherProvider} size={14} />
          <Typography
            variant="body2"
            sx={{ color: "text.primary", fontWeight: 540 }}
          >
            {meta.name}
          </Typography>
          <ProviderStatusIndicator status={otherStatus} isDark={isDark} />
        </ButtonBase>
        <ConsoleLink url={meta.consoleUrl}>{meta.consoleLabel}</ConsoleLink>
      </Stack>
      <Typography
        variant="caption"
        sx={{ color: "text.secondary", lineHeight: 1.45 }}
      >
        {meta.description}
      </Typography>
    </Stack>
  );
};

export const PersonalCredentialsForm = () => {
  const isDark = useIsDarkMode();
  const state = usePersonalCredentialsState();
  const errorId = useId();
  const [showKey, setShowKey] = useState(false);
  const handleSelectProvider = (provider: PersonalProvider) => {
    state.setSelectedProvider(provider);
    setShowKey(false);
  };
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
  const isDeepgram = state.selectedProvider === "deepgram";
  const activeStatus = isDeepgram ? deepgramStatus : groqStatus;
  const activeSuffix = isDeepgram
    ? state.existingDeepgram?.keySuffix
    : state.existingGroq?.keySuffix;
  const activeInput = isDeepgram ? state.trimmedDeepgram : state.trimmedGroq;
  const liveKeySuffix =
    activeInput.length >= 4 ? activeInput.slice(-4) : (activeSuffix ?? null);
  const otherProvider: PersonalProvider = isDeepgram ? "groq" : "deepgram";
  const otherStatus = isDeepgram ? groqStatus : deepgramStatus;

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
        <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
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

        <ProviderKeyField
          state={state}
          activeStatus={activeStatus}
          activeSuffix={activeSuffix}
          isDark={isDark}
          showKey={showKey}
          onToggleShowKey={() => setShowKey((prev) => !prev)}
          onSelectProvider={handleSelectProvider}
          errorId={errorId}
        />

        <SecondaryProviderRow
          otherProvider={otherProvider}
          otherStatus={otherStatus}
          isDark={isDark}
          onSelectProvider={handleSelectProvider}
        />

        {state.error && (
          <Alert
            id={errorId}
            severity="error"
            sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
          >
            {state.error}
          </Alert>
        )}

        <ConfirmDialog
          isOpen={state.discardDialogOpen}
          title={<FormattedMessage defaultMessage="Skip without saving?" />}
          content={
            <FormattedMessage defaultMessage="The API key you typed has not been saved yet. If you skip now, it will be discarded and you can add it later in Settings." />
          }
          confirmLabel={<FormattedMessage defaultMessage="Skip for now" />}
          cancelLabel={<FormattedMessage defaultMessage="Go back" />}
          onConfirm={handleConfirmSkip}
          onCancel={handleCancelSkip}
        />
      </Stack>
    </OnboardingFormLayout>
  );

  return (
    <DualPaneLayout
      left={form}
      right={
        <CredentialsWireframe
          provider={state.selectedProvider}
          status={activeStatus}
          keySuffix={liveKeySuffix}
        />
      }
    />
  );
};
