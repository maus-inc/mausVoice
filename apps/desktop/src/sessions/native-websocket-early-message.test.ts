import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@tauri-apps/plugin-websocket";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

import WebSocket from "@tauri-apps/plugin-websocket";

describe("patched native WebSocket early message delivery", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    vi.stubGlobal("window", {
      __TAURI_INTERNALS__: {
        transformCallback: vi.fn(() => 1),
        invoke: invokeMock,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("replays frames received after connect but before the caller can subscribe", async () => {
    invokeMock.mockImplementation(
      (
        _command,
        args: { onMessage: { onmessage: ((message: Message) => void) | null } },
      ) => {
        args.onMessage.onmessage?.({
          type: "Text",
          data: JSON.stringify({ type: "ready" }),
        });
        args.onMessage.onmessage?.({
          type: "Text",
          data: JSON.stringify({ type: "partial", text: "hello" }),
        });
        return Promise.resolve(42);
      },
    );

    const socket = await WebSocket.connect("wss://speech.example.test");
    const received: Message[] = [];
    socket.addListener((message) => received.push(message));

    expect(received).toEqual([
      { type: "Text", data: JSON.stringify({ type: "ready" }) },
      {
        type: "Text",
        data: JSON.stringify({ type: "partial", text: "hello" }),
      },
    ]);

    const channel = invokeMock.mock.calls[0]?.[1].onMessage as {
      onmessage: ((message: Message) => void) | null;
    };
    channel.onmessage?.({ type: "Text", data: "live" });
    expect(received.at(-1)).toEqual({ type: "Text", data: "live" });
  });

  it("bounds the pre-listener queue and signals overflow instead of silently losing it", async () => {
    invokeMock.mockImplementation(
      (
        _command,
        args: { onMessage: { onmessage: ((message: Message) => void) | null } },
      ) => {
        for (let index = 0; index < 33; index += 1) {
          args.onMessage.onmessage?.({
            type: "Text",
            data: `message-${index}`,
          });
        }
        return Promise.resolve(43);
      },
    );

    const socket = await WebSocket.connect("wss://speech.example.test");
    const received: Message[] = [];
    socket.addListener((message) => received.push(message));

    expect(received).toHaveLength(33);
    expect(received.slice(0, 32)).toEqual(
      Array.from({ length: 32 }, (_, index) => ({
        type: "Text",
        data: `message-${index}`,
      })),
    );
    expect(received[32]).toEqual({
      type: "Close",
      data: {
        code: 1009,
        reason: "WebSocket message buffer overflowed before listener setup",
      },
    });
  });
});
