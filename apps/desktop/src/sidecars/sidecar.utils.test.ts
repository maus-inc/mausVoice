import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ secureFetch: vi.fn() }));

vi.mock("../utils/secure-fetch.utils", () => ({
  secureFetch: mocks.secureFetch,
}));

import { fetchWithTimeout } from "./sidecar.utils";

const hangingFetch = () =>
  mocks.secureFetch.mockImplementation(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      }),
  );

describe("fetchWithTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("aborts the underlying fetch when the timeout fires", async () => {
    vi.useFakeTimers();
    let aborted = false;
    mocks.secureFetch.mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    );

    const pending = fetchWithTimeout(
      "http://127.0.0.1/health",
      undefined,
      1_000,
    ).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    const error = await pending;

    // Rejecting the race alone used to leave the request running, and with it
    // the native inference behind it. The fetch must actually be aborted.
    expect(aborted).toBe(true);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("timed out");
  });

  it("forwards a caller abort to the underlying fetch", async () => {
    hangingFetch();
    const caller = new AbortController();
    const pending = fetchWithTimeout(
      "http://127.0.0.1/health",
      {
        signal: caller.signal,
      },
      60_000,
    ).catch((error: unknown) => error);

    caller.abort();
    const error = await pending;

    expect(mocks.secureFetch).toHaveBeenCalledTimes(1);
    expect(
      (mocks.secureFetch.mock.calls[0][1] as RequestInit).signal?.aborted,
    ).toBe(true);
    expect(error).toBeInstanceOf(DOMException);
  });

  it("does not abort a completed request", async () => {
    const response = new Response("ok");
    mocks.secureFetch.mockResolvedValue(response);

    await expect(
      fetchWithTimeout("http://127.0.0.1/health", undefined, 1_000),
    ).resolves.toBe(response);
  });
});
