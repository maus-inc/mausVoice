import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import {
  buildProvenance,
  collectArtifacts,
  SCHEMA,
  verifyProvenance,
} from "./build-provenance.mjs";

const script = fileURLToPath(
  new URL("./build-provenance.mjs", import.meta.url),
);

const digest = (value) => createHash("sha256").update(value).digest("hex");

const IDENTITY = {
  repository: "maus-inc/mausVoice",
  commit: "c".repeat(40),
  ref: "refs/heads/main",
  workflow: "maus-inc/mausVoice/.github/workflows/release.yml@refs/heads/main",
  runId: "9001",
  runAttempt: "1",
  event: "workflow_dispatch",
  tag: "mausVoice-v0.1.6",
  version: "0.1.6",
  runner: "Linux",
};

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "provenance-"));
  for (const [rel, contents] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, contents);
  }
  return root;
}

const env = (root, extra = {}) => ({
  ARTIFACTS_DIR: join(root, "dist"),
  SOURCE_REPOSITORY: IDENTITY.repository,
  SOURCE_COMMIT: IDENTITY.commit,
  SOURCE_REF: IDENTITY.ref,
  WORKFLOW_REF: IDENTITY.workflow,
  WORKFLOW_RUN_ID: IDENTITY.runId,
  WORKFLOW_RUN_ATTEMPT: IDENTITY.runAttempt,
  EVENT_NAME: IDENTITY.event,
  RELEASE_TAG: IDENTITY.tag,
  RELEASE_VERSION: IDENTITY.version,
  RUNNER_OS: IDENTITY.runner,
  ...extra,
});

const run = (root, args = [], extraEnv = {}) =>
  spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env(root, extraEnv) },
  });

describe("collectArtifacts", () => {
  it("hashes and classifies the installers it finds", async () => {
    const root = fixture({
      "dist/mausVoice_0.1.6_universal.dmg": "dmg-bytes",
      "dist/mausVoice_0.1.6_x64-setup.exe": "exe-bytes",
      "dist/latest.json": "{}",
    });
    try {
      const artifacts = await collectArtifacts(join(root, "dist"));
      assert.deepEqual(
        artifacts.map((entry) => entry.path),
        [
          "latest.json",
          "mausVoice_0.1.6_universal.dmg",
          "mausVoice_0.1.6_x64-setup.exe",
        ],
      );
      const dmg = artifacts.find((entry) => entry.path.endsWith(".dmg"));
      assert.equal(dmg.platform, "macOS");
      assert.equal(dmg.arch, "universal");
      assert.equal(dmg.kind, "dmg");
      assert.equal(dmg.sha256, digest("dmg-bytes"));
      assert.equal(dmg.bytes, 9);
      const manifest = artifacts.find((entry) => entry.path === "latest.json");
      assert.equal(manifest.platform, null);
      assert.equal(manifest.kind, null);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves the record out of its own artifact list", async () => {
    const root = fixture({
      "dist/a.deb": "deb",
      "dist/provenance.json": "{}",
    });
    try {
      const artifacts = await collectArtifacts(join(root, "dist"), {
        exclude: ["provenance.json"],
      });
      assert.deepEqual(
        artifacts.map((entry) => entry.path),
        ["a.deb"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("buildProvenance", () => {
  it("names the source, workflow and run", () => {
    const document = buildProvenance({ identity: IDENTITY, artifacts: [] });
    assert.equal(document.schema, SCHEMA);
    assert.equal(document.repository, IDENTITY.repository);
    assert.equal(document.commit, IDENTITY.commit);
    assert.equal(document.workflow, IDENTITY.workflow);
    assert.equal(document.runId, "9001");
    assert.deepEqual(document.artifacts, []);
  });
});

describe("verifyProvenance", () => {
  const artifacts = [
    { path: "a.deb", bytes: 3, sha256: digest("deb"), platform: null },
  ];
  const document = buildProvenance({ identity: IDENTITY, artifacts });

  it("accepts a record that matches the run and the bytes", () => {
    assert.deepEqual(
      verifyProvenance(document, { identity: IDENTITY, artifacts }),
      [],
    );
  });

  it("rejects a record written for another commit", () => {
    const errors = verifyProvenance(
      { ...document, commit: "d".repeat(40) },
      { identity: IDENTITY, artifacts },
    );
    assert.match(errors[0], /commit is .*expected/);
  });

  it("rejects a record written for another dispatch of the same commit", () => {
    const errors = verifyProvenance(document, {
      identity: { ...IDENTITY, runId: "9002" },
      artifacts,
    });
    assert.match(errors[0], /runId is "9001", expected "9002"/);
  });

  it("rejects a record written on another runner and attempt", () => {
    const errors = verifyProvenance(document, {
      identity: { ...IDENTITY, runner: "macOS", runAttempt: "2" },
      artifacts,
    });
    assert.equal(errors.length, 2);
    assert.match(errors.join("\n"), /runAttempt is "1", expected "2"/);
    assert.match(errors.join("\n"), /runner is "Linux", expected "macOS"/);
  });

  it("rejects an artifact whose digest changed", () => {
    const errors = verifyProvenance(document, {
      identity: IDENTITY,
      artifacts: [{ ...artifacts[0], sha256: digest("tampered") }],
    });
    assert.match(errors[0], /digest changed/);
  });

  it("rejects an artifact with no entry and an entry with no file", () => {
    const extra = [
      ...artifacts,
      { path: "b.exe", bytes: 1, sha256: digest("b") },
    ];
    const missing = verifyProvenance(document, {
      identity: IDENTITY,
      artifacts: extra,
    });
    assert.match(missing[0], /b\.exe has no provenance entry/);

    const absent = verifyProvenance(document, {
      identity: IDENTITY,
      artifacts: [],
    });
    assert.match(absent[0], /a\.deb is recorded but not on disk/);
  });

  it("rejects a file that disagrees with the signing stage's digest list", () => {
    const errors = verifyProvenance(document, {
      identity: IDENTITY,
      artifacts,
      digests: new Map([["a.deb", digest("other")]]),
    });
    assert.match(
      errors[0],
      /does not match the digest the signing stage recorded/,
    );
  });
});

describe("command line", () => {
  it("writes a record that verifies against the artifacts", () => {
    const root = fixture({
      "dist/mausVoice_0.1.6_universal.dmg": "dmg-bytes",
      "dist/latest.json": "{}",
    });
    try {
      const write = run(root);
      assert.equal(write.status, 0, write.stderr);
      const document = JSON.parse(
        readFileSync(join(root, "dist", "provenance.json"), "utf8"),
      );
      assert.equal(document.commit, IDENTITY.commit);
      assert.equal(document.artifacts.length, 2);

      const verify = run(root, ["--verify"]);
      assert.equal(verify.status, 0, verify.stderr);
      assert.match(verify.stdout, /2 artifacts match commit/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails verification when an artifact changed after the record was written", () => {
    const root = fixture({ "dist/a.deb": "before" });
    try {
      assert.equal(run(root).status, 0);
      writeFileSync(join(root, "dist", "a.deb"), "after!");
      const verify = run(root, ["--verify"]);
      assert.equal(verify.status, 1, verify.stderr);
      assert.match(verify.stderr, /digest changed/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails verification when the run is for a different commit", () => {
    const root = fixture({ "dist/a.deb": "before" });
    try {
      assert.equal(run(root).status, 0);
      const verify = run(root, ["--verify"], {
        SOURCE_COMMIT: "e".repeat(40),
      });
      assert.equal(verify.status, 1, verify.stderr);
      assert.match(verify.stderr, /commit is/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exits 2 when the source commit is missing", () => {
    const root = fixture({ "dist/a.deb": "before" });
    try {
      const result = run(root, [], { SOURCE_COMMIT: "" });
      assert.equal(result.status, 2);
      assert.match(result.stderr, /SOURCE_COMMIT is required/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exits 2 when there is nothing to describe", () => {
    const root = fixture({ "README.md": "no artifacts yet" });
    try {
      const result = run(root);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /no artifacts/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exits 2 when there is no record to verify", () => {
    const root = fixture({ "dist/a.deb": "before" });
    try {
      const result = run(root, ["--verify"]);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /cannot read/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
