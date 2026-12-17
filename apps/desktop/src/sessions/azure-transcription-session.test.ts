import { describe, expect, it, vi } from "vitest";
import type { StreamingFinalizeSettlement } from "@maus-inc/voice-ai";

const createAzureStreamingSession = vi.hoisted(() => vi.fn());

vi.mock("@maus-inc/voice-ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@maus-inc/voice-ai")>();
  return {
    ...actual,
    createAzureStreamingSession,
  };
});

vi.mock("../store", () => ({
  getAppState: () => ({ dictionaryEntries: [] }),
}));

vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    verbose: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock("../utils/prompt.utils", () => ({
  AZURE_PHRASE_LIST_BUDGET: 100,
  buildProviderVocabulary: () => ({ terms: [], warning: null }),
  collectDictionaryEntries: () => [],
}));

vi.mock("../utils/user.utils", () => ({
  loadMyEffectiveDictationLanguage: async () => "en-US",
}));

import { AzureTranscriptionSession } from "./azure-transcription-session";

const streamSession = (
  settlement: StreamingFinalizeSettlement,
  transcript = "azure words",
) => {
  const cleanup = vi.fn();
  createAzureStreamingSession.mockResolvedValue({
    writeAudioChunk: vi.fn(),
    cleanup,
    finalize: async () => ({ transcript, settlement }),
  });
  return { cleanup };
};

const startSession = async () => {
  const session = new AzureTranscriptionSession("key", "eastus");
  await session.onRecordingStart(16_000);
  return session;
};

describe("AzureTranscriptionSession settlement mapping", () => {
  it("reports committed recognition segments while the recording is active", async () => {
    streamSession("confirmed");
    const session = new AzureTranscriptionSession("key", "eastus");
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    await session.onRecordingStart(16_000);

    const options = createAzureStreamingSession.mock.calls[0]?.[0];
    options?.onFinalResult?.("first segment");

    expect(session.supportsStreaming()).toBe(true);
    expect(onSegment).toHaveBeenCalledWith("first segment");
  });

  it("reports a confirmed stop with no warnings", async () => {
    streamSession("confirmed");
    const session = await startSession();

    const result = await session.finalize({ samples: [], sampleRate: 16_000 });

    expect(result.rawTranscript).toBe("azure words");
    expect(result.warnings).toEqual([]);
    expect(result.metadata.transcriptionMode).toBe("api");
  });

  it("keeps the transcript and warns when the recognizer timed out", async () => {
    streamSession("timeout");
    const session = await startSession();

    const result = await session.finalize({ samples: [], sampleRate: 16_000 });

    expect(result.rawTranscript).toBe("azure words");
    expect(result.warnings).toEqual([
      "Azure did not report the end of the recording before this app stopped waiting, so the transcript may be missing the last words.",
    ]);
  });

  it("warns that the audio was never sent when the recognizer was gone", async () => {
    streamSession("not_open");
    const session = await startSession();

    const result = await session.finalize({ samples: [], sampleRate: 16_000 });

    expect(result.warnings).toEqual([
      "Azure was no longer connected when the recording stopped, so the end of the recording could not be confirmed and the transcript may be missing the last words.",
    ]);
  });

  it("warns that the recognizer disconnected mid-finalize", async () => {
    streamSession("socket_closed");
    const session = await startSession();

    const result = await session.finalize({ samples: [], sampleRate: 16_000 });

    expect(result.warnings).toEqual([
      "Azure disconnected before reporting the end of the recording, so the transcript may be missing the last words.",
    ]);
  });

  it("reports a session that never started instead of an empty success", async () => {
    const session = new AzureTranscriptionSession("key", "eastus");

    const result = await session.finalize({ samples: [], sampleRate: 16_000 });

    expect(result.rawTranscript).toBeNull();
    expect(result.warnings).toEqual([
      "Azure streaming session was not established",
    ]);
  });
});
