import type { VoiceActivationSensitivity } from "@maus-inc/types";
import { invoke } from "@tauri-apps/api/core";

import { BaseRepo } from "./base.repo";

export type VoiceActivationTestResult = {
  heard: string;
  detected: boolean;
};

export type RecordedVoiceSample = {
  id: string | null;
  heard: string;
  detected: boolean;
  durationMs: number;
};

export type VoiceActivationStartArgs = {
  sidecarUrl: string;
  model: string;
  language: string;
  startPhrase: string;
  stopPhrase: string;
  sensitivity: VoiceActivationSensitivity;
};

export type VoiceActivationTestPhraseArgs = {
  sidecarUrl: string;
  model: string;
  language: string;
  phrase: string;
  durationMs: number;
};

export type VoiceActivationRecordSampleArgs = VoiceActivationTestPhraseArgs & {
  retain: boolean;
};

export abstract class BaseVoiceActivationRepo extends BaseRepo {
  abstract start(args: VoiceActivationStartArgs): Promise<void>;
  abstract stop(): Promise<void>;
  abstract status(): Promise<string>;
  abstract decline(): Promise<void>;
  abstract testPhrase(
    args: VoiceActivationTestPhraseArgs,
  ): Promise<VoiceActivationTestResult>;
  abstract recordSample(
    args: VoiceActivationRecordSampleArgs,
  ): Promise<RecordedVoiceSample>;
  abstract deleteSample(id: string): Promise<void>;
  abstract sampleAudio(id: string): Promise<number[]>;
}

export class LocalVoiceActivationRepo extends BaseVoiceActivationRepo {
  start(args: VoiceActivationStartArgs): Promise<void> {
    return invoke("voice_activation_start", { args });
  }

  stop(): Promise<void> {
    return invoke("voice_activation_stop");
  }

  status(): Promise<string> {
    return invoke<string>("voice_activation_status");
  }

  decline(): Promise<void> {
    return invoke("voice_activation_decline");
  }

  testPhrase(
    args: VoiceActivationTestPhraseArgs,
  ): Promise<VoiceActivationTestResult> {
    return invoke<VoiceActivationTestResult>("voice_activation_test_phrase", {
      args,
    });
  }

  recordSample(
    args: VoiceActivationRecordSampleArgs,
  ): Promise<RecordedVoiceSample> {
    return invoke<RecordedVoiceSample>("voice_activation_record_sample", {
      args,
    });
  }

  deleteSample(id: string): Promise<void> {
    return invoke("voice_activation_delete_sample", { id });
  }

  sampleAudio(id: string): Promise<number[]> {
    return invoke<number[]>("voice_activation_sample_audio", { id });
  }
}
