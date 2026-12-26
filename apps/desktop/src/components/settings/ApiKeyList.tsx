import { Check, Pencil, Plus, Trash2 } from "lucide-react";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  Divider,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
  useTheme,
} from "@mui/material";
import { API_KEY_PROVIDERS, type ApiKeyProvider } from "@maus-inc/types";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  defineMessages,
  FormattedMessage,
  useIntl,
  type IntlShape,
} from "react-intl";
import {
  createApiKey,
  deleteApiKey,
  loadApiKeys,
  updateApiKey,
} from "../../actions/api-key.actions";
import { showErrorSnackbar, showSnackbar } from "../../actions/app.actions";
import {
  SettingsApiKey,
  SettingsApiKeyProvider,
} from "../../state/settings.state";
import { useAppStore } from "../../store";
import { EmptyState } from "../common/EmptyState";
import { EmptyStateArt } from "../common/empty-state-art";
import { ProviderLogo } from "../common/provider-logos/ProviderLogo";
import { getModelProviderRepo } from "../../repos";
import type { FetchModelsOptions } from "../../repos/model-provider.repo";
import { cssTransition, duration, easeOutQuint } from "../../styles/motion";
import { selectedOutlineSx } from "../../styles/selection";
import {
  apiKeyNeedsAttention,
  apiKeyNeedsReentry,
  getApiKeyCredentialIssue,
  isApiKeyUsable,
} from "../../utils/api-key.utils";
import { ApiKeyAttentionMessage } from "./ApiKeyAttentionMessage";
import { getProviderFormConfig } from "./api-key-provider-config";
import { OllamaModelPicker } from "./OllamaModelPicker";
import { OpenAICompatibleModelPicker } from "./OpenAICompatibleModelPicker";
import { OpenRouterModelPicker } from "./OpenRouterModelPicker";
import { OpenRouterProviderRouting } from "./OpenRouterProviderRouting";
import { ProviderFormFields } from "./ProviderFormFields";

export type ApiKeyListContext = "transcription" | "post-processing";

type ApiKeyListProps = {
  selectedApiKeyId: string | null;
  onChange: (id: string | null) => void;
  context: ApiKeyListContext;
  compactCards?: boolean;
};

const getAvailableProviders = (context: ApiKeyListContext): ApiKeyProvider[] =>
  API_KEY_PROVIDERS.filter((p) => {
    if (p === "azure") return true;
    const repo = getModelProviderRepo(p);
    return context === "transcription"
      ? repo.supportsTranscriptionModels
      : repo.supportsGenerativeTextModels;
  });

const ApiKeyFormActions = ({
  onCancel,
  onSave,
  saving,
  canSave,
  onTest,
  testing,
  testDisabled,
  saveRef,
}: {
  onCancel: () => void;
  onSave: () => void;
  saving: boolean;
  canSave: boolean;
  onTest?: () => void;
  testing?: boolean;
  testDisabled?: boolean;
  saveRef: React.Ref<HTMLButtonElement>;
}) => {
  return (
    <Box sx={{ display: "flex", gap: 1, justifyContent: "flex-end" }}>
      {onTest && (
        <Button
          variant="outlined"
          size="small"
          onClick={onTest}
          disabled={testing || saving || testDisabled}
        >
          {testing ? (
            <FormattedMessage defaultMessage="Testing..." />
          ) : (
            <FormattedMessage defaultMessage="Test" />
          )}
        </Button>
      )}
      <Button
        variant="outlined"
        onClick={onCancel}
        size="small"
        disabled={saving}
      >
        <FormattedMessage defaultMessage="Cancel" />
      </Button>
      <Button
        variant="contained"
        size="small"
        ref={saveRef}
        onClick={onSave}
        disabled={!canSave || saving}
      >
        {saving ? (
          <FormattedMessage defaultMessage="Saving..." />
        ) : (
          <FormattedMessage defaultMessage="Save" />
        )}
      </Button>
    </Box>
  );
};

type AddApiKeyPayload = {
  name: string;
  provider: SettingsApiKeyProvider;
  key: string;
  baseUrl?: string;
  azureRegion?: string;
  transcriptionModel?: string;
  includeV1Path?: boolean;
  transcriptionPath?: string;
};

type AddApiKeyCardProps = {
  onSave: (payload: AddApiKeyPayload) => Promise<void>;
  onCancel: () => void;
  context: ApiKeyListContext;
};

// A failed save leaves the form mounted. When disabling its focused Save
// button moved focus to the dialog, return focus only if the user did not
// move to another control while the request was in flight.
const useFailedSaveFocus = (saving: boolean) => {
  const saveRef = useRef<HTMLButtonElement>(null);
  const [restore, setRestore] = useState(false);
  useLayoutEffect(() => {
    if (!saving && restore) {
      saveRef.current?.focus();
      setRestore(false);
    }
  }, [saving, restore]);
  return { saveRef, setRestore };
};

const useApiKeyFieldValues = (initial: () => Record<string, string>) => {
  const [fieldValues, setFieldValues] = useState(initial);
  const handleFieldChange = useCallback((key: string, value: string) => {
    setFieldValues((previous) => ({ ...previous, [key]: value }));
  }, []);
  return { fieldValues, setFieldValues, handleFieldChange };
};

const AddApiKeyCard = ({ onSave, onCancel, context }: AddApiKeyCardProps) => {
  const [name, setName] = useState("");
  const [provider, setProvider] = useState<SettingsApiKeyProvider>("groq");
  const { fieldValues, setFieldValues, handleFieldChange } =
    useApiKeyFieldValues(() => ({}));
  const [includeV1Path, setIncludeV1Path] = useState(true);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const { saveRef, setRestore } = useFailedSaveFocus(saving);

  const config = useMemo(
    () => getProviderFormConfig(provider, context),
    [provider, context],
  );

  const providers = useMemo(() => getAvailableProviders(context), [context]);

  const canSave =
    !!name &&
    config.fields.filter((f) => f.required).every((f) => !!fieldValues[f.key]);

  const handleSave = useCallback(async () => {
    if (!canSave || savingRef.current) return;

    const shouldRestoreFocus = captureFormFocus(saveRef.current);
    savingRef.current = true;
    setSaving(true);
    try {
      const apiKeyValue = fieldValues.apiKey || "";
      const baseUrl = fieldValues.baseUrl || config.defaultBaseUrl || undefined;
      const azureRegion = fieldValues.azureRegion || undefined;
      const transcriptionModel = fieldValues.transcriptionModel || undefined;
      const includeV1PathValue = config.showIncludeV1Path
        ? includeV1Path
        : undefined;
      const transcriptionPath = fieldValues.transcriptionPath
        ? fieldValues.transcriptionPath
        : undefined;

      await onSave({
        name,
        provider,
        key: apiKeyValue,
        baseUrl,
        azureRegion,
        transcriptionModel,
        includeV1Path: includeV1PathValue,
        transcriptionPath,
      });
      setName("");
      setFieldValues({});
      setIncludeV1Path(true);
    } catch (error) {
      setRestore(shouldRestoreFocus());
      console.error("Failed to save API key", error);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [
    canSave,
    name,
    provider,
    fieldValues,
    includeV1Path,
    config,
    onSave,
    setRestore,
  ]);

  return (
    <Paper
      data-api-key-form
      variant="outlined"
      sx={{
        p: 2,
        display: "flex",
        flexDirection: "column",
        gap: 1.5,
      }}
    >
      <TextField
        autoFocus
        label={<FormattedMessage defaultMessage="Key name" />}
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="e.g., My API Key"
        size="small"
        fullWidth
        disabled={saving}
      />
      <TextField
        select
        label={<FormattedMessage defaultMessage="Provider" />}
        value={provider}
        onChange={(event) => {
          setProvider(event.target.value as SettingsApiKeyProvider);
          setFieldValues({});
          setIncludeV1Path(true);
        }}
        size="small"
        fullWidth
        disabled={saving}
      >
        {providers.map((p) => (
          <MenuItem key={p} value={p} sx={{ gap: 1 }}>
            <ProviderLogo provider={p} size={16} />
            {getProviderFormConfig(p, context).displayName}
          </MenuItem>
        ))}
      </TextField>
      <ProviderFormFields
        config={config}
        values={fieldValues}
        onChange={handleFieldChange}
        disabled={saving}
        includeV1Path={includeV1Path}
        onIncludeV1PathChange={setIncludeV1Path}
      />
      <ApiKeyFormActions
        onCancel={onCancel}
        onSave={() => void handleSave()}
        saveRef={saveRef}
        saving={saving}
        canSave={canSave}
      />
    </Paper>
  );
};

type EditApiKeyCardProps = {
  apiKey: SettingsApiKey;
  onSave: (payload: {
    name: string;
    key: string;
    clearKey?: boolean;
    baseUrl?: string | null;
    azureRegion?: string | null;
    includeV1Path?: boolean | null;
    transcriptionModel?: string | null;
    transcriptionPath?: string | null;
  }) => Promise<void>;
  onCancel: () => void;
  onTest: (overrides: Partial<SettingsApiKey>) => void;
  testing: boolean;
  context: ApiKeyListContext;
};

const EditApiKeyAttentionAlert = ({
  apiKey,
  onResetKeyless,
  disabled,
}: {
  apiKey: SettingsApiKey;
  onResetKeyless?: () => void;
  disabled: boolean;
}) => {
  if (!apiKeyNeedsAttention(apiKey)) {
    return null;
  }
  return (
    <Alert
      severity="warning"
      sx={{
        py: 0.5,
        boxShadow: "none",
        alignItems: "center",
        "& .MuiAlert-action": {
          pt: 0,
          alignItems: "center",
          pl: 1.5,
        },
      }}
      action={
        onResetKeyless ? (
          <Button
            size="small"
            color="inherit"
            onClick={onResetKeyless}
            disabled={disabled}
            sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
          >
            <FormattedMessage defaultMessage="Use without key" />
          </Button>
        ) : undefined
      }
    >
      <ApiKeyAttentionMessage issue={getApiKeyCredentialIssue(apiKey)} />
    </Alert>
  );
};

const buildEditApiKeySavePayload = ({
  name,
  fieldValues,
  clearKey,
  includeV1Path,
  config,
  apiKey,
}: {
  name: string;
  fieldValues: Record<string, string>;
  clearKey: boolean;
  includeV1Path: boolean;
  config: ReturnType<typeof getProviderFormConfig>;
  apiKey: SettingsApiKey;
}) => {
  const hasField = (key: string) => config.fields.some((f) => f.key === key);
  return {
    name,
    key: clearKey ? "" : fieldValues.apiKey || "",
    clearKey,
    baseUrl: fieldValues.baseUrl || config.defaultBaseUrl || apiKey.baseUrl,
    azureRegion: fieldValues.azureRegion || apiKey.azureRegion,
    includeV1Path: config.showIncludeV1Path
      ? includeV1Path
      : apiKey.includeV1Path,
    transcriptionModel: hasField("transcriptionModel")
      ? fieldValues.transcriptionModel || null
      : undefined,
    transcriptionPath: hasField("transcriptionPath")
      ? fieldValues.transcriptionPath || null
      : undefined,
  };
};

const buildInitialEditFieldValues = (
  apiKey: SettingsApiKey,
): Record<string, string> => {
  const initial: Record<string, string> = {};
  if (apiKey.baseUrl) initial.baseUrl = apiKey.baseUrl;
  if (apiKey.azureRegion) initial.azureRegion = apiKey.azureRegion;
  if (apiKey.transcriptionModel)
    initial.transcriptionModel = apiKey.transcriptionModel;
  if (apiKey.transcriptionPath)
    initial.transcriptionPath = apiKey.transcriptionPath;
  return initial;
};

const isEditTestDisabled = (
  apiKey: SettingsApiKey,
  enteredKey: string | undefined,
): boolean => apiKeyNeedsReentry(apiKey) && !(enteredKey ?? "").trim();

const canSaveEditedKey = (
  name: string,
  config: ReturnType<typeof getProviderFormConfig>,
  fieldValues: Record<string, string>,
) =>
  Boolean(name) &&
  config.fields
    .filter((field) => field.required)
    .every(
      (field) => field.type === "password" || Boolean(fieldValues[field.key]),
    );

const EditApiKeyCard = ({
  apiKey,
  onSave,
  onCancel,
  onTest,
  testing,
  context,
}: EditApiKeyCardProps) => {
  const [name, setName] = useState(apiKey.name);
  const { fieldValues, handleFieldChange } = useApiKeyFieldValues(() =>
    buildInitialEditFieldValues(apiKey),
  );
  const [includeV1Path, setIncludeV1Path] = useState(
    apiKey.includeV1Path ?? true,
  );
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const { saveRef, setRestore } = useFailedSaveFocus(saving);

  const config = useMemo(
    () => getProviderFormConfig(apiKey.provider, context),
    [apiKey.provider, context],
  );
  const canResetToKeyless =
    apiKeyNeedsReentry(apiKey) &&
    !config.fields.some((f) => f.key === "apiKey" && f.required);
  const testDisabled = isEditTestDisabled(apiKey, fieldValues.apiKey);

  const canSave = canSaveEditedKey(name, config, fieldValues);

  const handleSave = useCallback(
    async (clearKey = false) => {
      if (!canSave || savingRef.current) return;
      const shouldRestoreFocus = captureFormFocus(saveRef.current);
      savingRef.current = true;
      setSaving(true);
      try {
        await onSave(
          buildEditApiKeySavePayload({
            name,
            fieldValues,
            clearKey,
            includeV1Path,
            config,
            apiKey,
          }),
        );
      } catch (error) {
        setRestore(shouldRestoreFocus());
        console.error("Failed to save API key", error);
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [
      canSave,
      name,
      fieldValues,
      includeV1Path,
      config,
      apiKey,
      onSave,
      setRestore,
    ],
  );

  const handleTest = useCallback(() => {
    const overrides: Partial<SettingsApiKey> = { name };
    if (fieldValues.apiKey) overrides.keyFull = fieldValues.apiKey;
    if (fieldValues.baseUrl || config.defaultBaseUrl)
      overrides.baseUrl = fieldValues.baseUrl || config.defaultBaseUrl;
    if (fieldValues.azureRegion)
      overrides.azureRegion = fieldValues.azureRegion;
    const hasTranscriptionModelField = config.fields.some(
      (f) => f.key === "transcriptionModel",
    );
    if (hasTranscriptionModelField) {
      overrides.transcriptionModel = fieldValues.transcriptionModel || null;
    }
    if (config.showIncludeV1Path) overrides.includeV1Path = includeV1Path;
    onTest(overrides);
  }, [name, fieldValues, config, includeV1Path, onTest]);

  return (
    <Paper
      data-api-key-form
      variant="outlined"
      sx={(theme) => ({
        p: 2,
        display: "flex",
        flexDirection: "column",
        gap: 1.5,
        ...selectedOutlineSx(theme),
      })}
    >
      <Stack direction="row" sx={{ alignItems: "center", gap: 0.75 }}>
        {/* The mark is decorative: the sentence beside it already names the
            provider, and a screen reader would otherwise read the name twice. */}
        <ProviderLogo provider={apiKey.provider} size={16} />
        <Typography
          variant="body2"
          sx={{
            color: "text.secondary",
            fontWeight: 500,
          }}
        >
          <FormattedMessage
            defaultMessage="Provider: {provider}"
            values={{ provider: config.displayName }}
          />
        </Typography>
      </Stack>
      <EditApiKeyAttentionAlert
        apiKey={apiKey}
        onResetKeyless={
          canResetToKeyless ? () => void handleSave(true) : undefined
        }
        disabled={saving || testing}
      />
      <TextField
        autoFocus
        label={<FormattedMessage defaultMessage="Key name" />}
        value={name}
        onChange={(e) => setName(e.target.value)}
        size="small"
        fullWidth
        disabled={saving}
      />
      <ProviderFormFields
        config={config}
        values={fieldValues}
        onChange={handleFieldChange}
        disabled={saving}
        includeV1Path={includeV1Path}
        onIncludeV1PathChange={setIncludeV1Path}
        isEditing
      />
      <ApiKeyFormActions
        onCancel={onCancel}
        onSave={() => void handleSave()}
        saveRef={saveRef}
        saving={saving}
        canSave={canSave}
        onTest={handleTest}
        testing={testing}
        testDisabled={testDisabled}
      />
    </Paper>
  );
};

const getModelForContext = (
  apiKey: SettingsApiKey,
  context: ApiKeyListContext,
): string | null => {
  return context === "transcription"
    ? (apiKey.transcriptionModel ?? null)
    : (apiKey.postProcessingModel ?? null);
};

/**
 * The single description of what the model picker in a given section is for.
 *
 * The visible caption and the input's accessible name both read this, so a
 * translator who rewords the caption in one locale cannot leave the
 * aria-label holding the old wording, and the message stays defined once.
 *
 * defineMessages rather than a plain object because that is the shape
 * scripts/i18n-extract-with-prune.mjs reads. A descriptor returned from a
 * helper and spread at the call site is invisible to the extractor, which then
 * prunes the key and every translation with it. The i18n extraction and catalog
 * sync checks in CI are what catch that.
 */
const modelSetupMessages = defineMessages({
  transcription: { defaultMessage: "Transcription model" },
  "post-processing": { defaultMessage: "Post-processing model" },
});

const modelSetupLabel = (intl: IntlShape, context: ApiKeyListContext): string =>
  intl.formatMessage(modelSetupMessages[context]);

/**
 * The model choice is a sub-section of the connection card, so it reads as
 * one: a full-bleed hairline, then a captioned field group. Rendered only
 * alongside an actual picker — provider pickers always have controls; the
 * generic fetch-based picker gates itself below.
 */
const ModelSetupSection = ({
  context,
  children,
  titleId,
}: {
  context: ApiKeyListContext;
  children: React.ReactNode;
  titleId?: string;
}) => {
  const intl = useIntl();
  return (
    <>
      <Divider sx={{ mx: -2 }} />
      <Stack spacing={1} sx={{ width: "100%", pt: 0.25 }}>
        <Typography id={titleId} component="h3" variant="subtitle2">
          {modelSetupLabel(intl, context)}
        </Typography>
        {children}
      </Stack>
    </>
  );
};

const ModelPickerForProvider = ({
  apiKey,
  context,
  currentModel,
  onModelChange,
  disabled,
}: {
  apiKey: SettingsApiKey;
  context: ApiKeyListContext;
  currentModel: string | null;
  onModelChange: (model: string | null) => void;
  disabled: boolean;
}) => {
  if (!isApiKeyUsable(apiKey)) {
    return null;
  }

  if (apiKey.provider === "openrouter" && context === "post-processing") {
    return (
      <ModelSetupSection context={context}>
        <OpenRouterModelPicker
          apiKeyId={apiKey.id}
          selectedModel={currentModel}
          onModelSelect={onModelChange}
          disabled={disabled}
        />
        <OpenRouterProviderRouting apiKeyId={apiKey.id} disabled={disabled} />
      </ModelSetupSection>
    );
  }

  if (apiKey.provider === "ollama" && context === "post-processing") {
    return (
      <ModelSetupSection context={context}>
        <OllamaModelPicker
          baseUrl={apiKey.baseUrl ?? null}
          apiKey={apiKey.keyFull}
          selectedModel={currentModel}
          onModelSelect={onModelChange}
          disabled={disabled}
        />
      </ModelSetupSection>
    );
  }

  if (
    apiKey.provider === "openai-compatible" &&
    context === "post-processing"
  ) {
    return (
      <ModelSetupSection context={context}>
        <OpenAICompatibleModelPicker
          apiKeyId={apiKey.id}
          baseUrl={apiKey.baseUrl ?? null}
          apiKey={apiKey.keyFull}
          includeV1Path={apiKey.includeV1Path}
          selectedModel={currentModel}
          onModelSelect={onModelChange}
          disabled={disabled}
        />
      </ModelSetupSection>
    );
  }

  return (
    <GenericModelPicker
      apiKey={apiKey}
      context={context}
      currentModel={currentModel}
      onModelChange={onModelChange}
      disabled={disabled}
    />
  );
};

const GenericModelPicker = ({
  apiKey,
  context,
  currentModel,
  onModelChange,
  disabled,
}: {
  apiKey: SettingsApiKey;
  context: ApiKeyListContext;
  currentModel: string | null;
  onModelChange: (model: string | null) => void;
  disabled: boolean;
}) => {
  const intl = useIntl();
  const modelSetupLabelId = useId();
  const modelLabel = modelSetupLabel(intl, context);
  const [models, setModels] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  const repo = useMemo(
    () => getModelProviderRepo(apiKey.provider),
    [apiKey.provider],
  );

  useEffect(() => {
    const options: FetchModelsOptions = {
      apiKey: apiKey.keyFull ?? undefined,
      apiKeyId: apiKey.id,
      baseUrl: apiKey.baseUrl ?? undefined,
      includeV1Path: apiKey.includeV1Path,
    };

    let cancelled = false;
    setIsLoading(true);

    const fetchFn =
      context === "transcription"
        ? repo.getTranscriptionModels(options)
        : repo.getGenerativeTextModels(options);

    fetchFn
      .then((result) => {
        if (!cancelled) setModels(result);
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    repo,
    apiKey.id,
    apiKey.keyFull,
    apiKey.baseUrl,
    apiKey.includeV1Path,
    context,
  ]);

  if (models.length === 0 && !isLoading) return null;

  return (
    <ModelSetupSection context={context} titleId={modelSetupLabelId}>
      <Autocomplete
        freeSolo
        options={models}
        slotProps={{
          listbox: {
            "aria-labelledby": modelSetupLabelId,
          },
        }}
        loading={isLoading}
        value={currentModel ?? ""}
        onChange={(_event, newValue) => {
          onModelChange(newValue || null);
        }}
        onInputChange={(_event, newInputValue, reason) => {
          if (reason === "input") {
            onModelChange(newInputValue || null);
          }
        }}
        disabled={disabled}
        size="small"
        fullWidth
        renderInput={(params) => (
          <TextField
            {...params}
            placeholder={intl.formatMessage({
              defaultMessage: "Select or type a model",
            })}
            slotProps={{
              ...params.slotProps,
              htmlInput: {
                ...params.slotProps.htmlInput,
                // The visible subtitle2 caption labels the field group; the
                // input itself is announced with the same wording. Both read
                // from modelSetupLabel so a rewording in one locale cannot
                // leave the accessible name behind.
                "aria-label": modelLabel,
                "aria-labelledby": modelSetupLabelId,
              },
              input: {
                ...params.slotProps.input,
                endAdornment: (
                  <>
                    {isLoading ? <CircularProgress size={16} /> : null}
                    {params.slotProps.input.endAdornment}
                  </>
                ),
              },
            }}
          />
        )}
      />
    </ModelSetupSection>
  );
};

/**
 * One icon button in a key card's action row, with its tooltip.
 *
 * Extracted so the edit and delete actions read as one element each instead of
 * a Tooltip>span>IconButton trio nested four JSX levels deep inside the card's
 * Paper>Stack>Stack. The `title` is a ReactNode passed by the caller, so each
 * `defaultMessage` literal stays where the extractor can read it. The `span` is
 * kept because a disabled IconButton does not fire pointer events, so the
 * tooltip needs a live element to hover.
 */
const ApiKeyCardAction = ({
  title,
  onClick,
  disabled,
  color,
  icon,
  isEdit,
}: {
  title: string;
  onClick: () => void;
  disabled: boolean;
  color?: "error";
  icon: React.ReactNode;
  isEdit?: boolean;
}) => {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <Tooltip
      title={title}
      open={open}
      onOpen={() => setOpen(true)}
      onClose={(event) => {
        if (
          event.type === "mouseleave" &&
          document.activeElement === buttonRef.current
        )
          return;
        setOpen(false);
      }}
    >
      <span>
        <IconButton
          ref={buttonRef}
          size="small"
          data-api-key-edit={isEdit || undefined}
          aria-label={title}
          color={color}
          onClick={onClick}
          onKeyDown={(event) => {
            if (event.key === "Escape" && open) {
              event.stopPropagation();
              setOpen(false);
            }
          }}
          disabled={disabled}
        >
          {icon}
        </IconButton>
      </span>
    </Tooltip>
  );
};

const ApiKeyCardAttentionBadge = ({
  needsAttention,
  needsReentry,
}: {
  needsAttention: boolean;
  needsReentry: boolean;
}) =>
  needsAttention ? (
    <Chip
      size="small"
      color="warning"
      label={
        needsReentry ? (
          <FormattedMessage defaultMessage="Re-enter key" />
        ) : (
          <FormattedMessage defaultMessage="Needs attention" />
        )
      }
    />
  ) : null;

const ApiKeyCardAttentionAlert = ({
  apiKey,
  needsReentry,
  disabled,
  onEdit,
}: {
  apiKey: SettingsApiKey;
  needsReentry: boolean;
  disabled: boolean;
  onEdit: () => void;
}) => (
  <Alert
    severity="warning"
    sx={{
      py: 0.5,
      boxShadow: "none",
      alignItems: "center",
      flexWrap: "wrap",
      "& .MuiAlert-message": {
        flex: "1 1 120px",
        minWidth: 0,
        overflowWrap: "anywhere",
      },
      "& .MuiAlert-action": {
        pt: 0,
        alignItems: "center",
        pl: 1.5,
      },
    }}
    action={
      <Button
        size="small"
        color="inherit"
        data-api-key-attention
        onClick={onEdit}
        disabled={disabled}
        sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
      >
        {needsReentry ? (
          <FormattedMessage defaultMessage="Re-enter key" />
        ) : (
          <FormattedMessage defaultMessage="Edit" />
        )}
      </Button>
    }
  >
    <ApiKeyAttentionMessage issue={getApiKeyCredentialIssue(apiKey)} />
  </Alert>
);

const ApiKeyCard = ({
  apiKey,
  selected,
  onSelect,
  onTest,
  onEdit,
  onDelete,
  testing,
  deleting,
  onModelChange,
  context,
}: {
  apiKey: SettingsApiKey;
  selected: boolean;
  onSelect: () => void;
  onTest: () => void;
  onEdit: (source: "edit" | "attention") => void;
  testing: boolean;
  onDelete: () => void;
  deleting: boolean;
  onModelChange: (model: string | null) => void;
  context: ApiKeyListContext;
}) => {
  const intl = useIntl();
  const theme = useTheme();
  const config = useMemo(
    () => getProviderFormConfig(apiKey.provider, context),
    [apiKey.provider, context],
  );
  const currentModel = getModelForContext(apiKey, context);
  const needsAttention = apiKeyNeedsAttention(apiKey);
  const needsReentry = apiKeyNeedsReentry(apiKey);

  return (
    <Paper
      data-api-key-id={apiKey.id}
      variant="outlined"
      sx={[
        {
          p: 2,
          borderColor: needsAttention ? "warning.main" : "divider",
          borderWidth: 1,
          display: "flex",
          flexDirection: "column",
          gap: 1.5,
          width: "100%",
          transition: `${cssTransition("border-color", duration.base)}, ${cssTransition("box-shadow", duration.base)}`,
        },
        selected && selectedOutlineSx,
      ]}
    >
      <Stack
        direction="row"
        sx={{
          alignItems: "flex-start",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 1,
          width: "100%",
        }}
      >
        {/* Selection lives on the meta region alone — never on the whole
            card. A giant Paper click target nested its own buttons and the
            model input, so taps meant for the field re-selected the key
            (and nested interactive regions confuse assistive tech). The
            meta region is a real button sibling to the actions; the model
            section below is non-interactive container. */}
        <Box
          component="button"
          type="button"
          aria-pressed={selected}
          aria-disabled={testing || deleting}
          onClick={() => {
            // `aria-disabled` rather than `disabled`: a disabled button leaves
            // the tab order and blurs itself if it held focus, so activating
            // Test or Delete on the card a keyboard user had just selected
            // dropped focus to `<body>` and sent the next Tab back to the top of
            // the settings page. This stays focusable, and the guard below is
            // what makes it inert.
            if (testing || deleting) return;
            onSelect();
          }}
          sx={{
            // A native <button> for real semantics: Enter and Space activate
            // it, Space does not scroll the page, and it participates in form
            // submission. The UA button styling is neutralised below so the
            // element looks like the meta region it replaces.
            appearance: "none",
            display: "block",
            flex: "1 1 180px",
            minWidth: 0,
            m: -1,
            p: 1,
            border: 0,
            borderRadius: 0.75,
            background: "none",
            font: "inherit",
            color: "inherit",
            textAlign: "left",
            cursor: "pointer",
            transition: cssTransition(
              "background-color",
              duration.fast,
              easeOutQuint,
            ),
            "&:hover": { bgcolor: "action.hover" },
            "&:focus-visible": {
              outline: `2px solid ${theme.vars?.palette.primary.main ?? theme.palette.primary.main}`,
              outlineOffset: 2,
            },
            // Matched on the attribute rather than `:disabled`, since the
            // element is no longer natively disabled.
            '&[aria-disabled="true"]': {
              cursor: "default",
              bgcolor: "transparent",
            },
            "@media (prefers-reduced-motion: reduce)": {
              transition: "none",
            },
          }}
        >
          <Stack spacing={0.25} sx={{ minWidth: 0 }}>
            <Stack
              direction="row"
              sx={{
                alignItems: "center",
                flexWrap: "wrap",
                gap: 0.75,
                minWidth: 0,
              }}
            >
              <Typography
                variant="body1"
                sx={{
                  fontWeight: 600,
                  minWidth: 0,
                  overflowWrap: "anywhere",
                }}
              >
                {apiKey.name}
              </Typography>
              <ApiKeyCardAttentionBadge
                needsAttention={needsAttention}
                needsReentry={needsReentry}
              />
              {selected && (
                <Check
                  size={16}
                  strokeWidth={1.9}
                  aria-label={intl.formatMessage({
                    defaultMessage: "Selected",
                  })}
                  style={{ flexShrink: 0 }}
                />
              )}
            </Stack>
            <Stack
              direction="row"
              sx={{
                alignItems: "center",
                gap: 0.5,
                color: "text.secondary",
                minWidth: 0,
              }}
            >
              {/* Decorative: the name it sits beside is the label. */}
              <ProviderLogo provider={apiKey.provider} size={14} />
              <Typography
                variant="caption"
                sx={{
                  color: "inherit",
                  overflowWrap: "anywhere",
                  minWidth: 0,
                }}
              >
                {config.displayName}
                {apiKey.keySuffix ? (
                  <>
                    {" · "}
                    <FormattedMessage
                      defaultMessage="Ends with {suffix}"
                      values={{ suffix: apiKey.keySuffix }}
                    />
                  </>
                ) : null}
              </Typography>
            </Stack>
          </Stack>
        </Box>
        <Stack
          direction="row"
          spacing={1}
          sx={{
            alignItems: "center",
            flexShrink: 0,
          }}
        >
          <Button
            variant="outlined"
            size="small"
            onClick={onTest}
            disabled={testing || deleting || needsReentry}
          >
            {testing ? (
              <FormattedMessage defaultMessage="Testing..." />
            ) : (
              <FormattedMessage defaultMessage="Test" />
            )}
          </Button>
          <ApiKeyCardAction
            title={intl.formatMessage({ defaultMessage: "Edit key" })}
            onClick={() => onEdit("edit")}
            disabled={deleting || testing}
            isEdit
            icon={<Pencil size={16} strokeWidth={1.9} />}
          />
          <ApiKeyCardAction
            title={intl.formatMessage({ defaultMessage: "Delete key" })}
            onClick={onDelete}
            disabled={deleting || testing}
            color="error"
            icon={<Trash2 size={16} strokeWidth={1.9} />}
          />
        </Stack>
      </Stack>
      {needsAttention && (
        <ApiKeyCardAttentionAlert
          apiKey={apiKey}
          needsReentry={needsReentry}
          disabled={deleting || testing}
          onEdit={() => onEdit("attention")}
        />
      )}
      <ModelPickerForProvider
        apiKey={apiKey}
        context={context}
        currentModel={currentModel}
        onModelChange={onModelChange}
        disabled={testing || deleting}
      />
    </Paper>
  );
};

const supportsContext = (key: SettingsApiKey, context: ApiKeyListContext) => {
  if (key.provider === "azure") {
    const hasRegion = !!key.azureRegion?.trim();
    const hasBaseUrl = !!key.baseUrl?.trim();
    // Incomplete Azure records missing both region and endpoint still count as
    // needing attention, so keep them visible in both lists to allow repair or
    // removal.
    if (!hasRegion && !hasBaseUrl) {
      return true;
    }
    return context === "transcription" ? hasRegion : hasBaseUrl;
  }
  const repo = getModelProviderRepo(key.provider);
  return context === "transcription"
    ? repo.supportsTranscriptionModels
    : repo.supportsGenerativeTextModels;
};

const generateApiKeyId = () =>
  `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const isPendingApiKeysStatus = (status: string): boolean =>
  status === "idle" || status === "loading";

// Saving disables the focused button, so focus may fall back to the dialog or
// body. Do not reclaim it if the user has since moved to another control.
const captureFormFocus = (restoreButton?: HTMLButtonElement | null) => {
  const active = document.activeElement;
  const form = active?.closest("[data-api-key-form]");
  if (!form || (restoreButton !== undefined && active !== restoreButton)) {
    return () => false;
  }
  const dialog = form.closest('[role="dialog"]');
  return () => {
    const current = document.activeElement;
    return (
      current === document.body ||
      current === dialog ||
      current === dialog?.parentElement ||
      (restoreButton === undefined
        ? form.contains(current)
        : current === active)
    );
  };
};

export const ApiKeyList = ({
  selectedApiKeyId,
  onChange,
  context,
  compactCards = false,
}: ApiKeyListProps) => {
  const intl = useIntl();
  const allApiKeys = useAppStore((state) => state.settings.apiKeys);

  const apiKeys = allApiKeys.filter((key) => supportsContext(key, context));

  const status = useAppStore((state) => state.settings.apiKeysStatus);
  const [showAddCard, setShowAddCard] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const editOrigin = useRef<"edit" | "attention">("edit");
  const editGeneration = useRef(0);
  const pendingFocus = useRef<
    | { kind: "add" }
    | { kind: "edit"; id: string; source: "edit" | "attention" }
    | null
  >(null);

  const [editingApiKeyId, setEditingApiKeyId] = useState<string | null>(null);
  const editingApiKeyIdRef = useRef(editingApiKeyId);
  useLayoutEffect(() => {
    editingApiKeyIdRef.current = editingApiKeyId;
  }, [editingApiKeyId]);
  const [testingApiKeyId, setTestingApiKeyId] = useState<string | null>(null);
  const [apiKeyToDelete, setApiKeyToDelete] = useState<SettingsApiKey | null>(
    null,
  );
  const [deletingApiKeyId, setDeletingApiKeyId] = useState<string | null>(null);

  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    pendingFocus.current = null;
    const root = listRef.current;
    if (!root) return;
    if (pending.kind === "add") {
      root
        .querySelector<HTMLButtonElement>(
          "[data-api-key-add], [data-state-action]",
        )
        ?.focus();
      return;
    }
    const card = Array.from(
      root.querySelectorAll<HTMLElement>("[data-api-key-id]"),
    ).find((element) => element.dataset.apiKeyId === pending.id);
    const selector =
      pending.source === "attention"
        ? "[data-api-key-attention]"
        : "[data-api-key-edit]";
    (
      card?.querySelector<HTMLButtonElement>(selector) ??
      card?.querySelector<HTMLButtonElement>("[data-api-key-edit]")
    )?.focus();
  }, [showAddCard, editingApiKeyId]);

  useEffect(() => {
    if (apiKeys.length === 0) {
      return;
    }

    const preferredDefault =
      apiKeys.find((key) => isApiKeyUsable(key)) ?? apiKeys[0];

    if (selectedApiKeyId === null) {
      onChange(preferredDefault?.id ?? null);
      return;
    }

    const exists = apiKeys.some((key) => key.id === selectedApiKeyId);
    if (!exists) {
      onChange(preferredDefault?.id ?? null);
    }
  }, [apiKeys, selectedApiKeyId, onChange]);

  const handleAddApiKey = useCallback(
    async ({
      name,
      provider,
      key,
      baseUrl,
      azureRegion,
      transcriptionModel,
      includeV1Path,
      transcriptionPath,
    }: AddApiKeyPayload) => {
      const shouldRestoreFocus = captureFormFocus();
      const created = await createApiKey({
        id: generateApiKeyId(),
        name,
        provider,
        key,
        baseUrl,
        azureRegion,
        transcriptionModel,
        includeV1Path,
        transcriptionPath,
      });

      onChange(created.id);
      if (shouldRestoreFocus()) pendingFocus.current = { kind: "add" };
      setShowAddCard(false);
    },
    [onChange],
  );

  const handleTestApiKey = useCallback(
    async (apiKey: SettingsApiKey) => {
      setTestingApiKeyId(apiKey.id);
      try {
        const config = getProviderFormConfig(apiKey.provider, context);
        const success = await config.testIntegration(apiKey, context);
        if (success) {
          showSnackbar("Integration successful", { mode: "success" });
        } else {
          showErrorSnackbar("Integration failed. Provide a valid API key.");
        }
      } catch (error) {
        showErrorSnackbar(
          error instanceof Error ? error.message : "API key test failed.",
        );
      } finally {
        setTestingApiKeyId(null);
      }
    },
    [context],
  );

  const handleRequestDelete = useCallback((apiKey: SettingsApiKey) => {
    setApiKeyToDelete(apiKey);
  }, []);

  const handleCloseDeleteDialog = useCallback(() => {
    if (deletingApiKeyId !== null) {
      return;
    }
    setApiKeyToDelete(null);
  }, [deletingApiKeyId]);

  const handleConfirmDelete = useCallback(async () => {
    if (!apiKeyToDelete) {
      return;
    }

    setDeletingApiKeyId(apiKeyToDelete.id);
    try {
      await deleteApiKey(apiKeyToDelete.id);
      showSnackbar("API key deleted", { mode: "success" });
      setApiKeyToDelete(null);
    } catch {
      // Errors are surfaced via deleteApiKey.
    } finally {
      setDeletingApiKeyId(null);
    }
  }, [apiKeyToDelete, showSnackbar, deleteApiKey]);

  const handleRetryLoad = useCallback(() => {
    void loadApiKeys();
  }, []);

  const handleModelChange = useCallback(
    async (apiKeyId: string, model: string | null) => {
      try {
        if (context === "transcription") {
          await updateApiKey({ id: apiKeyId, transcriptionModel: model });
        } else {
          await updateApiKey({ id: apiKeyId, postProcessingModel: model });
        }
      } catch {
        // Errors are surfaced via updateApiKey.
      }
    },
    [context],
  );

  const handleEditApiKey = useCallback(
    async (
      apiKeyId: string,
      payload: {
        name: string;
        key: string;
        clearKey?: boolean;
        baseUrl?: string | null;
        azureRegion?: string | null;
        includeV1Path?: boolean | null;
        transcriptionModel?: string | null;
        transcriptionPath?: string | null;
      },
    ) => {
      const shouldRestoreFocus = captureFormFocus();
      const generation = editGeneration.current;
      const source = editOrigin.current;
      await updateApiKey({
        id: apiKeyId,
        name: payload.name,
        key: payload.clearKey ? "" : payload.key || undefined,
        baseUrl: payload.baseUrl,
        azureRegion: payload.azureRegion,
        includeV1Path: payload.includeV1Path,
        transcriptionModel:
          payload.transcriptionModel !== undefined
            ? payload.transcriptionModel
            : undefined,
        transcriptionPath:
          payload.transcriptionPath !== undefined
            ? payload.transcriptionPath
            : undefined,
        clearTranscriptionPath: payload.transcriptionPath === null,
      });
      if (
        editingApiKeyIdRef.current !== apiKeyId ||
        editGeneration.current !== generation
      )
        return;
      if (shouldRestoreFocus()) {
        pendingFocus.current = {
          kind: "edit",
          id: apiKeyId,
          source,
        };
      }
      setEditingApiKeyId(null);
    },
    [],
  );

  const handleTestEditingApiKey = useCallback(
    async (apiKey: SettingsApiKey, overrides: Partial<SettingsApiKey>) => {
      if (apiKeyNeedsReentry(apiKey) && !(overrides.keyFull ?? "").trim()) {
        showErrorSnackbar(
          intl.formatMessage({
            defaultMessage: "Re-enter the API key before testing.",
          }),
        );
        return;
      }
      const merged = { ...apiKey, ...overrides };
      if (
        apiKey.provider === "openai-compatible" &&
        merged.baseUrl !== apiKey.baseUrl
      ) {
        showErrorSnackbar("Save endpoint URL changes before testing them.");
        return;
      }
      setTestingApiKeyId(apiKey.id);
      try {
        const config = getProviderFormConfig(merged.provider, context);
        const success = await config.testIntegration(merged, context);
        if (success) {
          showSnackbar("Integration successful", { mode: "success" });
        } else {
          showErrorSnackbar("Integration failed. Provide a valid API key.");
        }
      } catch (error) {
        showErrorSnackbar(
          error instanceof Error ? error.message : "API key test failed.",
        );
      } finally {
        setTestingApiKeyId(null);
      }
    },
    [context, intl],
  );

  const loadingState = (
    <Stack
      spacing={1}
      role="status"
      aria-busy="true"
      sx={{
        alignItems: "center",
      }}
    >
      <CircularProgress size={24} />
      <Typography
        variant="body2"
        sx={{
          color: "text.secondary",
        }}
      >
        <FormattedMessage defaultMessage="Loading API keys…" />
      </Typography>
    </Stack>
  );

  const errorState = (
    <Stack
      spacing={1.5}
      sx={{
        alignItems: "flex-start",
      }}
    >
      <Typography
        variant="subtitle1"
        sx={{
          fontWeight: 600,
        }}
      >
        <FormattedMessage defaultMessage="Failed to load API keys" />
      </Typography>
      <Typography
        variant="body2"
        sx={{
          color: "text.secondary",
        }}
      >
        <FormattedMessage defaultMessage="We couldn't load your saved API keys. Please try again." />
      </Typography>
      <Button variant="outlined" onClick={handleRetryLoad}>
        <FormattedMessage defaultMessage="Retry" />
      </Button>
    </Stack>
  );

  const emptyState = (
    <EmptyState
      art={<EmptyStateArt variant="keys" />}
      title={<FormattedMessage defaultMessage="No API keys yet" />}
      description={
        <FormattedMessage defaultMessage="Connect a transcription provider like Groq with your API key." />
      }
      action={{
        label: <FormattedMessage defaultMessage="Add API key" />,
        onClick: () => setShowAddCard(true),
        icon: <Plus size={16} strokeWidth={1.9} />,
      }}
    />
  );

  const shouldShowLoading =
    isPendingApiKeysStatus(status) && apiKeys.length === 0;
  const shouldShowError = status === "error" && apiKeys.length === 0;
  const shouldShowEmpty =
    apiKeys.length === 0 &&
    !showAddCard &&
    !shouldShowLoading &&
    !shouldShowError;

  return (
    <Stack ref={listRef} spacing={1} sx={{ width: "100%" }}>
      {shouldShowLoading && loadingState}
      {shouldShowError && errorState}
      {shouldShowEmpty && emptyState}
      {!shouldShowLoading && !shouldShowError && !shouldShowEmpty && (
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: compactCards
              ? "repeat(auto-fit, minmax(min(100%, 340px), 1fr))"
              : "minmax(0, 1fr)",
            alignItems: "start",
            gap: 1.5,
            width: "100%",
          }}
        >
          {apiKeys.map((apiKey) =>
            editingApiKeyId === apiKey.id ? (
              <EditApiKeyCard
                key={apiKey.id}
                apiKey={apiKey}
                onSave={(payload) => handleEditApiKey(apiKey.id, payload)}
                onCancel={() => {
                  pendingFocus.current = {
                    kind: "edit",
                    id: apiKey.id,
                    source: editOrigin.current,
                  };
                  setEditingApiKeyId(null);
                }}
                onTest={(overrides) =>
                  handleTestEditingApiKey(apiKey, overrides)
                }
                testing={testingApiKeyId === apiKey.id}
                context={context}
              />
            ) : (
              <ApiKeyCard
                key={apiKey.id}
                apiKey={apiKey}
                selected={selectedApiKeyId === apiKey.id}
                onSelect={() => onChange(apiKey.id)}
                onTest={() => handleTestApiKey(apiKey)}
                onEdit={(source) => {
                  editOrigin.current = source;
                  editGeneration.current += 1;
                  setEditingApiKeyId(apiKey.id);
                }}
                testing={testingApiKeyId === apiKey.id}
                onDelete={() => handleRequestDelete(apiKey)}
                deleting={deletingApiKeyId === apiKey.id}
                onModelChange={(model) => handleModelChange(apiKey.id, model)}
                context={context}
              />
            ),
          )}
        </Box>
      )}
      {showAddCard ? (
        <AddApiKeyCard
          onSave={handleAddApiKey}
          onCancel={() => {
            pendingFocus.current = { kind: "add" };
            setShowAddCard(false);
          }}
          context={context}
        />
      ) : apiKeys.length > 0 || shouldShowError ? (
        <Button
          variant="outlined"
          startIcon={<Plus size={16} strokeWidth={1.9} />}
          data-api-key-add
          onClick={() => setShowAddCard(true)}
          sx={{ alignSelf: "flex-start" }}
        >
          <FormattedMessage defaultMessage="Add another key" />
        </Button>
      ) : null}
      <Dialog
        open={apiKeyToDelete !== null}
        onClose={handleCloseDeleteDialog}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>
          <FormattedMessage defaultMessage="Delete API key" />
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            <FormattedMessage
              defaultMessage="Are you sure you want to delete the API key {keyName}?"
              values={{
                keyName: (
                  <Box
                    component="span"
                    sx={{
                      fontWeight: 600,
                    }}
                  >
                    {apiKeyToDelete?.name ?? "this API key"}
                  </Box>
                ),
              }}
            />
          </Typography>
          <Typography
            variant="body2"
            sx={{
              color: "text.secondary",
              mt: 1,
            }}
          >
            <FormattedMessage defaultMessage="Removing the key signs you out of that provider on this device." />
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={handleCloseDeleteDialog}
            disabled={deletingApiKeyId !== null}
          >
            <FormattedMessage defaultMessage="Cancel" />
          </Button>
          <Button
            variant="contained"
            color="error"
            onClick={handleConfirmDelete}
            disabled={deletingApiKeyId !== null}
          >
            {deletingApiKeyId !== null ? (
              <FormattedMessage defaultMessage="Deleting..." />
            ) : (
              <FormattedMessage defaultMessage="Delete" />
            )}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
};
