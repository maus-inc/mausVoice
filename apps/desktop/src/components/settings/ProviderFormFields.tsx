import { CircleHelp } from "lucide-react";
import {
  Box,
  IconButton,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useEffect, useId, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import type { ProviderFormConfig } from "./api-key-provider-config";
import { CustomStreamingConfigEditor } from "./CustomStreamingConfigEditor";

type ProviderFormFieldsProps = {
  config: ProviderFormConfig;
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  onInvalidJsonChange?: (invalid: boolean) => void;
  disabled: boolean;
  includeV1Path?: boolean;
  onIncludeV1PathChange?: (value: boolean) => void;
  isEditing?: boolean;
};

type ProviderFieldProps = {
  field: ProviderFormConfig["fields"][number];
  value: string;
  providerName: string;
  disabled: boolean;
  isEditing?: boolean;
  onChange: (value: string) => void;
  onInvalidJsonChange?: (invalid: boolean) => void;
};

const isRetainedPassword = (
  field: ProviderFormConfig["fields"][number],
  providerName: string,
  isEditing: boolean | undefined,
): boolean =>
  isEditing === true &&
  field.type === "password" &&
  !(providerName === "Custom WebSocket" && field.required);

const providerFieldPlaceholder = (
  field: ProviderFormConfig["fields"][number],
  providerName: string,
  isEditing: boolean | undefined,
): string | undefined =>
  isRetainedPassword(field, providerName, isEditing)
    ? "Leave blank to keep current key"
    : field.placeholder;

const providerFieldHelperText = (
  field: ProviderFormConfig["fields"][number],
  providerName: string,
  isEditing: boolean | undefined,
) =>
  isRetainedPassword(field, providerName, isEditing) ? (
    <FormattedMessage defaultMessage="Leave blank to keep current key" />
  ) : (
    field.helperText
  );

const providerFieldMinRows = (
  field: ProviderFormConfig["fields"][number],
): number | undefined => (field.multiline ? (field.minRows ?? 4) : undefined);

const ProviderField = ({
  field,
  value,
  providerName,
  disabled,
  isEditing,
  onChange,
  onInvalidJsonChange,
}: ProviderFieldProps) => {
  if (
    field.key === "customStreamingConfig" &&
    providerName === "Custom WebSocket"
  ) {
    return (
      <CustomStreamingConfigEditor
        value={value}
        onChange={onChange}
        onInvalidJsonChange={onInvalidJsonChange}
        disabled={disabled}
        required={field.required}
      />
    );
  }
  return (
    <TextField
      label={field.label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={providerFieldPlaceholder(field, providerName, isEditing)}
      size="small"
      fullWidth
      type={field.type ?? "text"}
      multiline={field.multiline}
      minRows={providerFieldMinRows(field)}
      disabled={disabled}
      required={
        providerName === "Custom WebSocket" && field.key === "apiKey"
          ? field.required
          : undefined
      }
      helperText={providerFieldHelperText(field, providerName, isEditing)}
    />
  );
};

export const ProviderFormFields = ({
  config,
  values,
  onChange,
  onInvalidJsonChange,
  disabled,
  includeV1Path,
  onIncludeV1PathChange,
  isEditing,
}: ProviderFormFieldsProps) => {
  const intl = useIntl();
  const pathLabelId = useId();
  const helpRef = useRef<HTMLButtonElement>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  // A provider without the /v1 switch unmounts the help button, and a stale
  // open flag would show the tooltip with no activation when it returns.
  useEffect(() => {
    if (!config.showIncludeV1Path) setHelpOpen(false);
  }, [config.showIncludeV1Path]);
  return (
    <>
      {config.fields.map((field) => (
        <ProviderField
          key={field.key}
          field={field}
          value={values[field.key] ?? ""}
          providerName={config.displayName}
          onChange={(value) => onChange(field.key, value)}
          onInvalidJsonChange={onInvalidJsonChange}
          disabled={disabled}
          isEditing={isEditing}
        />
      ))}
      {config.showIncludeV1Path && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Typography id={pathLabelId} variant="body2">
            <FormattedMessage defaultMessage="Include /v1 path" />
          </Typography>
          <Tooltip
            arrow
            describeChild
            open={helpOpen}
            onOpen={() => setHelpOpen(true)}
            onClose={(event) => {
              if (
                event.type === "mouseleave" &&
                document.activeElement === helpRef.current
              )
                return;
              setHelpOpen(false);
            }}
            title={
              <FormattedMessage defaultMessage="When enabled, mausVoice appends /v1 to the Base URL unless it already ends in /v1. Disable it for servers that expose /models and /chat/completions directly at the entered Base URL." />
            }
          >
            <IconButton
              ref={helpRef}
              size="small"
              aria-label={intl.formatMessage({
                defaultMessage: "About the /v1 path setting",
              })}
              onClick={() => setHelpOpen(true)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && helpOpen) {
                  event.stopPropagation();
                  setHelpOpen(false);
                }
              }}
              sx={{ p: 0.25, color: "text.secondary" }}
            >
              <CircleHelp size={17} strokeWidth={1.9} />
            </IconButton>
          </Tooltip>
          <Switch
            slotProps={{ input: { "aria-labelledby": pathLabelId } }}
            checked={includeV1Path ?? true}
            onChange={(e) => onIncludeV1PathChange?.(e.target.checked)}
            disabled={disabled}
            size="small"
          />
        </Box>
      )}
    </>
  );
};
