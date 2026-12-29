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
import { visuallyHidden } from "../../styles/a11y";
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasOptionalFieldTypes = (
  value: unknown,
  fields: Record<string, "string" | "number">,
): boolean => {
  if (!isRecord(value)) return false;
  return Object.entries(fields).every(
    ([field, type]) => !(field in value) || typeof value[field] === type,
  );
};

const isStringRecord = (value: unknown): boolean =>
  isRecord(value) &&
  Object.values(value).every((entry) => typeof entry === "string");

const hasValidPrimitiveFields = (value: Record<string, unknown>) =>
  ["displayName", "endpointUrl", "model", "language", "prompt"].every(
    (field) => !(field in value) || typeof value[field] === "string",
  ) &&
  ["connectionTimeoutMs", "sampleRate"].every(
    (field) => !(field in value) || typeof value[field] === "number",
  );

const hasValidCollections = (value: Record<string, unknown>) =>
  (!("keywords" in value) ||
    (Array.isArray(value.keywords) &&
      value.keywords.every((entry) => typeof entry === "string"))) &&
  (!("queryParams" in value) || isStringRecord(value.queryParams)) &&
  (!("headers" in value) || isStringRecord(value.headers));

const hasValidConnectionOptions = (value: Record<string, unknown>) =>
  (!("auth" in value) ||
    (isRecord(value.auth) && typeof value.auth.type === "string")) &&
  (!("reconnect" in value) ||
    hasOptionalFieldTypes(value.reconnect, {
      maxAttempts: "number",
      delayMs: "number",
    })) &&
  (!("keepalive" in value) ||
    value.keepalive === null ||
    hasOptionalFieldTypes(value.keepalive, {
      intervalMs: "number",
      mode: "string",
    }));

const hasValidAudioOptions = (value: Record<string, unknown>) =>
  !("audio" in value) ||
  hasOptionalFieldTypes(value.audio, {
    mode: "string",
    encoding: "string",
    chunkDurationMs: "number",
    jsonType: "string",
    jsonAudioPath: "string",
  });

const hasValidTranscriptOptions = (value: Record<string, unknown>) =>
  (!("initialization" in value) || isRecord(value.initialization)) &&
  (!("transcriptMapping" in value) ||
    hasOptionalFieldTypes(value.transcriptMapping, {
      eventTypePath: "string",
      readyEventValue: "string",
      interimEventValue: "string",
      interimTextPath: "string",
      finalEventValue: "string",
      finalTextPath: "string",
      finalMode: "string",
      segmentIdPath: "string",
      timestampPath: "string",
      completionEventValue: "string",
      errorEventValue: "string",
      errorMessagePath: "string",
    })) &&
  (!("finalization" in value) ||
    hasOptionalFieldTypes(value.finalization, {
      completionEventValue: "string",
      timeoutMs: "number",
    }));

const hasSafeEditorShape = (value: unknown): boolean =>
  isRecord(value) &&
  value.protocol === "custom-websocket" &&
  hasValidPrimitiveFields(value) &&
  hasValidCollections(value) &&
  hasValidConnectionOptions(value) &&
  hasValidAudioOptions(value) &&
  hasValidTranscriptOptions(value);

const flatSelectMenuProps = {
  slotProps: {
    paper: {
      sx: { boxShadow: "none !important", backgroundImage: "none" },
    },
  },
};

const KEYWORDS_LABEL = "Keywords (comma separated)";

const AUTH_DEFAULTS = {
  none: { type: "none" },
  bearer: { type: "bearer" },
  header: { type: "header", headerName: "X-API-Key" },
  query: { type: "query", parameterName: "api_key" },
  subprotocol: { type: "subprotocol", protocolPrefix: "" },
  "temporary-token": {
    type: "temporary-token",
    tokenUrl: "https://",
    tokenPath: "access_token",
    tokenPayload: {},
    tokenTarget: "bearer",
    timeoutMs: 10_000,
  },
} as const satisfies Record<CustomStreamingAuth["type"], CustomStreamingAuth>;

// Saved JSON is only shape-checked, so an auth object can arrive without the
// fields its type requires. Merging the type defaults keeps structured mode
// from rendering empty required inputs and persisting them unchanged.
const completeAuth = (auth: CustomStreamingAuth): CustomStreamingAuth => {
  switch (auth.type) {
    case "none":
    case "bearer":
      return auth;
    case "header":
      return { ...AUTH_DEFAULTS.header, ...auth };
    case "query":
      return { ...AUTH_DEFAULTS.query, ...auth };
    case "subprotocol":
      return { ...AUTH_DEFAULTS.subprotocol, ...auth };
    case "temporary-token":
      return { ...AUTH_DEFAULTS["temporary-token"], ...auth };
    default:
      return AUTH_DEFAULTS.bearer;
  }
};

type Keepalive = NonNullable<CustomWebSocketTranscriptionConfig["keepalive"]>;

const KEEPALIVE_DEFAULT_INTERVAL_MS = 30_000;

const defaultKeepalivePayload = (mode: Keepalive["mode"]): unknown =>
  mode === "text" ? "ping" : { type: "ping" };

// `text` keepalive carries a string payload; `ping` and `json` carry JSON.
// Reusing an incompatible payload would fail validation as soon as the mode
// changes, so fall back to a payload the new mode accepts.
const keepalivePayloadFor = (
  mode: Keepalive["mode"],
  current: unknown,
): unknown => {
  const carriedOver =
    current !== undefined && (mode !== "text" || typeof current === "string");
  return carriedOver ? current : defaultKeepalivePayload(mode);
};

const completeKeepalive = (
  keepalive: Partial<Keepalive> | null | undefined,
): CustomWebSocketTranscriptionConfig["keepalive"] => {
  if (!keepalive) return null;
  const mode = keepalive.mode ?? "ping";
  return {
    intervalMs: keepalive.intervalMs ?? KEEPALIVE_DEFAULT_INTERVAL_MS,
    mode,
    payload: keepalivePayloadFor(mode, keepalive.payload),
  };
};

const parse = (value: string): CustomWebSocketTranscriptionConfig | null => {
  try {
    const result: unknown = JSON.parse(value);
    if (!hasSafeEditorShape(result)) return null;
    const saved = result as Partial<CustomWebSocketTranscriptionConfig>;
    const defaults = DEFAULT_CUSTOM_WEBSOCKET_CONFIG();
    return {
      ...defaults,
      ...saved,
      auth: saved.auth ? completeAuth(saved.auth) : defaults.auth,
      reconnect: { ...defaults.reconnect, ...saved.reconnect },
      keepalive: completeKeepalive(saved.keepalive),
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
  defaultExpanded = false,
) => (
  <Accordion
    disableGutters
    key={title}
    defaultExpanded={defaultExpanded}
    sx={{
      width: "100%",
      minWidth: 0,
      backgroundColor: "transparent",
      backgroundImage: "none",
      boxShadow: "none !important",
      border: "0 !important",
      borderBottom: (theme) =>
        `1px solid ${theme.vars?.palette.divider ?? theme.palette.divider} !important`,
      borderRadius: "0 !important",
      "&::before": { display: "none" },
      "&:last-of-type": { borderBottom: 0 },
      "&.Mui-expanded": { margin: 0 },
    }}
  >
    <AccordionSummary
      expandIcon={<ChevronDown size={20} strokeWidth={1.9} />}
      sx={{
        minHeight: 52,
        px: 0,
        py: 0.5,
        "&.Mui-expanded": { minHeight: 52 },
        "& .MuiAccordionSummary-content": {
          my: 0.75,
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 2,
        },
        "& .MuiAccordionSummary-expandIconWrapper": { ml: 1 },
      }}
    >
      <Typography variant="body2" sx={{ flexShrink: 0, fontWeight: 600 }}>
        {format(title)}
      </Typography>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{
          minWidth: 0,
          textAlign: "right",
          display: { xs: "none", sm: "block" },
        }}
      >
        {format(description)}
      </Typography>
    </AccordionSummary>
    <AccordionDetails
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: "minmax(0, 1fr)",
          sm: "repeat(2, minmax(0, 1fr))",
        },
        gap: 1.5,
        px: 0,
        pt: 0.5,
        pb: 2.5,
      }}
    >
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
    text: Record<string, string>;
  }>({ json: {}, invalid: {}, text: {} });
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
      onBlur?: () => void;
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
            ...previous,
            json: { ...previous.json, [label]: raw },
            invalid: { ...previous.invalid, [label]: true },
          }));
          return;
        }
        setDrafts((previous) => ({
          ...previous,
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
      {section(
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
      )}
      {section(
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
                  return { ...previous, json, invalid };
                });
              }
              const auth = { ...AUTH_DEFAULTS[type] };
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
              <Alert severity="warning" sx={{ gridColumn: "1 / -1" }}>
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
              <Alert severity="info" sx={{ gridColumn: "1 / -1" }}>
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
          {input(
            KEYWORDS_LABEL,
            drafts.text[KEYWORDS_LABEL] ?? config.keywords.join(", "),
            (raw) => {
              setDrafts((previous) => ({
                ...previous,
                text: { ...previous.text, [KEYWORDS_LABEL]: raw },
              }));
              update((current) => ({
                ...current,
                keywords: raw
                  .split(",")
                  .map((word) => word.trim())
                  .filter(Boolean),
              }));
            },
            {
              onBlur: () =>
                setDrafts((previous) => {
                  const text = { ...previous.text };
                  delete text[KEYWORDS_LABEL];
                  return { ...previous, text };
                }),
            },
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
            <MenuItem value="binary">
              {format("Binary WebSocket frames")}
            </MenuItem>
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
      )}
      {section(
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
                  return { ...previous, json, invalid };
                });
              }
              update((current) => ({
                ...current,
                keepalive:
                  mode === "off"
                    ? null
                    : {
                        intervalMs:
                          current.keepalive?.intervalMs ??
                          KEEPALIVE_DEFAULT_INTERVAL_MS,
                        mode: mode as Keepalive["mode"],
                        payload: keepalivePayloadFor(
                          mode as Keepalive["mode"],
                          current.keepalive?.payload,
                        ),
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
  const [structuredJsonInvalid, setStructuredJsonInvalid] = useState(false);
  useEffect(() => {
    if (!config) setStructuredJsonInvalid(false);
    onInvalidJsonChange?.(!config || structuredJsonInvalid);
  }, [config, onInvalidJsonChange, structuredJsonInvalid]);

  return (
    <Box
      role={required ? "group" : undefined}
      aria-labelledby={required ? labelId : undefined}
      sx={{ display: "grid", gap: 1, minWidth: 0 }}
    >
      {required && (
        <Typography id={labelId} variant="body2" sx={{ fontWeight: 500 }}>
          {format("Streaming configuration (JSON)")}
          <Box component="span" aria-hidden="true">
            *
          </Box>
          <Box component="span" sx={visuallyHidden}>
            {format("Required")}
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
