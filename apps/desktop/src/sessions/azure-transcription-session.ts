import { createAzureStreamingSession } from "@maus-inc/voice-ai";
import { getAppState } from "../store";
import { getLogger } from "../utils/log.utils";
import {
  AZURE_PHRASE_LIST_BUDGET,
  buildProviderVocabulary,
  collectDictionaryEntries,
} from "../utils/prompt.utils";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import { BaseApiTranscriptionSession } from "./base-api-transcription-session";
import type { RecordingSessionOptions } from "../types/transcription-session.types";
import type { FinalizationOutcome } from "./streaming-session.utils";
import { getStartupAbortReason } from "./provider-startup.utils";

const PROVIDER_LABEL = "Azure";

export class AzureTranscriptionSession extends BaseApiTranscriptionSession {
  private readonly subscriptionKey: string;
  private readonly region: string;

  constructor(subscriptionKey: string, region: string) {
    super({
      providerLabel: PROVIDER_LABEL,
      inferenceDevice: "API • Azure (Streaming)",
    });
    this.subscriptionKey = subscriptionKey;
    this.region = region;
  }

  async onRecordingStart(
    sampleRate: number,
    signal?: AbortSignal,
    options?: RecordingSessionOptions,
  ): Promise<void> {
    await this.startRealtimeWithBatchFallback(
      async () => {
        getLogger().verbose("[Azure] Starting streaming session...");

        const state = getAppState();
        const language =
          options?.dictationLanguage ??
          (await loadMyEffectiveDictationLanguage(state));
        if (signal?.aborted) throw getStartupAbortReason(signal);
        // Azure's phrase list takes plain terms (multi-word phrases included),
        // never the localized prompt sentence, because instruction words
        // like "Glossary:" or "transcribing" would bias recognition.
        const { terms: phrases, warning } = buildProviderVocabulary(
          collectDictionaryEntries(state),
          AZURE_PHRASE_LIST_BUDGET,
          "Azure",
        );
        if (warning) {
          getLogger().warning(warning);
        }

        const streamSession = await createAzureStreamingSession({
          subscriptionKey: this.subscriptionKey,
          region: this.region,
          sampleRate,
          language,
          phrases,
          onFinalResult: (segment) => this.interimCallback?.(segment),
          signal,
        });
        // The SDK reports its own settlement names for the same three outcomes,
        // so this narrows the value into the shared type instead of keeping two
        // vocabularies for "the recognizer never told us it finished".
        this.streamSession = {
          writeAudioChunk: streamSession.writeAudioChunk,
          cleanup: streamSession.cleanup,
          finalize: async (): Promise<FinalizationOutcome> => {
            const outcome = await streamSession.finalize();
            return {
              transcript: outcome.transcript,
              // The voice-ai package reports the same settlement union this
              // module imports, so this is a narrowing and not a cast to a
              // different vocabulary.
              settlement: outcome.settlement,
            };
          },
        };

        getLogger().verbose("[Azure] Streaming session started successfully");
      },
      sampleRate,
      signal,
      options,
      "Azure Speech Realtime could not start, so this recording used Azure batch transcription.",
    );
  }

  supportsStreaming(): boolean {
    return !this.isUsingBatchFallback;
  }
}
