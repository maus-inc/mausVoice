import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

// The fallback copies under `personal-fork-ci/` are what a push token that
// cannot write to `.github/workflows/` re-applies in place of the real
// workflows. They drifted three ways at once (a 35-minute cap against 60,
// macos-14 against macos-15, and two missing upload globs) because nothing
// compared the two files, and a reader of the fallback saw a workflow the
// repository no longer runs. The lint copy drifted further: its actions were
// still on floating version tags after the live workflow pinned every action
// to a commit SHA, so a recovery would have restored a weaker supply-chain
// policy. Both copies are compared here.

const COPIES = [
  {
    label: "build-desktop",
    main: ".github/workflows/build-desktop.yml",
    fork: "personal-fork-ci/workflows/build-desktop.yml",
  },
  {
    label: "lint-desktop",
    main: ".github/workflows/lint-desktop.yml",
    fork: "personal-fork-ci/workflows/lint-desktop.yml",
  },
];

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  );

const jobsOf = (workflow) => {
  const index = workflow.indexOf("\njobs:");
  assert.notEqual(index, -1, "workflow has no jobs: block");
  return workflow.slice(index);
};

const eventsOf = (workflow) => {
  const on = /^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(workflow);
  assert.ok(on, "workflow has no on: block");
  return on[1]
    .split("\n")
    .filter((line) => /^ {2}\S/.test(line))
    .map((line) => line.trim().replace(/:$/, ""));
};

const pathLinesOf = (workflow) =>
  workflow
    .split("\n")
    .filter((line) => /^\s+- "/.test(line))
    .map((line) => line.trim());

// Every `uses:` reference, so a fallback cannot keep a floating tag while the
// live workflow pins a SHA. `jobsOf` already compares the whole block, but this
// names the failure as a supply-chain drift rather than "the jobs block moved".
const usesOf = (workflow) =>
  workflow
    .split("\n")
    .filter((line) => /^\s*(?:-\s*)?uses:/.test(line))
    .map((line) => line.trim());

for (const { label, main, fork } of COPIES) {
  describe(`${label} fallback copy`, () => {
    it("runs the same jobs as the workflow it stands in for", () => {
      assert.equal(
        jobsOf(read(fork)),
        jobsOf(read(main)),
        `${fork} has drifted from ${main}. Copy the jobs: block across, or the fallback runs something the repository no longer runs.`,
      );
    });

    it("declares no trigger the workflow it stands in for does not", () => {
      // A fallback once carried a pull_request trigger while its job held
      // `actions: write`, so branch code could reach a write-scoped token. A
      // trigger is only ever removed here, never added.
      assert.deepEqual(eventsOf(read(fork)), eventsOf(read(main)));
    });

    it("triggers on the same paths as the workflow it stands in for", () => {
      assert.deepEqual(pathLinesOf(read(fork)), pathLinesOf(read(main)));
    });

    it("pins the same actions as the workflow it stands in for", () => {
      assert.deepEqual(
        usesOf(read(fork)),
        usesOf(read(main)),
        `${fork} must pin the same actions at the same SHAs as ${main}`,
      );
    });
  });
}
