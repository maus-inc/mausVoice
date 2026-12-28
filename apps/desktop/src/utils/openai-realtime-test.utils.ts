import type { OpenAIRealtimeCompatibleConfig } from "@maus-inc/types";
import { NativeWebSocketAdapter } from "../sessions/native-websocket-adapter";
import { buildOpenAIRealtimeConnectArgs } from "./custom-streaming.utils";

const TEST_TIMEOUT_MS = 15_000;

export const testOpenAIRealtimeConnection = async (
  config: OpenAIRealtimeCompatibleConfig,
  apiKey: string,
): Promise<boolean> => {
  const context = {
    model: config.model,
    language: config.language ?? "auto",
    sampleRate: config.sampleRate,
    encoding: "pcm_s16le",
    prompt: config.prompt ?? "",
    keywords: config.keywords ?? [],
    sessionId: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
  };
  try {
    const { url, headers } = buildOpenAIRealtimeConnectArgs(
      config,
      apiKey,
      context,
    );
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const socket = new NativeWebSocketAdapter(
        url,
        headers,
        Math.min(config.connectionTimeoutMs, TEST_TIMEOUT_MS),
      );
      const timer = setTimeout(() => finish(false), TEST_TIMEOUT_MS);
      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close();
        resolve(result);
      };
      let sessionUpdateSent = false;
      const sendSessionUpdate = () => {
        if (sessionUpdateSent || socket.readyState !== WebSocket.OPEN) return;
        const prompt = [
          config.prompt?.trim(),
          config.keywords?.length
            ? `Keywords: ${config.keywords.join(", ")}`
            : "",
        ]
          .filter(Boolean)
          .join("\n");
        socket.send(
          JSON.stringify({
            type: "session.update",
            session: {
              type: "transcription",
              audio: {
                input: {
                  format: { type: "audio/pcm", rate: config.sampleRate },
                  transcription: {
                    model: config.model,
                    ...(config.language && config.language !== "auto"
                      ? { language: config.language }
                      : {}),
                    ...(prompt ? { prompt } : {}),
                  },
                  turn_detection: null,
                },
              },
            },
          }),
        );
        sessionUpdateSent = true;
      };
      socket.onerror = () => finish(false);
      socket.onclose = () => finish(false);
      socket.onopen = () => {
        try {
          sendSessionUpdate();
        } catch {
          finish(false);
        }
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as { type?: unknown };
          if (message.type === "session.created") {
            sendSessionUpdate();
          } else if (message.type === "session.updated") {
            finish(true);
          } else if (message.type === "error") {
            finish(false);
          }
        } catch {
          finish(false);
        }
      };
      socket.connect();
    });
  } catch {
    return false;
  }
};
