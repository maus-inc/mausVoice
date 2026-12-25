import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { setAppState } from "../store";

const transcribeMock = vi.hoisted(() => vi.fn());
const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("../sidecars", () => ({
  getLocalTranscriptionSidecarManager: () => ({ transcribe: transcribeMock }),
}));
vi.mock("../utils/secure-fetch.utils", () => ({ secureFetch: fetchMock }));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
  }),
}));

const { getTranscribeAudioRepo } = await import(".");
const { LocalTranscribeAudioRepo } = await import("./transcribe-audio.repo");

const useState = (mutate: (state: typeof INITIAL_APP_STATE) => void) => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.aiTranscription.mode = "local";
  mutate(state);
  setAppState(state, true);
};

const samples = new Float32Array(16_000).fill(0.1);

beforeEach(() => {
  transcribeMock.mockReset();
  fetchMock.mockReset();
});

describe("local transcription never reaches a cloud provider", () => {
  it("resolves the local repository and no API key", () => {
    useState(() => {});
    const { repo, apiKeyId } = getTranscribeAudioRepo();
    expect(repo).toBeInstanceOf(LocalTranscribeAudioRepo);
    expect(apiKeyId).toBeNull();
  });

  it("stays local when a cloud key is configured for another feature", () => {
    useState((state) => {
      state.apiKeyById["openai-key"] = {
        id: "openai-key",
        name: "OpenAI",
        provider: "openai",
        createdAt: "2026-06-03T00:00:00.000Z",
        keyFull: "sk-placeholder",
        transcriptionModel: "whisper-1",
      };
    });
    const { repo, apiKeyId } = getTranscribeAudioRepo();
    expect(repo).toBeInstanceOf(LocalTranscribeAudioRepo);
    expect(apiKeyId).toBeNull();
  });

  it("surfaces a local failure instead of transcribing through a provider", async () => {
    useState(() => {});
    transcribeMock.mockRejectedValue(
      new Error("local transcription engine stopped"),
    );
    const { repo } = getTranscribeAudioRepo();

    await expect(
      repo.transcribeAudio({ samples, sampleRate: 16_000 }),
    ).rejects.toThrow("local transcription engine stopped");
    expect(transcribeMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
