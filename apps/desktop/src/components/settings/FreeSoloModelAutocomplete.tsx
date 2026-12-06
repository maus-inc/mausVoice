import { CircleAlert } from "lucide-react";
import {
  Autocomplete,
  Box,
  CircularProgress,
  TextField,
  Typography,
} from "@mui/material";
import type { ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";

export const ModelConnectionChecking = ({ label }: { label: ReactNode }) => (
  <Box
    role="status"
    aria-busy="true"
    sx={{ display: "flex", alignItems: "center", gap: 1, py: 1 }}
  >
    <CircularProgress size={16} />
    <Typography variant="body2" sx={{ color: "text.secondary" }}>
      {label}
    </Typography>
  </Box>
);

export const ModelConnectionError = ({ message }: { message: ReactNode }) => (
  <Box
    role="alert"
    sx={{ display: "flex", alignItems: "center", gap: 1, py: 1 }}
  >
    <CircleAlert
      size={20}
      strokeWidth={1.9}
      style={{ flexShrink: 0, color: "var(--app-palette-error-main)" }}
    />
    <Typography variant="body2" color="error">
      {message}
    </Typography>
  </Box>
);

type FreeSoloModelAutocompleteProps = {
  models: string[];
  selectedModel: string | null;
  onModelSelect: (model: string | null) => void;
  disabled?: boolean;
};

/**
 * Shared free-solo autocomplete used by the provider model pickers. Both the
 * selection and free-text input are forwarded to `onModelSelect`, so typing a
 * custom model name works the same way as picking a fetched option.
 */
export const FreeSoloModelAutocomplete = ({
  models,
  selectedModel,
  onModelSelect,
  disabled = false,
}: FreeSoloModelAutocompleteProps) => {
  const intl = useIntl();
  return (
    <Autocomplete
      freeSolo
      options={models}
      value={selectedModel ?? ""}
      onChange={(_event, newValue) => {
        onModelSelect(newValue || null);
      }}
      onInputChange={(_event, newInputValue, reason) => {
        if (reason === "input") {
          onModelSelect(newInputValue || null);
        }
      }}
      disabled={disabled}
      size="small"
      fullWidth
      renderInput={(params) => (
        <TextField
          {...params}
          label={<FormattedMessage defaultMessage="Model" />}
          placeholder={intl.formatMessage({
            defaultMessage: "Select or type a model",
          })}
          slotProps={{
            ...params.slotProps,
            inputLabel: { ...params.slotProps.inputLabel, shrink: true },
          }}
        />
      )}
    />
  );
};
