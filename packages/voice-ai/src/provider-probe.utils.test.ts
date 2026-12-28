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
