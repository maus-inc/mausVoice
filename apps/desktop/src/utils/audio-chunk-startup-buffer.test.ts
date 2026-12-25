import { describe, expect, it, vi } from "vitest";
import { createAudioChunkStartupBuffer } from "./audio-chunk-startup-buffer";

describe("createAudioChunkStartupBuffer", () => {
  it("copies and replays buffered chunks in order", () => {
    const buffer = createAudioChunkStartupBuffer();
    const sink = vi.fn();
    const source = new Float32Array([0.1, 0.2]);

    buffer.push(source, 0);
    source[0] = 0.9;
    buffer.setSink(sink);
    buffer.replay();

    expect(Array.from(sink.mock.calls[0][0] as Float32Array)[0]).toBeCloseTo(
      0.1,
      5,
    );
  });

  it("keeps the earliest samples when its duration budget is exceeded", () => {
    const onOverflow = vi.fn();
    const buffer = createAudioChunkStartupBuffer(onOverflow, 0.00005, 48_000);
    const sink = vi.fn();

    buffer.push(new Float32Array([1, 2, 3, 4, 5]), 0);
    buffer.setSink(sink);
    buffer.replay();

    expect(buffer.overflowed()).toBe(true);
    expect(onOverflow).toHaveBeenCalledWith(2);
    expect(Array.from(sink.mock.calls[0][0] as Float32Array)).toEqual([
      1, 2, 3,
    ]);
  });

  it("trims buffered samples when the real capture rate lowers the budget", () => {
    const onOverflow = vi.fn();
    const buffer = createAudioChunkStartupBuffer(onOverflow, 0.0001, 48_000);
    const sink = vi.fn();

    buffer.push(new Float32Array([1, 2, 3, 4, 5]), 0);
    buffer.setSampleRate(16_000);
    buffer.setSink(sink);
    buffer.replay();

    expect(onOverflow).toHaveBeenLastCalledWith(3);
    expect(Array.from(sink.mock.calls[0][0] as Float32Array)).toEqual([1, 2]);
  });

  it("reports pending samples and clears them on reset", () => {
    const buffer = createAudioChunkStartupBuffer();
    const sink = vi.fn();

    buffer.push(new Float32Array([1, 2, 3]), 10);
    expect(buffer.pendingSampleCount()).toBe(3);
    expect(buffer.overflowed()).toBe(false);

    buffer.reset();
    expect(buffer.pendingSampleCount()).toBe(0);
    expect(buffer.overflowed()).toBe(false);

    buffer.setSink(sink);
    buffer.replay();
    expect(sink).not.toHaveBeenCalled();
  });

  it("clears the overflow flag on reset", () => {
    const buffer = createAudioChunkStartupBuffer(vi.fn(), 0.00005, 48_000);

    buffer.push(new Float32Array([1, 2, 3, 4, 5]), 0);
    expect(buffer.overflowed()).toBe(true);

    buffer.reset();
    expect(buffer.overflowed()).toBe(false);
  });

  it("ignores an empty chunk", () => {
    const buffer = createAudioChunkStartupBuffer();

    buffer.push(new Float32Array(0), 0);
    expect(buffer.pendingSampleCount()).toBe(0);
  });

  it("drains startup audio in order while buffering chunks that arrive during replay", async () => {
    const buffer = createAudioChunkStartupBuffer();
    const seen: Array<[number, number]> = [];
    let releaseFirst!: () => void;
    const firstDrain = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let isFirst = true;

    buffer.push(new Float32Array([1]), 0);
    buffer.setSink((chunk, offset) => seen.push([chunk[0], offset]));
    const replay = buffer.replayAsync(async (chunk, offset) => {
      if (isFirst) {
        isFirst = false;
        await firstDrain;
      }
      seen.push([chunk[0], offset]);
    });
    buffer.push(new Float32Array([2]), 1);
    releaseFirst();
    await replay;

    buffer.push(new Float32Array([3]), 2);
    expect(seen).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
    ]);
    expect(buffer.pendingSampleCount()).toBe(0);
  });

  it("leaves queued chunks untouched when replay starts after cancellation", async () => {
    const buffer = createAudioChunkStartupBuffer();
    const controller = new AbortController();
    const error = new Error("startup replay was already canceled");
    const drain = vi.fn(async () => {});
    buffer.push(new Float32Array([1]), 0);
    buffer.push(new Float32Array([2]), 1);
    buffer.setSink(vi.fn());
    controller.abort(error);

    await expect(buffer.replayAsync(drain, controller.signal)).rejects.toBe(
      error,
    );
    expect(drain).not.toHaveBeenCalled();
    expect(buffer.pendingSampleCount()).toBe(2);
  });

  it("stops replaying remaining chunks when its shared deadline aborts", async () => {
    const buffer = createAudioChunkStartupBuffer();
    const controller = new AbortController();
    const drained: number[] = [];
    let releaseDrain!: () => void;
    const firstDrain = new Promise<void>((resolve) => {
      releaseDrain = resolve;
    });
    buffer.push(new Float32Array([1]), 0);
    buffer.push(new Float32Array([2]), 1);
    buffer.setSink(vi.fn());

    const replay = buffer.replayAsync(async (chunk) => {
      drained.push(chunk[0]);
      if (chunk[0] === 1) await firstDrain;
    }, controller.signal);
    controller.abort(new Error("shared replay deadline expired"));

    await expect(replay).rejects.toThrow("shared replay deadline expired");
    expect(drained).toEqual([1]);
    releaseDrain();
  });

  it("removes its abort listener when a drain throws synchronously", async () => {
    const buffer = createAudioChunkStartupBuffer();
    const controller = new AbortController();
    const error = new Error("drain failed before returning a promise");
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    buffer.push(new Float32Array([1]), 0);
    buffer.setSink(vi.fn());

    const replay = buffer.replayAsync(() => {
      throw error;
    }, controller.signal);

    await expect(replay).rejects.toBe(error);
    expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
    controller.abort();
  });

  it("replays every buffered chunk with its own sample index", () => {
    const buffer = createAudioChunkStartupBuffer();
    const seen: Array<[number, number]> = [];
    buffer.push(new Float32Array([1, 2]), 100);
    buffer.push(new Float32Array([3, 4]), 102);
    buffer.push(new Float32Array([5]), 104);

    buffer.setSink((chunk, offset) => seen.push([chunk[0], offset]));
    buffer.replay();

    expect(seen).toEqual([
      [1, 100],
      [3, 102],
      [5, 104],
    ]);
  });

  it("keeps a trimmed chunk's index when the budget shrinks", () => {
    const onOverflow = vi.fn();
    const buffer = createAudioChunkStartupBuffer(onOverflow, 0.0001, 48_000);
    const seen: Array<[number, number]> = [];

    buffer.push(new Float32Array([1, 2, 3, 4, 5]), 20);
    buffer.setSampleRate(16_000);
    buffer.setSink((chunk, offset) => seen.push([chunk[0], offset]));
    buffer.replay();

    expect(seen).toEqual([[1, 20]]);
  });

  it("replays nothing while no sink is installed", () => {
    const buffer = createAudioChunkStartupBuffer();
    buffer.push(new Float32Array([1, 2]), 0);
    buffer.replay();
    expect(buffer.pendingSampleCount()).toBe(2);
  });
});
