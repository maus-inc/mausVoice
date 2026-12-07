/**
 * mausVoice Link v2 protocol contracts.
 *
 * This module is the TypeScript side of a cross-tested contract. The Kotlin
 * implementation in `apps/android` and the Rust host in
 * `apps/desktop/src-tauri/src/system/link` are tested against the same
 * `protocol/vectors.json`, so a field renamed on one side fails a test instead
 * of failing between two real devices.
 *
 * Canonical JSON: object keys sorted ascending, no insignificant whitespace,
 * UTF-8. `encodeMessage` emits canonical JSON and `decodeMessage` accepts it.
 */

export const LINK_PROTOCOL_VERSION = 2 as const;
export const LINK_SERVICE_TYPE = "_mausvoice._tcp" as const;
export const LINK_MAX_FRAME_BYTES = 1024 * 1024;
export const LINK_MAX_SYNC_BATCH_RECORDS = 200;
export const LINK_HEARTBEAT_INTERVAL_MS = 15_000;
export const LINK_PAIRING_WINDOW_MS = 120_000;
export const LINK_MAX_PAIRING_ATTEMPTS_PER_WINDOW = 5;

export const LINK_CAPABILITIES = [
  "dictation.control",
  "dictation.deliver",
  "settings.read",
  "settings.write",
  "history.read",
  "dictionary.manage",
  "styles.manage",
  "agent.control",
  "devices.manage",
  "sync",
] as const;

export type LinkCapability = (typeof LINK_CAPABILITIES)[number];

export const LINK_DEVICE_PLATFORMS = [
  "android",
  "windows",
  "macos",
  "linux",
] as const;

export const DICTATION_STATES = [
  "idle",
  "recording",
  "transcribing",
  "post_processing",
  "inserting",
  "done",
  "cancelled",
  "error",
] as const;

export const TEXT_ROUTES = ["focused", "clipboard"] as const;

export const LINK_ERROR_CODES = [
  "unauthorized",
  "forbidden",
  "not_found",
  "invalid_request",
  "unsupported_version",
  "rate_limited",
  "pairing_expired",
  "pairing_rejected",
  "certificate_mismatch",
  "replay_detected",
  "frame_too_large",
  "conflict",
  "internal",
] as const;

export type LinkErrorCode = (typeof LINK_ERROR_CODES)[number];

export const SYNC_GROUPS = [
  "profile",
  "preferences",
  "providers",
  "styles",
  "dictionary",
  "replacements",
  "history",
  "chat",
  "usage",
  "targets",
  "agent",
] as const;

export type SyncGroupId = (typeof SYNC_GROUPS)[number];

export type SyncPolicy = "lww" | "append_only";

export type LinkDevicePlatform = "android" | "windows" | "macos" | "linux";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type SyncRecord = {
  groupId: SyncGroupId;
  schemaVersion: number;
  id: string;
  originDeviceId: string;
  originSeq: number;
  updatedAt: string;
  deleted: boolean;
  deletionSeq: number | null;
  payload: JsonValue | null;
};

type Envelope<K extends string> = {
  protocolVersion: typeof LINK_PROTOCOL_VERSION;
  kind: K;
  messageId: string;
  sentAt: string;
};

export type PairRequest = Envelope<"pair.request"> & {
  clientDeviceId: string;
  clientDeviceName: string;
  clientPlatform: LinkDevicePlatform;
  clientNonce: string;
  proof: string;
  capabilities: LinkCapability[];
};

export type PairChallenge = Envelope<"pair.challenge"> & {
  serverDeviceId: string;
  serverDeviceName: string;
  serverPlatform: LinkDevicePlatform;
  serverNonce: string;
  tlsFingerprintSha256: string;
  expiresAt: string;
};

export type PairApprove = Envelope<"pair.approve"> & {
  deviceId: string;
  credentialId: string;
  credentialSecret: string;
  scopes: LinkCapability[];
  serverNonce: string;
  proof: string;
  expiresAt: string;
};

export type PairReject = Envelope<"pair.reject"> & {
  reason: LinkErrorCode;
  retryAfterMs: number;
};

export type SessionHello = Envelope<"session.hello"> & {
  sessionId: string;
  deviceId: string;
  credentialId: string;
  clientNonce: string;
  proof: string;
};

export type SessionWelcome = Envelope<"session.welcome"> & {
  sessionId: string;
  serverId: string;
  scopes: LinkCapability[];
  heartbeatIntervalMs: number;
};

export type SessionHeartbeat = Envelope<"session.heartbeat"> & {
  sessionId: string;
  sequence: number;
};

export type SessionBye = Envelope<"session.bye"> & {
  sessionId: string;
  reason: string;
};

export type DictationStart = Envelope<"dictation.start"> & {
  commandId: string;
  idempotencyKey: string;
};

export type DictationStateName =
  | "idle"
  | "recording"
  | "transcribing"
  | "post_processing"
  | "inserting"
  | "done"
  | "cancelled"
  | "error";

export type DictationState = Envelope<"dictation.state"> & {
  commandId: string;
  state: DictationStateName;
  sequence: number;
  interimText: string | null;
  finalText: string | null;
  errorCode: LinkErrorCode | null;
};

export type DictationCancel = Envelope<"dictation.cancel"> & {
  commandId: string;
  idempotencyKey: string;
};

export type TextDeliver = Envelope<"text.deliver"> & {
  eventId: string;
  idempotencyKey: string;
  text: string;
  route: "focused" | "clipboard";
  sequence: number;
};

export type TextAck = Envelope<"text.ack"> & {
  eventId: string;
  sequence: number;
  deliveredAt: string;
};

export type SettingsGet = Envelope<"settings.get"> & {
  requestId: string;
  keys: string[];
};

export type SettingsValue = Envelope<"settings.value"> & {
  requestId: string;
  values: Record<string, JsonPrimitive>;
};

export type SettingsUpdate = Envelope<"settings.update"> & {
  commandId: string;
  idempotencyKey: string;
  values: Record<string, JsonPrimitive>;
};

export type SyncPull = Envelope<"sync.pull"> & {
  requestId: string;
  groupId: SyncGroupId;
  cursor: string | null;
  limit: number;
};

export type SyncPush = Envelope<"sync.push"> & {
  batchId: string;
  idempotencyKey: string;
  groupId: SyncGroupId;
  records: SyncRecord[];
};

export type SyncAck = Envelope<"sync.ack"> & {
  batchId: string;
  applied: number;
  rejected: number;
  nextCursor: string | null;
};

export type DeviceRevoke = Envelope<"device.revoke"> & {
  commandId: string;
  deviceId: string;
};

export type LinkError = Envelope<"error"> & {
  code: LinkErrorCode;
  message: string;
  retryable: boolean;
  requestId: string | null;
};

export type LinkMessage =
  | PairRequest
  | PairChallenge
  | PairApprove
  | PairReject
  | SessionHello
  | SessionWelcome
  | SessionHeartbeat
  | SessionBye
  | DictationStart
  | DictationState
  | DictationCancel
  | TextDeliver
  | TextAck
  | SettingsGet
  | SettingsValue
  | SettingsUpdate
  | SyncPull
  | SyncPush
  | SyncAck
  | DeviceRevoke
  | LinkError;

export class LinkProtocolError extends Error {
  constructor(
    message: string,
    readonly code: LinkErrorCode = "invalid_request",
  ) {
    super(message);
    this.name = "LinkProtocolError";
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const compareCodeUnits = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0; // NOSONAR S2871: canonical JSON needs UTF-16 code unit order, not locale order.

export const canonicalize = (value: unknown): string => {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new LinkProtocolError("Canonical JSON rejects non-finite numbers.");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }
  if (isObject(value)) {
    const keys = Object.keys(value).sort(compareCodeUnits);
    const entries = keys.map(
      (key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`,
    );
    return `{${entries.join(",")}}`;
  }
  throw new LinkProtocolError(
    "Canonical JSON rejects undefined or non-JSON values.",
  );
};

const requireString = (obj: Record<string, unknown>, field: string): string => {
  const value = obj[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new LinkProtocolError(`Field '${field}' must be a non-empty string.`);
  }
  return value;
};

const requireNumber = (obj: Record<string, unknown>, field: string): number => {
  const value = obj[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new LinkProtocolError(`Field '${field}' must be a finite number.`);
  }
  return value;
};

const requireBoolean = (
  obj: Record<string, unknown>,
  field: string,
): boolean => {
  const value = obj[field];
  if (typeof value !== "boolean") {
    throw new LinkProtocolError(`Field '${field}' must be a boolean.`);
  }
  return value;
};

const requireArray = (
  obj: Record<string, unknown>,
  field: string,
): unknown[] => {
  const value = obj[field];
  if (!Array.isArray(value)) {
    throw new LinkProtocolError(`Field '${field}' must be an array.`);
  }
  return value;
};

const requireNullableString = (
  obj: Record<string, unknown>,
  field: string,
): string | null => {
  const value = obj[field];
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new LinkProtocolError(`Field '${field}' must be a string or null.`);
  }
  return value;
};

const requireOneOf = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T => {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new LinkProtocolError(`Field '${field}' has an unknown value.`);
  }
  return value as T;
};

const requireCapabilities = (
  obj: Record<string, unknown>,
  field: string,
): LinkCapability[] =>
  requireArray(obj, field).map((value, index) =>
    requireOneOf(value, LINK_CAPABILITIES, `${field}[${index}]`),
  );

const requireErrorCode = (value: unknown, field: string): LinkErrorCode => {
  if (
    typeof value !== "string" ||
    !LINK_ERROR_CODES.includes(value as LinkErrorCode)
  ) {
    throw new LinkProtocolError(`Field '${field}' is not a known error code.`);
  }
  return value as LinkErrorCode;
};

const requireGroup = (value: unknown): SyncGroupId => {
  if (
    typeof value !== "string" ||
    !SYNC_GROUPS.includes(value as SyncGroupId)
  ) {
    throw new LinkProtocolError(`Unknown sync group '${String(value)}'.`);
  }
  return value as SyncGroupId;
};

const requireJsonPrimitive = (value: unknown, field: string): JsonPrimitive => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  throw new LinkProtocolError(`Field '${field}' must be a JSON primitive.`);
};

const requireJsonPayload = (value: unknown): JsonValue => {
  if (value !== null && !isObject(value) && !Array.isArray(value)) {
    throw new LinkProtocolError("A sync record payload must be JSON or null.");
  }
  return value as JsonValue;
};

export const validateSyncRecord = (value: unknown): SyncRecord => {
  if (!isObject(value)) {
    throw new LinkProtocolError("A sync record must be an object.");
  }
  return {
    groupId: requireGroup(value.groupId),
    schemaVersion: requireNumber(value, "schemaVersion"),
    id: requireString(value, "id"),
    originDeviceId: requireString(value, "originDeviceId"),
    originSeq: requireNumber(value, "originSeq"),
    updatedAt: requireString(value, "updatedAt"),
    deleted: requireBoolean(value, "deleted"),
    deletionSeq:
      value.deletionSeq === null ? null : requireNumber(value, "deletionSeq"),
    payload: requireJsonPayload(value.payload),
  };
};

export const decodeMessage = (input: string | unknown): LinkMessage => {
  let parsed: unknown = input;
  if (typeof input === "string") {
    if (input.length > LINK_MAX_FRAME_BYTES) {
      throw new LinkProtocolError(
        "Frame exceeds the protocol limit.",
        "frame_too_large",
      );
    }
    try {
      parsed = JSON.parse(input);
    } catch {
      throw new LinkProtocolError("Frame is not valid JSON.");
    }
  }
  if (!isObject(parsed)) {
    throw new LinkProtocolError("A Link message must be a JSON object.");
  }
  if (parsed.protocolVersion !== LINK_PROTOCOL_VERSION) {
    throw new LinkProtocolError(
      `Unsupported protocol version '${String(parsed.protocolVersion)}'.`,
      "unsupported_version",
    );
  }
  const kind = requireString(parsed, "kind");
  requireString(parsed, "messageId");
  requireString(parsed, "sentAt");

  switch (kind) {
    case "pair.request":
      return {
        ...(parsed as PairRequest),
        clientDeviceId: requireString(parsed, "clientDeviceId"),
        clientDeviceName: requireString(parsed, "clientDeviceName"),
        clientPlatform: requireOneOf(
          parsed.clientPlatform,
          LINK_DEVICE_PLATFORMS,
          "clientPlatform",
        ),
        clientNonce: requireString(parsed, "clientNonce"),
        proof: requireString(parsed, "proof"),
        capabilities: requireCapabilities(parsed, "capabilities"),
      };
    case "pair.challenge":
      return {
        ...(parsed as PairChallenge),
        serverDeviceId: requireString(parsed, "serverDeviceId"),
        serverDeviceName: requireString(parsed, "serverDeviceName"),
        serverPlatform: requireOneOf(
          parsed.serverPlatform,
          LINK_DEVICE_PLATFORMS,
          "serverPlatform",
        ),
        serverNonce: requireString(parsed, "serverNonce"),
        tlsFingerprintSha256: requireString(parsed, "tlsFingerprintSha256"),
        expiresAt: requireString(parsed, "expiresAt"),
      };
    case "pair.approve":
      return {
        ...(parsed as PairApprove),
        deviceId: requireString(parsed, "deviceId"),
        credentialId: requireString(parsed, "credentialId"),
        credentialSecret: requireString(parsed, "credentialSecret"),
        scopes: requireCapabilities(parsed, "scopes"),
        serverNonce: requireString(parsed, "serverNonce"),
        proof: requireString(parsed, "proof"),
        expiresAt: requireString(parsed, "expiresAt"),
      };
    case "pair.reject":
      return {
        ...(parsed as PairReject),
        reason: requireErrorCode(parsed.reason, "reason"),
        retryAfterMs: requireNumber(parsed, "retryAfterMs"),
      };
    case "session.hello":
      return {
        ...(parsed as SessionHello),
        sessionId: requireString(parsed, "sessionId"),
        deviceId: requireString(parsed, "deviceId"),
        credentialId: requireString(parsed, "credentialId"),
        clientNonce: requireString(parsed, "clientNonce"),
        proof: requireString(parsed, "proof"),
      };
    case "session.welcome":
      return {
        ...(parsed as SessionWelcome),
        sessionId: requireString(parsed, "sessionId"),
        serverId: requireString(parsed, "serverId"),
        scopes: requireCapabilities(parsed, "scopes"),
        heartbeatIntervalMs: requireNumber(parsed, "heartbeatIntervalMs"),
      };
    case "session.heartbeat":
      return {
        ...(parsed as SessionHeartbeat),
        sessionId: requireString(parsed, "sessionId"),
        sequence: requireNumber(parsed, "sequence"),
      };
    case "session.bye":
      return {
        ...(parsed as SessionBye),
        sessionId: requireString(parsed, "sessionId"),
        reason: requireString(parsed, "reason"),
      };
    case "dictation.start":
      return {
        ...(parsed as DictationStart),
        commandId: requireString(parsed, "commandId"),
        idempotencyKey: requireString(parsed, "idempotencyKey"),
      };
    case "dictation.state":
      return {
        ...(parsed as DictationState),
        commandId: requireString(parsed, "commandId"),
        state: requireOneOf(parsed.state, DICTATION_STATES, "state"),
        sequence: requireNumber(parsed, "sequence"),
        interimText: requireNullableString(parsed, "interimText"),
        finalText: requireNullableString(parsed, "finalText"),
        errorCode:
          parsed.errorCode === null
            ? null
            : requireErrorCode(parsed.errorCode, "errorCode"),
      };
    case "dictation.cancel":
      return {
        ...(parsed as DictationCancel),
        commandId: requireString(parsed, "commandId"),
        idempotencyKey: requireString(parsed, "idempotencyKey"),
      };
    case "text.deliver":
      return {
        ...(parsed as TextDeliver),
        eventId: requireString(parsed, "eventId"),
        idempotencyKey: requireString(parsed, "idempotencyKey"),
        text: requireString(parsed, "text"),
        route: requireOneOf(parsed.route, TEXT_ROUTES, "route"),
        sequence: requireNumber(parsed, "sequence"),
      };
    case "text.ack":
      return {
        ...(parsed as TextAck),
        eventId: requireString(parsed, "eventId"),
        sequence: requireNumber(parsed, "sequence"),
        deliveredAt: requireString(parsed, "deliveredAt"),
      };
    case "settings.get":
      return {
        ...(parsed as SettingsGet),
        requestId: requireString(parsed, "requestId"),
        keys: requireArray(parsed, "keys").map((key, index) => {
          if (typeof key !== "string") {
            throw new LinkProtocolError(
              `Field 'keys[${index}]' must be a string.`,
            );
          }
          return key;
        }),
      };
    case "settings.value": {
      const values = parsed.values;
      if (!isObject(values)) {
        throw new LinkProtocolError("Field 'values' must be an object.");
      }
      return {
        ...(parsed as SettingsValue),
        requestId: requireString(parsed, "requestId"),
        values: Object.fromEntries(
          Object.entries(values).map(([key, value]) => [
            key,
            requireJsonPrimitive(value, `values.${key}`),
          ]),
        ),
      };
    }
    case "settings.update": {
      const values = parsed.values;
      if (!isObject(values)) {
        throw new LinkProtocolError("Field 'values' must be an object.");
      }
      return {
        ...(parsed as SettingsUpdate),
        commandId: requireString(parsed, "commandId"),
        idempotencyKey: requireString(parsed, "idempotencyKey"),
        values: Object.fromEntries(
          Object.entries(values).map(([key, value]) => [
            key,
            requireJsonPrimitive(value, `values.${key}`),
          ]),
        ),
      };
    }
    case "sync.pull":
      return {
        ...(parsed as SyncPull),
        requestId: requireString(parsed, "requestId"),
        groupId: requireGroup(parsed.groupId),
        cursor: requireNullableString(parsed, "cursor"),
        limit: requireNumber(parsed, "limit"),
      };
    case "sync.push": {
      const records = requireArray(parsed, "records");
      if (records.length > LINK_MAX_SYNC_BATCH_RECORDS) {
        throw new LinkProtocolError(
          "Sync batch exceeds the record limit.",
          "frame_too_large",
        );
      }
      return {
        ...(parsed as SyncPush),
        batchId: requireString(parsed, "batchId"),
        idempotencyKey: requireString(parsed, "idempotencyKey"),
        groupId: requireGroup(parsed.groupId),
        records: records.map(validateSyncRecord),
      };
    }
    case "sync.ack":
      return {
        ...(parsed as SyncAck),
        batchId: requireString(parsed, "batchId"),
        applied: requireNumber(parsed, "applied"),
        rejected: requireNumber(parsed, "rejected"),
        nextCursor: requireNullableString(parsed, "nextCursor"),
      };
    case "device.revoke":
      return {
        ...(parsed as DeviceRevoke),
        commandId: requireString(parsed, "commandId"),
        deviceId: requireString(parsed, "deviceId"),
      };
    case "error":
      return {
        ...(parsed as LinkError),
        code: requireErrorCode(parsed.code, "code"),
        message: requireString(parsed, "message"),
        retryable: requireBoolean(parsed, "retryable"),
        requestId: requireNullableString(parsed, "requestId"),
      };
    default:
      throw new LinkProtocolError(`Unknown message kind '${kind}'.`);
  }
};

export const encodeMessage = (message: LinkMessage): string => {
  const canonical = canonicalize(message);
  if (canonical.length > LINK_MAX_FRAME_BYTES) {
    throw new LinkProtocolError(
      "Frame exceeds the protocol limit.",
      "frame_too_large",
    );
  }
  return canonical;
};

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

export const computeHmacSha256Hex = async (
  key: string,
  message: string,
): Promise<string> => {
  const encoder = new TextEncoder();
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await globalThis.crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    encoder.encode(message),
  );
  return toHex(new Uint8Array(signature));
};

export const constantTimeEqualHex = (left: string, right: string): boolean => {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    diff |= (a.codePointAt(index) ?? 0) ^ (b.codePointAt(index) ?? 0);
  }
  return diff === 0;
};

export const pairingProofMessage = (input: {
  serverNonce: string;
  clientNonce: string;
  clientDeviceId: string;
  serverDeviceId: string;
}): string =>
  `mausvoice-link-pair-v2|${input.serverNonce}|${input.clientNonce}|${input.clientDeviceId}|${input.serverDeviceId}`;

export const pairingApprovalProofMessage = (input: {
  serverNonce: string;
  clientNonce: string;
  clientDeviceId: string;
  credentialId: string;
}): string =>
  `mausvoice-link-approve-v2|${input.serverNonce}|${input.clientNonce}|${input.clientDeviceId}|${input.credentialId}`;

export const sessionProofMessage = (input: {
  sessionId: string;
  deviceId: string;
  clientNonce: string;
}): string =>
  `mausvoice-link-session-v2|${input.sessionId}|${input.deviceId}|${input.clientNonce}`;

const compareFreshness = (a: SyncRecord, b: SyncRecord): number => {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? -1 : 1;
  if (a.originDeviceId !== b.originDeviceId) {
    return a.originDeviceId < b.originDeviceId ? -1 : 1;
  }
  return 0;
};

/**
 * Deterministic record resolution. Never consults the local clock, so clock
 * skew between devices cannot change the winner. Deleting wins a tie, which
 * makes resurrection require a strictly newer edit.
 */
const resolveAppendOnly = (
  existing: SyncRecord,
  incoming: SyncRecord,
): SyncRecord => {
  if (incoming.deleted && !existing.deleted) return incoming;
  if (existing.deleted && !incoming.deleted) return existing;
  if (existing.deleted && incoming.deleted) {
    return (incoming.deletionSeq ?? 0) > (existing.deletionSeq ?? 0)
      ? incoming
      : existing;
  }
  return existing;
};

const resolveLastWriteWins = (
  existing: SyncRecord,
  incoming: SyncRecord,
): SyncRecord => {
  const freshness = compareFreshness(existing, incoming);
  if (freshness !== 0) return freshness < 0 ? incoming : existing;
  if (existing.deleted !== incoming.deleted) {
    return existing.deleted ? existing : incoming;
  }
  if ((incoming.originSeq ?? 0) !== (existing.originSeq ?? 0)) {
    return (incoming.originSeq ?? 0) > (existing.originSeq ?? 0)
      ? incoming
      : existing;
  }
  return existing;
};

export const resolveSyncRecord = (
  existing: SyncRecord | null,
  incoming: SyncRecord,
  policy: SyncPolicy,
): SyncRecord => {
  if (existing === null || existing.id !== incoming.id) return incoming;
  return policy === "append_only"
    ? resolveAppendOnly(existing, incoming)
    : resolveLastWriteWins(existing, incoming);
};

/**
 * Bounded exponential reconnect backoff with symmetric jitter. `random` is
 * injectable so tests are deterministic.
 */
export const reconnectDelay = (
  attempt: number,
  random: () => number = Math.random,
): number => {
  const exponent = Math.max(0, Math.min(attempt, 16));
  const base = Math.min(500 * 2 ** exponent, 30_000);
  const jitter = (random() * 2 - 1) * 0.2;
  return Math.max(0, Math.round(base * (1 + jitter)));
};
