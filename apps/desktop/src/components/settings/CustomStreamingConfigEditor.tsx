import { Alert, Box, TextField, Typography } from "@mui/material";
import type { CustomWebSocketTranscriptionConfig } from "@maus-inc/types";
import { useEffect, useId, useMemo, useState } from "react";
import { useIntl } from "react-intl";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "../../utils/custom-streaming.utils";
import { hasSafeEditorShape } from "./custom-streaming-editor-shape";
import {
  StructuredStreamingConfigEditor,
  type Props,
} from "./StructuredStreamingConfigEditor";
import { customStreamingEditorMessagesByCopy } from "./CustomStreamingConfigEditor.messages";

const parse = (value: string): CustomWebSocketTranscriptionConfig | null => {
  try {
    const result: unknown = JSON.parse(value);
    if (!hasSafeEditorShape(result)) return null;
    const saved = result as Partial<CustomWebSocketTranscriptionConfig>;
    const defaults = DEFAULT_CUSTOM_WEBSOCKET_CONFIG();
    return {
      ...defaults,
      ...saved,
      auth: saved.auth ?? defaults.auth,
      reconnect: { ...defaults.reconnect, ...saved.reconnect },
      keepalive: saved.keepalive ?? defaults.keepalive,
      audio: { ...defaults.audio, ...saved.audio },
      initialization: { ...defaults.initialization, ...saved.initialization },
      transcriptMapping: {
        ...defaults.transcriptMapping,
        ...saved.transcriptMapping,
      },
      finalization: { ...defaults.finalization, ...saved.finalization },
    };
  } catch {
    return null;
  }
};

export const CustomStreamingConfigEditor = ({
  value,
  onChange,
  onInvalidJsonChange,
  disabled = false,
  required = false,
}: Props) => {
  const intl = useIntl();
  const labelId = useId();
  const format = (copy: string): string => {
    const message = customStreamingEditorMessagesByCopy.get(copy);
    return message ? intl.formatMessage(message) : copy;
  };
  const config = useMemo(() => parse(value), [value]);
  const [structuredJsonInvalid, setStructuredJsonInvalid] = useState(false);
  useEffect(() => {
    if (!config) setStructuredJsonInvalid(false);
    onInvalidJsonChange?.(!config || structuredJsonInvalid);
  }, [config, onInvalidJsonChange, structuredJsonInvalid]);

  return (
    <Box
      role={required ? "group" : undefined}
      aria-labelledby={required ? labelId : undefined}
      aria-required={required || undefined}
      sx={{ display: "grid", gap: 1, minWidth: 0 }}
    >
      {required && (
        <Typography id={labelId} variant="body2" sx={{ fontWeight: 500 }}>
          {format("Streaming configuration (JSON)")}
          <Box component="span" aria-hidden="true">
            *
          </Box>
        </Typography>
      )}
      {!config ? (
        <Box sx={{ display: "grid", gap: 1 }}>
          <Alert severity="error">
            {format(
              "The saved configuration must be a JSON object. Correct it below to return to the structured editor.",
            )}
          </Alert>
          <TextField
            label={format("Streaming configuration (JSON)")}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            multiline
            minRows={8}
            fullWidth
            disabled={disabled}
            required={required}
          />
        </Box>
      ) : (
        <StructuredStreamingConfigEditor
          config={config}
          onChange={onChange}
          onInvalidJsonChange={setStructuredJsonInvalid}
          disabled={disabled}
          format={format}
        />
      )}
    </Box>
  );
};
