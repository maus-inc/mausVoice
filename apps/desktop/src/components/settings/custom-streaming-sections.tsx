import type { ReactNode } from "react";
import type { CustomWebSocketTranscriptionConfig } from "@maus-inc/types";
import { section } from "./custom-streaming-editor-render";

type FieldProps = {
  type?: string;
  placeholder?: string;
  helperText?: ReactNode;
  error?: boolean;
  multiline?: boolean;
  minRows?: number;
};

export type StreamingInput = (
  label: string,
  current: string | number,
  change: (value: string) => void,
  props?: FieldProps,
) => ReactNode;

export type StreamingJsonInput = (
  label: string,
  current: unknown,
  change: (value: unknown) => void,
  minRows?: number,
) => ReactNode;

export type StreamingUpdate = (
  change: (
    current: CustomWebSocketTranscriptionConfig,
  ) => CustomWebSocketTranscriptionConfig,
) => void;

type SectionProps = {
  config: CustomWebSocketTranscriptionConfig;
  update: StreamingUpdate;
  input: StreamingInput;
  jsonInput: StreamingJsonInput;
  format: (copy: string) => string;
};

export const FinalizationSection = ({
  config,
  update,
  input,
  jsonInput,
  format,
}: SectionProps) =>
  section(
    format,
    "Finalization",
    "Send an optional stop message and wait for the configured completion event or timeout.",
    <>
      {jsonInput(
        "Finalization payload (null sends nothing)",
        config.finalization.payload,
        (payload) =>
          update((current) => ({
            ...current,
            finalization: { ...current.finalization, payload },
          })),
      )}
      {input(
        "Finalization completion event",
        config.finalization.completionEventValue,
        (completionEventValue) =>
          update((current) => ({
            ...current,
            finalization: { ...current.finalization, completionEventValue },
          })),
      )}
      {input(
        "Finalization timeout (ms)",
        config.finalization.timeoutMs,
        (raw) =>
          update((current) => ({
            ...current,
            finalization: {
              ...current.finalization,
              timeoutMs: Number(raw),
            },
          })),
        { type: "number", helperText: format("1,000 to 70,000 ms") },
      )}
    </>,
  );
