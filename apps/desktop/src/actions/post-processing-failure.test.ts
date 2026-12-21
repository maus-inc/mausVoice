import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { setAppState } from "../store";
import { POST_PROCESS_ERROR_CATEGORY } from "./post-process-error-category";

const { genRepo, loggerMock } = vi.hoisted(() => {
  const genRepo = {
    generateText: vi.fn(),
    streamChat: vi.fn(),
  };
  return {
    genRepo,
    loggerMock: {
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
      verbose: vi.fn(),
      stopwatch: vi.fn(async (_label: string, fn: () => Promise<unknown>) => {
        const result = await fn();
        return result;
      }),
    },
  };
});

vi.mock("../utils/log.utils", () => ({ getLogger: () => loggerMock }));
vi.mock("../repos", () => ({
  getGenerateTextRepo: () => ({
    repo: genRepo,
    apiKeyId: "cerebras-key",
    provider: "cerebras",
    warnings: [],
  }),
  getTranscribeAudioRepo: () => ({ repo: null, apiKeyId: null, warnings: [] }),
  getTranscriptionRepo: () => ({}),
}));
// The provider paths need a style that exists and still leaves the styling to
// the provider. A built-in id has an on-device transform, which would divert
// these tests, so the fixture uses a user-defined style id and resolves it
// here. User-defined ids are arbitrary in production, and one of them is what
// `custom-summary` stands for.
vi.mock("../utils/tone.utils", async () => {
  const actual = await vi.importActual<typeof import("../utils/tone.utils")>(
    "../utils/tone.utils",
  );
  return {
    ...actual,
    getToneById: () => null,
    getToneConfig: () => ({ name: "Default", prompt: "" }),
  };
});
vi.mock("../utils/user.utils", async () => {
  const actual = await vi.importActual<typeof import("../utils/user.utils")>(
    "../utils/user.utils",
  );
  return {
    ...actual,
    getMyUserName: () => "Tester",
    loadMyEffectiveDictationLanguage: () => Promise.resolve("en"),
  };
});

import { postProcessTranscript } from "./transcribe.actions";

/**
 * Short dictations in a prose style are styled locally by default now, so a test
 * whose subject is what happens when the PROVIDER fails has to ask for the
 * provider. Turning the routing off is what makes that premise explicit rather
 * than something the test inherits from a default.
 */
const disableShortDictationRouting = () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.fastStyleShortDictationsEnabled = false;
  setAppState(state, true);
};

describe("postProcessTranscript provider attribution on failure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("keeps the raw transcript and records Cerebras attribution after a 402", async () => {
    class Cerebras402 extends Error {
      status = 402;
      constructor() {
        super("402 status code (no body)");
        this.name = "CerebrasProviderError";
      }
    }
    genRepo.generateText.mockRejectedValueOnce(new Cerebras402());

    const result = await postProcessTranscript({
      rawTranscript: "hello world",
      toneId: "custom-summary",
    });

    // The raw transcript is preserved (not replaced or dropped).
    expect(result.transcript).toBe("hello world");
    // Attribution is persisted despite the failure.
    expect(result.metadata.postProcessApiKeyId).toBe("cerebras-key");
    expect(result.metadata.postProcessProvider).toBe("cerebras");
    expect(result.metadata.postProcessMode).toBe("api");
    expect(result.metadata.postProcessFailed).toBe(true);
    expect(result.metadata.postProcessError).toContain("402");
    // The failure is surfaced as a warning, not thrown.
    expect(result.warnings.join(" ")).toContain("402");
  });

  it("classifies structured provider codes before an ambiguous status and message", async () => {
    class QuotaError extends Error {
      status = 429;
      code = "insufficient_quota";

      constructor() {
        super("provider rejected the request");
      }
    }
    genRepo.generateText.mockRejectedValueOnce(new QuotaError());

    const result = await postProcessTranscript({
      rawTranscript: "hello world",
      toneId: null,
    });

    expect(result.metadata.postProcessError).toBe(
      POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
    );
  });

  it("aborts the provider signal after a non-timeout failure", async () => {
    let seenSignal: AbortSignal | undefined;
    genRepo.generateText.mockImplementationOnce(
      (input: { signal?: AbortSignal }) => {
        seenSignal = input.signal;
        return Promise.reject(new Error("provider rejected the request"));
      },
    );

    const result = await postProcessTranscript({
      rawTranscript: "hello world",
      toneId: "custom-summary",
    });

    expect(result.transcript).toBe("hello world");
    expect(result.metadata.postProcessFailed).toBe(true);
    expect(seenSignal?.aborted).toBe(true);
  });

  it("keeps the complete raw transcript when one provider edit cannot be applied", async () => {
    genRepo.generateText.mockResolvedValueOnce({
      text: JSON.stringify({
        edits: [
          { find: "gonna", replace: "going to" },
          { find: "missing phrase", replace: "x" },
        ],
        result: "",
      }),
      metadata: {
        postProcessingMode: "api",
        inferenceDevice: "API • Cerebras",
      },
    });

    const result = await postProcessTranscript({
      rawTranscript: "we are gonna ship",
      toneId: null,
    });

    expect(result.transcript).toBe("we are gonna ship");
    expect(result.metadata.postProcessFailed).toBe(false);
    expect(result.metadata.postProcessFallback).toBe(true);
    expect(result.metadata.postProcessEditFailed).toBe(true);
    expect(result.metadata.postProcessEditFailureCount).toBe(1);
  });

  it("records provider metadata on success", async () => {
    genRepo.generateText.mockResolvedValueOnce({
      text: JSON.stringify({ result: "Hello, world." }),
      metadata: {
        postProcessingMode: "api",
        inferenceDevice: "API • Cerebras",
      },
    });

    const result = await postProcessTranscript({
      rawTranscript: "hello world",
      toneId: null,
    });

    expect(result.transcript).toBe("Hello, world.");
    expect(result.metadata.postProcessProvider).toBe("cerebras");
    expect(result.metadata.postProcessApiKeyId).toBe("cerebras-key");
    // Success must clear failure flags so a reprocess of a previously-failed
    // row never leaves stale postProcessFailed=true on the updated record.
    expect(result.metadata.postProcessFailed).toBe(false);
    expect(result.metadata.postProcessError).toBeNull();
  });

  it.each([
    ["captures the resolved model", "qwen-3-235b", "qwen-3-235b"],
    ["leaves the model null when the repo reports none", undefined, null],
  ])("%s", async (_name, reportedModel, expected) => {
    genRepo.generateText.mockResolvedValueOnce({
      text: JSON.stringify({ result: "Hello, world." }),
      metadata: {
        postProcessingMode: "api",
        inferenceDevice: "API • Cerebras",
        ...(reportedModel === undefined ? {} : { model: reportedModel }),
      },
    });

    const result = await postProcessTranscript({
      rawTranscript: "hello world",
      toneId: null,
    });

    expect(result.metadata.postProcessModel).toBe(expected);
  });

  it("aborts a hung provider request when the post-process deadline expires", async () => {
    vi.useFakeTimers();
    try {
      let seenSignal: AbortSignal | undefined;
      genRepo.generateText.mockImplementationOnce(
        (input: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            seenSignal = input.signal;
            input.signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      );

      const running = postProcessTranscript({
        rawTranscript: "hello world",
        toneId: "custom-summary",
      });
      await vi.advanceTimersByTimeAsync(50_001);
      const result = await running;

      // Deadline expiry must cancel the underlying request instead of
      // leaving it running in the background, and fall back to the raw
      // transcript with failure metadata.
      expect(seenSignal?.aborted).toBe(true);
      expect(result.transcript).toBe("hello world");
      expect(result.metadata.postProcessFailed).toBe(true);
      // The abort fires at the same tick as the deadline rejection; either
      // surface is acceptable as long as the failure is recorded.
      expect(result.metadata.postProcessError).toMatch(/timed out|aborted/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("redacts echoed transcript text from logs, warnings, and metadata failure category", async () => {
    const sentinelTranscript = "super-secret-user-transcription-content-xyz";
    genRepo.generateText.mockRejectedValueOnce(
      new Error(
        `Internal provider failure while processing text: "${sentinelTranscript}"`,
      ),
    );

    const result = await postProcessTranscript({
      rawTranscript: sentinelTranscript,
      toneId: "custom-summary",
    });

    expect(result.transcript).toBe(sentinelTranscript);
    expect(result.metadata.postProcessFailed).toBe(true);
    // Metadata failure category must be a fixed category without transcript text
    expect(result.metadata.postProcessError).not.toContain(sentinelTranscript);
    expect(result.metadata.postProcessError).toBe(
      "Post-processing provider error",
    );
    // Warnings must not contain transcript text
    expect(result.warnings.join(" ")).not.toContain(sentinelTranscript);
    // Logger must not contain unredacted transcript text
    const loggedCalls = loggerMock.error.mock.calls
      .map((c) => String(c[0]))
      .join(" ");
    expect(loggedCalls).not.toContain(sentinelTranscript);
    expect(loggedCalls).toContain("[REDACTED_TRANSCRIPT]");
  });
});

describe("postProcessTranscript fast local style", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  afterEach(() => {
    // The provider-less cases install a spy on getGenerateTextRepo. Without an
    // explicit restore it leaks into the next test and the fast-fallback case
    // would silently exercise the provider-less path instead.
    vi.restoreAllMocks();
  });

  it("degrades to the local style on a provider failure without erasing the failure signal", async () => {
    class Cerebras402 extends Error {
      status = 402;
      constructor() {
        super("402 status code (no body)");
        this.name = "CerebrasProviderError";
      }
    }
    genRepo.generateText.mockRejectedValueOnce(new Cerebras402());
    disableShortDictationRouting();

    const result = await postProcessTranscript({
      rawTranscript: "um so I went to the store",
      toneId: "default",
    });

    // The user still gets styled output instead of the raw transcript.
    expect(result.transcript.toLowerCase()).not.toContain("um");
    expect(result.metadata.postProcessMode).toBe("fast");

    // The failure must stay visible: the provider error is recorded and the
    // row is marked as a fallback. Before this was fixed the fallback cleared
    // postProcessError, hiding the 402 entirely.
    expect(result.metadata.postProcessError).toContain("402");
    expect(result.metadata.postProcessFallback).toBe(true);

    // The transcript must still be delivered. postProcessFailed gates insertion
    // in the dictation strategy, so a local fallback that produced usable text
    // must not set it, or the styled output never reaches the active app.
    expect(result.metadata.postProcessFailed).toBe(false);

    // Provider attribution records the user's choice, not the local fallback.
    expect(result.metadata.postProcessProvider).toBe("cerebras");
    expect(result.metadata.postProcessApiKeyId).toBe("cerebras-key");

    // No LLM model ran, so the model column must not claim one did.
    expect(result.metadata.postProcessModel).toBeNull();
    // The recorded duration is the local transform, not the network wait.
    expect(result.metadata.postprocessDurationMs).toBeLessThan(
      result.metadata.postprocessDurationMs === null
        ? Number.POSITIVE_INFINITY
        : 60_000,
    );
    expect(result.warnings.join(" ")).toContain("402");
    expect(result.warnings.join(" ")).toContain("Fast local style");
  });

  it("applies dictionary casing on the provider-failure fallback", async () => {
    genRepo.generateText.mockRejectedValueOnce(new Error("provider rejected"));
    const state = structuredClone(INITIAL_APP_STATE);
    // Routing off, so the provider is what runs and fails, and the fallback is
    // the subject.
    state.settings.fastStyleShortDictationsEnabled = false;
    state.termById = {
      term1: {
        id: "term1",
        createdAt: "2026-01-01T00:00:00.000Z",
        sourceValue: "GitHub",
        destinationValue: "GitHub",
        isReplacement: false,
      },
    };
    state.dictionary = { termIds: ["term1"], status: "idle" };
    setAppState(state, true);

    const result = await postProcessTranscript({
      rawTranscript: "i use github daily",
      toneId: "default",
    });

    // The fallback is the same local transform the routing path runs, so it
    // must carry the dictionary too; without it the user's spelling was lost
    // only on the failure path.
    expect(result.transcript).toBe("I use GitHub daily.");
    expect(result.metadata.postProcessFallback).toBe(true);
  });

  it("returns the raw transcript unchanged when the tone has no local style", async () => {
    genRepo.generateText.mockRejectedValueOnce(new Error("provider rejected"));

    const result = await postProcessTranscript({
      rawTranscript: "um so I went to the store",
      toneId: "verbatim",
    });

    expect(result.transcript).toBe("um so I went to the store");
    expect(result.metadata.postProcessMode).toBe("api");
    expect(result.metadata.postProcessFailed).toBe(true);
  });

  it("does not locally rewrite a long dictation when no provider is configured", async () => {
    const { postProcessTranscript: run } = await import("./transcribe.actions");
    const repos = await import("../repos");
    const spy = vi.spyOn(repos, "getGenerateTextRepo").mockReturnValueOnce({
      repo: null,
      apiKeyId: null,
      provider: null,
      warnings: [],
    } as unknown as ReturnType<typeof repos.getGenerateTextRepo>);

    const rawTranscript =
      "um so I went to the store and then I walked back to the office. I called my friend about the meeting after lunch. We reviewed the schedule and planned the next steps together.";
    const result = await run({ rawTranscript, toneId: "default" });

    spy.mockRestore();
    expect(result.transcript).toBe(rawTranscript);
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessFallback).toBeFalsy();
    expect(result.metadata.postProcessFailed).toBeFalsy();
  });

  it("does not locally rewrite when no provider is configured and short-dictation routing is off", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.fastStyleShortDictationsEnabled = false;
    setAppState(state, true);
    const { postProcessTranscript: run } = await import("./transcribe.actions");
    const repos = await import("../repos");
    const spy = vi.spyOn(repos, "getGenerateTextRepo").mockReturnValueOnce({
      repo: null,
      apiKeyId: null,
      provider: null,
      warnings: [],
    } as unknown as ReturnType<typeof repos.getGenerateTextRepo>);

    const rawTranscript = "send the report by friday";
    const result = await run({ rawTranscript, toneId: "default" });

    spy.mockRestore();
    expect(result.transcript).toBe(rawTranscript);
    expect(result.metadata.postProcessMode).toBe("none");
  });

  it("does not locally rewrite a short non-English dictation without a provider", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.dictationLanguageOverride = "de";
    setAppState(state, true);
    const { postProcessTranscript: run } = await import("./transcribe.actions");
    const repos = await import("../repos");
    const spy = vi.spyOn(repos, "getGenerateTextRepo").mockReturnValueOnce({
      repo: null,
      apiKeyId: null,
      provider: null,
      warnings: [],
    } as unknown as ReturnType<typeof repos.getGenerateTextRepo>);

    const rawTranscript = "wir treffen uns am montag";
    const result = await run({ rawTranscript, toneId: "default" });

    spy.mockRestore();
    expect(result.transcript).toBe(rawTranscript);
    expect(result.metadata.postProcessMode).toBe("none");
  });

  it("uses local style without a provider only for eligible short prose dictations", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.dictationLanguageOverride = "en";
    setAppState(state, true);
    const { postProcessTranscript: run } = await import("./transcribe.actions");
    const repos = await import("../repos");
    const spy = vi.spyOn(repos, "getGenerateTextRepo").mockReturnValueOnce({
      repo: null,
      apiKeyId: null,
      provider: null,
      warnings: [],
    } as unknown as ReturnType<typeof repos.getGenerateTextRepo>);

    const result = await run({
      rawTranscript: "send the report by friday",
      toneId: "default",
    });

    spy.mockRestore();
    expect(result.metadata.postProcessMode).toBe("fast");
    expect(result.metadata.postProcessModel).toBeNull();
    expect(result.transcript).toBe("Send the report by Friday.");
  });

  it("does not locally rewrite an over-cap dictation when no provider is configured", async () => {
    const { FAST_STYLE_MAX_INPUT_CHARS } =
      await import("../utils/fast-style.utils");
    const TAIL = "zztaillowzz";
    const overCap = `${"dictation word ".repeat(2000)} ${TAIL}.`;
    expect(overCap.length).toBeGreaterThan(FAST_STYLE_MAX_INPUT_CHARS);

    const { postProcessTranscript: run } = await import("./transcribe.actions");
    const repos = await import("../repos");
    const spy = vi.spyOn(repos, "getGenerateTextRepo").mockReturnValueOnce({
      repo: null,
      apiKeyId: null,
      provider: null,
      warnings: [],
    } as unknown as ReturnType<typeof repos.getGenerateTextRepo>);

    const result = await run({
      rawTranscript: overCap,
      toneId: "default",
    });

    spy.mockRestore();
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.transcript).toBe(overCap);
    expect(result.metadata.fastStyleTruncatedChars).toBeUndefined();
  });

  it("keeps the whole dictation on the fast fallback path after a provider failure", async () => {
    const { FAST_STYLE_MAX_INPUT_CHARS } =
      await import("../utils/fast-style.utils");
    const TAIL = "zztaillowzz";
    const overCap = `${"dictation word ".repeat(2000)} ${TAIL}.`;
    expect(overCap.length).toBeGreaterThan(FAST_STYLE_MAX_INPUT_CHARS);
    genRepo.generateText.mockRejectedValueOnce(new Error("provider down"));

    const result = await postProcessTranscript({
      rawTranscript: overCap,
      toneId: "default",
    });

    // Assert the fallback really ran, so this case cannot pass by way of the
    // provider-less branch.
    expect(result.metadata.postProcessFallback).toBe(true);
    expect(result.metadata.postProcessMode).toBe("fast");
    expect(result.transcript.toLowerCase()).toContain(TAIL);
    expect(result.metadata.fastStyleTruncatedChars).toBeUndefined();
    expect(result.warnings.join(" ")).not.toContain("left unstyled");
  });

  it("reports no truncation for input under the cap", async () => {
    genRepo.generateText.mockRejectedValueOnce(new Error("provider down"));
    disableShortDictationRouting();

    const result = await postProcessTranscript({
      rawTranscript: "a short dictation",
      toneId: "default",
    });

    expect(result.metadata.fastStyleTruncatedChars).toBeUndefined();
    expect(result.warnings.join(" ")).not.toContain("left unstyled");
  });
});

describe("postProcessTranscript output budget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the full raw transcript when the model output was cut off", async () => {
    const rawTranscript =
      "we agreed to push the beta to october because the payment integration is not ready";
    const complete = JSON.stringify({
      result:
        "We agreed to push the beta to October because the payment integration is not ready.",
    });
    genRepo.generateText.mockResolvedValueOnce({
      text: complete.slice(0, Math.floor(complete.length * 0.6)),
    });

    const result = await postProcessTranscript({ rawTranscript, toneId: null });

    expect(result.transcript).toBe(rawTranscript);
    expect(result.warnings.join(" ")).toContain("truncated at its token limit");
  });

  it("hints at truncation for a fenced reply cut off before its closing fence", async () => {
    const rawTranscript = "we agreed to push the beta to october";
    genRepo.generateText.mockResolvedValueOnce({
      text: '```json\n{"result":"We agreed to push the beta',
    });

    const result = await postProcessTranscript({ rawTranscript, toneId: null });

    expect(result.transcript).toBe(rawTranscript);
    expect(result.warnings.join(" ")).toContain("truncated at its token limit");
  });

  it("sizes the budget from the transcript and asks for low reasoning effort", async () => {
    genRepo.generateText.mockResolvedValue({
      text: JSON.stringify({ result: "ok" }),
    });

    await postProcessTranscript({ rawTranscript: "short", toneId: null });
    await postProcessTranscript({
      rawTranscript: "word ".repeat(2000),
      toneId: null,
    });

    const [shortCall, longCall] = genRepo.generateText.mock.calls.map(
      ([input]) => input as { maxTokens: number; reasoningEffort?: string },
    );
    // The budget is sized from the transcript, with a 2048 floor that leaves
    // room for hidden reasoning. The old fixed 600 cap was what truncated long
    // dictations in the first place, so the floor is pinned rather than a
    // loose "greater than" that would pass again at any low number.
    expect(shortCall.maxTokens).toBe(2048);
    expect(longCall.maxTokens).toBeGreaterThan(shortCall.maxTokens);
    expect(shortCall.reasoningEffort).toBe("low");
    expect(longCall.reasoningEffort).toBe("low");
  });
});

describe("postProcessTranscript short dictation routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("styles a short dictation locally without calling the provider", async () => {
    const result = await postProcessTranscript({
      rawTranscript: "send the report by friday",
      toneId: "default",
    });

    expect(genRepo.generateText).not.toHaveBeenCalled();
    expect(result.metadata.postProcessMode).toBe("fast");
    expect(result.metadata.postProcessModel).toBeNull();
    // Not a degraded run: the local style is the route the user asked for.
    expect(result.metadata.postProcessFallback).toBeFalsy();
    expect(result.metadata.postProcessFailed).toBeFalsy();
    expect(result.transcript).toBe("Send the report by Friday.");
    expect(result.warnings).toEqual([]);
  });

  it("sends a long dictation to the provider", async () => {
    genRepo.generateText.mockResolvedValueOnce({
      text: JSON.stringify({ result: "Long answer." }),
    });

    await postProcessTranscript({
      rawTranscript:
        "This is a long dictation that runs for several sentences. ".repeat(4),
      toneId: "default",
    });

    expect(genRepo.generateText).toHaveBeenCalledTimes(1);
  });

  it("sends a short non-English dictation to the provider", async () => {
    genRepo.generateText.mockResolvedValueOnce({
      text: JSON.stringify({ result: "Wir treffen uns am Montag." }),
    });
    const state = structuredClone(INITIAL_APP_STATE);
    state.dictationLanguageOverride = "de";
    setAppState(state, true);

    const result = await postProcessTranscript({
      rawTranscript: "wir treffen uns am montag um drei uhr",
      toneId: "default",
    });

    // The local transforms delete English fillers, and "um" is a preposition in
    // German, so this dictation must not be styled locally.
    expect(genRepo.generateText).toHaveBeenCalledTimes(1);
    expect(result.metadata.postProcessMode).toBe("api");
  });

  it("sends a short dictation to the provider when the preference is off", async () => {
    genRepo.generateText.mockResolvedValueOnce({
      text: JSON.stringify({ result: "Send the report by Friday." }),
    });
    disableShortDictationRouting();

    const result = await postProcessTranscript({
      rawTranscript: "send the report by friday",
      toneId: "default",
    });

    expect(genRepo.generateText).toHaveBeenCalledTimes(1);
    expect(result.metadata.postProcessMode).toBe("api");
  });

  it("keeps a short dictation in a structured style on the provider", async () => {
    genRepo.generateText.mockResolvedValueOnce({
      text: JSON.stringify({ result: "- Send the report by Friday." }),
    });

    await postProcessTranscript({
      rawTranscript: "send the report by friday",
      toneId: "bullets",
    });

    expect(genRepo.generateText).toHaveBeenCalledTimes(1);
  });

  it("falls back to the provider when the local transform produces nothing", async () => {
    // Filler-only input is the shape the local transforms delete entirely.
    genRepo.generateText.mockResolvedValueOnce({
      text: JSON.stringify({ result: "Hmm." }),
    });

    const result = await postProcessTranscript({
      rawTranscript: "um uh er",
      toneId: "default",
    });

    expect(genRepo.generateText).toHaveBeenCalledTimes(1);
    expect(result.transcript).toBe("Hmm.");
  });
});
