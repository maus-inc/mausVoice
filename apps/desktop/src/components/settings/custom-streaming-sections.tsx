import { Alert, MenuItem, TextField } from "@mui/material";
import type {
  CustomStreamingAudioEncoding,
  CustomStreamingAudioMode,
  CustomStreamingAuth,
} from "@maus-inc/types";
import type { CustomWebSocketTranscriptionConfig } from "@maus-inc/types";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import {
  section,
  renderAuthType,
  renderTokenTarget,
  renderWhen,
  renderWhenDefined,
} from "./custom-streaming-editor-render";

type FieldProps = {
  type?: string;
  placeholder?: string;
  helperText?: ReactNode;
  error?: boolean;
  multiline?: boolean;
  minRows?: number;
};

type StreamingInput = (
  label: string,
  current: string | number,
  change: (value: string) => void,
  props?: FieldProps,
) => ReactNode;

type StreamingJsonInput = (
  label: string,
  current: unknown,
  change: (value: unknown) => void,
  minRows?: number,
) => ReactNode;

type StreamingUpdate = (
  change: (
    current: CustomWebSocketTranscriptionConfig,
  ) => CustomWebSocketTranscriptionConfig,
) => void;

export type SectionContext = {
  config: CustomWebSocketTranscriptionConfig;
  update: StreamingUpdate;
  input: StreamingInput;
  jsonInput: StreamingJsonInput;
  format: (copy: string) => string;
  disabled: boolean;
  setDrafts: Dispatch<
    SetStateAction<{
      json: Record<string, string>;
      invalid: Record<string, boolean>;
    }>
  >;
};

const flatSelectMenuProps = {
  slotProps: {
    paper: {
      sx: { boxShadow: "none !important", backgroundImage: "none" },
    },
  },
};

const defaultAuthFor = (
  type: CustomStreamingAuth["type"],
): CustomStreamingAuth => {
  switch (type) {
    case "header":
      return { type, headerName: "X-API-Key" };
    case "query":
      return { type, parameterName: "api_key" };
    case "subprotocol":
      return { type, protocolPrefix: "" };
    case "temporary-token":
      return {
        type,
        tokenUrl: "https://",
        tokenPath: "access_token",
        tokenPayload: {},
        tokenTarget: "bearer",
        timeoutMs: 10_000,
      };
    default:
      return { type };
  }
};

export const ConnectionSection = (ctx: SectionContext) => {
  const { config, update, input, jsonInput, format } = ctx;
  return section(
    format,
    "Connection",
    "Secure endpoint, query parameters, headers, timeout and startup retries.",
    <>
      {input("Provider display name", config.displayName, (displayName) =>
        update((current) => ({ ...current, displayName })),
      )}
      {input("WebSocket URL", config.endpointUrl, (endpointUrl) =>
        update((current) => ({ ...current, endpointUrl })),
      )}
      {input(
        "Connection timeout (ms)",
        config.connectionTimeoutMs,
        (raw) =>
          update((current) => ({
            ...current,
            connectionTimeoutMs: Number(raw),
          })),
        { type: "number", helperText: format("1,000 to 60,000 ms") },
      )}
      {input(
        "Startup retry attempts",
        config.reconnect.maxAttempts,
        (raw) =>
          update((current) => ({
            ...current,
            reconnect: { ...current.reconnect, maxAttempts: Number(raw) },
          })),
        {
          type: "number",
          helperText: format("0 to 5 retries before recording setup fails"),
        },
      )}
      {input(
        "Retry delay (ms)",
        config.reconnect.delayMs,
        (raw) =>
          update((current) => ({
            ...current,
            reconnect: { ...current.reconnect, delayMs: Number(raw) },
          })),
        {
          type: "number",
          helperText: format("100 to 10,000 ms; increases with each retry"),
        },
      )}
      {jsonInput(
        "Non-secret query parameters",
        config.queryParams,
        (queryParams) =>
          update((current) => ({
            ...current,
            queryParams: queryParams as Record<string, string>,
          })),
        3,
      )}
      {jsonInput(
        "Non-secret custom headers",
        config.headers,
        (headers) =>
          update((current) => ({
            ...current,
            headers: headers as Record<string, string>,
          })),
        3,
      )}
    </>,
    true,
  );
};

export const AuthenticationSection = (ctx: SectionContext) => {
  const { config, update, input, jsonInput, format, disabled, setDrafts } = ctx;
  return section(
    format,
    "Authentication",
    "The secret comes from this provider's encrypted API-key field.",
    <>
      <TextField
        select
        slotProps={{ select: { MenuProps: flatSelectMenuProps } }}
        label={format("Authentication method")}
        size="small"
        value={config.auth.type}
        disabled={disabled}
        onChange={(event) => {
          const type = event.target.value as CustomStreamingAuth["type"];
          if (
            config.auth.type === "temporary-token" &&
            type !== "temporary-token"
          ) {
            setDrafts((previous) => {
              const json = { ...previous.json };
              const invalid = { ...previous.invalid };
              delete json["Token request JSON payload"];
              delete invalid["Token request JSON payload"];
              return { json, invalid };
            });
          }
          const auth = defaultAuthFor(type);
          update((current) => ({ ...current, auth }));
        }}
      >
        <MenuItem value="none">{format("No authentication")}</MenuItem>
        <MenuItem value="bearer">{format("Bearer authorization")}</MenuItem>
        <MenuItem value="header">{format("Named API-key header")}</MenuItem>
        <MenuItem value="query">{format("Query-parameter token")}</MenuItem>
        <MenuItem value="subprotocol">
          {format("WebSocket subprotocol token")}
        </MenuItem>
        <MenuItem value="temporary-token">
          {format("Short-lived token exchange")}
        </MenuItem>
      </TextField>
      {renderAuthType(config.auth, "header", (auth) =>
        input("Authentication header name", auth.headerName, (headerName) =>
          update((current) => ({
            ...current,
            auth: { type: "header", headerName },
          })),
        ),
      )}
      {renderAuthType(config.auth, "query", (auth) =>
        input(
          "Authentication query parameter",
          auth.parameterName,
          (parameterName) =>
            update((current) => ({
              ...current,
              auth: { type: "query", parameterName },
            })),
        ),
      )}
      {renderAuthType(config.auth, "subprotocol", (auth) =>
        input(
          "Subprotocol prefix",
          auth.protocolPrefix ?? "",
          (protocolPrefix) =>
            update((current) => ({
              ...current,
              auth: { type: "subprotocol", protocolPrefix },
            })),
          {
            helperText: format(
              "The API key is encrypted at rest and decrypted for the WebSocket subprotocol; it is not shown in settings.",
            ),
          },
        ),
      )}
      {renderAuthType(config.auth, "temporary-token", (auth) => (
        <>
          <Alert severity="warning">
            {format(
              "The saved API key is sent as Bearer authorization to this HTTPS token endpoint, and its response token is sent only to the configured WebSocket endpoint using the selected target.",
            )}
          </Alert>
          {input("Token endpoint (HTTPS)", auth.tokenUrl, (tokenUrl) =>
            update((current) => ({
              ...current,
              auth:
                current.auth.type === "temporary-token"
                  ? { ...current.auth, tokenUrl }
                  : current.auth,
            })),
          )}
          {input("Token response JSON path", auth.tokenPath, (tokenPath) =>
            update((current) => ({
              ...current,
              auth:
                current.auth.type === "temporary-token"
                  ? { ...current.auth, tokenPath }
                  : current.auth,
            })),
          )}
          {jsonInput(
            "Token request JSON payload",
            auth.tokenPayload,
            (tokenPayload) =>
              update((current) => ({
                ...current,
                auth:
                  current.auth.type === "temporary-token"
                    ? { ...current.auth, tokenPayload }
                    : current.auth,
              })),
            3,
          )}
          <TextField
            select
            slotProps={{ select: { MenuProps: flatSelectMenuProps } }}
            label={format("WebSocket token target")}
            size="small"
            value={auth.tokenTarget}
            disabled={disabled}
            onChange={(event) =>
              update((current) => ({
                ...current,
                auth:
                  current.auth.type === "temporary-token"
                    ? {
                        ...current.auth,
                        tokenTarget: event.target.value as
                          "bearer" | "header" | "query" | "subprotocol",
                        ...(event.target.value === "header" &&
                        !current.auth.headerName
                          ? { headerName: "X-Session-Token" }
                          : {}),
                        ...(event.target.value === "query" &&
                        !current.auth.parameterName
                          ? { parameterName: "token" }
                          : {}),
                      }
                    : current.auth,
              }))
            }
          >
            <MenuItem value="bearer">{format("Bearer authorization")}</MenuItem>
            <MenuItem value="header">{format("Named header")}</MenuItem>
            <MenuItem value="query">{format("Query parameter")}</MenuItem>
            <MenuItem value="subprotocol">
              {format("WebSocket subprotocol token")}
            </MenuItem>
          </TextField>
          {renderTokenTarget(auth, "header", (targetAuth) =>
            input(
              "Token header name",
              targetAuth.headerName ?? "X-Session-Token",
              (headerName) =>
                update((current) => ({
                  ...current,
                  auth:
                    current.auth.type === "temporary-token"
                      ? { ...current.auth, headerName }
                      : current.auth,
                })),
            ),
          )}
          {renderTokenTarget(auth, "query", (targetAuth) =>
            input(
              "Token query parameter",
              targetAuth.parameterName ?? "token",
              (parameterName) =>
                update((current) => ({
                  ...current,
                  auth:
                    current.auth.type === "temporary-token"
                      ? { ...current.auth, parameterName }
                      : current.auth,
                })),
            ),
          )}
          {renderTokenTarget(auth, "subprotocol", (targetAuth) =>
            input(
              "Token subprotocol prefix",
              targetAuth.protocolPrefix ?? "",
              (protocolPrefix) =>
                update((current) => ({
                  ...current,
                  auth:
                    current.auth.type === "temporary-token"
                      ? { ...current.auth, protocolPrefix }
                      : current.auth,
                })),
            ),
          )}
          {input(
            "Token request timeout (ms)",
            auth.timeoutMs,
            (raw) =>
              update((current) => ({
                ...current,
                auth:
                  current.auth.type === "temporary-token"
                    ? { ...current.auth, timeoutMs: Number(raw) }
                    : current.auth,
              })),
            { type: "number", helperText: format("1,000 to 60,000 ms") },
          )}
        </>
      ))}
      {renderWhen(
        config.auth.type !== "none" && config.auth.type !== "temporary-token",
        () => (
          <Alert severity="info">
            {format(
              "The API key is kept in encrypted key storage, then sent using the selected authentication method. Query authentication puts it in the WebSocket URL; subprotocol authentication sends it in the handshake. Credentials are not copied into the static configuration or application logs.",
            )}
          </Alert>
        ),
      )}
    </>,
  );
};

export const AudioSection = (ctx: SectionContext) => {
  const { config, update, input, format, disabled } = ctx;
  return section(
    format,
    "Model and audio",
    "Model hints and supported audio formats are sent to the configured service.",
    <>
      {input("Model identifier", config.model, (model) =>
        update((current) => ({ ...current, model })),
      )}
      {input(
        "Language hint",
        config.language,
        (language) => update((current) => ({ ...current, language })),
        {
          helperText: format(
            "Use the provider's language code, or auto if supported.",
          ),
        },
      )}
      {input("Transcription prompt", config.prompt, (prompt) =>
        update((current) => ({ ...current, prompt })),
      )}
      {input("Keywords (comma separated)", config.keywords.join(", "), (raw) =>
        update((current) => ({
          ...current,
          keywords: raw
            .split(",")
            .map((word) => word.trim())
            .filter(Boolean),
        })),
      )}
      {input(
        "Audio sample rate (Hz)",
        config.sampleRate,
        (raw) => update((current) => ({ ...current, sampleRate: Number(raw) })),
        {
          type: "number",
          helperText: format(
            "8,000 to 48,000 Hz; audio is resampled before transmission.",
          ),
        },
      )}
      <TextField
        select
        slotProps={{ select: { MenuProps: flatSelectMenuProps } }}
        label={format("Audio frame mode")}
        size="small"
        value={config.audio.mode}
        disabled={disabled}
        onChange={(event) =>
          update((current) => ({
            ...current,
            audio: {
              ...current.audio,
              mode: event.target.value as CustomStreamingAudioMode,
            },
          }))
        }
      >
        <MenuItem value="binary">{format("Binary WebSocket frames")}</MenuItem>
        <MenuItem value="base64-json">
          {format("Base64 audio in JSON")}
        </MenuItem>
      </TextField>
      <TextField
        select
        slotProps={{ select: { MenuProps: flatSelectMenuProps } }}
        label={format("Audio encoding")}
        size="small"
        value={config.audio.encoding}
        disabled={disabled}
        onChange={(event) =>
          update((current) => ({
            ...current,
            audio: {
              ...current.audio,
              encoding: event.target.value as CustomStreamingAudioEncoding,
            },
          }))
        }
      >
        <MenuItem value="pcm_s16le">{format("Little-endian PCM16")}</MenuItem>
        <MenuItem value="wav_pcm16">{format("WAV-wrapped PCM16")}</MenuItem>
      </TextField>
      {input(
        "Audio chunk duration (ms)",
        config.audio.chunkDurationMs,
        (raw) =>
          update((current) => ({
            ...current,
            audio: { ...current.audio, chunkDurationMs: Number(raw) },
          })),
        { type: "number", helperText: format("20 to 1,000 ms") },
      )}
      {renderWhen(config.audio.mode === "base64-json", () => (
        <>
          {input("Audio message type", config.audio.jsonType, (jsonType) =>
            update((current) => ({
              ...current,
              audio: { ...current.audio, jsonType },
            })),
          )}
          {input(
            "JSON field path for base64 audio",
            config.audio.jsonAudioPath,
            (jsonAudioPath) =>
              update((current) => ({
                ...current,
                audio: { ...current.audio, jsonAudioPath },
              })),
          )}
        </>
      ))}
    </>,
  );
};

export const SessionInitializationSection = (ctx: SectionContext) => {
  const { config, update, jsonInput, format } = ctx;
  return section(
    format,
    "Session initialization",
    "Optional JSON sent after the WebSocket is connected; an empty object sends nothing.",
    jsonInput(
      "Initialization payload",
      config.initialization.payload,
      (payload) =>
        update((current) => ({
          ...current,
          initialization: { payload },
        })),
    ),
  );
};

export const AudioTransmissionSection = (ctx: SectionContext) => {
  const { config, update, input, jsonInput, format, disabled, setDrafts } = ctx;
  return section(
    format,
    "Audio transmission",
    "Configure an optional keepalive message. Audio queues are bounded to protect microphone capture.",
    <>
      <TextField
        select
        slotProps={{ select: { MenuProps: flatSelectMenuProps } }}
        label={format("Keepalive")}
        size="small"
        value={config.keepalive?.mode ?? "off"}
        disabled={disabled}
        onChange={(event) => {
          const mode = event.target.value;
          if (mode === "off") {
            setDrafts((previous) => {
              const json = { ...previous.json };
              const invalid = { ...previous.invalid };
              delete json["Keepalive payload"];
              delete invalid["Keepalive payload"];
              return { json, invalid };
            });
          }
          update((current) => ({
            ...current,
            keepalive:
              mode === "off"
                ? null
                : {
                    intervalMs: current.keepalive?.intervalMs ?? 30_000,
                    mode: mode as "ping" | "text" | "json",
                    payload: current.keepalive?.payload ?? { type: "ping" },
                  },
          }));
        }}
      >
        <MenuItem value="off">{format("Disabled")}</MenuItem>
        <MenuItem value="ping">{format("WebSocket ping")}</MenuItem>
        <MenuItem value="text">{format("Text message")}</MenuItem>
        <MenuItem value="json">{format("JSON message")}</MenuItem>
      </TextField>
      {renderWhenDefined(config.keepalive, (keepalive) => (
        <>
          {input(
            "Keepalive interval (ms)",
            keepalive.intervalMs,
            (raw) =>
              update((current) => ({
                ...current,
                keepalive: current.keepalive
                  ? { ...current.keepalive, intervalMs: Number(raw) }
                  : null,
              })),
            { type: "number", helperText: format("5,000 to 300,000 ms") },
          )}
          {jsonInput(
            "Keepalive payload",
            keepalive.payload,
            (payload) =>
              update((current) => ({
                ...current,
                keepalive: current.keepalive
                  ? { ...current.keepalive, payload }
                  : null,
              })),
            3,
          )}
        </>
      ))}
    </>,
  );
};

export const TranscriptMappingSection = (ctx: SectionContext) => {
  const { config, update, input, format, disabled } = ctx;
  return section(
    format,
    "Transcript mapping",
    "Map provider events to interim, final, error and completion semantics.",
    <>
      {input(
        "Event type JSON path",
        config.transcriptMapping.eventTypePath,
        (eventTypePath) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              eventTypePath,
            },
          })),
      )}
      {input(
        "Ready event value",
        config.transcriptMapping.readyEventValue,
        (readyEventValue) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              readyEventValue,
            },
          })),
      )}
      {input(
        "Interim event value",
        config.transcriptMapping.interimEventValue,
        (interimEventValue) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              interimEventValue,
            },
          })),
      )}
      {input(
        "Interim text JSON path",
        config.transcriptMapping.interimTextPath,
        (interimTextPath) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              interimTextPath,
            },
          })),
      )}
      {input(
        "Final event value",
        config.transcriptMapping.finalEventValue,
        (finalEventValue) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              finalEventValue,
            },
          })),
      )}
      {input(
        "Final text JSON path",
        config.transcriptMapping.finalTextPath,
        (finalTextPath) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              finalTextPath,
            },
          })),
      )}
      <TextField
        select
        slotProps={{ select: { MenuProps: flatSelectMenuProps } }}
        label={format("Final text handling")}
        size="small"
        value={config.transcriptMapping.finalMode}
        disabled={disabled}
        onChange={(event) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              finalMode: event.target.value as "append" | "replace",
            },
          }))
        }
      >
        <MenuItem value="append">
          {format("Append finalized segments")}
        </MenuItem>
        <MenuItem value="replace">{format("Replace the transcript")}</MenuItem>
      </TextField>
      {input(
        "Optional segment ID JSON path",
        config.transcriptMapping.segmentIdPath,
        (segmentIdPath) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              segmentIdPath,
            },
          })),
      )}
      {input(
        "Optional timestamp JSON path",
        config.transcriptMapping.timestampPath,
        (timestampPath) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              timestampPath,
            },
          })),
      )}
      {input(
        "Completion event value",
        config.transcriptMapping.completionEventValue,
        (completionEventValue) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              completionEventValue,
            },
          })),
      )}
      {input(
        "Error event value",
        config.transcriptMapping.errorEventValue,
        (errorEventValue) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              errorEventValue,
            },
          })),
      )}
      {input(
        "Error message JSON path",
        config.transcriptMapping.errorMessagePath,
        (errorMessagePath) =>
          update((current) => ({
            ...current,
            transcriptMapping: {
              ...current.transcriptMapping,
              errorMessagePath,
            },
          })),
      )}
    </>,
  );
};

export const FinalizationSection = (ctx: SectionContext) => {
  const { config, update, input, jsonInput, format } = ctx;
  return section(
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
};
