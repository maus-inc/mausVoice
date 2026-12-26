import { transcriptionAudioCache } from "../utils/transcription-audio-cache";
import { subscribeToLocalDataClearRequested } from "../utils/local-data-write-gate";
import { Transcription, TranscriptionAudioSnapshot } from "@maus-inc/types";
import { invoke } from "@tauri-apps/api/core";
import dayjs from "dayjs";
import { orNull, orUndefined } from "../utils/nullable.utils";
import { getAppState } from "../store";
import { getMyEffectiveUserId } from "../utils/user.utils";
import type { LocalDataWriteLease } from "../utils/local-data-write-gate";
import { BaseRepo, withLocalDataWrite } from "./base.repo";
import { trackTranscriptionCreation } from "../utils/transcription-creation-tracker";

subscribeToLocalDataClearRequested(() => transcriptionAudioCache.invalidate());

const mapAudioSnapshot = (
  audio: TranscriptionAudioSnapshot | null | undefined,
): LocalTranscriptionAudio | undefined =>
  audio
    ? {
        filePath: audio.filePath,
        durationMs: audio.durationMs,
      }
    : undefined;

type LocalTranscriptionAudio = TranscriptionAudioSnapshot;

type LocalTranscription = Omit<
  Transcription,
  "createdAt" | "createdByUserId" | "isDeleted"
> & {
  timestamp: number;
};

export type TranscriptionAudioData = {
  samples: number[];
  sampleRate: number;
};

type NativeImportedAudioData = {
  pcm16Le: number[] | Uint8Array | ArrayBuffer;
  sampleRate: number;
};

export type ImportedTranscriptionAudioData = {
  samples: Float32Array;
  sampleRate: number;
};

const decodePcm16Le = (
  payload: number[] | Uint8Array | ArrayBuffer,
): Float32Array => {
  let bytes: Uint8Array;
  if (payload instanceof ArrayBuffer) {
    bytes = new Uint8Array(payload);
  } else if (payload instanceof Uint8Array) {
    bytes = payload;
  } else {
    bytes = Uint8Array.from(payload);
  }
  if (bytes.byteLength % 2 !== 0) {
    throw new Error("Imported audio returned an invalid PCM payload.");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = new Float32Array(bytes.byteLength / 2);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = view.getInt16(index * 2, true) / 0x8000;
  }
  return samples;
};

export type ListTranscriptionsParams = {
  limit?: number;
  offset?: number;
};

/**
 * What the History retention pass did to the persisted rows.
 *
 * The two lists are not interchangeable. An evicted id no longer has a row, so
 * the caller drops the record and everything that referenced it. A cleared
 * audio id still has its transcript and only lost its snapshot, so the row
 * stays and only its cached clip goes.
 */
export type TranscriptionRetentionReport = {
  evictedIds: string[];
  clearedAudioIds: string[];
};

/** The stored row plus the ids retention evicted in the same transaction. */
export type TranscriptionCreateResult = {
  transcription: Transcription;
  evictedIds: string[];
};

export const toLocalTranscription = (
  transcription: Transcription,
): LocalTranscription => ({
  id: transcription.id,
  transcript: transcription.transcript,
  timestamp: dayjs(transcription.createdAt).valueOf(),
  audio: mapAudioSnapshot(transcription.audio),
  recordingDurationMs: orNull(transcription.recordingDurationMs),
  modelSize: orNull(transcription.modelSize),
  inferenceDevice: orNull(transcription.inferenceDevice),
  rawTranscript: orNull(transcription.rawTranscript),
  sanitizedTranscript: orNull(transcription.sanitizedTranscript),
  transcriptionPrompt: orNull(transcription.transcriptionPrompt),
  postProcessPrompt: orNull(transcription.postProcessPrompt),
  transcriptionApiKeyId: orNull(transcription.transcriptionApiKeyId),
  postProcessApiKeyId: orNull(transcription.postProcessApiKeyId),
  transcriptionMode: orNull(transcription.transcriptionMode),
  postProcessMode: orNull(transcription.postProcessMode),
  postProcessDevice: orNull(transcription.postProcessDevice),
  postProcessModel: orNull(transcription.postProcessModel),
  postProcessProvider: orNull(transcription.postProcessProvider),
  postProcessFailed: transcription.postProcessFailed ?? null,
  postProcessEditFailed: transcription.postProcessEditFailed ?? null,
  postProcessEditFailureCount:
    transcription.postProcessEditFailureCount ?? null,
  postProcessEditAutoRetryUsed:
    transcription.postProcessEditAutoRetryUsed ?? null,
  postProcessEditRetryToneId: transcription.postProcessEditRetryToneId ?? null,
  postProcessEditRetryLanguageCode:
    transcription.postProcessEditRetryLanguageCode ?? null,
  postProcessEditRetryClaimCount:
    transcription.postProcessEditRetryClaimCount ?? null,
  postProcessFallback: transcription.postProcessFallback ?? null,
  postProcessError: orNull(transcription.postProcessError),
  transcriptionDurationMs: orNull(transcription.transcriptionDurationMs),
  postprocessDurationMs: orNull(transcription.postprocessDurationMs),
  warnings: orNull(transcription.warnings),
  remoteStatus: orNull(transcription.remoteStatus),
  remoteDeviceId: orNull(transcription.remoteDeviceId),
  recoveryPending: transcription.recoveryPending ?? null,
});

const fromLocalTranscription = (
  transcription: LocalTranscription,
): Transcription => ({
  id: transcription.id,
  transcript: transcription.transcript,
  createdAt: dayjs(transcription.timestamp).toISOString(),
  createdByUserId: getMyEffectiveUserId(getAppState()),
  isDeleted: false,
  audio: mapAudioSnapshot(transcription.audio),
  recordingDurationMs: orNull(transcription.recordingDurationMs),
  modelSize: orUndefined(transcription.modelSize),
  inferenceDevice: orUndefined(transcription.inferenceDevice),
  rawTranscript: orUndefined(transcription.rawTranscript),
  sanitizedTranscript: orUndefined(transcription.sanitizedTranscript),
  transcriptionPrompt: orUndefined(transcription.transcriptionPrompt),
  postProcessPrompt: orUndefined(transcription.postProcessPrompt),
  transcriptionApiKeyId: orUndefined(transcription.transcriptionApiKeyId),
  postProcessApiKeyId: orUndefined(transcription.postProcessApiKeyId),
  transcriptionMode: orUndefined(transcription.transcriptionMode),
  postProcessMode: orUndefined(transcription.postProcessMode),
  postProcessDevice: orUndefined(transcription.postProcessDevice),
  postProcessModel: orUndefined(transcription.postProcessModel),
  postProcessProvider: orUndefined(transcription.postProcessProvider),
  postProcessFailed: transcription.postProcessFailed ?? undefined,
  postProcessEditFailed: transcription.postProcessEditFailed ?? undefined,
  postProcessEditFailureCount:
    transcription.postProcessEditFailureCount ?? undefined,
  postProcessEditAutoRetryUsed:
    transcription.postProcessEditAutoRetryUsed ?? undefined,
  postProcessEditRetryToneId:
    transcription.postProcessEditRetryToneId ?? undefined,
  postProcessEditRetryLanguageCode:
    transcription.postProcessEditRetryLanguageCode ?? undefined,
  postProcessEditRetryClaimCount:
    transcription.postProcessEditRetryClaimCount ?? undefined,
  postProcessFallback: transcription.postProcessFallback ?? undefined,
  postProcessError: orUndefined(transcription.postProcessError),
  transcriptionDurationMs: orUndefined(transcription.transcriptionDurationMs),
  postprocessDurationMs: orUndefined(transcription.postprocessDurationMs),
  warnings: orUndefined(transcription.warnings),
  remoteStatus:
    (transcription.remoteStatus as "sent" | "received") ?? undefined,
  remoteDeviceId: orUndefined(transcription.remoteDeviceId),
  recoveryPending: transcription.recoveryPending ?? undefined,
});

export abstract class BaseTranscriptionRepo extends BaseRepo {
  abstract createTranscription(
    transcription: Transcription,
    lease?: LocalDataWriteLease,
    protectedIds?: readonly string[],
  ): Promise<TranscriptionCreateResult>;
  abstract listTranscriptions(
    params?: ListTranscriptionsParams,
  ): Promise<Transcription[]>;
  abstract deleteTranscription(
    id: string,
    lease?: LocalDataWriteLease,
  ): Promise<void>;
  abstract updateTranscription(
    transcription: Transcription,
    lease?: LocalDataWriteLease,
  ): Promise<Transcription>;
  abstract appendWarnings(
    id: string,
    warnings: string[],
    lease?: LocalDataWriteLease,
  ): Promise<string[]>;
  abstract loadTranscriptionAudio(
    id: string,
    lease?: LocalDataWriteLease,
  ): Promise<TranscriptionAudioData>;
  abstract importAudioFile(): Promise<ImportedTranscriptionAudioData | null>;
  abstract purgeStaleAudio(
    lease?: LocalDataWriteLease,
    protectedIds?: readonly string[],
  ): Promise<TranscriptionRetentionReport>;
}

export class LocalTranscriptionRepo extends BaseTranscriptionRepo {
  createTranscription(
    transcription: Transcription,
    lease?: LocalDataWriteLease,
    protectedIds: readonly string[] = [],
  ): Promise<TranscriptionCreateResult> {
    return withLocalDataWrite(
      () =>
        trackTranscriptionCreation(async () => {
          try {
            const result = await invoke<{
              transcription: LocalTranscription;
              evictedIds: string[];
            }>("transcription_create", {
              transcription: toLocalTranscription(transcription),
              protectedIds: [...protectedIds],
            });
            transcriptionAudioCache.invalidate(transcription.id);
            const evictedIds = result.evictedIds ?? [];
            for (const id of evictedIds) transcriptionAudioCache.invalidate(id);
            return {
              transcription: fromLocalTranscription(result.transcription),
              evictedIds,
            };
          } catch (error) {
            // A lost response may have included a retention pass, so its
            // affected IDs are unknown. Discard the cache, not the error.
            transcriptionAudioCache.invalidate();
            throw error;
          }
        }),
      lease,
    );
  }

  async listTranscriptions(
    params: ListTranscriptionsParams = {},
  ): Promise<Transcription[]> {
    const limit = Math.max(0, Math.trunc(params.limit ?? 20));
    const offset = Math.max(0, Math.trunc(params.offset ?? 0));

    const transcriptions = await invoke<LocalTranscription[]>(
      "transcription_list",
      { limit, offset },
    );

    return transcriptions.map(fromLocalTranscription);
  }

  // Field arrows, not prototype methods: the commands never touch `this`, and
  // the instance API stays intact for the repo factory.
  deleteTranscription = (
    id: string,
    lease?: LocalDataWriteLease,
  ): Promise<void> => {
    return withLocalDataWrite(async () => {
      transcriptionAudioCache.invalidate(id);
      try {
        await invoke("transcription_delete", { id });
      } finally {
        // The response can fail after the native mutation. Also discard any
        // read that raced with the invocation, without assuming its outcome.
        transcriptionAudioCache.invalidate(id);
      }
    }, lease);
  };

  updateTranscription = (
    transcription: Transcription,
    lease?: LocalDataWriteLease,
  ): Promise<Transcription> => {
    return withLocalDataWrite(async () => {
      transcriptionAudioCache.invalidate(transcription.id);
      try {
        const stored = await invoke<LocalTranscription>(
          "transcription_update",
          {
            transcription: toLocalTranscription(transcription),
          },
        );
        return fromLocalTranscription(stored);
      } finally {
        transcriptionAudioCache.invalidate(transcription.id);
      }
    }, lease);
  };

  // This stays an instance method to implement BaseTranscriptionRepo's shared
  // repository contract; making the stateless command wrapper static would break
  // the repo factory's instance API.
  appendWarnings(
    id: string,
    warnings: string[],
    lease?: LocalDataWriteLease,
  ): Promise<string[]> {
    return withLocalDataWrite(
      () => invoke<string[]>("transcription_append_warnings", { id, warnings }),
      lease,
    );
  }

  loadTranscriptionAudio(
    id: string,
    lease?: LocalDataWriteLease,
  ): Promise<TranscriptionAudioData> {
    // The native read opens the managed audio directory with create-if-missing
    // semantics. Count it against clear so the read and its possible mkdir
    // cannot run past a local-data wipe.
    return withLocalDataWrite(
      () =>
        transcriptionAudioCache.load(id, () =>
          invoke<TranscriptionAudioData>("transcription_audio_load", { id }),
        ),
      lease,
    );
  }

  async importAudioFile(): Promise<ImportedTranscriptionAudioData | null> {
    // The native command owns the OS picker. Accepting a renderer-provided path
    // here would turn IPC into a reusable reader for every file under the
    // allowed roots instead of a one-shot, user-authorized selection.
    const payload = await invoke<NativeImportedAudioData | null>(
      "transcription_import_audio",
    );
    if (!payload) return null;
    return {
      samples: decodePcm16Le(payload.pcm16Le),
      sampleRate: payload.sampleRate,
    };
  }

  purgeStaleAudio(
    lease?: LocalDataWriteLease,
    protectedIds: readonly string[] = [],
  ): Promise<TranscriptionRetentionReport> {
    return withLocalDataWrite(async () => {
      try {
        const report = await invoke<Partial<TranscriptionRetentionReport>>(
          "purge_stale_transcription_audio",
          { protectedIds: [...protectedIds] },
        );
        const evictedIds = report?.evictedIds ?? [];
        const clearedAudioIds = report?.clearedAudioIds ?? [];
        for (const id of [...evictedIds, ...clearedAudioIds]) {
          transcriptionAudioCache.invalidate(id);
        }
        return { evictedIds, clearedAudioIds };
      } catch (error) {
        // Without the report there is no safe affected-ID list.
        transcriptionAudioCache.invalidate();
        throw error;
      }
    }, lease);
  }
}
