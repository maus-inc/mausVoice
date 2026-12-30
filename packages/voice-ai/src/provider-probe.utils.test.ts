import { describe, expect, it, vi } from "vitest";
import { probeCredentialStatus } from "./provider-probe.utils";
import type { CustomFetch } from "./types";

describe("probeCredentialStatus", () => {
  it("answers from the status and tolerates a response with no body", async () => {
    const customFetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      probeCredentialStatus({
        url: "https://example.test/key",
        init: {},
        customFetch: customFetch as CustomFetch,
      }),
    ).resolves.toBe(true);
  });

  it("answers even when releasing the body never settles", async () => {
    // A stream cancel may wait on asynchronous cleanup, so a probe that awaited it
    // hung on a response whose status it already had. The body here is a real
    // stream whose cancel returns a promise that never settles.
    const body = new ReadableStream({
      cancel: () => new Promise<void>(() => undefined),
    });
    const customFetch = vi
      .fn()
      .mockResolvedValue(new Response(body, { status: 200 }));

    await expect(
      probeCredentialStatus({
        url: "https://example.test/key",
        init: {},
        customFetch: customFetch as CustomFetch,
        timeoutMs: 20,
      }),
    ).resolves.toBe(true);
  });

  it("aborts a request the endpoint never answers", async () => {
    const customFetch = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );

    await expect(
      probeCredentialStatus({
        url: "https://example.test/key",
        init: {},
        customFetch: customFetch as CustomFetch,
        timeoutMs: 10,
      }),
    ).rejects.toBeDefined();
  });
});
