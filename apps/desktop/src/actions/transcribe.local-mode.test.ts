import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { setAppState } from "../store";

const { genRepo, genState, loggerMock } = vi.hoisted(() => {
  const genRepo = { generateText: vi.fn(), streamChat: vi.fn() };
  return {
    genRepo,
    genState: { repoAvailable: true },
    loggerMock: {
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
      verbose: vi.fn(),
      stopwatch: vi.fn(async (_label: string, fn: () => Promise<unknown>) =>
        fn(),
      ),
    },
  };
});

vi.mock("../utils/log.utils", () => ({ getLogger: () => loggerMock }));
vi.mock("../repos", () => ({
  getGenerateTextRepo: () => ({
    repo: genState.repoAvailable ? genRepo : null,
    apiKeyId: "groq-key",
    provider: "groq",
    warnings: [],
  }),
  getTranscribeAudioRepo: () => ({ repo: null, apiKeyId: null, warnings: [] }),
  getTranscriptionRepo: () => ({}),
}));
vi.mock("../utils/user.utils", async () => {
  const actual = await vi.importActual<typeof import("../utils/user.utils")>(
    "../utils/user.utils",
  );
  return {
    ...actual,
    getMyUserName: () => "Tester",
    getMyDictationLanguage: () => "en",
    loadMyEffectiveDictationLanguage: () => Promise.resolve("en"),
  };
});

import { postProcessTranscript } from "./transcribe.actions";

const setMode = (
  mode: "none" | "api" | "local",
  mutate?: (state: typeof INITIAL_APP_STATE) => void,
) => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.aiPostProcessing.mode = mode;
  mutate?.(state);
  setAppState(state, true);
};

describe("Local post-processing mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    genState.repoAvailable = true;
  });

  it("styles a long dictation locally and never calls the provider", async () => {
    setMode("local");
    const transcript =
      "um so this is a long dictation that goes on for several sentences. It contains the the kind of filler and repetition a speaker produces. The local engine should clean every part of it without a provider request. A fourth sentence makes the length clearly past the short window.";

    const result = await postProcessTranscript({
      rawTranscript: transcript,
      toneId: "default",
      dictationLanguage: "en",
    });

    expect(genRepo.generateText).not.toHaveBeenCalled();
    expect(result.transcript.toLowerCase()).toContain("fourth sentence");
    expect(result.transcript).not.toContain("um so");
    expect(result.metadata.postProcessMode).toBe("fast");
  });

  it("returns the raw transcript for a custom prompt style instead of calling a provider", async () => {
    setMode("local");
    const result = await postProcessTranscript({
      rawTranscript: "this is a custom style",
      toneId: "my-custom-tone",
      dictationLanguage: "en",
    });

    expect(genRepo.generateText).not.toHaveBeenCalled();
    expect(result.transcript).toBe("this is a custom style");
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.warnings.join(" ")).toContain("needs AI post-processing");
  });

  it("returns the raw transcript for a non-English dictation in Local mode", async () => {
    setMode("local");
    const result = await postProcessTranscript({
      rawTranscript: "Wir treffen uns am Montag um drei Uhr.",
      toneId: "default",
      dictationLanguage: "de",
    });

    expect(genRepo.generateText).not.toHaveBeenCalled();
    expect(result.transcript).toBe("Wir treffen uns am Montag um drei Uhr.");
    expect(result.warnings.join(" ")).toContain("English only");
  });

  it("runs a local style on device even when API mode is selected", async () => {
    setMode("api");
    const result = await postProcessTranscript({
      rawTranscript: "um please send the teh report",
      toneId: "local-standard",
      dictationLanguage: "en",
    });

    expect(genRepo.generateText).not.toHaveBeenCalled();
    expect(result.transcript).toContain("send the report");
    expect(result.metadata.postProcessMode).toBe("fast");
  });

  it("does not run English rules on a non-English provider-less fallback", async () => {
    genState.repoAvailable = false;
    setMode("none");
    const result = await postProcessTranscript({
      rawTranscript: "Wir treffen uns am Montag.",
      toneId: "default",
      dictationLanguage: "de",
    });

    expect(result.transcript).toBe("Wir treffen uns am Montag.");
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.warnings.join(" ")).toContain("English only");
  });
});
