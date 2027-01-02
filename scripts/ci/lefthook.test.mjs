import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const config = readFileSync("lefthook.yml", "utf8");
const jobScript = (name) => {
  const job = config
    .split(`    - name: ${name}\n`)[1]
    ?.split("\n    - name:")[0];
  assert.ok(job, `missing ${name} job`);
  const script = job.split("      run: |\n")[1];
  assert.ok(script, `missing ${name} script`);
  return script
    .split("\n")
    .filter((line) => line.startsWith("        "))
    .map((line) => line.slice(8))
    .join("\n");
};

const runWithStubs = (name, stubs) => {
  const dir = mkdtempSync(join(tmpdir(), "maus-hook-"));
  try {
    for (const [command, body] of Object.entries(stubs)) {
      writeFileSync(join(dir, command), `#!/bin/sh\n${body}\n`, {
        mode: 0o755,
      });
    }
    return spawnSync("/bin/sh", ["-c", jobScript(name)], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("binding hook fails when generation fails even if the diff is clean", () => {
  const result = runWithStubs("bindings are regenerated", {
    pnpm: "exit 42",
    git: "exit 0",
  });
  assert.equal(result.status, 42);
});

test("rust format hook fails when an earlier crate fails", () => {
  const result = runWithStubs("rust fmt check", {
    cargo:
      'case "$3" in apps/desktop/src-tauri/Cargo.toml) exit 42;; *) exit 0;; esac',
  });
  assert.equal(result.status, 42);
});

test("binding hook reports a stale diff and passes a clean generation", () => {
  const stale = runWithStubs("bindings are regenerated", {
    pnpm: "exit 0",
    git: "exit 1",
  });
  assert.equal(stale.status, 1);
  const clean = runWithStubs("bindings are regenerated", {
    pnpm: "exit 0",
    git: "exit 0",
  });
  assert.equal(clean.status, 0);
});

test("rust format hook passes when every crate passes", () => {
  const result = runWithStubs("rust fmt check", { cargo: "exit 0" });
  assert.equal(result.status, 0);
});

test("both desktop workflow triggers include the hook test and configuration", () => {
  const workflow = readFileSync(
    ".github/workflows/test-desktop-unit.yml",
    "utf8",
  ).replaceAll("\r\n", "\n");
  const triggers = [...workflow.matchAll(/^ {4}paths:\n((?: {6}.*\n)+)/gm)].map(
    (match) => match[1],
  );
  assert.equal(triggers.length, 2, "expected push and pull-request filters");
  for (const paths of triggers) {
    assert.match(paths, /^\s+- "scripts\/ci\/lefthook\.test\.mjs"$/m);
    assert.match(paths, /^\s+- "lefthook\.yml"$/m);
  }
});
