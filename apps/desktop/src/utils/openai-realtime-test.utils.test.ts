import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenAIRealtimeCompatibleConfig } from "@maus-inc/types";

const { sockets } = vi.hoisted(() => ({
  sockets: [] as Array<Record<string, unknown>>,
}));

vi.mock("../sessions/native-websocket-adapter", () => ({
  NativeWebSocketAdapter: class {
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    sent: string[] = [];
    readyState = 0;
    close = vi.fn();

    constructor() {
      sockets.push(this as unknown as Record<string, unknown>);
    }

    connect() {
      // Reproduce a session.created event arriving after the native connect
      // promise resolves but before the adapter dispatches its open event.
      this.onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({ type: "session.created" }),
        }),
      );
      this.readyState = 1;
      queueMicrotask(() => this.onopen?.(new Event("open")));
    }

    send(data: string) {
      if (this.readyState !== 1) {
        throw new DOMException("WebSocket is not open", "InvalidStateError");
      }
      this.sent.push(data);
      this.onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({ type: "session.updated" }),
        }),
      );
    }
  },
}));

import { testOpenAIRealtimeConnection } from "./openai-realtime-test.utils";

const config: OpenAIRealtimeCompatibleConfig = {
  protocol: "openai-realtime",
  endpointUrl: "wss://speech.example.test/realtime",
  model: "gpt-4o-transcribe",
  sampleRate: 24_000,
  auth: { type: "bearer" },
  connectionTimeoutMs: 5_000,
};

describe("OpenAI Realtime-compatible endpoint test", () => {
  beforeEach(() => {
    sockets.splice(0);
    vi.stubGlobal("WebSocket", Object.assign(class {}, { OPEN: 1 }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends a session update on open without relying on session.created", async () => {
    await expect(testOpenAIRealtimeConnection(config, "secret")).resolves.toBe(
      true,
    );
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.sent).toEqual([
      expect.stringContaining('"session.update"'),
    ]);
    expect(sockets[0]?.close).toHaveBeenCalledOnce();
  });
});
