import { CircleHelp } from "lucide-react";
import {
  Box,
  IconButton,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useId, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import type { ProviderFormConfig } from "./api-key-provider-config";

type ProviderFormFieldsProps = {
  config: ProviderFormConfig;
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  disabled: boolean;
  includeV1Path?: boolean;
  onIncludeV1PathChange?: (value: boolean) => void;
  isEditing?: boolean;
};

export const ProviderFormFields = ({
  config,
  values,
  onChange,
  disabled,
  includeV1Path,
  onIncludeV1PathChange,
  isEditing,
}: ProviderFormFieldsProps) => {
  const intl = useIntl();
  const pathLabelId = useId();
  const helpRef = useRef<HTMLButtonElement>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  return (
    <>
      {config.fields.map((field) => (
        <TextField
          key={field.key}
          label={field.label}
          value={values[field.key] ?? ""}
          onChange={(e) => onChange(field.key, e.target.value)}
          placeholder={
            isEditing && field.type === "password"
              ? "Leave blank to keep current key"
              : field.placeholder
          }
          size="small"
          fullWidth
          type={field.type ?? "text"}
          disabled={disabled}
          helperText={
            isEditing && field.type === "password" ? (
              <FormattedMessage defaultMessage="Leave blank to keep current key" />
            ) : (
              field.helperText
            )
          }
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
