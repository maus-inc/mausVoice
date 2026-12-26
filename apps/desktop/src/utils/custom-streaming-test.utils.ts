import {
  MAX_SOCKET_BUFFERED_BYTES,
  MAX_SOCKET_MESSAGE_BYTES,
} from "../sessions/streaming-session.utils";
import NativeWebSocket from "@tauri-apps/plugin-websocket";
import type { CustomWebSocketTranscriptionConfig } from "@maus-inc/types";
import {
  getJsonPath,
  resolveCustomWebSocketConnectArgs,
  renderStreamingJson,
  shouldSendCustomInitialization,
  validateCustomWebSocketConfig,
} from "./custom-streaming.utils";

export const testCustomWebSocketConnection = async (
  config: CustomWebSocketTranscriptionConfig,
  apiKey: string,
): Promise<boolean> => {
  if (validateCustomWebSocketConfig(config).length > 0) return false;
  let socket: Awaited<ReturnType<typeof NativeWebSocket.connect>> | null = null;
  const listener = { remove: null as (() => void) | null };
  try {
    const context = {
      model: config.model,
      language: config.language,
      sampleRate: config.sampleRate,
      encoding: config.audio.encoding,
      prompt: config.prompt,
      keywords: config.keywords,
      sessionId: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
    };
    const args = await resolveCustomWebSocketConnectArgs(
      config,
      apiKey,
      context,
    );
    const connection = NativeWebSocket.connect(args.url, {
      headers: args.headers,
      writeBufferSize: 0,
      maxWriteBufferSize: MAX_SOCKET_BUFFERED_BYTES,
      maxMessageSize: MAX_SOCKET_MESSAGE_BYTES,
      maxFrameSize: MAX_SOCKET_MESSAGE_BYTES,
    });
    let connectionTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      socket = await Promise.race([
        connection,
        new Promise<never>((_, reject) => {
          connectionTimer = setTimeout(
            () => reject(new Error("Custom WebSocket connection timed out.")),
            config.connectionTimeoutMs,
          );
        }),
      ]);
    } catch {
      void connection
        .then((lateSocket) => lateSocket.disconnect())
        .catch(() => undefined);
      return false;
    } finally {
      if (connectionTimer) clearTimeout(connectionTimer);
    }

    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        listener.remove?.();
        listener.remove = null;
        resolve(result);
      };
      const timer = setTimeout(() => finish(false), config.connectionTimeoutMs);
      listener.remove = socket!.addListener((message) => {
        if (typeof message === "string") {
          finish(false);
          return;
        }
        if (message.type === "Close") {
          finish(false);
          return;
        }
        if (message.type !== "Text") return;
        try {
          const event: unknown = JSON.parse(message.data);
          const eventType = getJsonPath(
            event,
            config.transcriptMapping.eventTypePath,
          );
          if (eventType === config.transcriptMapping.readyEventValue) {
            finish(true);
          } else if (eventType === config.transcriptMapping.errorEventValue) {
            finish(false);
          }
        } catch {
          finish(false);
        }
      });
      const initialization = renderStreamingJson(
        config.initialization.payload,
        context,
      );
      if (!config.transcriptMapping.readyEventValue) {
        if (!shouldSendCustomInitialization(initialization)) {
          finish(true);
        } else {
          void socket!
            .send(JSON.stringify(initialization))
            .then(() => finish(true))
            .catch(() => finish(false));
        }
        return;
      }
      if (shouldSendCustomInitialization(initialization)) {
        void socket!
          .send(JSON.stringify(initialization))
          .catch(() => finish(false));
      }
    });
  } catch {
    return false;
  } finally {
    listener.remove?.();
    // Do not let a stalled native writer hold the settings form open after the
    // readiness timer has already produced a result.
    void socket?.disconnect().catch(() => undefined);
  }
};
