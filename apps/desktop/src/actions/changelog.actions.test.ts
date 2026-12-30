import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: fetchMock,
}));

import { fetchChangelog } from "./changelog.actions";

const row = (overrides: Record<string, unknown> = {}) => ({
  tag_name: "mausVoice-v0.1.7",
  name: "mausVoice v0.1.7",
  published_at: "2026-09-01T12:00:00Z",
  body: "Fixes.",
  prerelease: false,
  html_url:
    "https://github.com/maus-inc/mausVoice/releases/tag/mausVoice-v0.1.7",
  ...overrides,
});

const okResponse = (json: unknown) => ({
  ok: true,
  status: 200,
  json: () => Promise.resolve(json),
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => vi.unstubAllGlobals());

describe("fetchChangelog", () => {
  it("excludes the rolling beta artifact without hiding versioned beta releases", async () => {
    fetchMock.mockResolvedValue(
      okResponse([
        row({
          tag_name: "beta-channel",
          name: "Beta channel",
          prerelease: true,
        }),
        row({
          tag_name: "mausVoice-v0.2.0-beta.1",
          name: "0.2.0-beta.1",
          prerelease: true,
        }),
        row(),
      ]),
    );
    const entries = await fetchChangelog();
    expect(entries.map((entry) => entry.tag)).toEqual([
      "mausVoice-v0.2.0-beta.1",
      "mausVoice-v0.1.7",
    ]);
    expect(entries[0].prerelease).toBe(true);
  });
  it("normalizes release rows and strips the tag prefix", async () => {
    fetchMock.mockResolvedValue(okResponse([row()]));

    const entries = await fetchChangelog();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.github.com/repos/maus-inc/mausVoice/releases?per_page=20",
      expect.any(Object),
    );
    expect(entries).toEqual([
      {
        version: "0.1.7",
        tag: "mausVoice-v0.1.7",
        date: "2026-09-01T12:00:00Z",
        body: "Fixes.",
        prerelease: false,
        url: "https://github.com/maus-inc/mausVoice/releases/tag/mausVoice-v0.1.7",
      },
    ]);
  });

  it("returns only the curated What's new section of a release body", async () => {
    const body = [
      "<details>",
      "<summary><b>What's new</b></summary>",
      "",
      "### Added",
      "",
      "- Curated **notes**.",
      "",
      "</details>",
      "",
      "<details>",
      "<summary><b>What's changed</b></summary>",
      "",
      "## What's Changed",
      "* Technical by @someone in https://github.com/maus-inc/mausVoice/pull/1",
      "",
      "</details>",
      "",
      "## Downloads",
      "",
      "| Platform | Package |",
      "| --- | --- |",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("### Added\n\n- Curated **notes**.");
    expect(entry?.body).not.toContain("What's Changed");
    expect(entry?.body).not.toContain("Downloads");
  });

  it("keeps the whole What's new block when it holds a nested details block", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "- First change.",
      "",
      "<details><summary>Migration notes</summary>",
      "",
      "Old settings move to the new file.",
      "",
      "</details>",
      "",
      "- Second change.",
      "",
      "</details>",
      "",
      "<details>",
      "<summary>What's changed</summary>",
      "",
      "## What's Changed",
      "* Technical by @someone in https://github.com/maus-inc/mausVoice/pull/1",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toContain("- First change.");
    expect(entry?.body).toContain(
      "<details><summary>Migration notes</summary>",
    );
    expect(entry?.body).toContain("- Second change.");
    expect(entry?.body).not.toContain("Technical by @someone");
  });

  it("ignores a details tag shown inside a fenced example", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "Example markup:",
      "",
      "```html",
      "</details>",
      "```",
      "",
      "- Another change.",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe(
      "Example markup:\n\n```html\n</details>\n```\n\n- Another change.",
    );
  });

  it("keeps a fenced example that shows a nested fence", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "```markdown",
      "```js",
      "</details>",
      "```",
      "- Another change.",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe(
      "```markdown\n```js\n</details>\n```\n- Another change.",
    );
  });

  it("closes a tilde fence only on a bare tilde line", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "~~~html",
      "</details>",
      "~~~",
      "",
      "- Another change.",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("~~~html\n</details>\n~~~\n\n- Another change.");
  });

  it("keeps inline code that names a details tag", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "Use `<details>` sparingly.",
      "",
      "- Another change.",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("Use `<details>` sparingly.\n\n- Another change.");
  });

  it("does not end the block at a details tag inside inline code", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "Avoid a stray `</details>` in notes.",
      "",
      "- Another change.",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe(
      "Avoid a stray `</details>` in notes.\n\n- Another change.",
    );
  });

  it("keeps a later code span after a backtick inside a fence", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "~~~",
      "`",
      "~~~",
      "",
      "A `<details>` note.",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("~~~\n`\n~~~\n\nA `<details>` note.");
  });

  it("does not read a bare close-tag word in prose as a tag", async () => {
    const notes = [
      "- Fixed parsing when </details is missing its final bracket.",
      "- Accept values > 0.",
    ].join("\n");
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      notes,
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe(notes);
  });

  it("counts a details tag whose bracket sits on the next line", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "- A note.",
      "",
      "</details",
      ">",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("- A note.");
  });

  it("reads a tag written in upper case", async () => {
    const body = [
      "<DETAILS>",
      "<SUMMARY>What's new</SUMMARY>",
      "",
      "- A note.",
      "",
      "</DETAILS>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("- A note.");
  });

  it("scans a long unterminated tag without backtracking", async () => {
    // A future rewrite that reintroduced backtracking would blow the budget
    // here, because every start position would rescan the tail.
    const body = `<details ${"a".repeat(200000)}\n\n- A note.`;
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const started = performance.now();
    const [entry] = await fetchChangelog();
    const elapsedMs = performance.now() - started;

    expect(entry?.body).toBe(body);
    expect(elapsedMs).toBeLessThan(1000);
  });

  it("keeps the notes when a stray backtick precedes a backticked close tag", async () => {
    const notes = [
      "- Fixed a stray ` in the parser.",
      "",
      "- Added `</details>` support.",
      "",
      "- Another change.",
    ].join("\n");
    const body = [
      "<details>",
      "<summary><b>What's new</b></summary>",
      "",
      notes,
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe(notes);
  });

  it("keeps a later code span after a stray backtick", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "Fixed a stray ` in the parser.",
      "",
      "A `<details>` note.",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe(
      "Fixed a stray ` in the parser.\n\nA `<details>` note.",
    );
  });

  it("does not let a backtick in a fence pair with one outside it", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "- A note.",
      "",
      "```",
      "`",
      "```",
      "</details> `x`",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("- A note.\n\n```\n`\n```");
  });

  it("does not treat a details-menu element as a details tag", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "- Added a <details-menu> component.",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("- Added a <details-menu> component.");
  });

  it("round-trips the notes the release generator wraps", async () => {
    const notes = [
      "- Fixed a stray ` in the parser.",
      "",
      "- Added `#123` support.",
    ].join("\n");
    const body = [
      "<details>",
      "<summary><b>What's new</b></summary>",
      "",
      notes,
      "",
      "</details>",
      "",
      "<details>",
      "<summary><b>What's changed</b></summary>",
      "",
      "* `#456` broke the updater.",
      "",
      "</details>",
      "",
      "## Downloads",
      "",
      "| Asset | `mausVoice_0.1.6_amd64.deb` |",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe(notes);
  });

  it("ignores a details tag inside a code span that wraps a line", async () => {
    const body = [
      "<details>",
      "<summary>What's new</summary>",
      "",
      "A `helper <details>",
      "closes` call.",
      "",
      "- Another change.",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe(
      "A `helper <details>\ncloses` call.\n\n- Another change.",
    );
  });

  it("ignores a details block shown inside a fenced example", async () => {
    const body = [
      "```html",
      "<details><summary>What's new</summary>",
      "```",
      "",
      "<details>",
      "<summary>What's new</summary>",
      "",
      "- Real change.",
      "",
      "</details>",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("- Real change.");
  });

  it("reads the older '## What's new' heading form up to the next section", async () => {
    const body = [
      "# mausVoice v0.1.3",
      "",
      "## What's new",
      "",
      "Older **notes**.",
      "",
      "## Downloads",
      "",
      "| Platform | Package |",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("Older **notes**.");
  });

  it("does not stop the older heading form at a heading inside a fence", async () => {
    const body = [
      "## What's new",
      "",
      "Configuration example:",
      "",
      "```markdown",
      "## Configuration",
      "```",
      "",
      "- Another change.",
      "",
      "## Downloads",
      "",
      "| Platform | Package |",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe(
      "Configuration example:\n\n```markdown\n## Configuration\n```\n\n- Another change.",
    );
  });

  it("does not read a What's new heading shown inside a fenced example", async () => {
    const body = [
      "Example:",
      "",
      "```markdown",
      "## What's new",
      "```",
      "",
      "## What's new",
      "",
      "- Real note.",
      "",
      "## Downloads",
      "",
      "| Platform | Package |",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("- Real note.");
  });

  it("returns plain notes that sit before a technical section", async () => {
    const body = [
      "- Plain note.",
      "",
      "## Downloads",
      "",
      "| Platform | Package |",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("- Plain note.");
  });

  it("does not turn a downloads-only body into user-facing notes", async () => {
    const body = [
      "# mausVoice v0.1.3",
      "",
      "## Downloads",
      "",
      "| Platform | Package |",
    ].join("\n");
    fetchMock.mockResolvedValue(okResponse([row({ body })]));

    const [entry] = await fetchChangelog();

    expect(entry?.body).toBe("");
  });

  it("marks prereleases and falls back to the tag for links", async () => {
    fetchMock.mockResolvedValue(
      okResponse([row({ prerelease: true, html_url: null, name: null })]),
    );

    const [entry] = await fetchChangelog();

    expect(entry?.prerelease).toBe(true);
    expect(entry?.version).toBe("0.1.7");
    expect(entry?.url).toContain("/releases/tag/mausVoice-v0.1.7");
  });

  it("skips malformed rows instead of failing the list", async () => {
    fetchMock.mockResolvedValue(okResponse([null, { nope: true }, row(), 42]));

    const entries = await fetchChangelog();

    expect(entries).toHaveLength(1);
    expect(entries[0]?.tag).toBe("mausVoice-v0.1.7");
  });

  it("reports a rate limit as its own failure, not as a transport error", async () => {
    // The releases endpoint is unauthenticated, so GitHub caps it per IP. The
    // response identifies itself as a rate limit, so the dialog must not send
    // the user to check their connection.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      headers: {
        get: (name: string) => (name === "x-ratelimit-remaining" ? "0" : null),
      },
    });

    await expect(fetchChangelog()).rejects.toMatchObject({
      code: "rate-limited",
      status: 403,
    });
  });

  it("treats a retry-after as a rate limit too", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 429,
      headers: {
        get: (name: string) => (name === "retry-after" ? "60" : null),
      },
    });

    await expect(fetchChangelog()).rejects.toMatchObject({
      code: "rate-limited",
      status: 429,
    });
  });

  it("does not call an unlabelled 403 a rate limit", async () => {
    // GitHub uses 403 for private repositories and policy blocks too, and
    // waiting does not help either. Those must surface as a plain HTTP error.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      headers: { get: () => null },
    });

    await expect(fetchChangelog()).rejects.toMatchObject({
      code: "http",
      status: 403,
    });
  });

  it("returns the HTTP status as structured error data for other failures", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });

    await expect(fetchChangelog()).rejects.toMatchObject({
      code: "http",
      status: 500,
    });
  });

  it("throws on a non-list payload", async () => {
    fetchMock.mockResolvedValue(okResponse({ hello: "world" }));

    await expect(fetchChangelog()).rejects.toMatchObject({
      code: "invalid-response",
    });
  });

  it("classifies invalid JSON as an invalid response", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.reject(new SyntaxError("bad JSON")),
    });
    await expect(fetchChangelog()).rejects.toMatchObject({
      code: "invalid-response",
    });
  });

  it("preserves aborts while reading the response body", async () => {
    const error = new DOMException("aborted", "AbortError");
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.reject(error),
    });
    await expect(fetchChangelog()).rejects.toBe(error);
  });

  it("rethrows aborts untouched for the caller to swallow", async () => {
    const controller = new AbortController();
    const abortError = new DOMException("aborted", "AbortError");
    fetchMock.mockRejectedValue(abortError);

    await expect(fetchChangelog(controller.signal)).rejects.toBe(abortError);
  });

  it("classifies network failures without exposing raw plugin messages", async () => {
    fetchMock.mockRejectedValue(new Error("boom"));

    await expect(fetchChangelog()).rejects.toMatchObject({ code: "network" });
  });
});

it.each([
  ["request", true],
  ["body", true],
  ["request", false],
  ["body", false],
] as const)(
  "preserves Error AbortError at %s with DOMException available=%s",
  async (phase, hasDomException) => {
    const error = Object.assign(new Error("canceled"), { name: "AbortError" });
    if (!hasDomException) vi.stubGlobal("DOMException", undefined);
    if (phase === "request") fetchMock.mockRejectedValueOnce(error);
    else
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.reject(error),
      });
    await expect(fetchChangelog()).rejects.toBe(error);
  },
);
it("preserves cross-realm abort-shaped objects", async () => {
  const error = { name: "AbortError", message: "canceled" };
  fetchMock.mockRejectedValueOnce(error);
  await expect(fetchChangelog()).rejects.toBe(error);
});
