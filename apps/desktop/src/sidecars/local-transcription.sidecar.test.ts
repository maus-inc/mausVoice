import { afterEach, describe, expect, it, vi } from "vitest";

const secureFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../utils/secure-fetch.utils", () => ({
  secureFetch: secureFetchMock,
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    verbose: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  }),
}));

import { LocalTranscriptionSidecar } from "./local-transcription.sidecar";

type SidecarInternals = {
  ensureModelReady: () => Promise<void>;
  resetRuntime: () => Promise<void>;
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });

const transcribeInput = (signal: AbortSignal) => ({
  model: "tiny" as const,
  samples: new Float32Array(160),
  sampleRate: 16000,
  preferGpu: false,
  signal,
});

afterEach(() => {
  vi.restoreAllMocks();
  secureFetchMock.mockReset();
});

describe("LocalTranscriptionSidecar abort handling", () => {
  it("aborts finalize without retrying or resetting the runtime, then releases the session", async () => {
    const sidecar = new LocalTranscriptionSidecar("cpu");
    const internals = sidecar as unknown as SidecarInternals;
    vi.spyOn(sidecar, "ensureStarted").mockResolvedValue({
      baseUrl: "http://127.0.0.1:1",
    } as Awaited<ReturnType<typeof sidecar.ensureStarted>>);
    vi.spyOn(internals, "ensureModelReady").mockResolvedValue();
    const resetRuntime = vi
      .spyOn(internals, "resetRuntime")
      .mockResolvedValue();

    const controller = new AbortController();
    const calls: string[] = [];
    secureFetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const call = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
      calls.push(call);
      if (call === "POST /v1/transcriptions/sessions") {
        return Promise.resolve(json({ sessionId: "s1" }));
      }
      if (call.endsWith("/finalize")) {
        controller.abort();
        expect(init?.signal?.aborted).toBe(true);
        return Promise.reject(new DOMException("aborted", "AbortError"));
      }
      return Promise.resolve(json({}));
    });

    await expect(
      sidecar.transcribe(transcribeInput(controller.signal)),
    ).rejects.toThrow("aborted");

    expect(calls.filter((call) => call.endsWith("/finalize"))).toHaveLength(1);
    expect(calls).toContain("DELETE /v1/transcriptions/sessions/s1");
    expect(resetRuntime).not.toHaveBeenCalled();
  });

  it("does not retry an inference timeout from finalize", async () => {
    const sidecar = new LocalTranscriptionSidecar("cpu");
    const internals = sidecar as unknown as SidecarInternals;
    vi.spyOn(sidecar, "ensureStarted").mockResolvedValue({
      baseUrl: "http://127.0.0.1:1",
    } as Awaited<ReturnType<typeof sidecar.ensureStarted>>);
    vi.spyOn(internals, "ensureModelReady").mockResolvedValue();

    const calls: string[] = [];
    secureFetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const call = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
      calls.push(call);
      if (call === "POST /v1/transcriptions/sessions") {
        return Promise.resolve(json({ sessionId: "s1" }));
      }
      if (call.endsWith("/finalize")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: "inference_timeout",
                message: "inference timed out after 75000ms",
              },
            }),
            { status: 504, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(json({}));
    });

    await expect(
      sidecar.transcribe(transcribeInput(new AbortController().signal)),
    ).rejects.toThrow("timed out");

    // Retrying a timeout starts a second native inference while the first is
    // still winding down. One attempt is the contract.
    expect(calls.filter((call) => call.endsWith("/finalize"))).toHaveLength(1);
    expect(calls).toContain("DELETE /v1/transcriptions/sessions/s1");
  });

  it("stops uploading queued chunks once aborted", async () => {
    const sidecar = new LocalTranscriptionSidecar("cpu");
    const internals = sidecar as unknown as SidecarInternals;
    vi.spyOn(sidecar, "ensureStarted").mockResolvedValue({
      baseUrl: "http://127.0.0.1:1",
    } as Awaited<ReturnType<typeof sidecar.ensureStarted>>);
    vi.spyOn(internals, "ensureModelReady").mockResolvedValue();

    const controller = new AbortController();
    const calls: string[] = [];
    secureFetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const call = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
      calls.push(call);
      if (call === "POST /v1/transcriptions/sessions") {
        return Promise.resolve(json({ sessionId: "s2" }));
      }
      if (call.endsWith("/chunks")) {
        controller.abort();
        expect(init?.signal?.aborted).toBe(true);
        return Promise.reject(new DOMException("aborted", "AbortError"));
      }
      return Promise.resolve(json({}));
    });

    await expect(
      sidecar.transcribe({
        ...transcribeInput(controller.signal),
        samples: new Float32Array(16_000 * 3),
      }),
    ).rejects.toThrow();

    expect(calls.filter((call) => call.endsWith("/chunks"))).toHaveLength(1);
    expect(calls.some((call) => call.endsWith("/finalize"))).toBe(false);
    expect(calls).toContain("DELETE /v1/transcriptions/sessions/s2");
  });

  it("does not open a session when already aborted", async () => {
    const sidecar = new LocalTranscriptionSidecar("cpu");
    const controller = new AbortController();
    controller.abort();

    await expect(
      sidecar.transcribe(transcribeInput(controller.signal)),
    ).rejects.toThrow();
    expect(secureFetchMock).not.toHaveBeenCalled();
  });
});

describe("LocalTranscriptionSidecar stale session handling", () => {
  const streamingInput = {
    model: "tiny" as const,
    sampleRate: 16000,
    preferGpu: false,
  };

  const prepare = async () => {
    const sidecar = new LocalTranscriptionSidecar("cpu");
    const internals = sidecar as unknown as SidecarInternals;
    vi.spyOn(sidecar, "ensureStarted").mockResolvedValue({
      baseUrl: "http://127.0.0.1:1",
    } as Awaited<ReturnType<typeof sidecar.ensureStarted>>);
    vi.spyOn(internals, "ensureModelReady").mockResolvedValue();
    return { sidecar, internals };
  };

  it("reports a session the sidecar already dropped as one actionable error", async () => {
    const { sidecar, internals } = await prepare();
    const resetRuntime = vi
      .spyOn(internals, "resetRuntime")
      .mockResolvedValue();
    const calls: string[] = [];
    secureFetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const call = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
      calls.push(call);
      if (call === "POST /v1/transcriptions/sessions") {
        return Promise.resolve(json({ sessionId: "s1" }));
      }
      if (call === "POST /v1/transcriptions/sessions/s1/finalize") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: "session_not_found",
                message:
                  "transcription session does not exist or has already completed",
              },
            }),
            { status: 404, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(json({}));
    });

    const session = await sidecar.createStreamingSession(streamingInput);
    session.writeAudioChunk(new Float32Array(16));

    await expect(session.finalize()).rejects.toThrow(
      "does not exist or has already completed",
    );
    expect(calls.filter((call) => call.endsWith("/finalize"))).toHaveLength(1);
    expect(resetRuntime).not.toHaveBeenCalled();
  });

  it("keeps the transcript when the sidecar dropped the session before release", async () => {
    const { sidecar } = await prepare();
    secureFetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const call = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
      if (call === "POST /v1/transcriptions/sessions") {
        return Promise.resolve(json({ sessionId: "s1" }));
      }
      if (call === "POST /v1/transcriptions/sessions/s1/finalize") {
        return Promise.resolve(
          json({
            text: "hello",
            model: "tiny",
            inferenceDevice: "CPU",
            durationMs: 1,
            segments: [],
          }),
        );
      }
      if (call === "DELETE /v1/transcriptions/sessions/s1") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: "session_not_found",
                message: "transcription session does not exist",
              },
            }),
            { status: 404, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(json({}));
    });

    const session = await sidecar.createStreamingSession(streamingInput);
    session.writeAudioChunk(new Float32Array(16));

    await expect(session.finalize()).resolves.toMatchObject({ text: "hello" });
  });
});

describe("LocalTranscriptionSidecar shared model download", () => {
  /**
   * A fake sidecar server with the job registry the real one keeps: one job per
   * model, and a second POST for a model that is already downloading answers
   * with the running job instead of starting another. That is what lets this
   * harness tell a joined transfer from an independent one.
   */
  const createServer = () => {
    const jobs = new Map<string, string>();
    const created: string[] = [];
    const polls: string[] = [];
    let jobSeq = 0;

    secureFetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      const method = init?.method ?? "GET";

      const start = /^\/v1\/models\/([^/]+)\/download$/.exec(path);
      if (method === "POST" && start) {
        const model = start[1];
        let jobId = jobs.get(model);
        if (!jobId) {
          jobId = `job-${(jobSeq += 1)}`;
          jobs.set(model, jobId);
          created.push(model);
        }
        return Promise.resolve(
          json({ jobId, status: "downloading", progress: 0.1 }),
        );
      }

      const poll = /^\/v1\/models\/([^/]+)\/download\/([^/]+)$/.exec(path);
      if (poll) {
        polls.push(`${poll[1]}:${poll[2]}`);
        return Promise.resolve(
          json({ jobId: poll[2], status: "completed", progress: 1 }),
        );
      }

      if (path.endsWith("/status")) {
        return Promise.resolve(json({ downloaded: true, valid: true }));
      }

      return Promise.resolve(json({}));
    });

    return { jobs, created, polls };
  };

  const startSidecar = () => {
    const sidecar = new LocalTranscriptionSidecar("cpu");
    vi.spyOn(sidecar, "ensureStarted").mockResolvedValue({
      baseUrl: "http://127.0.0.1:1",
    } as Awaited<ReturnType<typeof sidecar.ensureStarted>>);
    return sidecar;
  };

  it("joins the running job for a model instead of starting a second one", async () => {
    const server = createServer();
    const sidecar = startSidecar();
    const firstProgress: number[] = [];
    const secondProgress: number[] = [];

    const [first, second] = await Promise.all([
      sidecar.downloadModel("sense-voice", (snapshot) => {
        firstProgress.push(snapshot.progress ?? 0);
      }),
      sidecar.downloadModel("sense-voice", (snapshot) => {
        secondProgress.push(snapshot.progress ?? 0);
      }),
    ]);

    // One job was created for the shared model, and both callers polled it.
    expect(server.created).toEqual(["sense-voice"]);
    expect(server.polls).toEqual(["sense-voice:job-1", "sense-voice:job-1"]);
    expect(first).toEqual({ downloaded: true, valid: true });
    expect(second).toEqual({ downloaded: true, valid: true });
    expect(firstProgress).toEqual([0.1, 1]);
    expect(secondProgress).toEqual([0.1, 1]);
  });

  it("starts a separate job for a different model", async () => {
    const server = createServer();
    const sidecar = startSidecar();

    await Promise.all([
      sidecar.downloadModel("sense-voice"),
      sidecar.downloadModel("base"),
    ]);

    // The counterpart to the join above: two models are two transfers, so the
    // harness is measuring sharing rather than collapsing every download.
    expect(server.created).toEqual(["sense-voice", "base"]);
    expect(server.polls).toEqual(["sense-voice:job-1", "base:job-2"]);
  });
});
