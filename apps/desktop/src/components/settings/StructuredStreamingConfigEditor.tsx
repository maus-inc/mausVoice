import { Alert, Box, TextField } from "@mui/material";
import type { CustomWebSocketTranscriptionConfig } from "@maus-inc/types";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  AudioSection,
  AudioTransmissionSection,
  AuthenticationSection,
  ConnectionSection,
  FinalizationSection,
  SessionInitializationSection,
  TranscriptMappingSection,
  type SectionContext,
} from "./custom-streaming-sections";

export type Props = {
  value: string;
  onChange: (value: string) => void;
  onInvalidJsonChange?: (invalid: boolean) => void;
  disabled?: boolean;
  required?: boolean;
};

const stringify = (value: CustomWebSocketTranscriptionConfig) =>
  JSON.stringify(value, null, 2);

type StructuredEditorProps = Omit<Props, "value"> & {
  config: CustomWebSocketTranscriptionConfig;
  format: (copy: string) => string;
};

export const StructuredStreamingConfigEditor = ({
  config,
  onChange,
  onInvalidJsonChange,
  disabled = false,
  format,
}: StructuredEditorProps) => {
  const [drafts, setDrafts] = useState<{
    json: Record<string, string>;
    invalid: Record<string, boolean>;
  }>({ json: {}, invalid: {} });
  useEffect(() => {
    onInvalidJsonChange?.(Object.values(drafts.invalid).some(Boolean));
  }, [drafts.invalid, onInvalidJsonChange]);

  const update = (
    change: (
      current: CustomWebSocketTranscriptionConfig,
    ) => CustomWebSocketTranscriptionConfig,
  ) => onChange(stringify(change(config)));
  const input = (
    label: string,
    current: string | number,
    change: (value: string) => void,
    props: {
      type?: string;
      placeholder?: string;
      helperText?: ReactNode;
      error?: boolean;
      multiline?: boolean;
      minRows?: number;
    } = {},
  ) => (
    <TextField
      key={label}
      label={format(label)}
      value={current}
      onChange={(event) => change(event.target.value)}
      size="small"
      fullWidth
      disabled={disabled}
      sx={props.multiline ? { gridColumn: "1 / -1" } : undefined}
      {...props}
    />
  );
  const jsonInput = (
    label: string,
    current: unknown,
    change: (value: unknown) => void,
    minRows = 4,
  ) =>
    input(
      label,
      drafts.json[label] ?? JSON.stringify(current, null, 2),
      (raw) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          setDrafts((previous) => ({
            json: { ...previous.json, [label]: raw },
            invalid: { ...previous.invalid, [label]: true },
          }));
          return;
        }
        setDrafts((previous) => ({
          json: { ...previous.json, [label]: raw },
          invalid: { ...previous.invalid, [label]: false },
        }));
        change(parsed);
      },
      {
        error: drafts.invalid[label] === true,
        helperText:
          drafts.invalid[label] === true
            ? format("Enter valid JSON before saving or testing this provider.")
            : format(
                "Valid JSON data only; credentials belong in the API key field.",
              ),
        multiline: true,
        minRows,
      },
    );

  const sectionProps: SectionContext = {
    config,
    update,
    input,
    jsonInput,
    format,
    disabled,
    setDrafts,
  };

  return (
    <Box sx={{ display: "grid", gap: 0 }}>
      {Object.values(drafts.invalid).some(Boolean) && (
        <Alert
          severity="error"
          role="alert"
          sx={{ mb: 1.5, gridColumn: "1 / -1" }}
        >
          {format("Enter valid JSON before saving or testing this provider.")}
        </Alert>
      )}
      <ConnectionSection {...sectionProps} />
      <AuthenticationSection {...sectionProps} />
      <AudioSection {...sectionProps} />
      <SessionInitializationSection {...sectionProps} />
      <AudioTransmissionSection {...sectionProps} />
      <TranscriptMappingSection {...sectionProps} />
      <FinalizationSection {...sectionProps} />
    </Box>
  );
};
