import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import { REQUIRED_TARGETS } from "./verify-release-artifacts.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relative) =>
  readFileSync(resolve(repoRoot, relative), "utf8").replaceAll("\r\n", "\n");

const RELEASE = ".github/workflows/release.yml";
const BUILD = ".github/workflows/build-desktop.yml";
const FORK_TEMPLATE = "personal-fork-ci/workflows/build-desktop.yml";
const TAURI_CONF = "apps/desktop/src-tauri/tauri.conf.json";

const MINIMUM_MACOS = "13.4";

const suffixes = (workflow) =>
  [...workflow.matchAll(/^\s+artifact_suffix:\s*(\S+)\s*$/gm)].map(
    (match) => match[1],
  );

// The matrix row suffix encodes the platform and architecture the publish
// guard expects. Keeping the two in one table is what stops a row being added
// to the workflow and forgotten in the guard.
const SUFFIX_TO_TARGET = new Map([
  ["macos", "macOS-universal"],
  ["windows-x64", "Windows-x86_64"],
  ["windows-arm64", "Windows-aarch64"],
  ["linux-x64", "Linux-x86_64"],
  ["linux-arm64", "Linux-aarch64"],
]);

describe("macOS deployment target", () => {
  it("matches the value the Tauri bundle declares", () => {
    const config = JSON.parse(read(TAURI_CONF));
    assert.equal(
      config.bundle.macOS.minimumSystemVersion,
      MINIMUM_MACOS,
      "tauri.conf.json minimumSystemVersion must equal the workflow deployment target",
    );
  });

  it("is declared once per workflow and consumed, not restated", () => {
    for (const workflowPath of [RELEASE, BUILD, FORK_TEMPLATE]) {
      const workflow = read(workflowPath);
      const declared = [
        ...workflow.matchAll(/^\s+MACOSX_DEPLOYMENT_TARGET:\s*(.+)$/gm),
      ].map((match) => match[1].trim());
      assert.deepEqual(
        declared,
        [`"${MINIMUM_MACOS}"`],
        `${workflowPath} must declare the floor exactly once`,
      );
      assert.match(
        workflow,
        /CMAKE_OSX_DEPLOYMENT_TARGET: \$\{\{ env\.MACOSX_DEPLOYMENT_TARGET \}\}/,
        `${workflowPath} must pass the declared value to the CMake build`,
      );
      assert.match(
        workflow,
        /--min-os "\$MACOSX_DEPLOYMENT_TARGET"/,
        `${workflowPath} must check the bundle against the declared value`,
      );
      assert.doesNotMatch(
        workflow,
        /MACOSX_DEPLOYMENT_TARGET: "13\.3"/,
        `${workflowPath} still pins the old 13.3 floor`,
      );
    }
  });

  it("is checked against the packaged bundle, not just configured", () => {
    for (const workflowPath of [RELEASE, BUILD, FORK_TEMPLATE]) {
      const workflow = read(workflowPath);
      assert.match(
        workflow,
        /verify-macos-deployment-target\.mjs/,
        `${workflowPath} must run the bundle check`,
      );
      assert.match(workflow, /--require-archs arm64,x86_64/);
    }
  });
});

describe("release matrix parity", () => {
  it("builds exactly the targets the publish guard requires", () => {
    const targets = suffixes(read(RELEASE))
      .map((suffix) => SUFFIX_TO_TARGET.get(suffix) ?? suffix)
      .sort();
    const required = REQUIRED_TARGETS.map(
      (target) => `${target.platform}-${target.arch}`,
    ).sort();
    assert.deepEqual(targets, required);
  });

  it("keeps the desktop build workflow on the same target set", () => {
    assert.deepEqual(
      suffixes(read(BUILD)).sort(),
      suffixes(read(RELEASE)).sort(),
    );
  });

  it("keeps the fork template on the same target set", () => {
    assert.deepEqual(
      suffixes(read(FORK_TEMPLATE)).sort(),
      suffixes(read(RELEASE)).sort(),
    );
  });

  it("fails a matrix leg that produced no package", () => {
    for (const workflowPath of [RELEASE, BUILD, FORK_TEMPLATE]) {
      assert.match(
        read(workflowPath),
        /if-no-files-found: error/,
        `${workflowPath} must fail when an upload is empty`,
      );
    }
  });

  it("verifies the packaged binary architecture on every architecture row", () => {
    for (const workflowPath of [RELEASE, BUILD, FORK_TEMPLATE]) {
      const workflow = read(workflowPath);
      const rows = [
        ...workflow.matchAll(
          /^\s+binary_format:\s*(\S+)\s*\n\s+binary_arch:\s*(\S+)\s*$/gm,
        ),
      ].map((match) => `${match[1]}:${match[2]}`);
      assert.deepEqual(
        rows.sort(),
        ["elf:aarch64", "elf:x86_64", "pe:aarch64", "pe:x86_64"],
        `${workflowPath} must declare an architecture check input per row`,
      );
      assert.match(
        workflow,
        /verify-binary-arch\.mjs/,
        `${workflowPath} must run the architecture check`,
      );
    }
  });
});
