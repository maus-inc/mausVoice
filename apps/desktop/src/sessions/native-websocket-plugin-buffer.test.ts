// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import NativeWebSocket from "@tauri-apps/plugin-websocket";

const tauriWindow = window as Window & {
  __TAURI_INTERNALS__?: {
    transformCallback: (callback: (message: unknown) => void) => string;
    invoke: (
      command: string,
      args: { onMessage: { id: string } },
    ) => Promise<number>;
  };
};

describe("native WebSocket plugin early-frame queue", () => {
  afterEach(() => {
    delete tauriWindow.__TAURI_INTERNALS__;
  });

  it("delivers a frame received before connect resolves to the first listener", async () => {
    const callbacks = new Map<string, (message: unknown) => void>();
    let callbackId = 0;
    tauriWindow.__TAURI_INTERNALS__ = {
      transformCallback: (callback: (message: unknown) => void) => {
        const id = String(++callbackId);
        callbacks.set(id, callback);
        return id;
      },
      invoke: async (_command: string, args: { onMessage: { id: string } }) => {
        callbacks.get(args.onMessage.id)?.({
          index: 0,
          message: { type: "Text", data: '{"type":"ready"}' },
        });
        return 9;
      },
    };

    const socket = await NativeWebSocket.connect("wss://speech.example.test");
    const received: unknown[] = [];
    socket.addListener((message) => received.push(message));

    expect(received).toEqual([{ type: "Text", data: '{"type":"ready"}' }]);
  });
});
