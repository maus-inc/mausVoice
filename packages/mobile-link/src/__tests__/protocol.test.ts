import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonicalize,
  computeHmacSha256Hex,
  constantTimeEqualHex,
  decodeMessage,
  encodeMessage,
  LINK_CAPABILITIES,
  LINK_ERROR_CODES,
  LINK_MAX_SYNC_BATCH_RECORDS,
  LINK_PROTOCOL_VERSION,
  reconnectDelay,
  resolveSyncRecord,
  SYNC_GROUPS,
  type LinkMessage,
  type SyncPolicy,
  type SyncRecord,
} from "../index";

const vectors = JSON.parse(
  readFileSync(new URL("../../protocol/vectors.json", import.meta.url), "utf8"),
) as {
  protocolVersion: number;
  limits: {
    maxSyncBatchRecords: number;
    reconnectBaseMs: number;
    reconnectMaxMs: number;
  };
  capabilities: string[];
  errorCodes: string[];
  syncGroups: string[];
  messageVectors: { name: string; object: unknown; canonical: string }[];
  pairingVectors: {
    name: string;
    pin: string;
    message: string;
    hmacSha256Hex: string;
  }[];
  syncVectors: {
    name: string;
    policy: SyncPolicy;
    existing: SyncRecord;
    incoming: SyncRecord;
    expectedWinner: SyncRecord;
  }[];
};

describe("protocol constants", () => {
  it("match the canonical vector file", () => {
    expect(vectors.protocolVersion).toBe(LINK_PROTOCOL_VERSION);
    expect(vectors.capabilities).toEqual([...LINK_CAPABILITIES]);
    expect(vectors.errorCodes).toEqual([...LINK_ERROR_CODES]);
    expect(vectors.syncGroups).toEqual([...SYNC_GROUPS]);
    expect(vectors.limits.maxSyncBatchRecords).toBe(
      LINK_MAX_SYNC_BATCH_RECORDS,
    );
  });
});

describe("canonical codec", () => {
  it("encodes every message to the canonical string", () => {
    for (const vector of vectors.messageVectors) {
      const message = decodeMessage(vector.object);
      expect(encodeMessage(message), vector.name).toBe(vector.canonical);
      expect(canonicalize(vector.object), vector.name).toBe(vector.canonical);
    }
  });

  it("round-trips every message through encode then decode", () => {
    for (const vector of vectors.messageVectors) {
      const decoded = decodeMessage(vector.canonical);
      expect(decoded).toEqual(decodeMessage(vector.object));
    }
  });

  it("sorts object keys and drops insignificant whitespace", () => {
    expect(canonicalize({ b: 1, a: [true, null, "x"] })).toBe(
      '{"a":[true,null,"x"],"b":1}',
    );
  });

  it("rejects a non-object frame", () => {
    expect(() => decodeMessage("[]")).toThrow(/JSON object/);
  });

  it("rejects malformed JSON", () => {
    expect(() => decodeMessage("{")).toThrow(/not valid JSON/);
  });

  it("rejects an unsupported protocol version", () => {
    const message = decodeMessage(
      vectors.messageVectors[0].object,
    ) as LinkMessage;
    expect(() => decodeMessage({ ...message, protocolVersion: 1 })).toThrow(
      /Unsupported protocol version/,
    );
  });

  it("rejects an unknown kind", () => {
    expect(() =>
      decodeMessage({
        protocolVersion: 2,
        kind: "shell.exec",
        messageId: "m",
        sentAt: "2026-12-07T10:00:00.000Z",
      }),
    ).toThrow(/Unknown message kind/);
  });

  it("rejects an oversized frame", () => {
    expect(() => decodeMessage("x".repeat(1024 * 1024 + 1))).toThrow(
      /protocol limit/,
    );
  });

  it("rejects an unknown capability and an unknown error code", () => {
    const pair = vectors.messageVectors.find((v) =>
      v.name.startsWith("pair.request"),
    );
    expect(() =>
      decodeMessage({
        ...(pair?.object as object),
        capabilities: ["shell.exec"],
      }),
    ).toThrow(/capabilit/i);
    const error = vectors.messageVectors.find((v) =>
      v.name.startsWith("error"),
    );
    expect(() =>
      decodeMessage({ ...(error?.object as object), code: "stack_trace" }),
    ).toThrow(/error code/i);
  });

  it("rejects a sync batch over the record limit", () => {
    const push = vectors.messageVectors.find((v) =>
      v.name.startsWith("sync.push"),
    );
    if (!push) throw new Error("sync.push vector is missing");
    const record = (push.object as { records: unknown[] }).records[0];
    expect(() =>
      decodeMessage({
        ...(push.object as object),
        records: Array.from(
          { length: LINK_MAX_SYNC_BATCH_RECORDS + 1 },
          () => record,
        ),
      }),
    ).toThrow(/record limit/);
  });
});

describe("pairing and session proofs", () => {
  it("computes the HMAC-SHA256 proof from the vector", async () => {
    for (const vector of vectors.pairingVectors) {
      const proof = await computeHmacSha256Hex(vector.pin, vector.message);
      expect(proof, vector.name).toBe(vector.hmacSha256Hex);
    }
  });

  it("compares proofs without an early exit", () => {
    expect(constantTimeEqualHex("abcd", "abcd")).toBe(true);
    expect(constantTimeEqualHex("abcd", "abce")).toBe(false);
    expect(constantTimeEqualHex("ab", "abcd")).toBe(false);
  });
});

describe("sync merge", () => {
  it("resolves every canonical scenario deterministically", () => {
    for (const vector of vectors.syncVectors) {
      const winner = resolveSyncRecord(
        vector.existing,
        vector.incoming,
        vector.policy,
      );
      expect(winner, vector.name).toEqual(vector.expectedWinner);
      if (vector.policy === "lww") {
        const reversed = resolveSyncRecord(
          vector.incoming,
          vector.existing,
          vector.policy,
        );
        expect(reversed, `${vector.name} (reversed)`).toEqual(
          vector.expectedWinner,
        );
      }
    }
  });

  it("is idempotent under repeated delivery", () => {
    const vector = vectors.syncVectors.find(
      (v) => v.name === "repeat-delivery-is-idempotent",
    );
    if (!vector) throw new Error("missing vector");
    const first = resolveSyncRecord(null, vector.incoming, vector.policy);
    const second = resolveSyncRecord(first, vector.incoming, vector.policy);
    const third = resolveSyncRecord(second, vector.incoming, vector.policy);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  it("never resurrects a deleted record from a stale update", () => {
    const vector = vectors.syncVectors.find(
      (v) => v.name === "tombstone-beats-stale-update",
    );
    if (!vector) throw new Error("missing vector");
    const winner = resolveSyncRecord(
      vector.existing,
      vector.incoming,
      vector.policy,
    );
    expect(winner.deleted).toBe(true);
  });
});

describe("reconnect backoff", () => {
  it("is bounded and monotonic without jitter", () => {
    const delays = Array.from({ length: 12 }, (_, attempt) =>
      reconnectDelay(attempt, () => 0.5),
    );
    expect(delays[0]).toBe(vectors.limits.reconnectBaseMs);
    expect(Math.max(...delays)).toBe(vectors.limits.reconnectMaxMs);
    for (let index = 1; index < delays.length; index += 1) {
      expect(delays[index]).toBeGreaterThanOrEqual(delays[index - 1]);
    }
  });
});

describe("sync acknowledgement", () => {
  it("carries the rejected record ids", () => {
    const decoded = decodeMessage({
      kind: "sync.ack",
      protocolVersion: LINK_PROTOCOL_VERSION,
      messageId: "m-ack",
      sentAt: "2026-01-01T00:00:00.000Z",
      batchId: "batch-1",
      applied: 2,
      rejected: 1,
      rejectedIds: ["bad-1"],
      nextCursor: null,
    });
    expect(decoded.kind).toBe("sync.ack");
    if (decoded.kind !== "sync.ack") throw new Error("wrong kind");
    expect(decoded.rejectedIds).toEqual(["bad-1"]);
  });

  it("defaults to an empty list when an older peer omits the field", () => {
    const decoded = decodeMessage({
      kind: "sync.ack",
      protocolVersion: LINK_PROTOCOL_VERSION,
      messageId: "m-ack",
      sentAt: "2026-01-01T00:00:00.000Z",
      batchId: "batch-1",
      applied: 2,
      rejected: 0,
      nextCursor: null,
    });
    if (decoded.kind !== "sync.ack") throw new Error("wrong kind");
    expect(decoded.rejectedIds).toEqual([]);
  });
});
