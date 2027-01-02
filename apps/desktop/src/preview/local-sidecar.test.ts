import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getLocalTranscriptionSidecarManager,
  setLocalTranscriptionSidecarManager,
} from "../sidecars";
import { installPreviewLocalSidecar } from "./local-sidecar";

/**
 * The catalogue reads its rows from the sidecar on mount, and the simulated
 * desktop has no process to spawn. These tests hold the stub to the two
 * promises the capture depends on: the seeded states come back, and a change
 * the person makes in the surface is what the next read reports.
 */
describe("installPreviewLocalSidecar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    installPreviewLocalSidecar();
  });

  afterEach(() => {
    setLocalTranscriptionSidecarManager(null);
    vi.useRealTimers();
  });

  it("reports the seeded states for every model", async () => {
    const statuses =
      await getLocalTranscriptionSidecarManager().listModelStatuses({
        preferGpu: false,
      });

    expect(statuses.tiny).toMatchObject({ downloaded: true, valid: true });
    expect(statuses.base).toMatchObject({ downloaded: true, valid: true });
    expect(statuses.small).toMatchObject({ downloaded: false });
    expect(statuses.medium).toMatchObject({ downloaded: false });
    expect(Object.keys(statuses)).toHaveLength(10);
  });

  it("reads one model without waking a process", async () => {
    const single = await getLocalTranscriptionSidecarManager().getModelStatus({
      model: "base",
      preferGpu: false,
    });

    expect(single).toMatchObject({ model: "base", downloaded: true });
  });

  it("keeps a paused transfer visible as paused", async () => {
    const paused =
      await getLocalTranscriptionSidecarManager().pauseModelDownload({
        model: "medium",
        preferGpu: false,
      });

    expect(paused).toMatchObject({ model: "medium", status: "paused" });
  });

  it("reports a download moving before it completes", async () => {
    const seen: number[] = [];
    const manager = getLocalTranscriptionSidecarManager();

    const download = manager.downloadModel({
      model: "medium",
      preferGpu: false,
      onProgress: (snap) => seen.push(snap.progress ?? 0),
    });
    await vi.advanceTimersByTimeAsync(2_000);
    const finished = await download;

    expect(seen.length).toBeGreaterThan(1);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(finished).toMatchObject({ downloaded: true });
    expect(
      await manager.getModelStatus({ model: "medium", preferGpu: false }),
    ).toMatchObject({ downloaded: true });
  });

  it("stops reporting a model once the surface deletes it", async () => {
    const manager = getLocalTranscriptionSidecarManager();

    await manager.deleteModel({ model: "tiny", preferGpu: false });

    expect(
      await manager.getModelStatus({ model: "tiny", preferGpu: false }),
    ).toMatchObject({ downloaded: false });
  });

  it("refuses transcription instead of pretending to run it", async () => {
    const manager = getLocalTranscriptionSidecarManager();

    await expect(
      manager.transcribe({
        model: "tiny",
        samples: [],
        sampleRate: 16_000,
        preferGpu: false,
      }),
    ).rejects.toThrow(/does not run transcription/);
  });
});
