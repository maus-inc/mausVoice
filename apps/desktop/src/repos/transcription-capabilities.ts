import type { ApiKeyProvider } from "@maus-inc/types";

/** Providers that have an explicit batch transcription route in `repos/index.ts`. */
const BATCH_TRANSCRIPTION_PROVIDERS: ReadonlySet<ApiKeyProvider> = new Set([
  "groq",
  "openai",
  "aldea",
  "assemblyai",
  "elevenlabs",
  "deepgram",
  "gladia",
  "openrouter",
  "openai-compatible",
  "azure",
  "gemini",
  "speaches",
  "xai",
  "speechmatics",
]);

export const supportsBatchTranscription = (provider: ApiKeyProvider): boolean =>
  BATCH_TRANSCRIPTION_PROVIDERS.has(provider);
