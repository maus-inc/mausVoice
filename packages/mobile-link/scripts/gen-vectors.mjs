// Generates protocol/vectors.json, the single source of truth that the
// TypeScript, Kotlin and Rust implementations are all tested against.
//
// Canonical JSON rules: object keys sorted by UTF-16 code unit order, no
// insignificant whitespace, numbers without a trailing .0, booleans and null
// literal. Both the TypeScript and the Kotlin codecs must reproduce the
// `canonical` string exactly, which is what proves the two hand-written
// representations agree on the wire.

import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0); // NOSONAR S2871: canonical JSON needs UTF-16 code unit order, not locale order.

export const canonicalize = (value) => {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }
  const keys = Object.keys(value).sort(compareCodeUnits);
  const entries = keys.map(
    (key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`,
  );
  return `{${entries.join(",")}}`;
};

const hmacHex = (key, message) =>
  createHmac("sha256", Buffer.from(key, "utf8"))
    .update(message, "utf8")
    .digest("hex");

const envelope = (kind, messageId, extra) => ({
  protocolVersion: 2,
  kind,
  messageId,
  sentAt: "2026-12-07T10:00:00.000Z",
  ...extra,
});

const messages = [
  envelope("pair.request", "m-1", {
    clientDeviceId: "android-7f3a",
    clientDeviceName: "Pixel 9",
    clientPlatform: "android",
    clientNonce: "5b1f0c9e2a",
    proof: "9f2c",
    capabilities: ["dictation.control", "sync"],
  }),
  envelope("pair.challenge", "m-2", {
    serverDeviceId: "desktop-1",
    serverDeviceName: "Studio Mac",
    serverPlatform: "macos",
    serverNonce: "c0ffee",
    tlsFingerprintSha256: "AB:CD:EF:01",
    expiresAt: "2026-12-07T10:02:00.000Z",
  }),
  envelope("pair.approve", "m-3", {
    deviceId: "android-7f3a",
    credentialId: "cred-1",
    credentialSecret: "c2VjcmV0",
    scopes: ["dictation.control", "sync"],
    serverNonce: "c0ffee",
    proof: "1a2b",
    expiresAt: "2026-12-07T10:02:00.000Z",
  }),
  envelope("pair.reject", "m-4", {
    reason: "pairing_expired",
    retryAfterMs: 30000,
  }),
  envelope("session.hello", "m-5", {
    sessionId: "s-1",
    deviceId: "android-7f3a",
    credentialId: "cred-1",
    clientNonce: "a1b2c3",
    proof: "deadbeef",
  }),
  envelope("session.welcome", "m-6", {
    sessionId: "s-1",
    serverId: "desktop-1",
    scopes: ["dictation.control", "sync"],
    heartbeatIntervalMs: 15000,
  }),
  envelope("session.heartbeat", "m-7", { sessionId: "s-1", sequence: 4 }),
  envelope("dictation.start", "m-8", {
    commandId: "cmd-1",
    idempotencyKey: "idem-1",
  }),
  envelope("dictation.state", "m-9", {
    commandId: "cmd-1",
    state: "transcribing",
    sequence: 2,
    interimText: "hello wor",
    finalText: null,
    errorCode: null,
  }),
  envelope("dictation.cancel", "m-10", {
    commandId: "cmd-2",
    idempotencyKey: "idem-2",
  }),
  envelope("text.deliver", "m-11", {
    eventId: "evt-1",
    idempotencyKey: "idem-3",
    text: "Ship it.",
    route: "focused",
    sequence: 1,
  }),
  envelope("text.ack", "m-12", {
    eventId: "evt-1",
    sequence: 1,
    deliveredAt: "2026-12-07T10:00:01.000Z",
  }),
  envelope("settings.get", "m-13", {
    requestId: "req-1",
    keys: ["insertion_method", "language_switch_enabled"],
  }),
  envelope("settings.value", "m-14", {
    requestId: "req-1",
    values: { insertion_method: "type", language_switch_enabled: true },
  }),
  envelope("settings.update", "m-15", {
    commandId: "cmd-3",
    idempotencyKey: "idem-4",
    values: { insertion_method: "paste" },
  }),
  envelope("sync.pull", "m-16", {
    requestId: "req-2",
    groupId: "dictionary",
    cursor: null,
    limit: 200,
  }),
  envelope("sync.push", "m-17", {
    batchId: "batch-1",
    idempotencyKey: "idem-5",
    groupId: "dictionary",
    records: [
      {
        groupId: "dictionary",
        schemaVersion: 1,
        id: "term-1",
        originDeviceId: "android-7f3a",
        originSeq: 3,
        updatedAt: "2026-12-07T09:00:00.000Z",
        deleted: false,
        deletionSeq: null,
        payload: {
          source: "kubernetes",
          destination: "Kubernetes",
          isReplacement: false,
          sortOrder: 1,
        },
      },
    ],
  }),
  envelope("sync.ack", "m-18", {
    batchId: "batch-1",
    applied: 1,
    rejected: 0,
    nextCursor: "cursor-2",
  }),
  envelope("device.revoke", "m-19", {
    commandId: "cmd-4",
    deviceId: "android-7f3a",
  }),
  envelope("error", "m-20", {
    code: "unauthorized",
    message: "Credential rejected.",
    retryable: false,
    requestId: "req-2",
  }),
];

const messageVectors = messages.map((object, index) => ({
  name: object.kind + (index === 0 ? "" : `-${index + 1}`),
  object,
  canonical: canonicalize(object),
}));

const pairingVectors = [
  {
    name: "pair-request-proof",
    pin: "483920",
    message: "mausvoice-link-pair-v2|c0ffee|5b1f0c9e2a|android-7f3a|desktop-1",
  },
  {
    name: "pair-approve-proof",
    pin: "483920",
    message: "mausvoice-link-approve-v2|c0ffee|5b1f0c9e2a|android-7f3a|cred-1",
  },
  {
    name: "session-hello-proof",
    pin: "credential-secret-value",
    message: "mausvoice-link-session-v2|s-1|android-7f3a|a1b2c3",
  },
].map((v) => ({ ...v, hmacSha256Hex: hmacHex(v.pin, v.message) }));

const rec = (over) => ({
  groupId: "dictionary",
  schemaVersion: 1,
  id: "term-1",
  originDeviceId: "android-7f3a",
  originSeq: 1,
  updatedAt: "2026-12-07T09:00:00.000Z",
  deleted: false,
  deletionSeq: null,
  payload: {
    source: "a",
    destination: "b",
    isReplacement: false,
    sortOrder: 1,
  },
  ...over,
});

const syncVectors = [
  {
    name: "newer-timestamp-wins",
    policy: "lww",
    existing: rec({
      updatedAt: "2026-12-07T09:00:00.000Z",
      originSeq: 1,
      payload: {
        source: "a",
        destination: "old",
        isReplacement: false,
        sortOrder: 1,
      },
    }),
    incoming: rec({
      updatedAt: "2026-12-07T09:05:00.000Z",
      originSeq: 2,
      payload: {
        source: "a",
        destination: "new",
        isReplacement: false,
        sortOrder: 1,
      },
    }),
  },
  {
    name: "equal-timestamp-origin-tiebreak",
    policy: "lww",
    existing: rec({
      originDeviceId: "android-7f3a",
      updatedAt: "2026-12-07T09:00:00.000Z",
    }),
    incoming: rec({
      originDeviceId: "desktop-1",
      updatedAt: "2026-12-07T09:00:00.000Z",
      payload: {
        source: "a",
        destination: "desktop",
        isReplacement: false,
        sortOrder: 1,
      },
    }),
  },
  {
    name: "tombstone-beats-stale-update",
    policy: "lww",
    existing: rec({
      deleted: true,
      deletionSeq: 5,
      updatedAt: "2026-12-07T09:10:00.000Z",
      payload: null,
    }),
    incoming: rec({ updatedAt: "2026-12-07T09:05:00.000Z", originSeq: 2 }),
  },
  {
    name: "edit-after-delete-resurrects",
    policy: "lww",
    existing: rec({
      deleted: true,
      deletionSeq: 5,
      updatedAt: "2026-12-07T09:10:00.000Z",
      payload: null,
    }),
    incoming: rec({
      updatedAt: "2026-12-07T09:20:00.000Z",
      originSeq: 6,
      payload: {
        source: "a",
        destination: "back",
        isReplacement: false,
        sortOrder: 1,
      },
    }),
  },
  {
    name: "equal-freshness-deletion-wins",
    policy: "lww",
    existing: rec({ updatedAt: "2026-12-07T09:00:00.000Z" }),
    incoming: rec({
      deleted: true,
      deletionSeq: 2,
      updatedAt: "2026-12-07T09:00:00.000Z",
      payload: null,
    }),
  },
  {
    name: "repeat-delivery-is-idempotent",
    policy: "lww",
    existing: rec({ originSeq: 7 }),
    incoming: rec({ originSeq: 7 }),
  },
  {
    name: "append-only-keeps-first-insert",
    policy: "append_only",
    existing: rec({
      id: "hist-1",
      groupId: "history",
      payload: { transcript: "first", timestamp: 1 },
    }),
    incoming: rec({
      id: "hist-1",
      groupId: "history",
      payload: { transcript: "second", timestamp: 2 },
    }),
  },
  {
    name: "append-only-inserts-new-id",
    policy: "append_only",
    existing: rec({
      id: "hist-1",
      groupId: "history",
      payload: { transcript: "first", timestamp: 1 },
    }),
    incoming: rec({
      id: "hist-2",
      groupId: "history",
      payload: { transcript: "second", timestamp: 2 },
    }),
  },
  {
    name: "older-timestamp-loses",
    policy: "lww",
    existing: rec({ updatedAt: "2026-12-07T09:05:00.000Z", originSeq: 3 }),
    incoming: rec({ updatedAt: "2026-12-07T09:00:00.000Z", originSeq: 1 }),
  },
];

// expectedWinner is computed by the reference implementation below so the
// vectors describe intent (the named scenario) while the value stays exact.
const compareFreshness = (a, b) => {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? -1 : 1;
  if (a.originDeviceId !== b.originDeviceId)
    return a.originDeviceId < b.originDeviceId ? -1 : 1;
  return 0;
};

const resolveAppendOnly = (existing, incoming) => {
  if (incoming.deleted && !existing.deleted) return incoming;
  if (existing.deleted && !incoming.deleted) return existing;
  if (existing.deleted && incoming.deleted) {
    return (incoming.deletionSeq ?? 0) > (existing.deletionSeq ?? 0)
      ? incoming
      : existing;
  }
  return existing;
};

const resolveLastWriteWins = (existing, incoming) => {
  const freshness = compareFreshness(existing, incoming);
  if (freshness !== 0) return freshness < 0 ? incoming : existing;
  if (existing.deleted !== incoming.deleted)
    return existing.deleted ? existing : incoming;
  if ((incoming.originSeq ?? 0) !== (existing.originSeq ?? 0)) {
    return (incoming.originSeq ?? 0) > (existing.originSeq ?? 0)
      ? incoming
      : existing;
  }
  return existing;
};

export const resolveRecord = (existing, incoming, policy) => {
  if (existing === null || existing === undefined) return incoming;
  if (incoming.id !== existing.id) return incoming;
  return policy === "append_only"
    ? resolveAppendOnly(existing, incoming)
    : resolveLastWriteWins(existing, incoming);
};

for (const vector of syncVectors) {
  vector.expectedWinner = resolveRecord(
    vector.existing,
    vector.incoming,
    vector.policy,
  );
}

const output = {
  protocolVersion: 2,
  serviceType: "_mausvoice._tcp",
  canonicalRules:
    "object keys sorted ascending, no insignificant whitespace, UTF-8",
  limits: {
    maxFrameBytes: 1048576,
    maxSyncBatchRecords: 200,
    maxPairingAttemptsPerWindow: 5,
    pairingWindowMs: 120000,
    heartbeatIntervalMs: 15000,
    reconnectBaseMs: 500,
    reconnectMaxMs: 30000,
  },
  capabilities: [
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
  ],
  errorCodes: [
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
  ],
  syncGroups: [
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
  ],
  messageVectors,
  pairingVectors,
  syncVectors,
};

writeFileSync(
  join(here, "..", "protocol", "vectors.json"),
  `${JSON.stringify(output, null, 2)}\n`,
);
console.log(
  `wrote ${messageVectors.length} message vectors, ${pairingVectors.length} pairing vectors, ${syncVectors.length} sync vectors`,
);
