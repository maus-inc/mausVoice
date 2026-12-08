import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

// The fallback copy under `personal-fork-ci/` is what a push token that cannot
// write to `.github/workflows/` re-applies in place of the real workflow. It
// drifted three ways at once (a 35-minute cap against 60, macos-14 against
// macos-15, and two missing upload globs) because nothing compared the two
// files, and a reader of the fallback saw a workflow the repository no longer
// runs.

const MAIN = ".github/workflows/build-desktop.yml";
const FORK = "personal-fork-ci/workflows/build-desktop.yml";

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

const pathLinesOf = (workflow) =>
  workflow
    .split("\n")
    .filter((line) => /^\s+- "/.test(line))
    .map((line) => line.trim());

describe("build-desktop fallback copy", () => {
  it("runs the same jobs as the workflow it stands in for", () => {
    assert.equal(
      jobsOf(read(FORK)),
      jobsOf(read(MAIN)),
      `${FORK} has drifted from ${MAIN}. Copy the jobs: block across, or the fallback builds something the repository no longer builds.`,
    );
  });

  it("triggers on the same paths as the workflow it stands in for", () => {
    // The trigger differs on purpose: the fallback also runs for pull requests
    // into main and linting. The path filter is what decides whether the file a
    // reader edits starts a build, so it has to match.
    assert.deepEqual(pathLinesOf(read(FORK)), pathLinesOf(read(MAIN)));
  });
});
