import type { OpenAIRealtimeCompatibleConfig } from "@maus-inc/types";
import { SPEACHES_DEFAULT_MODEL, SPEACHES_DEFAULT_URL } from "./speaches.utils";

type SpeachesRealtimeArgs = {
  baseUrl?: string | null;
  model?: string | null;
  apiKey?: string;
};

const assertNoUrlCredentials = (endpoint: URL): void => {
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error("Speaches URL must not contain credentials or query data");
  }
};

const normalizeRealtimeProtocol = (endpoint: URL): void => {
  if (endpoint.protocol === "https:") endpoint.protocol = "wss:";
  else if (endpoint.protocol === "http:") endpoint.protocol = "ws:";
};

const realtimePathFor = (path: string): string => {
  let basePath = path;
  while (basePath.endsWith("/")) basePath = basePath.slice(0, -1);
  return basePath.endsWith("/v1")
    ? `${basePath}/realtime`
    : `${basePath}/v1/realtime`;
};

const buildRealtimeEndpoint = (baseUrl?: string | null): string => {
  const endpoint = new URL(baseUrl?.trim() || SPEACHES_DEFAULT_URL);
  assertNoUrlCredentials(endpoint);
  normalizeRealtimeProtocol(endpoint);
  endpoint.pathname = realtimePathFor(endpoint.pathname);
  endpoint.search = "";
  endpoint.hash = "";
  return endpoint.toString();
};

/**
 * Maps a Speaches base URL to the documented OpenAI Realtime transcription
 * endpoint without moving credentials into the URL. Speaches' query-string
 * `api_key` option is intentionally unused; the native adapter can send a
 * Bearer header, or no auth for a keyless self-hosted instance.
 */
export const createSpeachesRealtimeConfig = ({
  baseUrl,
  model,
  apiKey = "",
}: SpeachesRealtimeArgs): OpenAIRealtimeCompatibleConfig => ({
  protocol: "openai-realtime",
  endpointUrl: buildRealtimeEndpoint(baseUrl),
  model: model?.trim() || SPEACHES_DEFAULT_MODEL,
  sampleRate: 24_000,
  auth: apiKey.trim() ? { type: "bearer" } : { type: "none" },
  queryParams: { intent: "transcription" },
  connectionTimeoutMs: 10_000,
});

/**
 * Cleartext WebSockets are allowed only for loopback Speaches instances. A
 * configured remote endpoint must use HTTPS (converted to WSS) to stream; its
 * after-stop HTTP batch route remains available otherwise.
 */
export const supportsSpeachesRealtime = (baseUrl?: string | null): boolean => {
  try {
    const endpoint = new URL(buildRealtimeEndpoint(baseUrl));
    return (
      endpoint.protocol === "wss:" ||
      (endpoint.protocol === "ws:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(
          endpoint.hostname.toLowerCase(),
        ))
    );
  } catch {
    return false;
  }
};
