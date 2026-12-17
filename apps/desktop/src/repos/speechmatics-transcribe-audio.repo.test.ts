import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const secureFetch = vi.hoisted(() => vi.fn());

vi.mock("../utils/secure-fetch.utils", () => ({ secureFetch }));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ error: vi.fn(), info: vi.fn(), verbose: vi.fn() }),
}));

import { SpeechmaticsTranscribeAudioRepo } from "./transcribe-audio.repo";

const input = {
  samples: new Float32Array(1_600).fill(0.1),
  sampleRate: 16_000,
  language: "en-US",
  hallucinationFilterEnabled: false,
};

const jsonResponse = (payload: unknown) =>
  new Response(JSON.stringify(payload), {
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  secureFetch.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Speechmatics batch transcription", () => {
  it("submits a WAV job with the saved API key and returns completed text", async () => {
    secureFetch.mockResolvedValueOnce(
      jsonResponse({ id: "job-1", status: "done", txt: "Hello from batch." }),
    );
    const repo = new SpeechmaticsTranscribeAudioRepo(" speechmatics-secret ");

    await expect(repo.transcribeAudio(input)).resolves.toMatchObject({
      text: "Hello from batch.",
      metadata: {
        inferenceDevice: "API • Speechmatics (Batch)",
        transcriptionMode: "api",
      },
    });

    const [url, request] = secureFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://eu1.asr.api.speechmatics.com/v2/jobs");
    expect(request.method).toBe("POST");
    expect(request.headers).toMatchObject({
      Authorization: "Bearer speechmatics-secret",
    });
    const form = request.body as FormData;
    expect(form.get("config")).toBe(
      JSON.stringify({
        type: "transcription",
        transcription_config: { language: "en" },
      }),
    );
    expect(form.get("data_file")).toBeInstanceOf(Blob);
    expect(String(url)).not.toContain("speechmatics-secret");
  });

  it("allows low-confidence automatic language identification to return its best result", async () => {
    secureFetch.mockResolvedValueOnce(
      jsonResponse({ id: "job-auto", status: "done", txt: "Detected speech." }),
    );
    const repo = new SpeechmaticsTranscribeAudioRepo("speechmatics-secret");

    await expect(
      repo.transcribeAudio({ ...input, language: "auto" }),
    ).resolves.toMatchObject({ text: "Detected speech." });

    const request = secureFetch.mock.calls[0]?.[1] as RequestInit | undefined;
    if (!(request?.body instanceof FormData)) {
      throw new Error("Expected a Speechmatics multipart batch request");
    }
    const form = request.body;
    expect(JSON.parse(String(form.get("config")))).toEqual({
      type: "transcription",
      transcription_config: {
        language: "auto",
        language_identification_config: { low_confidence_action: "allow" },
      },
    });
  });

  it("times out a status poll that never returns instead of hanging past the job deadline", async () => {
    vi.useFakeTimers();
    secureFetch
      .mockResolvedValueOnce(jsonResponse({ id: "job-stalled" }))
      .mockImplementationOnce(() => new Promise<Response>(() => undefined));
    const repo = new SpeechmaticsTranscribeAudioRepo("speechmatics-secret");
    const pending = repo.transcribeAudio(input);
    const rejection = expect(pending).rejects.toThrow(
      "Speechmatics batch transcription timed out",
    );
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(120_001);

    await rejection;
  });

  it("polls an accepted job and downloads its transcript after completion", async () => {
    secureFetch
      .mockResolvedValueOnce(jsonResponse({ id: "job-2" }))
      .mockResolvedValueOnce(jsonResponse({ job: { status: "done" } }))
      .mockResolvedValueOnce(new Response("The job completed."));
    const repo = new SpeechmaticsTranscribeAudioRepo("speechmatics-secret");

    await expect(repo.transcribeAudio(input)).resolves.toMatchObject({
      text: "The job completed.",
    });

    expect(secureFetch).toHaveBeenCalledTimes(3);
    expect(secureFetch.mock.calls[1]?.[0]).toBe(
      "https://eu1.asr.api.speechmatics.com/v2/jobs/job-2",
    );
    expect(secureFetch.mock.calls[2]?.[0]).toBe(
      "https://eu1.asr.api.speechmatics.com/v2/jobs/job-2/transcript?format=txt",
    );
  }, 5_000);

  it("rejects invalid job IDs without requesting a user-controlled path", async () => {
    secureFetch.mockResolvedValueOnce(jsonResponse({ id: "../other-job" }));
    const repo = new SpeechmaticsTranscribeAudioRepo("speechmatics-secret");

    await expect(repo.transcribeAudio(input)).rejects.toThrow(
      "invalid batch job identifier",
    );
    expect(secureFetch).toHaveBeenCalledTimes(1);
  });
});
