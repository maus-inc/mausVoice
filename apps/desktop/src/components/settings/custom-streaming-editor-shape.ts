// Shape validation for a persisted custom WebSocket streaming configuration.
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

export const hasSafeEditorShape = (value: unknown): boolean =>
  isRecord(value) &&
  value.protocol === "custom-websocket" &&
  hasValidPrimitiveFields(value) &&
  hasValidCollections(value) &&
  hasValidConnectionOptions(value) &&
  hasValidAudioOptions(value) &&
  hasValidTranscriptOptions(value);
