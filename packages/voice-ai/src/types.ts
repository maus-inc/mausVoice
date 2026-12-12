export type CustomFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

declare const discoveredModelIdBrand: unique symbol;

/** A model ID returned by live discovery but not known at release time. */
export type DiscoveredModelId = string & {
  readonly [discoveredModelIdBrand]?: never;
};

/**
 * How a live transcription session ended, as reported by the party that owns
 * the audio stream.
 *
 * - `confirmed`: the provider signalled that it processed the whole recording.
 * - `socket_closed`: the socket or recognizer failed while finalizing.
 * - `not_open`: the stream was already gone, so the tail could not be sent.
 * - `timeout`: the caller's bound expired before confirmation arrived.
 *
 * It lives in this package because the Azure session is implemented here and
 * the desktop session classes report through the same union. Two vocabularies
 * for one outcome is how a provider ends up classified as complete because its
 * caller looked at a different string.
 */
export type StreamingFinalizeSettlement =
  "confirmed" | "socket_closed" | "not_open" | "timeout";

/** Reasoning depth accepted by the gpt-oss family on Groq and Cerebras. */
export type ReasoningEffort = "low" | "medium" | "high";
