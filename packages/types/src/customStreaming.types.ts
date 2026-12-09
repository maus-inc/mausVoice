export type CustomStreamingAuth =
  | { type: "none" }
  | { type: "bearer" }
  | { type: "header"; headerName: string }
  | { type: "query"; parameterName: string }
  | { type: "subprotocol"; protocolPrefix?: string }
  | {
      type: "temporary-token";
      tokenUrl: string;
      tokenPath: string;
      tokenPayload: unknown;
      tokenTarget: "bearer" | "header" | "query" | "subprotocol";
      headerName?: string;
      parameterName?: string;
      protocolPrefix?: string;
      timeoutMs: number;
    };

export type CustomStreamingAudioEncoding = "pcm_s16le" | "wav_pcm16";
export type CustomStreamingAudioMode = "binary" | "base64-json";

export type OpenAIRealtimeCompatibleConfig = {
  protocol: "openai-realtime";
  endpointUrl: string;
  model: string;
  sampleRate: 24000;
  language?: string;
  prompt?: string;
  keywords?: string[];
  auth: Exclude<CustomStreamingAuth, { type: "temporary-token" }>;
  queryParams?: Record<string, string>;
  connectionTimeoutMs: number;
};

/**
 * A bounded declarative adapter for custom WebSocket transcription services.
 * Payloads are data, never executable code. Dynamic values are restricted to
 * the allowlist enforced by `custom-streaming.utils.ts`.
 */
export type CustomWebSocketTranscriptionConfig = {
  protocol: "custom-websocket";
  displayName: string;
  endpointUrl: string;
  queryParams: Record<string, string>;
  headers: Record<string, string>;
  auth: CustomStreamingAuth;
  connectionTimeoutMs: number;
  reconnect: { maxAttempts: number; delayMs: number };
  keepalive: {
    intervalMs: number;
    mode: "ping" | "text" | "json";
    payload: unknown;
  } | null;
  model: string;
  sampleRate: number;
  language: string;
  prompt: string;
  keywords: string[];
  audio: {
    mode: CustomStreamingAudioMode;
    encoding: CustomStreamingAudioEncoding;
    chunkDurationMs: number;
    jsonType: string;
    jsonAudioPath: string;
  };
  initialization: { payload: unknown };
  transcriptMapping: {
    eventTypePath: string;
    readyEventValue: string;
    interimEventValue: string;
    interimTextPath: string;
    finalEventValue: string;
    finalTextPath: string;
    finalMode: "append" | "replace";
    segmentIdPath: string;
    timestampPath: string;
    completionEventValue: string;
    errorEventValue: string;
    errorMessagePath: string;
  };
  finalization: {
    payload: unknown | null;
    completionEventValue: string;
    timeoutMs: number;
  };
};

export type SavedStreamingConfig =
  OpenAIRealtimeCompatibleConfig | CustomWebSocketTranscriptionConfig;
