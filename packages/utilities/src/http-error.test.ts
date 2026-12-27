import { describe, expect, it } from "vitest";
import {
  HttpError,
  MAX_RETRY_AFTER_MS,
  isRetryableHttpStatus,
  isTerminalHttpStatus,
  parseRetryAfterMs,
  throwHttpError,
  toHttpError,
} from "./http-error";

describe("parseRetryAfterMs", () => {
  it("reads delta-seconds", () => {
    expect(parseRetryAfterMs("12")).toBe(12_000);
    // An explicit zero is a deliberate "retry now", not a missing hint.
    expect(parseRetryAfterMs("0")).toBe(0);
  });

  it("reads an HTTP-date relative to now", () => {
    const now = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
    expect(parseRetryAfterMs("Wed, 21 Oct 2015 07:28:30 GMT", now)).toBe(
      30_000,
    );
  });

  it("returns null for an already-elapsed HTTP-date", () => {
    // The date has passed, so it is no longer an instruction. Returning 0 here
    // made a caller that falls back to its own backoff on `null` (AssemblyAI)
    // retry immediately against a live rate limit instead.
    const now = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
    expect(parseRetryAfterMs("Wed, 21 Oct 2015 07:27:00 GMT", now)).toBeNull();
    expect(parseRetryAfterMs("Wed, 21 Oct 2015 07:28:00 GMT", now)).toBeNull();
  });

  it("caps an oversized hint", () => {
    expect(parseRetryAfterMs("120")).toBe(MAX_RETRY_AFTER_MS);
  });

  it("returns null for a missing or malformed hint", () => {
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs(undefined)).toBeNull();
    expect(parseRetryAfterMs("   ")).toBeNull();
    expect(parseRetryAfterMs("soon")).toBeNull();
    expect(parseRetryAfterMs("-5")).toBeNull();
  });

  it("refuses a number that delta-seconds does not allow", () => {
    // RFC 9110 spells the numeric form `delay-seconds = 1*DIGIT`: a run of
    // digits and nothing else. `Number` is far wider than that grammar: it
    // also reads a decimal, an exponent, a hex literal and a signed value as
    // seconds, so a header the server did not send as a delay-seconds value
    // became a delay to obey. Each of these is a malformed hint, and a
    // malformed hint is what returns null and leaves the caller on its own
    // backoff rather than parking on a number nobody chose.
    expect(parseRetryAfterMs("1.5")).toBeNull();
    expect(parseRetryAfterMs("1e3")).toBeNull();
    expect(parseRetryAfterMs("0x10")).toBeNull();
    expect(parseRetryAfterMs("+5")).toBeNull();
    expect(parseRetryAfterMs(".5")).toBeNull();
    // A digit run stays a delta-seconds value even where it also reads as a
    // year: `Date.parse("3600")` is the year 3600, so letting this fall
    // through to the HTTP-date branch would produce a hint centuries away
    // rather than the capped half-minute the digits mean.
    expect(parseRetryAfterMs("3600")).toBe(MAX_RETRY_AFTER_MS);
  });
});

describe("toHttpError", () => {
  it("carries the Retry-After hint a provider SDK error exposes", () => {
    // The OpenAI-compatible SDKs (openai, groq, deepseek, cerebras) raise
    // APIError, whose `headers` is the response header record from
    // `parseHeaders`, so the hint arrives lowercased.
    const sdkError = Object.assign(new Error("429 Too Many Requests"), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "2" },
    });

    const error = toHttpError(sdkError);

    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(429);
    expect((error as HttpError).retryAfterMs).toBe(2_000);
  });

  it("reads the hint from a fetch-shaped error and any header casing", () => {
    const fetchError = Object.assign(new Error("Request failed"), {
      status: 429,
      response: { headers: new Headers({ "Retry-After": "1" }) },
    });
    const upperCaseRecord = Object.assign(new Error("Too Many Requests"), {
      status: 429,
      headers: { "RETRY-AFTER": "3" },
    });

    expect((toHttpError(fetchError) as HttpError).retryAfterMs).toBe(1_000);
    expect((toHttpError(upperCaseRecord) as HttpError).retryAfterMs).toBe(
      3_000,
    );
  });

  it("keeps a usable hint when the error already is an HttpError", () => {
    const error = toHttpError(
      new HttpError(429, "Too Many Requests", { retryAfter: "5" }),
    );

    expect((error as HttpError).retryAfterMs).toBe(5_000);
  });

  it("leaves an error without a status untouched", () => {
    const abort = Object.assign(new Error("aborted"), {
      headers: { "retry-after": "1" },
    });

    expect(toHttpError(abort)).toBe(abort);
    expect(toHttpError("boom")).toBe("boom");
  });
});

describe("throwHttpError", () => {
  const respond = (status: number, body: string, retryAfter?: string) =>
    new Response(body, {
      status,
      headers: retryAfter ? { "retry-after": retryAfter } : undefined,
    });

  it("throws the status, the body and the retry hint as data", async () => {
    await expect(
      throwHttpError(respond(429, "slow down", "7"), {
        message: (body) => `Provider failed with status 429: ${body}`,
      }),
    ).rejects.toMatchObject({
      name: "HttpError",
      status: 429,
      message: "Provider failed with status 429: slow down",
      retryAfterMs: 7_000,
    });
  });

  it("uses the fallback when the body cannot be read", async () => {
    const unreadable = new Response(null, { status: 500 });
    Object.defineProperty(unreadable, "text", {
      value: () => Promise.reject(new Error("stream closed")),
    });
    await expect(
      throwHttpError(unreadable, {
        fallback: "",
        message: (body) => `Probe responded with status 500${body}`,
      }),
    ).rejects.toMatchObject({
      status: 500,
      message: "Probe responded with status 500",
    });
  });

  it("reads the body once, so a caller that already consumed it is not a caller of this helper", async () => {
    const response = respond(400, "bad request");
    let reads = 0;
    const original = response.text.bind(response);
    Object.defineProperty(response, "text", {
      value: () => {
        reads += 1;
        return original();
      },
    });
    await expect(
      throwHttpError(response, { message: (body) => body }),
    ).rejects.toThrow("bad request");
    expect(reads).toBe(1);
  });
});

describe("isTerminalHttpStatus", () => {
  it("treats a method the endpoint rejects as terminal", () => {
    expect(isTerminalHttpStatus(405)).toBe(true);
  });

  it("leaves statuses a later attempt can fix to the retry policy", () => {
    for (const status of [408, 409, 429, 500, 503]) {
      expect(isTerminalHttpStatus(status)).toBe(false);
    }
  });
});

describe("isRetryableHttpStatus", () => {
  it("retries a server-reported timeout, an early retry and a rate limit", () => {
    for (const status of [408, 425, 429]) {
      expect(isRetryableHttpStatus(status)).toBe(true);
    }
  });

  it("leaves server failures to the retry policy", () => {
    expect(isRetryableHttpStatus(500)).toBe(false);
    expect(isRetryableHttpStatus(503)).toBe(false);
  });

  it("never calls a client rejection retryable", () => {
    for (const status of [400, 401, 403, 404, 405, 422]) {
      expect(isRetryableHttpStatus(status)).toBe(false);
    }
  });
});
