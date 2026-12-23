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

// The permission and push-only checks are pure functions of the YAML text so
// their edge cases can be tested without adding a workflow file.
const topLevelPermissionsAreDefaultDeny = (source) => {
  const inline = /^permissions:[ \t]*(.*)$/m.exec(source)?.[1]?.trim();
  const block = /^permissions:\n((?: {2}.*\n)+)/m.exec(source)?.[1] ?? "";
  const blockLines = block.split("\n").filter((line) => line.trim() !== "");
  // Every line in the block must be exactly `contents: read`. A quoted key
  // such as `"id-token": write` is not a recognized name and is rejected.
  return (
    inline === "{}" ||
    (inline === "" &&
      blockLines.length > 0 &&
      blockLines.every((line) => /^ {2}contents:\s*read$/.test(line)))
  );
};

const isPushOnlyCondition = (condition) =>
  /(?:^|&&)\s*github\.event_name == 'push'\s*(?:&&|$)/.test(condition) &&
  !/\|\|/.test(condition) &&
  // `!`, `(`, and `)` change the meaning: `!(... == 'push')` runs on every
  // other event, including pull requests. Only a plain conjunction is accepted.
  !/[!()]/.test(condition) &&
  !/pull_request/.test(condition);

// The next step starts at six spaces and `- `. Prepending a newline lets the
// split see a step that immediately follows the previous one.
const checkoutStepAfter = (source, index, length) =>
  `\n${source.slice(index + length)}`.split(/\n {6}- /)[0];

const enclosingMappingKey = (lines, index) => {
  const indent = lines[index].match(/^ */)[0].length;
  for (let i = index - 1; i >= 0; i -= 1) {
    const match = /^(\s*)([A-Za-z0-9_-]+):(\s.*)?$/.exec(lines[i]);
    if (match && match[1].length < indent) return match[2];
  }
  return null;
};

const unsafeSecretLines = (source) => {
  const lines = source.split("\n");
  return lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /\$\{\{\s*secrets\./.test(line))
    .filter(({ index }) => {
      const key = enclosingMappingKey(lines, index);
      return key !== "env" && key !== "with";
    })
    .map(({ index }) => index + 1);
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
      assert.ok(
        !triggers.includes("workflow_run"),
        `${file} uses workflow_run`,
      );
    }
  });

  it("declares least privilege at the top level", () => {
    // GitHub's default token is read/write on older repositories. A workflow
    // that does not opt down inherits whatever the repository default is, which
    // is not a property this repository can assert from the file. `{}` is the
    // default-deny value; a read-only block is accepted, `write-all` is not.
    for (const file of files()) {
      const source = workflow(file);
      const defaultDeny = topLevelPermissionsAreDefaultDeny(source);
      assert.ok(
        defaultDeny,
        `${file} top-level permissions must be {} or a contents: read block`,
      );
    }
  });
});

describe("pull-request workflows", () => {
  const prWorkflows = () =>
    files().filter((file) =>
      triggerKeys(workflow(file)).includes("pull_request"),
    );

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
        const condition = jobIf?.[1]?.trim() ?? "";
        // Only a condition that is a push test (optionally narrowed by `&&`)
        // proves the job cannot be reached by a pull_request. A substring test
        // would accept `github.event_name == 'push' || true`, which runs on
        // every event.
        const pushOnly = isPushOnlyCondition(condition);
        if (!pushOnly) {
          assert.doesNotMatch(
            permissions[1],
            /: write\b/,
            `${file}:${name} grants a write scope on a pull_request workflow`,
          );
        }
        const secretAllowed =
          file === "test-desktop-integration.yml" &&
          name === "integration-tests-credentialed";
        if (!secretAllowed) {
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
      for (const match of source.matchAll(
        /uses: actions\/checkout@[^\n]*\n/g,
      )) {
        const step = checkoutStepAfter(source, match.index, match[0].length);
        assert.match(
          step,
          /persist-credentials: false/,
          `${file} has a checkout without persist-credentials: false`,
        );
      }
    }
  });
});

// This recognizes the direct, single-line `node --test` commands used by these
// workflows. A command can contain more than one test, including tests outside
// scripts/ci; inspect every argument before any shell operator or comment.
// Strips a shell comment from one logical line. A `#` starts a comment only at the
// start of the line or after whitespace, and only outside single or double quotes.
const stripShellComment = (line) => {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    // Single quotes are literal: nothing inside them is an escape or a comment.
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    // Outside single quotes a backslash escapes the next character, so an escaped quote
    // opens nothing and an escaped hash is not a comment.
    if (c === "\\") {
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
};

// Joins backslash-continued physical lines into logical lines, so a command split
// across lines is read as one command.
const logicalLines = (source) => {
  const out = [];
  let pending = "";
  for (const raw of source.replace(/\r\n?/g, "\n").split("\n")) {
    // Bash continues a line only when the backslash is the last character before the
    // newline, and only outside a comment. `\\  # note` is not a continuation: the
    // comment runs to the newline and the next line is a new command.
    const code = stripShellComment(raw);
    if (code === raw && /\\$/.test(raw)) {
      pending += raw.slice(0, -1) + " ";
      continue;
    }
    out.push(pending + raw);
    pending = "";
  }
  if (pending) out.push(pending);
  return out;
};

const directCiTests = (source) => {
  const tests = new Set();
  for (const logical of logicalLines(source)) {
    const code = stripShellComment(logical);
    for (const command of code.matchAll(
      /(?:^|[\s;&|(])node --test\s+([^;&|\n]+)/g,
    )) {
      for (const raw of command[1].trim().split(/\s+/)) {
        const arg = raw.replace(/^["']|["']$/g, "");
        if (/^scripts\/ci\/[\w.-]+\.test\.mjs$/.test(arg)) tests.add(arg);
      }
    }
  }
  return tests;
};

describe("path filters include the guards they run", () => {
  // A workflow that runs `node --test scripts/ci/foo.test.mjs` but does not list
  // that file in its `paths:` filter does not run when the guard changes. The
  // guard can then be weakened in the same pull request that relies on it, and
  // the workflow that would have caught it never starts.
  it("recognizes every direct test argument without treating comments as commands", () => {
    const source = [
      "        # node --test scripts/ci/comment.test.mjs",
      "        run: node --test scripts/verify/other.test.mjs scripts/ci/first.test.mjs scripts/ci/second.test.mjs # scripts/ci/comment.test.mjs",
      "          node --test scripts/ci/third.test.mjs && echo scripts/ci/not-a-test.test.mjs && node --test scripts/ci/fourth.test.mjs",
    ].join("\n");
    assert.deepEqual(
      [...directCiTests(source)],
      [
        "scripts/ci/first.test.mjs",
        "scripts/ci/second.test.mjs",
        "scripts/ci/third.test.mjs",
        "scripts/ci/fourth.test.mjs",
      ],
    );
  });

  it("recognizes a test command that follows a shell separator with no space", () => {
    const source = [
      "        run: node --test scripts/ci/first.test.mjs;node --test scripts/ci/second.test.mjs",
      "        run: true&&node --test scripts/ci/third.test.mjs",
      "        run: echo ok||node --test scripts/ci/fourth.test.mjs",
    ].join("\n");
    assert.deepEqual(
      [...directCiTests(source)],
      [
        "scripts/ci/first.test.mjs",
        "scripts/ci/second.test.mjs",
        "scripts/ci/third.test.mjs",
        "scripts/ci/fourth.test.mjs",
      ],
    );
  });

  it("does not join a command onto the next line after a backslash that sits in a comment", () => {
    const source = [
      "      run: |",
      "        echo ready \\  # status",
      "        node --test scripts/ci/example.test.mjs",
    ].join("\n");
    assert.deepEqual(
      [...directCiTests(source)],
      ["scripts/ci/example.test.mjs"],
    );
  });

  it("reads quoted paths, quoted-comment hashes and backslash-continued commands", () => {
    const source = [
      '        run: node --test "scripts/ci/quoted.test.mjs" echo "a # b" && node --test scripts/ci/after-quote.test.mjs',
      "        run: node --test \\",
      "          scripts/ci/continued.test.mjs \\",
      "          scripts/ci/continued-two.test.mjs",
      "        run: echo done # node --test scripts/ci/commented.test.mjs",
    ].join("\n");
    assert.deepEqual([...directCiTests(source)].sort(), [
      "scripts/ci/after-quote.test.mjs",
      "scripts/ci/continued-two.test.mjs",
      "scripts/ci/continued.test.mjs",
      "scripts/ci/quoted.test.mjs",
    ]);
  });

  it("reads an escaped quote as literal, so a comment after it hides nothing real", () => {
    // `\"` is a literal quote, not the start of a string. Read as a string opener it
    // left the `#` uncommented, so bash's comment reported a test that never runs.
    const source =
      '        run: echo \\" # node --test scripts/ci/escaped-quote.test.mjs';
    assert.deepEqual([...directCiTests(source)], []);
  });

  it("lists every scripts/ci test a workflow executes", () => {
    for (const file of files()) {
      const source = workflow(file);
      const executed = directCiTests(source);
      if (executed.size === 0) continue;
      // No paths filter means every change runs the job, so the guard cannot be
      // skipped by the filter. Each trigger has its own block: a script listed
      // only under `push` is still missing from the pull_request filter.
      const blocks = [...source.matchAll(/^ {4}paths:\n((?: {6}.*\n)+)/gm)].map(
        (match) => match[1],
      );
      if (blocks.length === 0) continue;
      for (const block of blocks) {
        const listed = new Set(
          [...block.matchAll(/^\s+- "(scripts\/ci\/[^"]+)"/gm)].map(
            (match) => match[1],
          ),
        );
        for (const script of executed) {
          assert.ok(
            listed.has(script),
            `${file} runs ${script} but a paths filter omits it`,
          );
        }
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
      const source = workflow(file);
      const lines = source.split("\n");
      for (const [index, line] of lines.entries()) {
        if (!/\$\{\{\s*secrets\./.test(line)) continue;
        // The expression is safe only as the whole value of an env or with
        // entry. Inside a `run:` block scalar it becomes part of the command
        // line and the log.
        assert.match(
          line,
          /^\s+[A-Za-z0-9_-]+:\s*\$\{\{[^}]*secrets\.[^}]*\}\}\s*$/,
          `${file}:${index + 1} interpolates a secret outside an env or with value`,
        );
      }
      for (const index of unsafeSecretLines(source)) {
        assert.fail(
          `${file}:${index} interpolates a secret outside an env or with mapping`,
        );
      }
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

describe("policy parser edge cases", () => {
  it("rejects a quoted write permission", () => {
    assert.equal(
      topLevelPermissionsAreDefaultDeny(
        'permissions:\n  contents: read\n  "id-token": write\n',
      ),
      false,
    );
  });

  it("accepts a contents: read permission block", () => {
    assert.equal(
      topLevelPermissionsAreDefaultDeny("permissions:\n  contents: read\n"),
      true,
    );
  });

  it("rejects a negated push condition", () => {
    assert.equal(
      isPushOnlyCondition("!(true && github.event_name == 'push' && true)"),
      false,
    );
  });

  it("accepts a plain push condition", () => {
    assert.equal(isPushOnlyCondition("github.event_name == 'push'"), true);
  });

  it("does not borrow the next checkout's persist-credentials", () => {
    const first = "      - uses: actions/checkout@v4\n";
    const source = `${first}      - uses: actions/checkout@v4\n        with:\n          persist-credentials: false\n`;
    const step = checkoutStepAfter(source, 0, first.length);
    assert.doesNotMatch(step, /persist-credentials: false/);
  });

  it("rejects a secret assigned inside a run block", () => {
    const source =
      "      - name: x\n        run: |\n          leak: ${{ secrets.EXAMPLE }}\n";
    assert.deepEqual(unsafeSecretLines(source), [3]);
  });

  it("accepts a secret as an env value", () => {
    const source = "        env:\n          FOO: ${{ secrets.EXAMPLE }}\n";
    assert.deepEqual(unsafeSecretLines(source), []);
  });
});
