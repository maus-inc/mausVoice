import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";

import {
  applySuppressions,
  collectCrates,
  compareFindings,
  discoverLockfiles,
  isCratesIoSource,
  OsvUnreachable,
  parseCargoLock,
  queryOsv,
} from "./check-rust-advisories.mjs";

const script = fileURLToPath(
  new URL("./check-rust-advisories.mjs", import.meta.url),
);

const LOCK = `version = 4

[[package]]
name = "serde"
version = "1.0.210"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "0000"
dependencies = [
 "serde_derive",
]

[[package]]
name = "mausvoice"
version = "0.1.6"
dependencies = [
 "serde",
]

[[package]]
name = "vendored"
version = "0.1.0"
source = "git+https://github.com/example/vendored?rev=abc#abc"

[metadata]
checksum serde 1.0.210 (registry+https://github.com/rust-lang/crates.io-index) = "1111"
`;

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "rust-advisories-"));
  for (const [rel, contents] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, contents);
  }
  return root;
}

// The CLI tests run a local OSV stand-in inside this process, so the child has
// to be spawned asynchronously. `spawnSync` blocks the event loop and the server
// could never answer the request it is waiting for, which reads as a scanner
// that hung rather than a test that deadlocked itself.
function run(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      // A report run writes its inventory to the job summary, and the fixture
      // advises a package that is not there, so inheriting the real path would
      // put a fabricated finding in the workflow summary.
      env: { ...process.env, GITHUB_STEP_SUMMARY: "", ...env },
    });
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      out += chunk;
    });
    child.on("close", (code) => resolve({ code, out }));
  });
}

describe("isCratesIoSource", () => {
  it("accepts the two crates.io source identities", () => {
    assert.equal(
      isCratesIoSource("registry+https://github.com/rust-lang/crates.io-index"),
      true,
    );
    assert.equal(isCratesIoSource("sparse+https://index.crates.io/"), true);
  });

  it("rejects a source that only contains the crates.io name", () => {
    assert.equal(
      isCratesIoSource("registry+https://registry.example/crates.io-index"),
      false,
    );
    assert.equal(
      isCratesIoSource("registry+https://crates.io.example/api"),
      false,
    );
    assert.equal(isCratesIoSource(null), false);
  });
});

describe("parseCargoLock", () => {
  it("reads every package and stops before [metadata]", () => {
    const packages = parseCargoLock(LOCK);
    assert.deepEqual(
      packages.map((pkg) => `${pkg.name}@${pkg.version}`),
      ["serde@1.0.210", "mausvoice@0.1.6", "vendored@0.1.0"],
    );
    assert.equal(
      packages[0].source,
      "registry+https://github.com/rust-lang/crates.io-index",
    );
    assert.equal(packages[1].source, null);
  });

  it("does not read a metadata checksum as a package source", () => {
    const packages = parseCargoLock(LOCK);
    assert.ok(
      !packages.some((pkg) => pkg.source?.startsWith("checksum")),
      "the [metadata] table must not be attached to the last package",
    );
  });
});

describe("discoverLockfiles", () => {
  it("finds nested lockfiles and skips build and dependency trees", () => {
    const root = fixture({
      "Cargo.lock": LOCK,
      "apps/desktop/src-tauri/Cargo.lock": LOCK,
      "node_modules/pkg/Cargo.lock": LOCK,
      "target/debug/Cargo.lock": LOCK,
    });
    try {
      assert.deepEqual(
        discoverLockfiles(root).map((file) =>
          file
            .slice(root.length + 1)
            .split("\\")
            .join("/"),
        ),
        ["Cargo.lock", "apps/desktop/src-tauri/Cargo.lock"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses to skip a directory it cannot read", (t) => {
    // root reads through a mode bit, so the fixture cannot create the failure.
    if (process.getuid?.() === 0) return t.skip("running as root");
    const root = fixture({ "locked/Cargo.lock": LOCK });
    chmodSync(join(root, "locked"), 0o000);
    try {
      assert.throws(() => discoverLockfiles(root), /EACCES|permission denied/);
    } finally {
      chmodSync(join(root, "locked"), 0o755);
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("collectCrates", () => {
  it("stops on an unknown registry source even when a git entry shares its key", () => {
    assert.throws(
      () =>
        collectCrates([
          {
            file: "a/Cargo.lock",
            packages: [
              {
                name: "internal",
                version: "2.0.0",
                source: "git+https://example.com/internal#abc",
              },
            ],
          },
          {
            file: "b/Cargo.lock",
            packages: [
              {
                name: "internal",
                version: "2.0.0",
                source: "registry+https://registry.example/crates.io-index",
              },
            ],
          },
        ]),
      /unrecognized registry source on internal@2\.0\.0/,
    );
  });

  it("deduplicates across lockfiles and separates non-registry packages", () => {
    const { crates, unscanned } = collectCrates([
      { file: "a/Cargo.lock", packages: parseCargoLock(LOCK) },
      { file: "b/Cargo.lock", packages: parseCargoLock(LOCK) },
    ]);
    assert.deepEqual(
      crates.map((crate) => crate.key),
      ["serde@1.0.210"],
    );
    assert.deepEqual(crates[0].files, ["a/Cargo.lock", "b/Cargo.lock"]);
    assert.deepEqual(
      unscanned.map((entry) => entry.key),
      ["mausvoice@0.1.6", "vendored@0.1.0"],
    );
  });
});

describe("queryOsv", () => {
  const crates = [
    { key: "a@1", name: "a", version: "1.0.0" },
    { key: "b@2", name: "b", version: "2.0.0" },
  ];

  it("treats an unreadable body as unreachable, not as a finding", async () => {
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
    });
    await assert.rejects(queryOsv(crates, { fetchImpl }), (error) => {
      assert.ok(error instanceof OsvUnreachable);
      assert.match(error.message, /unreadable JSON/);
      return true;
    });
  });

  it("rejects a result that is not an object", async () => {
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ results: [false, {}] }),
    });
    await assert.rejects(
      queryOsv(crates, { fetchImpl }),
      (error) =>
        error instanceof OsvUnreachable &&
        /non-object result for a@1\.0\.0/.test(error.message),
    );
  });

  it("rejects vulns that are not a list, or carry no id", async () => {
    const notAList = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ results: [{ vulns: "RUSTSEC-1" }, {}] }),
    });
    await assert.rejects(
      queryOsv(crates, { fetchImpl: notAList }),
      (error) =>
        error instanceof OsvUnreachable &&
        /non-list vulns for a@1\.0\.0/.test(error.message),
    );
    const noId = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ results: [{ vulns: [{ summary: "no id" }] }, {}] }),
    });
    await assert.rejects(
      queryOsv(crates, { fetchImpl: noId }),
      (error) =>
        error instanceof OsvUnreachable &&
        /advisory without an id for a@1\.0\.0/.test(error.message),
    );
  });

  it("rejects a continuation token that is not a string", async () => {
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ results: [{ next_page_token: false }, {}] }),
    });
    await assert.rejects(
      queryOsv(crates, { fetchImpl }),
      (error) =>
        error instanceof OsvUnreachable &&
        /non-string next_page_token for a@1\.0\.0/.test(error.message),
    );
  });

  it("follows next_page_token for the queries that carry one", async () => {
    const seen = [];
    const fetchImpl = async (url, options) => {
      const body = JSON.parse(options.body);
      seen.push(body.queries);
      const page = {
        results: body.queries.map((query) =>
          query.page_token
            ? { vulns: [{ id: "RUSTSEC-2", summary: "second page" }] }
            : query.package.name === "a"
              ? {
                  vulns: [{ id: "RUSTSEC-1", summary: "first page" }],
                  next_page_token: "token-a",
                }
              : {},
        ),
      };
      return { ok: true, status: 200, json: async () => page };
    };
    const findings = await queryOsv(crates, { fetchImpl });
    assert.equal(seen.length, 2);
    assert.deepEqual(
      seen[1].map((query) => `${query.package.name}:${query.page_token}`),
      ["a:token-a"],
    );
    assert.deepEqual(
      findings.map((finding) => finding.id),
      ["RUSTSEC-1", "RUSTSEC-2"],
    );
  });

  it("treats a body that is not an object as unreachable", async () => {
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => null,
    });
    await assert.rejects(
      queryOsv(crates, { fetchImpl }),
      (error) =>
        error instanceof OsvUnreachable &&
        /answered 0 of 2/.test(error.message),
    );
  });

  it("maps advisories back to the crate that asked", async () => {
    const seen = [];
    const fetchImpl = async (url, options) => {
      seen.push(JSON.parse(options.body));
      return {
        ok: true,
        json: async () => ({
          results: [{ vulns: [{ id: "RUSTSEC-1", summary: "bad" }] }, {}],
        }),
      };
    };
    const findings = await queryOsv(crates, { fetchImpl });
    assert.deepEqual(seen[0].queries, [
      { package: { name: "a", ecosystem: "crates.io" }, version: "1.0.0" },
      { package: { name: "b", ecosystem: "crates.io" }, version: "2.0.0" },
    ]);
    assert.deepEqual(findings, [
      { name: "a", version: "1.0.0", id: "RUSTSEC-1", summary: "bad" },
    ]);
  });

  it("fails closed when the request throws", async () => {
    await assert.rejects(
      queryOsv(crates, {
        fetchImpl: async () => {
          throw new Error("ECONNREFUSED");
        },
      }),
      OsvUnreachable,
    );
  });

  it("fails closed on a non-OK response", async () => {
    await assert.rejects(
      queryOsv(crates, { fetchImpl: async () => ({ ok: false, status: 503 }) }),
      /HTTP 503/,
    );
  });

  it("fails closed when the answer covers fewer queries than were sent", async () => {
    await assert.rejects(
      queryOsv(crates, {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ results: [{}] }),
        }),
      }),
      /answered 1 of 2/,
    );
  });
});

describe("applySuppressions", () => {
  const today = new Date("2026-12-16T00:00:00Z");
  const findings = [{ name: "serde", version: "1.0.0", id: "RUSTSEC-1" }];
  const entry = {
    id: "RUSTSEC-1",
    package: "serde",
    version: "1.0.0",
    reason: "the vulnerable function is not compiled in",
    expires: "2027-01-01",
  };

  it("keeps an unmatched finding open", () => {
    const result = applySuppressions(findings, [], today);
    assert.equal(result.open.length, 1);
    assert.deepEqual(result.errors, []);
  });

  it("suppresses a matching finding", () => {
    const result = applySuppressions(findings, [entry], today);
    assert.deepEqual(result.open, []);
    assert.equal(result.suppressed.length, 1);
    assert.deepEqual(result.errors, []);
  });

  it("fails an expired suppression instead of honouring it", () => {
    const result = applySuppressions(
      findings,
      [{ ...entry, expires: "2026-12-15" }],
      today,
    );
    assert.equal(result.open.length, 1);
    assert.match(result.errors[0], /expired on 2026-12-15/);
  });

  it("fails a suppression with no reason or a bad date", () => {
    const result = applySuppressions(
      findings,
      [
        { ...entry, reason: "  " },
        { ...entry, id: "RUSTSEC-2", expires: "next year" },
      ],
      today,
    );
    assert.equal(result.errors.length, 2);
  });

  it("fails an expires value that is not a real date", () => {
    const result = applySuppressions(
      findings,
      [
        { ...entry, expires: "2099-99-99" },
        { ...entry, id: "RUSTSEC-2", expires: "2026-02-30" },
      ],
      today,
    );
    assert.equal(result.open.length, 1);
    assert.equal(result.errors.length, 2);
    assert.match(result.errors[0], /real YYYY-MM-DD date/);
    assert.match(result.errors[1], /real YYYY-MM-DD date/);
  });

  it("fails a suppression that names no version", () => {
    const { version: _dropped, ...withoutVersion } = entry;
    const result = applySuppressions(findings, [withoutVersion], today);
    assert.equal(result.open.length, 1);
    assert.match(result.errors[0], /exact version/);
  });

  it("keeps the advisory open when the suppressed version is not the resolved one", () => {
    const result = applySuppressions(
      findings,
      [{ ...entry, version: "1.0.1" }],
      today,
    );
    assert.equal(result.open.length, 1);
    assert.match(result.errors[0], /matches no finding/);
  });

  it("fails a suppression that matches nothing", () => {
    const result = applySuppressions(
      [],
      [{ ...entry, id: "RUSTSEC-9" }],
      today,
    );
    assert.match(result.errors[0], /matches no finding/);
  });
});

describe("compareFindings", () => {
  const finding = (name, id) => ({ name, version: "1.0.0", id });
  it("inherits one advisory across two resolved versions of a crate", () => {
    // Deliberate: the gate asks whether the change introduced an advisory, and
    // the same advisory on the same package in the base is not a new one. A
    // suppression, by contrast, names one exact version.
    const head = [
      { name: "serde", version: "1.0.211", id: "RUSTSEC-1" },
      { name: "serde", version: "1.0.211", id: "RUSTSEC-9" },
    ];
    const base = [{ name: "serde", version: "1.0.210", id: "RUSTSEC-1" }];
    const compared = compareFindings(head, base);
    assert.deepEqual(
      compared.inherited.map((finding) => finding.id),
      ["RUSTSEC-1"],
    );
    assert.deepEqual(
      compared.introduced.map((finding) => finding.id),
      ["RUSTSEC-9"],
    );
  });

  it("splits introduced, inherited and fixed advisories", () => {
    const head = [finding("serde", "RUSTSEC-1"), finding("tokio", "RUSTSEC-2")];
    const base = [finding("serde", "RUSTSEC-1"), finding("zip", "RUSTSEC-3")];
    const compared = compareFindings(head, base);
    assert.deepEqual(
      compared.introduced.map((f) => f.name),
      ["tokio"],
    );
    assert.deepEqual(
      compared.inherited.map((f) => f.name),
      ["serde"],
    );
    assert.deepEqual(
      compared.fixed.map((f) => f.name),
      ["zip"],
    );
  });
});

describe("command line", () => {
  let server;
  let endpoint;
  let response;
  let root;

  before(async () => {
    server = createServer((request, reply) => {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        const parsed = JSON.parse(body);
        const payload = response.build
          ? response.build(parsed)
          : JSON.parse(response.json);
        reply.writeHead(response.status, {
          "content-type": "application/json",
        });
        reply.end(JSON.stringify(payload));
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${server.address().port}/v1/querybatch`;
    root = fixture({ "Cargo.lock": LOCK });
  });

  after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });

  const respond = (status, payload) => {
    response = { status, json: JSON.stringify(payload), build: null };
  };

  // Every query for one of `advised` comes back with the advisory, so a compare
  // run can differ by package rather than by request.
  const respondAdvising = (advised) => {
    response = {
      status: 200,
      json: null,
      build: (body) => ({
        results: body.queries.map((query) =>
          advised.has(query.package.name)
            ? {
                vulns: [{ id: "RUSTSEC-2024-0001", summary: "use after free" }],
              }
            : {},
        ),
      }),
    };
  };

  it("fails with the finding when OSV reports an advisory", async () => {
    respondAdvising(new Set(["serde"]));
    const result = await run(["--root", root], { OSV_ENDPOINT: endpoint });
    assert.equal(result.code, 1);
    assert.match(result.out, /serde@1\.0\.210 RUSTSEC-2024-0001/);
    assert.match(result.out, /non-registry package/);
  });

  it("reports the inventory without failing in report mode", async () => {
    respondAdvising(new Set(["serde"]));
    const result = await run(["--root", root, "--report"], {
      OSV_ENDPOINT: endpoint,
    });
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /full inventory/);
    assert.match(result.out, /::warning title=Rust advisory::serde@1\.0\.210/);
  });

  it("fails only on an advisory the base does not already carry", async () => {
    const base = fixture({
      "Cargo.lock": `version = 4

[[package]]
name = "other"
version = "0.1.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
`,
    });
    try {
      respondAdvising(new Set(["serde"]));
      const result = await run(["--root", root, "--base", base], {
        OSV_ENDPOINT: endpoint,
      });
      assert.equal(result.code, 1, result.out);
      assert.match(result.out, /this change introduces/);
      assert.match(result.out, /serde@1\.0\.210/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("passes when the base already carries the advisory", async () => {
    const base = fixture({ "Cargo.lock": LOCK });
    try {
      respondAdvising(new Set(["serde"]));
      const result = await run(["--root", root, "--base", base], {
        OSV_ENDPOINT: endpoint,
      });
      assert.equal(result.code, 0, result.out);
      assert.match(result.out, /0 introduced/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("passes when a reviewed suppression covers the finding", async () => {
    respondAdvising(new Set(["serde"]));
    const suppressions = join(root, "suppressions.json");
    writeFileSync(
      suppressions,
      JSON.stringify({
        suppressions: [
          {
            id: "RUSTSEC-2024-0001",
            package: "serde",
            version: "1.0.210",
            reason: "not reachable from the shipped code",
            expires: "2099-01-01",
          },
        ],
      }),
    );
    const result = await run(["--root", root, "--suppressions", suppressions], {
      OSV_ENDPOINT: endpoint,
    });
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /suppressed by a reviewed exception/);
  });

  it("keeps an advisory on another version of a suppressed crate", async () => {
    const twoVersions = fixture({
      "Cargo.lock": `version = 4

[[package]]
name = "serde"
version = "1.0.210"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "serde"
version = "1.0.211"
source = "registry+https://github.com/rust-lang/crates.io-index"
`,
    });
    try {
      respondAdvising(new Set(["serde"]));
      const suppressions = join(twoVersions, "suppressions.json");
      writeFileSync(
        suppressions,
        JSON.stringify({
          suppressions: [
            {
              id: "RUSTSEC-2024-0001",
              package: "serde",
              version: "1.0.210",
              reason: "only the older copy is reachable",
              expires: "2099-01-01",
            },
          ],
        }),
      );
      const result = await run(
        ["--root", twoVersions, "--suppressions", suppressions],
        { OSV_ENDPOINT: endpoint },
      );
      assert.equal(result.code, 1, result.out);
      assert.match(
        result.out,
        /1 finding\(s\) suppressed by a reviewed exception:\n\s+serde@1\.0\.210/,
      );
      assert.match(result.out, /1 advisory finding\(s\):\n\s+serde@1\.0\.211/);
    } finally {
      rmSync(twoVersions, { recursive: true, force: true });
    }
  });

  it("exits 3 when OSV cannot answer", async () => {
    respond(500, {});
    const result = await run(["--root", root], { OSV_ENDPOINT: endpoint });
    assert.equal(result.code, 3);
    assert.match(result.out, /the scan did not run/);
  });

  it("completes the scan when only git and path crates are resolved", async () => {
    const localOnly = fixture({
      "Cargo.lock": `version = 4

[[package]]
name = "vendored"
version = "0.1.0"
source = "git+https://github.com/example/vendored?rev=abc#abc"

[[package]]
name = "workspace-crate"
version = "0.1.0"
`,
    });
    try {
      respondAdvising(new Set());
      const result = await run(["--root", localOnly], {
        OSV_ENDPOINT: endpoint,
      });
      assert.equal(result.code, 0, result.out);
      assert.match(result.out, /no crates\.io package across 1 lockfiles/);
      assert.match(result.out, /2 non-registry package\(s\) not in OSV/);
      assert.match(result.out, /vendored@0\.1\.0/);
    } finally {
      rmSync(localOnly, { recursive: true, force: true });
    }
  });

  it("still fails when a registry source is not a known crates.io form", async () => {
    const lookalike = fixture({
      "Cargo.lock": `version = 4

[[package]]
name = "internal"
version = "2.0.0"
source = "registry+https://registry.example/crates.io-index"
`,
    });
    try {
      const result = await run(["--root", lookalike], {
        OSV_ENDPOINT: endpoint,
      });
      assert.equal(result.code, 2);
      assert.match(
        result.out,
        /unrecognized registry source on internal@2\.0\.0 \(registry\+https:\/\/registry\.example\/crates\.io-index\)/,
      );
    } finally {
      rmSync(lookalike, { recursive: true, force: true });
    }
  });

  it("exits 2 when there is no lockfile to scan", async () => {
    const empty = fixture({ "README.md": "no lockfile here" });
    try {
      const result = await run(["--root", empty], { OSV_ENDPOINT: endpoint });
      assert.equal(result.code, 2);
      assert.match(result.out, /no Cargo\.lock/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("exits 2 when the suppression file is not JSON", async () => {
    const suppressions = join(root, "broken.json");
    writeFileSync(suppressions, "not json");
    const result = await run(["--root", root, "--suppressions", suppressions], {
      OSV_ENDPOINT: endpoint,
    });
    assert.equal(result.code, 2);
    assert.match(result.out, /not valid JSON/);
  });
});
