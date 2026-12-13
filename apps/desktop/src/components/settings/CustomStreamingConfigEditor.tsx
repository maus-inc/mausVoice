import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { ChevronDown } from "lucide-react";
import type {
  CustomStreamingAudioEncoding,
  CustomStreamingAudioMode,
  CustomStreamingAuth,
  CustomWebSocketTranscriptionConfig,
} from "@maus-inc/types";
import { useEffect, useId, useMemo, useState } from "react";
import { useIntl } from "react-intl";
import type { ReactNode } from "react";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "../../utils/custom-streaming.utils";
import { customStreamingEditorMessagesByCopy } from "./CustomStreamingConfigEditor.messages";

type Props = {
  value: string;
  onChange: (value: string) => void;
  onInvalidJsonChange?: (invalid: boolean) => void;
  disabled?: boolean;
  required?: boolean;
};

const stringify = (value: CustomWebSocketTranscriptionConfig) =>
  JSON.stringify(value, null, 2);

const parse = (value: string): CustomWebSocketTranscriptionConfig | null => {
  try {
    const result: unknown = JSON.parse(value);
    if (typeof result !== "object" || result === null || Array.isArray(result))
      return null;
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

const section = (
  format: (copy: string) => string,
  title: string,
  description: string,
  children: ReactNode,
) => (
  <Accordion
    disableGutters
    variant="outlined"
    key={title}
    sx={{ width: "100%", minWidth: 0 }}
  >
    <AccordionSummary expandIcon={<ChevronDown size={20} strokeWidth={1.9} />}>
      <Box>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {format(title)}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {format(description)}
        </Typography>
      </Box>
    </AccordionSummary>
    <AccordionDetails sx={{ display: "grid", gap: 1.5 }}>
      {children}
    </AccordionDetails>
  </Accordion>
);

const renderWhen = (condition: boolean, render: () => ReactNode): ReactNode =>
  condition ? render() : null;

const renderWhenDefined = <T,>(
  value: T | null | undefined,
  render: (value: T) => ReactNode,
): ReactNode => (value === null || value === undefined ? null : render(value));

const renderAuthType = <T extends CustomStreamingAuth["type"]>(
  auth: CustomStreamingAuth,
  type: T,
  render: (value: Extract<CustomStreamingAuth, { type: T }>) => ReactNode,
): ReactNode =>
  auth.type === type
    ? render(auth as Extract<CustomStreamingAuth, { type: T }>)
    : null;

const renderTokenTarget = (
  auth: CustomStreamingAuth,
  target: "header" | "query" | "subprotocol",
  render: (
    value: Extract<CustomStreamingAuth, { type: "temporary-token" }>,
  ) => ReactNode,
): ReactNode =>
  auth.type === "temporary-token" && auth.tokenTarget === target
    ? render(auth)
    : null;

type StructuredEditorProps = Omit<Props, "value"> & {
  config: CustomWebSocketTranscriptionConfig;
  format: (copy: string) => string;
};

const StructuredStreamingConfigEditor = ({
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

  return (
    <Box sx={{ display: "grid", gap: 1 }}>
      <Typography variant="caption" color="text.secondary">
        {format(
          "Configure the connection, authentication, audio, event mapping, and finalization in sections. Payload editors accept JSON data, never code.",
        )}
      </Typography>
      {Object.values(drafts.invalid).some(Boolean) && (
        <Alert severity="error" role="alert">
          {format("Enter valid JSON before saving or testing this provider.")}
        </Alert>
      )}
      {section(
        format,
        "1. Connection",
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
      )}
      {section(
        format,
        "2. Authentication",
        "The secret comes from this provider's encrypted API-key field.",
        <>
          <TextField
            select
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
              const auth: CustomStreamingAuth =
                type === "header"
                  ? { type, headerName: "X-API-Key" }
                  : type === "query"
                    ? { type, parameterName: "api_key" }
                    : type === "subprotocol"
                      ? { type, protocolPrefix: "" }
                      : type === "temporary-token"
                        ? {
                            type,
                            tokenUrl: "https://",
                            tokenPath: "access_token",
                            tokenPayload: {},
                            tokenTarget: "bearer",
                            timeoutMs: 10_000,
                          }
                        : { type };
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
                <MenuItem value="bearer">
                  {format("Bearer authorization")}
                </MenuItem>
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
            config.auth.type !== "none" &&
              config.auth.type !== "temporary-token",
            () => (
              <Alert severity="info">
                {format(
                  "The API key is kept in encrypted key storage, then sent using the selected authentication method. Query authentication puts it in the WebSocket URL; subprotocol authentication sends it in the handshake. Credentials are not copied into the static configuration or application logs.",
                )}
              </Alert>
            ),
          )}
        </>,
      )}
      {section(
        format,
        "3. Model and audio",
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
          {input(
            "Keywords (comma separated)",
            config.keywords.join(", "),
            (raw) =>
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
            (raw) =>
              update((current) => ({ ...current, sampleRate: Number(raw) })),
            {
              type: "number",
              helperText: format(
                "8,000 to 48,000 Hz; audio is resampled before transmission.",
              ),
            },
          )}
          <TextField
            select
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
            <MenuItem value="binary">
              {format("Binary WebSocket frames")}
            </MenuItem>
            <MenuItem value="base64-json">
              {format("Base64 audio in JSON")}
            </MenuItem>
          </TextField>
          <TextField
            select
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
            <MenuItem value="pcm_s16le">
              {format("Little-endian PCM16")}
            </MenuItem>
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
      )}
      {section(
        format,
        "4. Session initialization",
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
      )}
      {section(
        format,
        "5. Audio transmission",
        "Configure an optional keepalive message. Audio queues are bounded to protect microphone capture.",
        <>
          <TextField
            select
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
      )}
      {section(
        format,
        "6. Transcript mapping",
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
            <MenuItem value="replace">
              {format("Replace the transcript")}
            </MenuItem>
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
      )}
      {section(
        format,
        "7. Finalization",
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
            { type: "number", helperText: format("1,000 to 120,000 ms") },
          )}
        </>,
      )}
    </Box>
  );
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
  useEffect(() => {
    if (!config) onInvalidJsonChange?.(true);
  }, [config, onInvalidJsonChange]);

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
          onInvalidJsonChange={onInvalidJsonChange}
          disabled={disabled}
          format={format}
        />
      )}
    </Box>
  );
};
