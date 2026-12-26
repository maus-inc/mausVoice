// Opt-in: drives the real desktop sidecar client against a real sidecar
// binary. Set MAUS_LOCAL_SIDECAR_BIN to the built rust-transcription-cpu and
// MAUS_LOCAL_SIDECAR_MODELS to the app data directory whose transcription-models
// subdirectory holds ggml-tiny.bin, which is the layout the client resolves. Only the
// Tauri shell and path adapters are replaced; every request, retry, timeout
// and payload is the code the app runs.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseWavFile } from "../helpers/wav.utils";

const binary = process.env.MAUS_LOCAL_SIDECAR_BIN;
const modelsParent = process.env.MAUS_LOCAL_SIDECAR_MODELS;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {},
  resolveResource: vi.fn().mockRejectedValue(new Error("not a bundle")),
}));
vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: vi
    .fn()
    .mockResolvedValue(modelsParent ?? "/tmp/rt-models-parent"),
  join: async (...parts: string[]) => parts.join("/").replace(/\/+/gu, "/"),
}));
vi.mock("../../src/utils/secure-fetch.utils", () => ({
  secureFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));
vi.mock("../../src/utils/tauri-shell.utils", () => ({
  spawnShellSidecar: async (input: {
    options?: { env?: Record<string, string> };
    onStdout?: (data: string) => void;
    onStderr?: (data: string) => void;
    onClose?: (payload: { code: number | null; signal: number | null }) => void;
  }) => {
    const child = spawn(binary!, {
      env: { ...process.env, ...input.options?.env },
    });
    child.stdout.on("data", (chunk: Buffer) =>
      input.onStdout?.(chunk.toString()),
    );
    child.stderr.on("data", (chunk: Buffer) =>
      input.onStderr?.(chunk.toString()),
    );
    child.on("close", (code, signal) =>
      input.onClose?.({ code, signal: signal ? 1 : null }),
    );
    return {
      pid: child.pid ?? -1,
      write: async () => {},
      kill: async () => {
        child.kill("SIGKILL");
      },
    };
  },
}));

const { LocalTranscriptionSidecar } =
  await import("../../src/sidecars/local-transcription.sidecar");

const { samples, sampleRate } = parseWavFile(
  readFileSync("test/assets/transcript-0.wav"),
);

describe.runIf(Boolean(binary && modelsParent))(
  "real sidecar transcription through the desktop client",
  () => {
    it("returns the transcript for a 44 second clip", async () => {
      // A missing model makes the sidecar download it, which turns this test
      // into a network call. Fail here instead, with the path it looked for.
      const modelFile = `${modelsParent}/transcription-models/ggml-tiny.bin`;
      if (!existsSync(modelFile)) {
        throw new Error(
          `MAUS_LOCAL_SIDECAR_MODELS must contain transcription-models/ggml-tiny.bin, missing ${modelFile}`,
        );
      }

      const sidecar = new LocalTranscriptionSidecar("cpu");
      try {
        const result = await sidecar.transcribe({
          model: "tiny",
          samples,
          sampleRate,
          preferGpu: false,
          signal: new AbortController().signal,
        });
        expect(result.segments.length).toBeGreaterThan(5);
        expect(result.text).toContain("morning light");
      } finally {
        await sidecar.dispose();
      }
    }, 300_000);
  },
);
