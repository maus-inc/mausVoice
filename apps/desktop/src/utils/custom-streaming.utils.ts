import type {
  CustomStreamingAuth,
  CustomWebSocketTranscriptionConfig,
  OpenAIRealtimeCompatibleConfig,
} from "@maus-inc/types";
import { buildWaveFile } from "./audio.utils";
import { secureFetch } from "./secure-fetch.utils";
import { isSecureFetchDestinationAllowed } from "./secure-fetch-allowed-hosts.utils";
import { FINALIZATION_BOUNDS } from "../sessions/finalization-bounds";

const MAX_ENDPOINT_LENGTH = 2_048;
const MAX_JSON_BYTES = 64 * 1_024;
const MAX_QUERY_PARAMS = 32;
const MAX_HEADERS = 16;
// Bound sparse array output generated from user-configured audio JSON paths.
const MAX_AUDIO_JSON_ARRAY_INDEX = 1_024;
const MAX_TEMPLATE_DEPTH = 12;
const PATH_SEGMENT = /^[A-Za-z_$][\w$]*$|^\d+$/;
const FORBIDDEN_PATH_SEGMENTS = new Set([
  "__proto__",
  "prototype",
  "constructor",
]);
const FORBIDDEN_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "origin",
  "sec-websocket-accept",
  "sec-websocket-extensions",
  "sec-websocket-key",
  "sec-websocket-protocol",
  "sec-websocket-version",
  "upgrade",
]);
const CREDENTIAL_HEADERS = new Set([
  "api-key",
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "x-auth-token",
  "x-goog-api-key",
]);
const CREDENTIAL_QUERY_KEYS = new Set([
  "access_token",
  "api_key",
  "apikey",
  "auth",
  "authorization",
  "jwt",
  "key",
  "token",
]);
const CREDENTIAL_SEGMENTS = new Set([
  "apikey",
  "auth",
  "authorization",
  "bearer",
  "cookie",
  "credential",
  "hmac",
  "jwt",
  "key",
  "pass",
  "passwd",
  "passphrase",
  "password",
  "pwd",
  "secret",
  "sig",
  "signature",
  "token",
]);
const CREDENTIAL_SEGMENT_PAIRS = new Set([
  "access-key",
  "access-token",
  "api-key",
  "client-secret",
]);
const hasCredentialSegment = (name: string): boolean => {
  const normalized = name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  const segments = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  return (
    segments.some((segment) => CREDENTIAL_SEGMENTS.has(segment)) ||
    segments.some((segment, index) =>
      CREDENTIAL_SEGMENT_PAIRS.has(`${segment}-${segments[index + 1] ?? ""}`),
    )
  );
};
const isCredentialHeader = (name: string): boolean =>
  CREDENTIAL_HEADERS.has(name.toLowerCase()) || hasCredentialSegment(name);
const isCredentialQueryKey = (name: string): boolean =>
  CREDENTIAL_QUERY_KEYS.has(name.toLowerCase()) || hasCredentialSegment(name);

// The key-name checks stop a credential from being stored under an
// authentication-shaped name. These catch the other half: a secret pasted into
// an ordinary header or query value. The static configuration is stored without
// the API-key encryption, so a value that looks like a token must be refused
// here instead of being persisted in plaintext.
const CREDENTIAL_VALUE_PREFIXES = [
  "sk-",
  "sk_live_",
  "sk_test_",
  "ghp_",
  "gho_",
  "ghs_",
  "github_pat_",
  "xoxb-",
  "xoxp-",
  "AKIA",
  "AIza",
  "-----BEGIN",
  "Bearer ",
  "Basic ",
];
const looksLikeCredentialValue = (value: string): boolean => {
  const trimmed = value.trim();
  return CREDENTIAL_VALUE_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
};
const TEMPLATE_VARIABLES = new Set([
  "model",
  "language",
  "sampleRate",
  "encoding",
  "prompt",
  "keywords",
  "sessionId",
]);

export type StreamingTemplateContext = {
  model: string;
  language: string;
  sampleRate: number;
  encoding: string;
  prompt: string;
  keywords: string[];
  sessionId: string;
};

export type CustomWebSocketConnectArgs = {
  url: string;
  headers: Record<string, string>;
};

export const DEFAULT_CUSTOM_WEBSOCKET_CONFIG = (
  displayName = "Custom streaming provider",
): CustomWebSocketTranscriptionConfig => ({
  protocol: "custom-websocket",
  displayName,
  endpointUrl: "wss://",
  queryParams: {},
  headers: {},
  auth: { type: "bearer" },
  connectionTimeoutMs: 10_000,
  reconnect: { maxAttempts: 0, delayMs: 500 },
  keepalive: null,
  model: "",
  sampleRate: 16_000,
  language: "auto",
  prompt: "",
  keywords: [],
  audio: {
    mode: "binary",
    encoding: "pcm_s16le",
    chunkDurationMs: 100,
    jsonType: "audio",
    jsonAudioPath: "audio",
  },
  initialization: { payload: {} },
  transcriptMapping: {
    eventTypePath: "type",
    readyEventValue: "ready",
    interimEventValue: "partial",
    interimTextPath: "text",
    finalEventValue: "final",
    finalTextPath: "text",
    finalMode: "append",
    segmentIdPath: "",
    timestampPath: "",
    completionEventValue: "done",
    errorEventValue: "error",
    errorMessagePath: "message",
  },
  finalization: {
    payload: { type: "stop" },
    completionEventValue: "done",
    timeoutMs: 10_000,
  },
});

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const addSerializedValueToBudget = (
  serialized: string,
  budget: { bytes: number },
): boolean => {
  const bytes = new TextEncoder().encode(serialized).byteLength;
  if (bytes > MAX_JSON_BYTES - budget.bytes) return false;
  budget.bytes += bytes;
  return true;
};

const walkJsonArray = (
  entries: unknown[],
  depth: number,
  budget: { bytes: number },
): boolean => {
  if (entries.length > 512) return false;
  if (!addSerializedValueToBudget("[]", budget)) return false;
  for (let index = 0; index < entries.length; index += 1) {
    if (index > 0 && !addSerializedValueToBudget(",", budget)) return false;
    if (!walkJson(entries[index], depth + 1, budget)) return false;
  }
  return true;
};

const walkJsonObjectEntry = (
  key: string,
  value: unknown,
  index: number,
  depth: number,
  budget: { bytes: number },
): boolean => {
  if (index > 0 && !addSerializedValueToBudget(",", budget)) return false;
  if (FORBIDDEN_PATH_SEGMENTS.has(key)) return false;
  if (!addSerializedValueToBudget(JSON.stringify(key), budget)) return false;
  if (!addSerializedValueToBudget(":", budget)) return false;
  return walkJson(value, depth + 1, budget);
};

const walkJsonObject = (
  value: Record<string, unknown>,
  depth: number,
  budget: { bytes: number },
): boolean => {
  const entries = Object.entries(value);
  if (entries.length > 512 || !addSerializedValueToBudget("{}", budget))
    return false;
  return entries.every(([key, entry], index) =>
    walkJsonObjectEntry(key, entry, index, depth, budget),
  );
};

const walkJsonPrimitive = (
  value: string | number | boolean | null,
  budget: { bytes: number },
): boolean => {
  if (typeof value === "number" && !Number.isFinite(value)) return false;
  const serialized = JSON.stringify(value);
  return (
    typeof serialized === "string" &&
    addSerializedValueToBudget(serialized, budget)
  );
};

const walkJson = (
  value: unknown,
  depth: number,
  budget: { bytes: number },
): boolean => {
  if (depth > MAX_TEMPLATE_DEPTH) return false;
  if (
    typeof value === "string" ||
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return walkJsonPrimitive(value, budget);
  }
  if (Array.isArray(value)) return walkJsonArray(value, depth, budget);
  if (isPlainObject(value)) return walkJsonObject(value, depth, budget);
  return false;
};

const hasCredentialField = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(hasCredentialField);
  if (!isPlainObject(value)) return false;
  return Object.entries(value).some(([key, nested]) => {
    const normalized = key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
    return (
      isCredentialHeader(normalized) ||
      isCredentialQueryKey(normalized.replaceAll("-", "_")) ||
      hasCredentialField(nested)
    );
  });
};

const isWithinSerializedJsonLimit = (value: unknown): boolean => {
  const budget = { bytes: 0 };
  if (!walkJson(value, 0, budget)) return false;
  try {
    const serialized = JSON.stringify(value);
    return (
      typeof serialized === "string" &&
      new TextEncoder().encode(serialized).byteLength <= MAX_JSON_BYTES
    );
  } catch {
    return false;
  }
};

const validJsonPayload = (value: unknown): boolean =>
  isWithinSerializedJsonLimit(value) && !hasCredentialField(value);

export const parseJsonPath = (path: unknown): string[] | null => {
  if (typeof path !== "string" || !path.trim()) return null;
  const segments = path.split(".");
  if (
    segments.length > 12 ||
    segments.some(
      (segment) =>
        !segment ||
        !PATH_SEGMENT.test(segment) ||
        FORBIDDEN_PATH_SEGMENTS.has(segment),
    )
  ) {
    return null;
  }
  return segments;
};

const parseAudioJsonPath = (path: unknown): string[] | null => {
  const segments = parseJsonPath(path);
  if (!segments || segments[0] === "type") return null;
  if (
    segments.slice(1).some((segment) => {
      if (!/^\d+$/.test(segment)) return false;
      const index = Number(segment);
      return !Number.isSafeInteger(index) || index > MAX_AUDIO_JSON_ARRAY_INDEX;
    })
  ) {
    return null;
  }
  return segments;
};

export const getJsonPath = (value: unknown, path: string): unknown => {
  const segments = parseJsonPath(path);
  if (!segments) return undefined;
  let current: unknown = value;
  for (const segment of segments) {
    if (Array.isArray(current) && /^\d+$/.test(segment)) {
      current = current[Number(segment)];
    } else if (isPlainObject(current)) {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
};

const cancelResponseBody = (response: Response): void => {
  try {
    // Native fetch implementations may not settle cancellation while a body
    // read is stalled. Cleanup is best-effort and must not outlive the request
    // deadline or delay reporting an already-known response error.
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // A consumed or already-aborted response has nothing left to release.
  }
};

const readAbortableChunk = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> => {
  if (signal.aborted) throw signal.reason;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        onAbort = () => {
          void reader.cancel(signal.reason).catch(() => undefined);
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
};

const readBoundedChunks = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<{ chunks: Uint8Array[]; byteLength: number }> => {
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await readAbortableChunk(reader, signal);
      if (signal.aborted) throw signal.reason;
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_JSON_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error("Token endpoint response exceeded 64 KiB.");
      }
      chunks.push(value);
    }
    return { chunks, byteLength };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // A pending native read may still be settling after cancellation.
    }
  }
};

const joinResponseChunks = (
  chunks: Uint8Array[],
  byteLength: number,
): Uint8Array => {
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

export const readBoundedJsonResponse = async (
  response: Response,
  signal?: AbortSignal,
): Promise<unknown> => {
  const abortSignal = signal ?? new AbortController().signal;
  const contentLength = response.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_JSON_BYTES) {
    cancelResponseBody(response);
    throw new Error("Token endpoint response exceeded 64 KiB.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Token endpoint returned invalid JSON.");
  const { chunks, byteLength } = await readBoundedChunks(reader, abortSignal);
  const body = new TextDecoder().decode(joinResponseChunks(chunks, byteLength));
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error("Token endpoint returned invalid JSON.");
  }
};

const hasSafeEndpointComponents = (parsed: URL): boolean =>
  !parsed.username &&
  !parsed.password &&
  !parsed.hash &&
  Boolean(parsed.hostname) &&
  parsed.searchParams.size <= MAX_QUERY_PARAMS &&
  ![...parsed.searchParams.keys()].some(isCredentialQueryKey);

const parseEndpoint = (endpoint: string): URL | null => {
  if (!endpoint || endpoint.length > MAX_ENDPOINT_LENGTH) return null;
  try {
    return new URL(endpoint);
  } catch {
    return null;
  }
};

const validHttpsEndpoint = (endpoint: string): boolean => {
  const parsed = parseEndpoint(endpoint);
  return Boolean(
    parsed &&
    hasSafeEndpointComponents(parsed) &&
    isSecureFetchDestinationAllowed(parsed),
  );
};

const validEndpoint = (endpoint: string): boolean => {
  const parsed = parseEndpoint(endpoint);
  if (!parsed || !hasSafeEndpointComponents(parsed)) return false;
  if (parsed.protocol === "wss:") return true;
  return (
    parsed.protocol === "ws:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname.toLowerCase())
  );
};

const validHeaderName = (name: string): boolean =>
  /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(name) &&
  !FORBIDDEN_HEADERS.has(name.toLowerCase());

const validQueryName = (name: string): boolean =>
  /^[A-Za-z0-9_.~-]{1,128}$/.test(name);

const validSubprotocolPrefix = (prefix: string | undefined): boolean =>
  prefix === undefined || /^[!#$%&'*+.^_`|~0-9A-Za-z-]{0,96}$/.test(prefix);

type TemporaryTokenAuth = Extract<
  CustomStreamingAuth,
  { type: "temporary-token" }
>;

const validTokenTarget = (auth: TemporaryTokenAuth): boolean => {
  switch (auth.tokenTarget) {
    case "bearer":
      return true;
    case "header":
      return validHeaderName(auth.headerName ?? "");
    case "query":
      return validQueryName(auth.parameterName ?? "");
    case "subprotocol":
      return validSubprotocolPrefix(auth.protocolPrefix);
  }
};

const validTemporaryTokenAuth = (auth: TemporaryTokenAuth): boolean =>
  validHttpsEndpoint(auth.tokenUrl) &&
  Boolean(parseJsonPath(auth.tokenPath)) &&
  validJsonPayload(auth.tokenPayload) &&
  Number.isInteger(auth.timeoutMs) &&
  auth.timeoutMs >= 1_000 &&
  auth.timeoutMs <= 60_000 &&
  validTokenTarget(auth);

const validAuth = (auth: CustomStreamingAuth): boolean => {
  switch (auth.type) {
    case "none":
    case "bearer":
      return true;
    case "header":
      return validHeaderName(auth.headerName);
    case "query":
      return validQueryName(auth.parameterName);
    case "subprotocol":
      return validSubprotocolPrefix(auth.protocolPrefix);
    case "temporary-token":
      return validTemporaryTokenAuth(auth);
  }
};

const validStringMap = (
  value: unknown,
  maxEntries: number,
  maxValueLength: number,
): value is Record<string, string> =>
  isPlainObject(value) &&
  Object.keys(value).length <= maxEntries &&
  Object.entries(value).every(
    ([key, entry]) =>
      key.length > 0 &&
      key.length <= 128 &&
      typeof entry === "string" &&
      entry.length <= maxValueLength,
  );

type PartialCustomWebSocketConfig = Partial<CustomWebSocketTranscriptionConfig>;

const validateIdentity = (
  config: PartialCustomWebSocketConfig,
  issues: string[],
): void => {
  if (
    typeof config.displayName !== "string" ||
    !config.displayName.trim() ||
    config.displayName.length > 80
  ) {
    issues.push("Enter a provider name of 1 to 80 characters.");
  }
  if (
    typeof config.endpointUrl !== "string" ||
    !validEndpoint(config.endpointUrl)
  ) {
    issues.push(
      "Use a valid wss:// endpoint. ws:// is allowed only for localhost.",
    );
  }
};

const validateQueryParams = (
  config: PartialCustomWebSocketConfig,
  issues: string[],
): void => {
  if (!validStringMap(config.queryParams, MAX_QUERY_PARAMS, 2_048)) {
    issues.push(
      "Use at most 32 query parameters, each no longer than 2,048 characters.",
    );
    return;
  }
  if (Object.keys(config.queryParams).some(isCredentialQueryKey)) {
    issues.push(
      "Configure authentication query parameters through the Authentication section.",
    );
  }
  if (Object.values(config.queryParams).some(looksLikeCredentialValue)) {
    issues.push(
      "A query parameter value looks like a credential. Configure it through the Authentication section.",
    );
  }
};

const validateHeader = (key: string): string | null => {
  const normalized = key.toLowerCase();
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(key)) {
    return `The ${key} header name must contain only HTTP token characters.`;
  }
  if (FORBIDDEN_HEADERS.has(normalized)) {
    return `The ${key} header is managed by the WebSocket transport.`;
  }
  if (isCredentialHeader(key)) {
    return `Configure ${key} through the Authentication section so its value uses the encrypted API-key field.`;
  }
  return null;
};

const isValidHeaderValue = (value: string): boolean =>
  [...value].every((character) => {
    const codePoint = character.codePointAt(0)!;
    return (
      codePoint <= 0xff &&
      (codePoint === 0x09 || codePoint >= 0x20) &&
      codePoint !== 0x7f
    );
  });

const authQueryParameterName = (
  auth: PartialCustomWebSocketConfig["auth"],
): string | undefined => {
  if (auth?.type === "query") return auth.parameterName;
  if (auth?.type === "temporary-token" && auth.tokenTarget === "query")
    return auth.parameterName;
  return undefined;
};

const endpointHasQueryParameter = (
  endpointUrl: PartialCustomWebSocketConfig["endpointUrl"],
  parameterName: string,
): boolean => {
  if (typeof endpointUrl !== "string") return false;
  return Boolean(parseEndpoint(endpointUrl)?.searchParams.has(parameterName));
};

const validateAuthQueryTarget = (
  config: PartialCustomWebSocketConfig,
  issues: string[],
): void => {
  const parameterName = authQueryParameterName(config.auth);
  if (!parameterName || !validQueryName(parameterName)) return;
  if (
    endpointHasQueryParameter(config.endpointUrl, parameterName) ||
    Object.hasOwn(config.queryParams ?? {}, parameterName)
  ) {
    issues.push(
      "The authentication query parameter must be unique and cannot replace an endpoint parameter.",
    );
  }
};

const validateHeaders = (
  config: PartialCustomWebSocketConfig,
  issues: string[],
): void => {
  if (!validStringMap(config.headers, MAX_HEADERS, 2_048)) {
    issues.push(
      "Use at most 16 custom headers, each no longer than 2,048 characters.",
    );
    return;
  }
  for (const [key, value] of Object.entries(config.headers)) {
    const nameIssue = validateHeader(key);
    if (nameIssue) issues.push(nameIssue);
    if (!isValidHeaderValue(value)) {
      issues.push(`The ${key} header value contains unsupported characters.`);
    }
    if (looksLikeCredentialValue(value)) {
      issues.push(
        `The ${key} header value looks like a credential. Configure it through the Authentication section.`,
      );
    }
  }
};

const isValidReconnect = (
  reconnect: CustomWebSocketTranscriptionConfig["reconnect"] | undefined,
): boolean =>
  Boolean(
    reconnect &&
    Number.isInteger(reconnect.maxAttempts) &&
    reconnect.maxAttempts >= 0 &&
    reconnect.maxAttempts <= 5 &&
    Number.isInteger(reconnect.delayMs) &&
    reconnect.delayMs >= 100 &&
    reconnect.delayMs <= 10_000,
  );

const isValidKeepalive = (
  keepalive: CustomWebSocketTranscriptionConfig["keepalive"] | undefined,
): boolean =>
  !keepalive ||
  (Number.isInteger(keepalive.intervalMs) &&
    keepalive.intervalMs >= 5_000 &&
    keepalive.intervalMs <= 300_000 &&
    ["ping", "text", "json"].includes(keepalive.mode) &&
    validJsonPayload(keepalive.payload) &&
    (keepalive.mode !== "text" || typeof keepalive.payload === "string"));

const isValidConnectionTimeout = (timeout: number | undefined): boolean =>
  Number.isInteger(timeout) &&
  (timeout ?? 0) >= 1_000 &&
  (timeout ?? 0) <= 60_000;

const validateConnectionSettings = (
  config: PartialCustomWebSocketConfig,
  issues: string[],
): void => {
  if (!config.auth || !validAuth(config.auth)) {
    issues.push(
      config.auth?.type === "temporary-token" &&
        !validHttpsEndpoint(config.auth.tokenUrl)
        ? "The token URL must be HTTPS on a host in mausVoice's approved network policy. Use a supported provider's token endpoint."
        : "Choose a supported authentication method and valid field name.",
    );
  }
  validateQueryParams(config, issues);
  validateAuthQueryTarget(config, issues);
  validateHeaders(config, issues);
  if (!isValidConnectionTimeout(config.connectionTimeoutMs)) {
    issues.push("Connection timeout must be between 1,000 and 60,000 ms.");
  }
  if (!isValidReconnect(config.reconnect)) {
    issues.push(
      "Reconnect attempts must be 0 to 5 and delay must be 100 to 10,000 ms.",
    );
  }
  if (!isValidKeepalive(config.keepalive)) {
    issues.push(
      "Keepalive requires a valid ping, text, or JSON message and a 5,000 to 300,000 ms interval.",
    );
  }
};

const hasValidKeywords = (keywords: unknown): boolean =>
  Array.isArray(keywords) &&
  keywords.length <= 100 &&
  keywords.every(
    (keyword) => typeof keyword === "string" && keyword.length <= 128,
  );

const validateModelTextFields = (
  config: PartialCustomWebSocketConfig,
  issues: string[],
): void => {
  if (typeof config.model !== "string" || config.model.length > 256)
    issues.push("Model must be at most 256 characters.");
  if (typeof config.language !== "string" || config.language.length > 64)
    issues.push("Language must be at most 64 characters.");
  if (typeof config.prompt !== "string" || config.prompt.length > 4_096)
    issues.push("Prompt must be at most 4,096 characters.");
};

const validateModelOptions = (
  config: PartialCustomWebSocketConfig,
  issues: string[],
): void => {
  validateModelTextFields(config, issues);
  if (
    !Number.isInteger(config.sampleRate) ||
    (config.sampleRate ?? 0) < 8_000 ||
    (config.sampleRate ?? 0) > 48_000
  ) {
    issues.push("Sample rate must be between 8,000 and 48,000 Hz.");
  }
  if (!hasValidKeywords(config.keywords)) {
    issues.push(
      "Use at most 100 keywords, each no longer than 128 characters.",
    );
  }
};

const isValidAudio = (
  audio: CustomWebSocketTranscriptionConfig["audio"] | undefined,
): boolean =>
  Boolean(
    audio &&
    ["binary", "base64-json"].includes(audio.mode) &&
    ["pcm_s16le", "wav_pcm16"].includes(audio.encoding) &&
    Number.isInteger(audio.chunkDurationMs) &&
    audio.chunkDurationMs >= 20 &&
    audio.chunkDurationMs <= 1_000,
  );

const validateAudio = (
  config: PartialCustomWebSocketConfig,
  issues: string[],
): void => {
  const audio = config.audio;
  if (!isValidAudio(audio)) {
    issues.push(
      "Audio must use binary or base64 JSON with PCM16 (raw or WAV) chunks of 20 to 1,000 ms.",
    );
  }
  if (
    audio?.mode === "base64-json" &&
    (typeof audio.jsonType !== "string" ||
      !audio.jsonType.trim() ||
      audio.jsonType.length > 128 ||
      !parseAudioJsonPath(audio.jsonAudioPath))
  ) {
    issues.push(
      "Base64 JSON audio needs a message type and a safe field path.",
    );
  }
};

const hasValidOptionalTranscriptPaths = (
  mapping: CustomWebSocketTranscriptionConfig["transcriptMapping"],
): boolean =>
  Boolean(
    (!mapping.interimTextPath || parseJsonPath(mapping.interimTextPath)) &&
    (!mapping.segmentIdPath || parseJsonPath(mapping.segmentIdPath)) &&
    (!mapping.timestampPath || parseJsonPath(mapping.timestampPath)),
  );

const isValidTranscriptMapping = (
  mapping: CustomWebSocketTranscriptionConfig["transcriptMapping"] | undefined,
): boolean =>
  Boolean(
    mapping &&
    parseJsonPath(mapping.eventTypePath) &&
    parseJsonPath(mapping.finalTextPath) &&
    parseJsonPath(mapping.errorMessagePath) &&
    hasValidOptionalTranscriptPaths(mapping) &&
    ["append", "replace"].includes(mapping.finalMode),
  );

const isValidOptionalEventName = (name: unknown): boolean =>
  typeof name === "string" &&
  name.length <= 128 &&
  (name.length === 0 || Boolean(name.trim()));

const hasRequiredFinalEventName = (name: unknown): name is string =>
  typeof name === "string" && name.trim().length > 0;

const transcriptEventNamesAreValid = (
  mapping: CustomWebSocketTranscriptionConfig["transcriptMapping"] | undefined,
): boolean =>
  [
    mapping?.readyEventValue,
    mapping?.interimEventValue,
    mapping?.finalEventValue,
    mapping?.completionEventValue,
    mapping?.errorEventValue,
  ].every(isValidOptionalEventName);

const validateTranscriptEventNames = (
  mapping: CustomWebSocketTranscriptionConfig["transcriptMapping"] | undefined,
  issues: string[],
): void => {
  if (!hasRequiredFinalEventName(mapping?.finalEventValue)) {
    issues.push("Final transcript event name cannot be empty.");
  }
  if (!transcriptEventNamesAreValid(mapping)) {
    issues.push(
      "Event names must be empty or contain non-whitespace text up to 128 characters.",
    );
  }
};

const validateTranscriptMapping = (
  mapping: CustomWebSocketTranscriptionConfig["transcriptMapping"] | undefined,
  issues: string[],
): void => {
  if (!isValidTranscriptMapping(mapping)) {
    issues.push(
      "Transcript mapping contains an invalid field path or final-text mode.",
    );
  }
  validateTranscriptEventNames(mapping, issues);
};

const hasValidFinalizationTimeout = (timeout: number): boolean =>
  Number.isInteger(timeout) &&
  timeout >= 1_000 &&
  timeout <= FINALIZATION_BOUNDS.customWebSocketCompletionMs;

const hasFinalizationCompletionEvent = (
  finalization: CustomWebSocketTranscriptionConfig["finalization"],
  mapping: CustomWebSocketTranscriptionConfig["transcriptMapping"] | undefined,
): boolean =>
  finalization.payload !== null ||
  Boolean(
    finalization.completionEventValue.trim() ||
    mapping?.completionEventValue?.trim(),
  );

const isValidFinalization = (
  finalization: CustomWebSocketTranscriptionConfig["finalization"] | undefined,
  mapping: CustomWebSocketTranscriptionConfig["transcriptMapping"] | undefined,
): boolean =>
  Boolean(
    finalization &&
    validJsonPayload(finalization.payload) &&
    hasValidFinalizationTimeout(finalization.timeoutMs) &&
    typeof finalization.completionEventValue === "string" &&
    finalization.completionEventValue.length <= 128 &&
    hasFinalizationCompletionEvent(finalization, mapping),
  );

const validateFinalization = (
  finalization: CustomWebSocketTranscriptionConfig["finalization"] | undefined,
  mapping: CustomWebSocketTranscriptionConfig["transcriptMapping"] | undefined,
  issues: string[],
): void => {
  if (!isValidFinalization(finalization, mapping)) {
    issues.push(
      "Finalization needs a JSON message or completion event and a 1,000 to 70,000 ms timeout.",
    );
  }
};

const validateTemplateValues = (
  config: PartialCustomWebSocketConfig,
  issues: string[],
): void => {
  const values: unknown[] = [
    ...Object.values(config.queryParams ?? {}),
    ...Object.values(config.headers ?? {}),
    config.initialization?.payload,
    config.finalization?.payload,
    config.keepalive?.payload,
    config.auth?.type === "temporary-token" ? config.auth.tokenPayload : null,
  ];
  if (values.some((value) => !templatesAreValid(value))) {
    issues.push(
      "Unsupported template variable in custom streaming configuration.",
    );
  }
};

export const validateCustomWebSocketConfig = (input: unknown): string[] => {
  if (!isPlainObject(input) || input.protocol !== "custom-websocket") {
    return ["Choose the advanced custom WebSocket configuration type."];
  }
  const config = input as PartialCustomWebSocketConfig;
  const issues: string[] = [];
  if (!isWithinSerializedJsonLimit(config)) {
    issues.push("Configuration must not exceed 64 KiB or 12 nested levels.");
  }
  validateIdentity(config, issues);
  validateConnectionSettings(config, issues);
  validateModelOptions(config, issues);
  validateAudio(config, issues);
  if (
    !config.initialization ||
    !validJsonPayload(config.initialization.payload)
  ) {
    issues.push(
      "Initialization must be valid JSON no larger than 64 KiB and 12 levels deep, and must not contain credentials.",
    );
  }
  validateTranscriptMapping(config.transcriptMapping, issues);
  validateFinalization(config.finalization, config.transcriptMapping, issues);
  validateTemplateValues(config, issues);
  return [...new Set(issues)];
};

const validateTemplate = (value: string): boolean => {
  let valid = true;
  value.replace(/\{\{([^{}]+)\}\}/g, (_match, name: string) => {
    if (!TEMPLATE_VARIABLES.has(name)) valid = false;
    return "";
  });
  return valid && !/[{}]/.test(value.replace(/\{\{[^{}]+\}\}/g, ""));
};

const templatesAreValid = (value: unknown): boolean => {
  if (typeof value === "string") return validateTemplate(value);
  if (Array.isArray(value)) return value.every(templatesAreValid);
  if (isPlainObject(value))
    return Object.values(value).every(templatesAreValid);
  return true;
};

const MAX_RENDERED_JSON_BYTES = 256 * 1_024;
const TEMPLATE_VARIABLE = /\{\{([^{}]+)\}\}/g;

const templateValue = (
  name: string,
  context: StreamingTemplateContext,
): string => {
  switch (name) {
    case "model":
      return context.model;
    case "language":
      return context.language;
    case "sampleRate":
      return String(context.sampleRate);
    case "encoding":
      return context.encoding;
    case "prompt":
      return context.prompt;
    case "keywords":
      return context.keywords.join(", ");
    case "sessionId":
      return context.sessionId;
    default:
      throw new Error("Unsupported template variable.");
  }
};

const addRenderedStringSize = (
  value: string,
  context: StreamingTemplateContext,
  budget: { bytes: number },
): boolean => {
  if (!validateTemplate(value)) return false;
  let cursor = 0;
  let bytes = 2; // JSON quotes around the rendered string.
  for (const match of value.matchAll(TEMPLATE_VARIABLE)) {
    const index = match.index ?? 0;
    const literal = value.slice(cursor, index);
    const replacement = templateValue(match[1]!, context);
    bytes += new TextEncoder().encode(
      JSON.stringify(literal).slice(1, -1),
    ).byteLength;
    bytes += new TextEncoder().encode(
      JSON.stringify(replacement).slice(1, -1),
    ).byteLength;
    if (bytes > MAX_RENDERED_JSON_BYTES - budget.bytes) return false;
    cursor = index + match[0].length;
  }
  const trailing = value.slice(cursor);
  bytes += new TextEncoder().encode(
    JSON.stringify(trailing).slice(1, -1),
  ).byteLength;
  if (bytes > MAX_RENDERED_JSON_BYTES - budget.bytes) return false;
  budget.bytes += bytes;
  return true;
};

const addRenderedBytes = (
  bytes: number,
  budget: { bytes: number },
): boolean => {
  if (bytes > MAX_RENDERED_JSON_BYTES - budget.bytes) return false;
  budget.bytes += bytes;
  return true;
};

const measureRenderedPrimitive = (
  value: null | boolean | number,
  budget: { bytes: number },
): boolean => {
  const serialized = JSON.stringify(value);
  return addRenderedBytes(
    new TextEncoder().encode(serialized ?? "").byteLength,
    budget,
  );
};

const measureRenderedArray = (
  entries: unknown[],
  context: StreamingTemplateContext,
  budget: { bytes: number },
): boolean => {
  const punctuation = entries.length === 0 ? 2 : entries.length + 1;
  return (
    addRenderedBytes(punctuation, budget) &&
    entries.every((entry) => measureRenderedJson(entry, context, budget))
  );
};

const measureRenderedObjectEntry = (
  key: string,
  entry: unknown,
  index: number,
  context: StreamingTemplateContext,
  budget: { bytes: number },
): boolean => {
  const commaBytes = index === 0 ? 0 : 1;
  const keyBytes = new TextEncoder().encode(JSON.stringify(key)).byteLength + 1;
  return (
    addRenderedBytes(commaBytes + keyBytes, budget) &&
    measureRenderedJson(entry, context, budget)
  );
};

const measureRenderedObject = (
  value: Record<string, unknown>,
  context: StreamingTemplateContext,
  budget: { bytes: number },
): boolean =>
  addRenderedBytes(2, budget) &&
  Object.entries(value).every(([key, entry], index) =>
    measureRenderedObjectEntry(key, entry, index, context, budget),
  );

const measureRenderedJson = (
  value: unknown,
  context: StreamingTemplateContext,
  budget: { bytes: number },
): boolean => {
  if (typeof value === "string")
    return addRenderedStringSize(value, context, budget);
  if (value === null || typeof value === "boolean" || typeof value === "number")
    return measureRenderedPrimitive(value, budget);
  if (Array.isArray(value)) return measureRenderedArray(value, context, budget);
  if (isPlainObject(value))
    return measureRenderedObject(value, context, budget);
  return false;
};

export const renderStreamingTemplate = (
  value: string,
  context: StreamingTemplateContext,
): string => {
  const budget = { bytes: 0 };
  if (!addRenderedStringSize(value, context, budget)) {
    throw new Error(
      "Rendered initialization exceeds the 256 KiB WebSocket message limit.",
    );
  }
  return value.replace(TEMPLATE_VARIABLE, (_match, name: string) =>
    templateValue(name, context),
  );
};

const renderJson = (
  value: unknown,
  context: StreamingTemplateContext,
): unknown => {
  if (typeof value === "string") return renderStreamingTemplate(value, context);
  if (Array.isArray(value))
    return value.map((entry) => renderJson(entry, context));
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        renderJson(entry as unknown, context),
      ]),
    );
  }
  return value as unknown;
};

export const renderStreamingJson = (
  value: unknown,
  context: StreamingTemplateContext,
): unknown => {
  if (!measureRenderedJson(value, context, { bytes: 0 })) {
    throw new Error(
      "Rendered initialization exceeds the 256 KiB WebSocket message limit.",
    );
  }
  return renderJson(value, context);
};

/** An empty object or null means the provider has no initialization frame. */
export const shouldSendCustomInitialization = (payload: unknown): boolean =>
  payload !== null &&
  !(isPlainObject(payload) && Object.keys(payload).length === 0);

export const buildCustomWebSocketConnectArgs = (
  config: CustomWebSocketTranscriptionConfig,
  apiKey: string,
  context: StreamingTemplateContext,
): CustomWebSocketConnectArgs => {
  const issues = validateCustomWebSocketConfig(config);
  if (issues.length) throw new Error(issues[0]);
  const url = new URL(config.endpointUrl);
  for (const [name, value] of Object.entries(config.queryParams)) {
    url.searchParams.set(name, renderStreamingTemplate(value, context));
  }
  const headers = Object.fromEntries(
    Object.entries(config.headers).map(([name, value]) => [
      name,
      renderStreamingTemplate(value, context),
    ]),
  );
  const setHeader = (name: string, value: string) => {
    for (const existing of Object.keys(headers)) {
      if (existing.toLowerCase() === name.toLowerCase())
        delete headers[existing];
    }
    headers[name] = value;
  };
  const secret = apiKey.trim();
  if (config.auth.type !== "none" && !secret) {
    throw new Error("Enter an API key for the selected authentication method.");
  }
  switch (config.auth.type) {
    case "none":
      break;
    case "bearer":
      setHeader("Authorization", `Bearer ${secret}`);
      break;
    case "header":
      setHeader(config.auth.headerName, secret);
      break;
    case "query":
      if (url.searchParams.has(config.auth.parameterName)) {
        throw new Error("The authentication query parameter must be unique.");
      }
      url.searchParams.set(config.auth.parameterName, secret);
      break;
    case "subprotocol": {
      const protocol = `${config.auth.protocolPrefix ?? ""}${secret}`;
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,255}$/.test(protocol)) {
        throw new Error(
          "The API key cannot be used as a WebSocket subprotocol.",
        );
      }
      setHeader("Sec-WebSocket-Protocol", protocol);
      break;
    }
    case "temporary-token":
      throw new Error(
        "Resolve the short-lived token exchange before opening the WebSocket.",
      );
  }
  return { url: url.toString(), headers };
};

const tokenAuthFromTarget = (
  auth: TemporaryTokenAuth,
): Exclude<CustomStreamingAuth, TemporaryTokenAuth> => {
  switch (auth.tokenTarget) {
    case "bearer":
      return { type: "bearer" };
    case "header":
      return { type: "header", headerName: auth.headerName ?? "X-API-Key" };
    case "query":
      return { type: "query", parameterName: auth.parameterName ?? "token" };
    case "subprotocol":
      return { type: "subprotocol", protocolPrefix: auth.protocolPrefix };
  }
};

type TokenRequestControl = {
  controller: AbortController;
  cleanup: () => void;
};

const createTokenRequestControl = (
  timeoutMs: number,
  signal?: AbortSignal,
): TokenRequestControl => {
  const controller = new AbortController();
  const abortFromParent = () =>
    controller.abort(
      signal?.reason ?? new DOMException("Aborted", "AbortError"),
    );
  signal?.addEventListener("abort", abortFromParent, { once: true });
  const timeout = setTimeout(
    () =>
      controller.abort(
        new DOMException("Token request timed out", "TimeoutError"),
      ),
    timeoutMs,
  );
  return {
    controller,
    cleanup: () => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abortFromParent);
    },
  };
};

const fetchTemporaryToken = async (
  auth: TemporaryTokenAuth,
  secret: string,
  context: StreamingTemplateContext,
  fetcher: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<string> => {
  const payload = renderStreamingJson(auth.tokenPayload, context);
  const response = await fetcher(auth.tokenUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal,
    redirect: "error",
  });
  if (!response.ok) {
    cancelResponseBody(response);
    throw new Error(`Token endpoint returned HTTP ${response.status}.`);
  }
  const responseBody = await readBoundedJsonResponse(response, signal);
  const token = getJsonPath(responseBody, auth.tokenPath);
  if (typeof token !== "string" || !token.trim() || token.length > 4_096) {
    throw new Error("Token endpoint response did not contain a usable token.");
  }
  return token;
};

const throwTokenRequestFailure = (error: unknown): never => {
  if (error instanceof Error && error.message.startsWith("Token endpoint")) {
    throw error;
  }
  throw new Error("Short-lived token could not be obtained.");
};

const requestTemporaryToken = async (
  auth: TemporaryTokenAuth,
  apiKey: string,
  context: StreamingTemplateContext,
  fetcher: typeof globalThis.fetch,
  signal?: AbortSignal,
): Promise<string> => {
  const secret = apiKey.trim();
  if (!secret) throw new Error("Enter an API key for token issuance.");
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  const control = createTokenRequestControl(auth.timeoutMs, signal);
  try {
    return await fetchTemporaryToken(
      auth,
      secret,
      context,
      fetcher,
      control.controller.signal,
    );
  } catch (error) {
    if (!control.controller.signal.aborted)
      return throwTokenRequestFailure(error);
    const reason = control.controller.signal.reason;
    if (reason instanceof DOMException && reason.name === "TimeoutError") {
      throw new Error("Short-lived token request timed out.");
    }
    throw new Error("Short-lived token request was canceled.");
  } finally {
    control.cleanup();
  }
};

export const resolveCustomWebSocketConnectArgs = async (
  config: CustomWebSocketTranscriptionConfig,
  apiKey: string,
  context: StreamingTemplateContext,
  fetcher: typeof globalThis.fetch = secureFetch,
  signal?: AbortSignal,
): Promise<CustomWebSocketConnectArgs> => {
  const issues = validateCustomWebSocketConfig(config);
  if (issues.length) throw new Error(issues[0]);
  const auth = config.auth;
  if (auth.type !== "temporary-token") {
    return buildCustomWebSocketConnectArgs(config, apiKey, context);
  }
  const token = await requestTemporaryToken(
    auth,
    apiKey,
    context,
    fetcher,
    signal,
  );
  return buildCustomWebSocketConnectArgs(
    { ...config, auth: tokenAuthFromTarget(auth) },
    token,
    context,
  );
};

export const buildOpenAIRealtimeConnectArgs = (
  config: OpenAIRealtimeCompatibleConfig,
  apiKey: string,
  context: StreamingTemplateContext,
): CustomWebSocketConnectArgs => {
  if (
    config.protocol !== "openai-realtime" ||
    typeof config.model !== "string" ||
    !config.model.trim() ||
    config.model.length > 256 ||
    config.sampleRate !== 24_000 ||
    (config.language?.length ?? 0) > 64 ||
    (config.prompt?.length ?? 0) > 4_096 ||
    (config.keywords?.length ?? 0) > 100 ||
    config.keywords?.some((keyword) => keyword.length > 128)
  ) {
    throw new Error("OpenAI Realtime-compatible settings are invalid.");
  }
  const base = DEFAULT_CUSTOM_WEBSOCKET_CONFIG(
    "OpenAI Realtime-compatible endpoint",
  );
  return buildCustomWebSocketConnectArgs(
    {
      ...base,
      endpointUrl: config.endpointUrl,
      queryParams: {
        model: "{{model}}",
        ...config.queryParams,
      },
      auth: config.auth,
      connectionTimeoutMs: config.connectionTimeoutMs,
      model: config.model,
      sampleRate: config.sampleRate,
      language: config.language ?? "auto",
      prompt: config.prompt ?? "",
      keywords: config.keywords ?? [],
    },
    apiKey,
    context,
  );
};

const toPcm16 = (samples: Float32Array): Uint8Array => {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
    view.setInt16(
      index * 2,
      sample < 0 ? sample * 0x8000 : sample * 0x7fff,
      true,
    );
  }
  return bytes;
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8_192) {
    binary += String.fromCodePoint(...bytes.subarray(offset, offset + 8_192));
  }
  return btoa(binary);
};

export const encodeCustomAudioChunk = (
  samples: Float32Array,
  sampleRate: number,
  config: CustomWebSocketTranscriptionConfig["audio"],
): Uint8Array | string => {
  const audio =
    config.encoding === "wav_pcm16"
      ? new Uint8Array(buildWaveFile(samples, sampleRate))
      : toPcm16(samples);
  if (config.mode === "binary") return audio;
  const message: Record<string, unknown> = { type: config.jsonType };
  const path = parseAudioJsonPath(config.jsonAudioPath);
  if (!path) throw new Error("Base64 audio path is invalid.");
  let target: Record<string, unknown> | unknown[] = message;
  for (let index = 0; index < path.length - 1; index += 1) {
    const key = path[index]!;
    const nextSegment = path[index + 1]!;
    const next: Record<string, unknown> | unknown[] = /^\d+$/.test(nextSegment)
      ? []
      : {};
    if (Array.isArray(target)) target[Number(key)] = next;
    else target[key] = next;
    target = next;
  }
  const finalKey = path.at(-1)!;
  if (Array.isArray(target)) target[Number(finalKey)] = toBase64(audio);
  else target[finalKey] = toBase64(audio);
  return JSON.stringify(message);
};
