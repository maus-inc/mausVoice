import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

// Repository-wide security properties of the workflow set. These are the rules
// that are easy to state once and easy to break one file at a time, so they are
// asserted over every workflow rather than reviewed per pull request.

const WORKFLOWS = new URL("../../.github/workflows/", import.meta.url);
const ROOT = new URL("../../", import.meta.url);

const read = (path) =>
  readFileSync(new URL(path, ROOT), "utf8").replaceAll("\r\n", "\n");

const files = () =>
  readdirSync(WORKFLOWS)
    .filter((file) => /\.ya?ml$/.test(file))
    .sort();

const workflow = (file) => read(`.github/workflows/${file}`);

// Split a workflow into its job blocks, keyed by job id. A job id is a line at
// two-space indent ending in `:` inside the `jobs:` section.
const jobsOf = (source) => {
  const start = source.indexOf("\njobs:");
  assert.notEqual(start, -1, "workflow has no jobs: block");
  const body = source.slice(start + 1);
  const lines = body.split("\n");
  const jobs = {};
  let current = null;
  for (const line of lines.slice(1)) {
    const match = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (match) {
      current = match[1];
      jobs[current] = [];
      continue;
    }
    if (current) jobs[current].push(line);
  }
  return Object.fromEntries(
    Object.entries(jobs).map(([name, block]) => [name, block.join("\n")]),
  );
};

const triggerKeys = (source) => {
  const match = /^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(source);
  assert.ok(match, "workflow has no on: block");
  return match[1]
    .split("\n")
    .filter((line) => /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line))
    .map((line) => line.trim().replace(/:$/, ""));
};

describe("workflow triggers", () => {
  it("never use pull_request_target or workflow_run", () => {
    // Both run in the base repository's context with the base repository's
    // secrets while checking out attacker-controlled code. Neither is needed
    // here; a pull request that wants to run CI uses `pull_request`.
    for (const file of files()) {
      const triggers = triggerKeys(workflow(file));
      assert.ok(
        !triggers.includes("pull_request_target"),
        `${file} uses pull_request_target`,
      );
      assert.ok(!triggers.includes("workflow_run"), `${file} uses workflow_run`);
    }
  });

  it("declares least privilege at the top level", () => {
    // GitHub's default token is read/write on older repositories. A workflow
    // that does not opt down inherits whatever the repository default is, which
    // is not a property this repository can assert from the file.
    for (const file of files()) {
      assert.match(
        workflow(file),
        /^permissions:/m,
        `${file} has no top-level permissions: block`,
      );
    }
  });
});

describe("pull-request workflows", () => {
  const prWorkflows = () =>
    files().filter((file) => triggerKeys(workflow(file)).includes("pull_request"));

  it("grant no write scope and read no secrets", () => {
    for (const file of prWorkflows()) {
      const source = workflow(file);
      // A pull_request run executes the branch under review. A write scope on
      // any job lets that branch write to the repository; a secret reference
      // exposes it to the run unless the job is fork-gated, which the pr28
      // contract tests cover for the one workflow that needs a credential.
      for (const [name, job] of Object.entries(jobsOf(source))) {
        const permissions = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(job);
        assert.ok(permissions, `${file}:${name} has no job-level permissions`);
        // A job that only runs on a push to main is never reached by a
        // pull_request run, so its write scope is not exposed to the branch.
        const jobIf = /^ {4}if: (.+)$/m.exec(job);
        const pushOnly =
          jobIf &&
          /github\.event_name == 'push'/.test(jobIf[1]) &&
          !/pull_request/.test(jobIf[1]);
        if (!pushOnly) {
          assert.doesNotMatch(
            permissions[1],
            /: write\b/,
            `${file}:${name} grants a write scope on a pull_request workflow`,
          );
        }
        if (file !== "test-desktop-integration.yml") {
          assert.doesNotMatch(
            job,
            /secrets\./,
            `${file}:${name} reads a secret on a pull_request workflow`,
          );
        }
      }
    }
  });

  it("does not leave the token in .git/config", () => {
    // A persisted token is readable by every later step, including dependency
    // lifecycle scripts and repository test code that the PR controls.
    for (const file of prWorkflows()) {
      const source = workflow(file);
      for (const match of source.matchAll(/uses: actions\/checkout@[^\n]*\n/g)) {
        const after = source.slice(match.index + match[0].length);
        const step = after.split(/\n {6}- name:/)[0];
        assert.match(
          step,
          /persist-credentials: false/,
          `${file} has a checkout without persist-credentials: false`,
        );
      }
    }
  });
});

describe("path filters include the guards they run", () => {
  // A workflow that runs `node --test scripts/ci/foo.test.mjs` but does not list
  // that file in its `paths:` filter does not run when the guard changes. The
  // guard can then be weakened in the same pull request that relies on it, and
  // the workflow that would have caught it never starts.
  it("lists every scripts/ci test a workflow executes", () => {
    for (const file of files()) {
      const source = workflow(file);
      const executed = new Set(
        [...source.matchAll(/node --test (scripts\/ci\/[^\s]+\.test\.mjs)/g)].map(
          (match) => match[1],
        ),
      );
      if (executed.size === 0) continue;
      // No paths filter means every change runs the job, so the guard cannot be
      // skipped by the filter.
      if (!/^ {4}paths:/m.test(source)) continue;
      const listed = new Set(
        [...source.matchAll(/^\s+- "(scripts\/ci\/[^"]+)"/gm)].map(
          (match) => match[1],
        ),
      );
      for (const script of executed) {
        assert.ok(
          listed.has(script),
          `${file} runs ${script} but does not list it in its paths filter`,
        );
      }
    }
  });
});

describe("credential handling", () => {
  it("never interpolates a secret into a shell command", () => {
    // `run: echo ${{ secrets.X }}` puts the value in the command line, where it
    // appears in logs and process listings. Secrets belong in `env:` and are
    // referenced as `$NAME` inside the script.
    for (const file of files()) {
      assert.doesNotMatch(
        workflow(file),
        /run:[^\n]*\$\{\{\s*secrets\./,
        `${file} interpolates a secret into a run: line`,
      );
    }
  });

  it("keeps private key material out of the workflow and CI trees", () => {
    const roots = [
      ...files().map((file) => `.github/workflows/${file}`),
      "personal-fork-ci/workflows/build-desktop.yml",
      "personal-fork-ci/workflows/lint-desktop.yml",
    ];
    for (const path of roots) {
      assert.doesNotMatch(
        read(path),
        /-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/,
        `${path} contains a private key`,
      );
    }
  });
});
