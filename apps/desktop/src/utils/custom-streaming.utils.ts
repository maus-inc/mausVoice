import type {
  CustomStreamingAuth,
  CustomWebSocketTranscriptionConfig,
  OpenAIRealtimeCompatibleConfig,
  StreamingJsonValue,
} from "@maus-inc/types";
import { secureFetch } from "./secure-fetch.utils";

const MAX_ENDPOINT_LENGTH = 2_048;
const MAX_JSON_BYTES = 64 * 1_024;
const MAX_QUERY_PARAMS = 32;
const MAX_HEADERS = 16;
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
const credentialSegment =
  /(?:^|[-_])(?:access[-_]?token|api[-_]?key|auth(?:orization)?|bearer|client[-_]?secret|credential|jwt|password|secret|token)(?:$|[-_])/i;
const isCredentialHeader = (name: string): boolean =>
  CREDENTIAL_HEADERS.has(name.toLowerCase()) || credentialSegment.test(name);
const isCredentialQueryKey = (name: string): boolean =>
  CREDENTIAL_QUERY_KEYS.has(name.toLowerCase()) || credentialSegment.test(name);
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

const addStringToBudget = (
  value: string,
  budget: { bytes: number },
): boolean => {
  if (value.length > MAX_JSON_BYTES - budget.bytes) return false;
  budget.bytes += new TextEncoder().encode(value).byteLength;
  return budget.bytes <= MAX_JSON_BYTES;
};

const walkJson = (
  value: unknown,
  depth: number,
  budget: { bytes: number },
): boolean => {
  if (depth > MAX_TEMPLATE_DEPTH) return false;
  if (typeof value === "string") return addStringToBudget(value, budget);
  if (value === null || typeof value === "boolean") {
    budget.bytes += 8;
    return budget.bytes <= MAX_JSON_BYTES;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) && ++budget.bytes <= MAX_JSON_BYTES;
  }
  if (Array.isArray(value)) {
    if (value.length > 512) return false;
    budget.bytes += value.length + 2;
    return (
      budget.bytes <= MAX_JSON_BYTES &&
      value.every((entry) => walkJson(entry, depth + 1, budget))
    );
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    if (entries.length > 512) return false;
    budget.bytes += entries.length + 2;
    return (
      budget.bytes <= MAX_JSON_BYTES &&
      entries.every(
        ([key, entry]) =>
          !FORBIDDEN_PATH_SEGMENTS.has(key) &&
          addStringToBudget(key, budget) &&
          walkJson(entry, depth + 1, budget),
      )
    );
  }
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

export const parseJsonPath = (path: string): string[] | null => {
  if (!path.trim()) return null;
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

const readBoundedJsonResponse = async (
  response: Response,
): Promise<unknown> => {
  const contentLength = response.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_JSON_BYTES) {
    throw new Error("Token endpoint response exceeded 64 KiB.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Token endpoint returned invalid JSON.");
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_JSON_BYTES) {
        await reader.cancel();
        throw new Error("Token endpoint response exceeded 64 KiB.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new Error("Token endpoint returned invalid JSON.");
  }
};

const validHttpsEndpoint = (endpoint: string): boolean => {
  if (!endpoint || endpoint.length > MAX_ENDPOINT_LENGTH) return false;
  try {
    const parsed = new URL(endpoint);
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash &&
      Boolean(parsed.hostname) &&
      parsed.searchParams.size <= MAX_QUERY_PARAMS &&
      ![...parsed.searchParams.keys()].some(isCredentialQueryKey)
    );
  } catch {
    return false;
  }
};

const validEndpoint = (endpoint: string): boolean => {
  if (!endpoint || endpoint.length > MAX_ENDPOINT_LENGTH) return false;
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    !parsed.hostname ||
    parsed.searchParams.size > MAX_QUERY_PARAMS ||
    [...parsed.searchParams.keys()].some((key) => isCredentialQueryKey(key))
  ) {
    return false;
  }
  if (parsed.protocol === "wss:") return true;
  return (
    parsed.protocol === "ws:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname.toLowerCase())
  );
};

const validAuth = (auth: CustomStreamingAuth): boolean => {
  switch (auth.type) {
    case "none":
    case "bearer":
      return true;
    case "header":
      return (
        /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(auth.headerName) &&
        !FORBIDDEN_HEADERS.has(auth.headerName.toLowerCase())
      );
    case "query":
      return /^[A-Za-z0-9_.~-]{1,128}$/.test(auth.parameterName);
    case "subprotocol":
      return (
        auth.protocolPrefix === undefined ||
        /^[!#$%&'*+.^_`|~0-9A-Za-z-]{0,96}$/.test(auth.protocolPrefix)
      );
    case "temporary-token":
      return (
        validHttpsEndpoint(auth.tokenUrl) &&
        Boolean(parseJsonPath(auth.tokenPath)) &&
        validJsonPayload(auth.tokenPayload) &&
        ["bearer", "header", "query", "subprotocol"].includes(
          auth.tokenTarget,
        ) &&
        Number.isInteger(auth.timeoutMs) &&
        auth.timeoutMs >= 1_000 &&
        auth.timeoutMs <= 60_000 &&
        (auth.tokenTarget !== "header" ||
          (/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(auth.headerName ?? "") &&
            !FORBIDDEN_HEADERS.has((auth.headerName ?? "").toLowerCase()))) &&
        (auth.tokenTarget !== "query" ||
          /^[A-Za-z0-9_.~-]{1,128}$/.test(auth.parameterName ?? "")) &&
        (auth.tokenTarget !== "subprotocol" ||
          auth.protocolPrefix === undefined ||
          /^[!#$%&'*+.^_`|~0-9A-Za-z-]{0,96}$/.test(auth.protocolPrefix))
      );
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

export const validateCustomWebSocketConfig = (input: unknown): string[] => {
  if (!isPlainObject(input) || input.protocol !== "custom-websocket") {
    return ["Choose the advanced custom WebSocket configuration type."];
  }
  const config = input as Partial<CustomWebSocketTranscriptionConfig>;
  const issues: string[] = [];
  if (!isWithinSerializedJsonLimit(config)) {
    issues.push("Configuration must not exceed 64 KiB or 12 nested levels.");
  }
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
  if (!config.auth || !validAuth(config.auth)) {
    issues.push(
      "Choose a supported authentication method and valid field name.",
    );
  }
  if (!validStringMap(config.queryParams, MAX_QUERY_PARAMS, 2_048)) {
    issues.push(
      "Use at most 32 query parameters, each no longer than 2,048 characters.",
    );
  } else if (Object.keys(config.queryParams).some(isCredentialQueryKey)) {
    issues.push(
      "Configure authentication query parameters through the Authentication section.",
    );
  }
  if (!validStringMap(config.headers, MAX_HEADERS, 2_048)) {
    issues.push(
      "Use at most 16 custom headers, each no longer than 2,048 characters.",
    );
  }
  for (const key of Object.keys(config.headers ?? {})) {
    const normalized = key.toLowerCase();
    if (FORBIDDEN_HEADERS.has(normalized)) {
      issues.push(`The ${key} header is managed by the WebSocket transport.`);
    } else if (
      isCredentialHeader(normalized) &&
      !(
        config.auth?.type === "header" &&
        config.auth.headerName.toLowerCase() === normalized
      )
    ) {
      issues.push(
        `Configure ${key} through the Authentication section so its value uses the encrypted API-key field.`,
      );
    }
  }
  if (
    !Number.isInteger(config.connectionTimeoutMs) ||
    (config.connectionTimeoutMs ?? 0) < 1_000 ||
    (config.connectionTimeoutMs ?? 0) > 60_000
  ) {
    issues.push("Connection timeout must be between 1,000 and 60,000 ms.");
  }
  if (
    !config.reconnect ||
    !Number.isInteger(config.reconnect.maxAttempts) ||
    config.reconnect.maxAttempts < 0 ||
    config.reconnect.maxAttempts > 5 ||
    !Number.isInteger(config.reconnect.delayMs) ||
    config.reconnect.delayMs < 100 ||
    config.reconnect.delayMs > 10_000
  ) {
    issues.push(
      "Reconnect attempts must be 0 to 5 and delay must be 100 to 10,000 ms.",
    );
  }
  if (
    config.keepalive &&
    (!Number.isInteger(config.keepalive.intervalMs) ||
      config.keepalive.intervalMs < 5_000 ||
      config.keepalive.intervalMs > 300_000 ||
      !["ping", "text", "json"].includes(config.keepalive.mode) ||
      !validJsonPayload(config.keepalive.payload) ||
      (config.keepalive.mode === "text" &&
        typeof config.keepalive.payload !== "string"))
  ) {
    issues.push(
      "Keepalive requires a valid ping, text, or JSON message and a 5,000 to 300,000 ms interval.",
    );
  }
  if (typeof config.model !== "string" || config.model.length > 256)
    issues.push("Model must be at most 256 characters.");
  if (
    !Number.isInteger(config.sampleRate) ||
    (config.sampleRate ?? 0) < 8_000 ||
    (config.sampleRate ?? 0) > 48_000
  )
    issues.push("Sample rate must be between 8,000 and 48,000 Hz.");
  if (typeof config.language !== "string" || config.language.length > 64)
    issues.push("Language must be at most 64 characters.");
  if (typeof config.prompt !== "string" || config.prompt.length > 4_096)
    issues.push("Prompt must be at most 4,096 characters.");
  if (
    !Array.isArray(config.keywords) ||
    config.keywords.length > 100 ||
    config.keywords.some(
      (keyword) => typeof keyword !== "string" || keyword.length > 128,
    )
  )
    issues.push(
      "Use at most 100 keywords, each no longer than 128 characters.",
    );
  const audio = config.audio;
  if (
    !audio ||
    !["binary", "base64-json"].includes(audio.mode) ||
    !["pcm_s16le", "wav_pcm16"].includes(audio.encoding) ||
    !Number.isInteger(audio.chunkDurationMs) ||
    audio.chunkDurationMs < 20 ||
    audio.chunkDurationMs > 1_000
  ) {
    issues.push(
      "Audio must use binary or base64 JSON with PCM16 (raw or WAV) chunks of 20 to 1,000 ms.",
    );
  }
  if (
    audio?.mode === "base64-json" &&
    (!audio.jsonType ||
      audio.jsonType.length > 128 ||
      !parseJsonPath(audio.jsonAudioPath))
  ) {
    issues.push(
      "Base64 JSON audio needs a message type and a safe field path.",
    );
  }
  if (
    !config.initialization ||
    !validJsonPayload(config.initialization.payload)
  ) {
    issues.push(
      "Initialization must be valid JSON no larger than 64 KiB and 12 levels deep, and must not contain credentials.",
    );
  }
  const mapping = config.transcriptMapping;
  if (
    !mapping ||
    !parseJsonPath(mapping.eventTypePath) ||
    !parseJsonPath(mapping.finalTextPath) ||
    !parseJsonPath(mapping.errorMessagePath) ||
    (mapping.interimTextPath && !parseJsonPath(mapping.interimTextPath)) ||
    (mapping.segmentIdPath && !parseJsonPath(mapping.segmentIdPath)) ||
    (mapping.timestampPath && !parseJsonPath(mapping.timestampPath)) ||
    !["append", "replace"].includes(mapping.finalMode)
  ) {
    issues.push(
      "Transcript mapping contains an invalid field path or final-text mode.",
    );
  }
  for (const name of [
    mapping?.readyEventValue,
    mapping?.interimEventValue,
    mapping?.finalEventValue,
    mapping?.completionEventValue,
    mapping?.errorEventValue,
  ]) {
    if (typeof name !== "string" || name.length > 128)
      issues.push("Event names must be no longer than 128 characters.");
  }
  const finalizationCompletionEvent =
    typeof config.finalization?.completionEventValue === "string"
      ? config.finalization.completionEventValue.trim()
      : "";
  const mappingCompletionEvent =
    typeof mapping?.completionEventValue === "string"
      ? mapping.completionEventValue.trim()
      : "";
  if (
    !config.finalization ||
    !validJsonPayload(config.finalization.payload) ||
    !Number.isInteger(config.finalization.timeoutMs) ||
    config.finalization.timeoutMs < 1_000 ||
    config.finalization.timeoutMs > 120_000 ||
    typeof config.finalization.completionEventValue !== "string" ||
    config.finalization.completionEventValue.length > 128 ||
    (config.finalization.payload === null &&
      !finalizationCompletionEvent &&
      !mappingCompletionEvent)
  ) {
    issues.push(
      "Finalization needs a JSON message or completion event and a 1,000 to 120,000 ms timeout.",
    );
  }
  const templateValues: unknown[] = [
    ...Object.values(config.queryParams ?? {}),
    ...Object.values(config.headers ?? {}),
    config.initialization?.payload,
    config.finalization?.payload,
    config.keepalive?.payload,
    config.auth?.type === "temporary-token" ? config.auth.tokenPayload : null,
  ];
  if (templateValues.some((value) => !templatesAreValid(value))) {
    issues.push(
      "Unsupported template variable in custom streaming configuration.",
    );
  }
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

export const renderStreamingTemplate = (
  value: string,
  context: StreamingTemplateContext,
): string => {
  if (!validateTemplate(value))
    throw new Error("Unsupported template variable.");
  return value.replace(/\{\{([^{}]+)\}\}/g, (_match, name: string) => {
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
  });
};

const renderJson = (
  value: StreamingJsonValue,
  context: StreamingTemplateContext,
): StreamingJsonValue => {
  if (typeof value === "string") return renderStreamingTemplate(value, context);
  if (Array.isArray(value))
    return value.map((entry) => renderJson(entry, context));
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        renderJson(entry as StreamingJsonValue, context),
      ]),
    );
  }
  return value as StreamingJsonValue;
};

export const renderStreamingJson = (
  value: StreamingJsonValue,
  context: StreamingTemplateContext,
): StreamingJsonValue => renderJson(value, context);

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
  const secret = apiKey.trim();
  if (!secret) throw new Error("Enter an API key for token issuance.");
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }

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
    auth.timeoutMs,
  );
  try {
    const payload = renderStreamingJson(auth.tokenPayload, context);
    const response = await fetcher(auth.tokenUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect: "error",
    });
    if (!response.ok) {
      throw new Error(`Token endpoint returned HTTP ${response.status}.`);
    }
    const responseBody = await readBoundedJsonResponse(response);
    const token = getJsonPath(responseBody, auth.tokenPath);
    if (typeof token !== "string" || !token.trim() || token.length > 4_096) {
      throw new Error(
        "Token endpoint response did not contain a usable token.",
      );
    }
    const websocketAuth: CustomStreamingAuth =
      auth.tokenTarget === "bearer"
        ? { type: "bearer" }
        : auth.tokenTarget === "header"
          ? { type: "header", headerName: auth.headerName ?? "X-API-Key" }
          : auth.tokenTarget === "query"
            ? { type: "query", parameterName: auth.parameterName ?? "token" }
            : { type: "subprotocol", protocolPrefix: auth.protocolPrefix };
    return buildCustomWebSocketConnectArgs(
      { ...config, auth: websocketAuth },
      token,
      context,
    );
  } catch (error) {
    if (controller.signal.aborted) {
      const reason = controller.signal.reason;
      if (reason instanceof DOMException && reason.name === "TimeoutError") {
        throw new Error("Short-lived token request timed out.");
      }
      throw new Error("Short-lived token request was canceled.");
    }
    if (error instanceof Error && error.message.startsWith("Token endpoint")) {
      throw error;
    }
    throw new Error("Short-lived token could not be obtained.");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortFromParent);
  }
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

const toWavPcm16 = (samples: Float32Array, sampleRate: number): Uint8Array => {
  const pcm = toPcm16(samples);
  const bytes = new Uint8Array(44 + pcm.length);
  const view = new DataView(bytes.buffer);
  const write = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1)
      view.setUint8(offset + index, text.charCodeAt(index));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + pcm.length, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, pcm.length, true);
  bytes.set(pcm, 44);
  return bytes;
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8_192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8_192));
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
      ? toWavPcm16(samples, sampleRate)
      : toPcm16(samples);
  if (config.mode === "binary") return audio;
  const message: Record<string, unknown> = { type: config.jsonType };
  const path = parseJsonPath(config.jsonAudioPath);
  if (!path) throw new Error("Base64 audio path is invalid.");
  let target = message;
  for (const key of path.slice(0, -1)) {
    const next: Record<string, unknown> = {};
    target[key] = next;
    target = next;
  }
  target[path[path.length - 1]!] = toBase64(audio);
  return JSON.stringify(message);
};
