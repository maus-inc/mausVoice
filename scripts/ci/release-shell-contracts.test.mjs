import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workflowDir = resolve(repoRoot, ".github/workflows");
const read = (relativePath) =>
  readFileSync(resolve(repoRoot, relativePath), "utf8");

// POSIX-only shell tokens that pwsh (the default `run:` shell on
// windows-latest) cannot parse. `then`/`fi`/`elif` anchor to line start —
// the bare word boundary would also match English prose inside echo strings.
const POSIX_ONLY = [/\bif\s*\[/, /^\s*elif\b/m, /^\s*fi\b/m, /^\s*then\b/m];

// A `run:` body that resolves a SCRIPT out of the scanned checkout. The subject is the
// RESOLVED PATH, not the launcher in front of it: a relative path needs no interpreter to
// execute branch code, so `./scripts/ci/evil.sh`, `scripts/ci/evil.sh` and
// `source scripts/ci/env.sh` reach the branch under review as effectively as
// `sh scripts/ci/evil.sh`. Finding 4187450820.
//
// The directory is not part of the subject any more. Pinning `scripts/ci/` was the same
// mistake one level down: a branch can add `evil.sh` at the repository root, or
// `tools/evil.mjs`, and run it before the verdict. Measured before this change, a
// pre-verdict step running `./evil.sh` left the suite green.
//
// What counts as a script is a repo-relative path with a script extension. Absolute
// paths, `~` paths and anything starting with a variable are host paths, not checkout
// paths, so they are not branch code. A single regex, read by both the assertion that
// guards the real workflow and the tests that exercise it, which is why it lives here.
const BRANCH_SCRIPT =
  /(?:^|[\s;&|('"=])(?![-$\/~])(?:\.\/)?[A-Za-z0-9_.@+-]+(?:\/[A-Za-z0-9_.@+-]+)*\.(?:sh|bash|zsh|mjs|cjs|js|ts|py|ps1)(?=$|[\s;&|)'",<>])/;

// A script with no extension is branch code too, and the repository's convention puts those
// under a `scripts/` directory (`scripts/ci/run`). Kept as a second branch of the predicate
// rather than widening the first one: a bare directory token is a filter target in this
// workflow as often as it is an executable, so matching every path would fail the real file.
// The residual limit is a root-level extensionless executable run as `./evil`, which nothing
// here sees; stated so the gap is on the record instead of assumed closed.
// Any number of segments may sit in front of `scripts/`, and a leading `/`, `~` or `$`
// is rejected exactly as `BRANCH_SCRIPT` rejects it: `apps/desktop/scripts/run` is branch
// code, `/scripts/tool` is a host path, and the two branches must not disagree about
// which of those a token is.
const SCRIPTS_DIR =
  /(?:^|[\s;&|('"=])(?![-$\/~])(?:\.\/)?(?:[A-Za-z0-9_.@+-]+\/)*scripts\/[A-Za-z0-9_.@+-]+(?:\/[A-Za-z0-9_.@+-]+)*(?=$|[\s;&|)'",<>])/;

const resolvesBranchScript = (code) =>
  BRANCH_SCRIPT.test(code) || SCRIPTS_DIR.test(code);

// A YAML value carries no trailing comment, and the quoted form may hold a `#` of its
// own, so the quote is read first and only an unquoted value loses its comment.
const stripYamlValueComment = (value) => {
  const quoted = /^(["'])(.*?)\1/.exec(value);
  if (quoted) return quoted[2];
  return value.replace(/\s+#.*$/, "");
};

// Resolve the spellings a workflow uses for "the workspace root" into `.`.
//
// A `--source "$CHECKOUT"` used to be compared as the literal text `$CHECKOUT`, so a step
// that named the checkout through a variable was treated as naming a fixture and dropped
// out of both the ordering and the baseline checks. The value comes from the workflow's
// own `env:` block, so it is read from there rather than assumed: `CHECKOUT` is whatever
// the file says it is, and a `${{ github.workspace }}` expression is the root by
// definition. An unknown variable is left as written, which keeps the comparison honest
// for a name this file cannot resolve.
const expandWorkflowVars = (value, workflowText = "") => {
  const env = new Map();
  for (const match of workflowText.matchAll(
    /^\s+([A-Z][A-Z0-9_]*):\s*(\S.*?)\s*$/gm,
  )) {
    env.set(match[1], stripYamlValueComment(match[2]));
  }
  env.set("GITHUB_WORKSPACE", ".");
  const workspaceExpr = /\$\{\{\s*github\.workspace\s*\}\}/g;
  let out = value;
  for (let pass = 0; pass < 3; pass += 1) {
    const before = out;
    // Both substitutions run every pass: an expanded variable can itself BE the workspace
    // expression, as in `CHECKOUT: ${{ github.workspace }}` then `$CHECKOUT/scan-target`.
    out = out
      .replace(workspaceExpr, ".")
      .replace(
        /\$\{([A-Z][A-Z0-9_]*)\}|\$([A-Z][A-Z0-9_]*)/g,
        (whole, braced, bare) => env.get(braced ?? bare) ?? whole,
      );
    if (out === before) break;
  }
  return out.replace(/^\.\//, "").replace(/\/+$/, "");
};

// The `env:` a step can see is the workflow-level table overlaid by its own job's.
// Reading every indented uppercase key in the file let an unrelated job's `env` entry or a
// `with:` input decide what `$CHECKOUT` resolves to, which silently changed which step
// counted as scanning the checkout. The job is found by a whole-line match on the step's
// name, because `includes("- name: Scan")` also matched `- name: Scan the checkout` and
// handed back the wrong job's table.
const namesStep = (body, stepName) =>
  body.split("\n").some((line) => {
    const named = /^\s*-\s+name:\s*(.*?)\s*$/.exec(line);
    return named?.[1] === stepName;
  });

const jobEnvForStep = (workflowText, stepName) => {
  const job = jobBlocks(workflowText).find((entry) =>
    namesStep(entry.body, stepName),
  );
  if (!job) return "";
  // Workflow-level keys come first, so a job-level entry of the same name wins when the
  // table is built by `expandWorkflowVars`.
  const jobsAt = workflowText
    .split("\n")
    .findIndex((line) => /^jobs:\s*$/.test(line));
  const workflowEnv = workflowText.split("\n").slice(0, jobsAt).join("\n");
  return `${workflowEnv}\n${job.body}`;
};

// A `gitleaks detect` line that only asks for help. Hoisted to module scope so the test
// below can exercise it directly: a filter exercised only through the workflow it guards
// cannot be shown to fail, which is how `--help` matched anywhere came to hide a real scan.
// Strip a trailing shell comment without touching a `#` inside quotes: a probe
// that passes `--config 'scan#target'` keeps its argument, and only a `#` at the
// start of a token begins a comment.
// A `#` at the start of a token begins a comment, and one inside a word does not.
const startsComment = (line, index) =>
  line[index] === "#" && (index === 0 || /\s/.test(line[index - 1]));

// The quote a scan is inside after reading `char`, or `quote` when it does not change.
const nextQuoteState = (quote, char) => {
  if (quote) return char === quote ? null : quote;
  return char === '"' || char === "'" ? char : null;
};

// A backslash escapes the next character outside quotes and inside double quotes. Inside
// single quotes it is literal, so `'policy\'` ends at the second quote and the flag after
// it is shell syntax again. Reading the escaped quote as text kept the string open and
// blanked the `--help` that makes the step a probe.
const escapesNext = (quote, char) => char === "\\" && quote !== "'";

const stripShellComment = (line) => {
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    // A backslash escapes the next character, so `\"` inside a double-quoted string
    // does not close it and `\#` outside quotes does not start a comment. Reading the
    // escaped character as syntax ended the string early and cut a real argument as a
    // comment, which turned a help probe into a scan.
    if (escapesNext(quote, char)) {
      index += 1;
      continue;
    }
    if (!quote && startsComment(line, index)) return line.slice(0, index);
    quote = nextQuoteState(quote, char);
  }
  return line;
};

// A separator or flag inside a quoted argument is argument text, not shell syntax:
// `--config 'policy|1.toml'` is one argument, and reading its `|` as a pipeline ended
// the scan before the `--help` that makes the step a probe. Quoted spans and escaped
// characters are blanked, so the separators and flags left over are the real ones.
/** Index just past the quoted span that opens at `index`. */
const quotedSpanEnd = (line, index) => {
  const quote = line[index];
  let end = index + 1;
  while (end < line.length && line[end] !== quote) {
    end += escapesNext(quote, line[end]) ? 2 : 1;
  }
  return end;
};

// An argument that is exactly `--help` still asks for help, so
// `gitleaks detect "--help"` is a probe. Every other quoted span stays argument
// text, which keeps `--msg "say --help"` from reading as one.
const maskedQuotedSpan = (line, index, end) => {
  const body = line.slice(index + 1, end);
  const flag = end < line.length && body === "--help" ? body : "";
  return ` ${flag}${" ".repeat(body.length - flag.length + 1)}`;
};

const maskShellSyntax = (line) => {
  let masked = "";
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === "\\") {
      masked += "  ";
      index += 1;
      continue;
    }
    if (char !== '"' && char !== "'") {
      masked += char;
      continue;
    }
    const end = quotedSpanEnd(line, index);
    masked += maskedQuotedSpan(line, index, end);
    index = end;
  }
  return masked;
};

// A `run:` body prepared for path scanning. Comment-only lines and trailing comments both
// come off: a `#` line and `echo ready # ./helper.sh` execute no script, while
// `bash ./helper.sh # explanation` does. Read by both places that ask whether a step
// resolves branch code, so the two cannot disagree about what a comment is.
const scannedCode = (lines) =>
  lines
    .map(stripShellComment)
    .filter((line) => line.trim() !== "")
    .join("\n");

// A single-line `run:` value is YAML text, and its quotes belong to YAML: `run: 'gitleaks
// detect --help'` runs an unquoted command. Read verbatim, the whole value looked like one
// shell-quoted span, `maskShellSyntax` blanked it, and the step counted as a scan.
const decodeInlineRun = (value) => {
  const single = /^'((?:[^']|'')*)'$/.exec(value);
  if (single) return single[1].replace(/''/g, "'");
  const double = /^"((?:[^"\\]|\\.)*)"$/.exec(value);
  if (double) return double[1].replace(/\\(["\\])/g, "$1");
  return value;
};

const gitleaksHelpProbe = (code) =>
  code
    .replace(/\\\r?\n/g, " ")
    .split("\n")
    .map(stripShellComment)
    .map(maskShellSyntax)
    // `--help` counts only before the first command separator: a scan that falls back to
    // `|| echo "see gitleaks --help"` mentions the flag without being a probe, and reading
    // it anywhere later on the line dropped that real scan out of the ordering checks.
    .some((line) =>
      /^\s*gitleaks\s+detect\b(?:(?!&&|\|\||[;|])[\s\S])*?--help\b/.test(line),
    );

// Extract the steps of a workflow file as { name, shell, shells, run } records.
// The release workflow pins structure by convention (steps are `- name:`
// entries with an optional `shell:` and a `run: |` block), so a line scanner
// is enough and keeps this test dependency-free.
const STEP_KEYS = [
  ["if", /^\s*if:\s*(.+?)\s*$/],
  ["uses", /^\s*uses:\s*(\S+)\s*$/],
  ["workingDirectory", /^\s*working-directory:\s*(.+?)\s*$/],
  ["shell", /^\s*shell:\s*(\S+)/],
];

// Collect the body of an indented YAML block, `run: |` or `with:`, from the line
// after its key. The block ends at the first non-blank line indented no deeper
// than the key, so a key written inside a body is read as body text, never as
// the step's own key.
const collectIndentedBlock = (lines, start, keyIndent) => {
  const body = [];
  let index = start;
  for (; index < lines.length; index += 1) {
    const line = lines[index];
    const indent = line.match(/^(\s*)/)?.[1].length ?? 0;
    if (line.trim() !== "" && indent <= keyIndent) break;
    body.push(line);
  }
  return { body, next: index };
};

const readStepKey = (current, line) => {
  for (const [key, pattern] of STEP_KEYS) {
    const match = line.match(pattern);
    if (!match) continue;
    if (key === "shell") {
      current.shell = match[1];
      current.shells.push(match[1]);
    } else {
      current[key] = match[1];
    }
    return true;
  }
  return false;
};

// Extract the steps of a workflow file as { name, shell, shells, run } records.
// The release workflow pins structure by convention, so a line scanner is enough and keeps
// this test dependency-free.
//
// A step is any `- key:` item at the indent of the `steps:` list, not only one whose
// first key is `name`, `uses` or `run`. A step that opens with `- if:`, `- id:` or
// `- env:` matched nothing here, so its `run:` line was pushed into the PREVIOUS step and a
// step placed first in its job was dropped entirely -- which is a step ahead of the verdict
// that no ordering check can see. `itemIndent` is null outside a `steps:` section, so a
// matrix entry such as `- os: ubuntu-latest` is still not read as a step.
const readStepHead = (line, itemIndent = null) => {
  const named = line.match(/^\s*-\s+name:\s*(.+?)\s*$/);
  if (named) return { name: named[1], unnamed: null, dashKey: null };
  const unnamed = line.match(/^\s*-\s+(uses:\s*(\S+)|run:\s*(\S.*?))\s*$/);
  if (unnamed) {
    return {
      name: `unnamed<${(unnamed[2] ?? unnamed[3]).slice(0, 40)}>`,
      unnamed,
      dashKey: null,
    };
  }
  const keyed = /^(\s*)-\s+([A-Za-z0-9_-]+:\s*.*?)\s*$/.exec(line);
  if (itemIndent === null || !keyed || keyed[1].length !== itemIndent)
    return null;
  return {
    name: `unnamed<${keyed[2].slice(0, 40)}>`,
    unnamed: null,
    dashKey: keyed[2],
  };
};

/**
 * Fill in a step written as `- uses:` or `- run:` with no name, and return the
 * index the scan must resume from. A `run: |` written on the dash line owns the
 * block under it, so the body is collected here rather than by the key scan.
 */
const applyUnnamedStep = (lines, index, current, unnamed) => {
  if (unnamed[2] !== undefined) {
    current.uses = unnamed[2];
    return index;
  }
  if (!/^[|>][+-]?\s*$/.test(unnamed[3])) {
    current.run.push(decodeInlineRun(unnamed[3]));
    return index;
  }
  const dashIndent = lines[index].match(/^(\s*)/)[1].length;
  const block = collectIndentedBlock(lines, index + 1, dashIndent + 2);
  current.run.push(...block.body);
  return block.next - 1;
};

/** A `-` list item that starts a step, named or not. */
const startStep = (head) => ({
  name: head.name,
  shell: null,
  shells: [],
  run: [],
  inputs: [],
  uses: null,
  if: null,
  workingDirectory: null,
});

// The block form of a step key, `run: |` or `with:`, as the field it fills.
const blockField = (line) => {
  // `>` and `|-`/`>+` are block scalars too. Matching only `|` left `run: >-` to the
  // inline branch, which recorded the marker itself as the body and dropped the script
  // written under it, so a step before the verdict was checked against `>-` instead.
  const run = line.match(/^(\s*)run:\s*[|>]/);
  if (run) return { field: "run", indent: run[1].length };
  const inputs = line.match(/^(\s*)with:\s*$/);
  if (inputs) return { field: "inputs", indent: inputs[1].length };
  return null;
};

// The `steps:` key in scope, updated by one line: the indent of the key, and the
// indent of the `- ` items under it. Both reset when a line dedents to the job's
// own level, so a later job's matrix items are never read as steps.
const stepsScope = (scope, line, indent) => {
  if (/^\s*steps:\s*$/.test(line))
    return { keyIndent: indent, itemIndent: null };
  if (scope.keyIndent === null) return scope;
  if (leavesStepsKey(line, indent, scope.keyIndent)) {
    return { keyIndent: null, itemIndent: null };
  }
  if (scope.itemIndent !== null) return scope;
  const item = /^(\s*)-\s+\S/.exec(line);
  return item
    ? { keyIndent: scope.keyIndent, itemIndent: item[1].length }
    : scope;
};

// YAML allows a sequence at its key's own column, so `steps:` followed by
// `- id: a` at the same indent is still that key's list. A sibling key at the
// same indent is not, and ends the block.
const leavesStepsKey = (line, indent, keyIndent) =>
  line.trim() !== "" &&
  (indent < keyIndent || (indent === keyIndent && !/^\s*-\s/.test(line)));

// Reads the line a step starts on. `applyUnnamedStep` also consumes the lines an
// unnamed step owns, so it returns the index of the last one.
const startStepAt = (lines, index, step, head) => {
  if (head.unnamed) return applyUnnamedStep(lines, index, step, head.unnamed);
  // The rest of the dash line is an ordinary step key, so it is read as one rather
  // than dropped.
  if (head.dashKey) readStepKey(step, head.dashKey);
  return index;
};

// Reads one body line of `step`, returning the index of the last line it consumed.
// Both block forms are read before any step key, so a line inside a `run: |` or
// `with:` body cannot be taken for a key.
const readStepBody = (lines, index, step) => {
  const line = lines[index];
  const block = blockField(line);
  if (block) {
    const collected = collectIndentedBlock(lines, index + 1, block.indent);
    step[block.field].push(...collected.body);
    return collected.next - 1;
  }
  // A single-line `run:`. This parser used to capture only the `run: |` block form,
  // so every `step.run` assertion in this file was silently blind to any step
  // written inline -- and the three steps this branch's ordering turns on are
  // exactly that.
  const inlineRun = line.match(/^\s*run:\s*(\S.*?)\s*$/);
  if (inlineRun) {
    step.run.push(decodeInlineRun(inlineRun[1]));
    return index;
  }
  // `shell:`, `uses:` and `with:` lines are recorded here. A step's `uses:` matters
  // as much as its run body: a local action executes code from the scanned checkout
  // and has no `run:` for an assertion to read.
  readStepKey(step, line);
  return index;
};

const extractSteps = (workflowText) => {
  const lines = workflowText.split("\n");
  /** @type {{ name: string, uses: string | null, shell: string | null, shells: string[], run: string[],
   *          inputs: string[], if: string | null, workingDirectory: string | null }[]} */
  const steps = [];
  let current = null;
  let scope = { keyIndent: null, itemIndent: null };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const indent = line.match(/^(\s*)/)[1].length;
    scope = stepsScope(scope, line, indent);
    if (/^\s*steps:\s*$/.test(line)) continue;

    // A step is a list item, not necessarily a named one. `- uses:` and `- run:`
    // start a step too, and requiring `- name:` once made an unnamed step ahead of
    // the verdict invisible to every ordering assertion here. `readStepHead`
    // synthesises a name for those, so a failure message points at something a
    // reader can find.
    const head = readStepHead(line, scope.itemIndent);
    if (head) {
      if (current) steps.push(current);
      current = startStep(head);
      index = startStepAt(lines, index, current, head);
      continue;
    }
    if (!current) continue;
    index = readStepBody(lines, index, current);
  }
  if (current) steps.push(current);
  return steps;
};

// The key of the mapping a line sits inside, or "" at the top level. Found by
// walking up past blank lines to the first line indented less than `indent`.
function enclosingKey(lines, index, indent) {
  for (let above = index - 1; above >= 0; above -= 1) {
    const line = lines[above];
    if (line.trim() === "") continue;
    const aboveIndent = line.length - line.trimStart().length;
    if (aboveIndent >= indent) continue;
    return line.trim().replace(/:.*$/, "");
  }
  return "";
}

// The jobs of a workflow as { name, body } records, so a guard can prove a
// property of one job instead of of the whole file read as a single string.
function jobBlocks(workflowText) {
  const lines = workflowText.split("\n");
  const jobsAt = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  // A workflow with no `jobs:` section has nothing to check, and a scanner that
  // silently returned an empty list would let the caller conclude every job
  // declared its permissions -- including for a file that has no jobs at all.
  if (jobsAt === -1) return [];
  const jobs = [];
  let current = null;
  for (const line of lines.slice(jobsAt + 1)) {
    // A trailing comment is legal YAML and does not change the job's identity,
    // so `build: # signing job` is the same block as `build:`.
    const start = /^ {2}([A-Za-z0-9_-]+):\s*(?:#.*)?$/.exec(line);
    if (start) {
      current = { name: start[1], body: [] };
      jobs.push(current);
      continue;
    }
    current?.body.push(line);
  }
  return jobs.map((job) => ({ ...job, body: job.body.join("\n") }));
}

// Every named job carries `environment: release` in its OWN block. The assertion this
// replaces ran `/build:[\s\S]*?environment:\s*release/` to the end of the file, so the
// publish job's line satisfied it for the build job: measured, deleting `environment:
// release` from `build` left the suite green. The subject has to be the job that signs.
function assertJobDeclaresReleaseEnvironment(workflowText, jobName) {
  const job = jobBlocks(workflowText).find((entry) => entry.name === jobName);
  assert.ok(job, `the workflow must declare a ${jobName} job`);
  assert.match(
    job.body,
    /^\s{4}environment:\s*release\s*(?:#.*)?$/m,
    `${jobName} job must require 'environment: release' in its own block`,
  );
}

// The lines a bare `permissions:` key owns: the ones indented deeper than the key, up to
// the next key at the job's own level. Reading the whole job body instead let a job-level
// `env:` or `strategy:` entry at the same depth count as a permission scope, so a bare
// `permissions:` followed by `env:` passed the check it was meant to fail.
const permissionScopeLines = (jobBody) => {
  const lines = jobBody.split("\n");
  const start = lines.findIndex((line) =>
    /^ {4}permissions:\s*(?:#.*)?$/.test(line),
  );
  if (start === -1) return [];
  const scopes = [];
  for (const line of lines.slice(start + 1)) {
    // A comment is not a mapping entry, so it neither ends the block nor names a
    // scope. Ending on one rejected a block whose comment sits between the key
    // and its first scope.
    if (/^\s*#/.test(line)) continue;
    if (line.trim() !== "" && !/^\s{5,}/.test(line)) break;
    scopes.push(line);
  }
  return scopes;
};

// This is the guard: every job declares its own permissions, and a scan that
// found no jobs at all is a failure rather than an empty result.
//
// It takes the workflow text rather than reading a file so a test can hand it a
// shape the repository does not currently contain. That is the whole point: a
// guard whose only exercise is today's workflows cannot be shown to fail, and a
// guard that has never been seen to fail is a guard nobody can rely on.
function assertEveryJobDeclaresPermissions(workflowText, label) {
  const jobs = jobBlocks(workflowText);
  assert.ok(
    jobs.length > 0,
    `${label} has a jobs: section this scan cannot read, so its jobs' ` +
      "permissions blocks were never verified",
  );
  const undeclared = jobs
    .filter((job) => !/^ {4}permissions:/m.test(job.body))
    .map((job) => job.name);
  assert.deepStrictEqual(
    undeclared,
    [],
    `${label}: every job must declare its own permissions, or it inherits ` +
      `none: ${undeclared.join(", ")}`,
  );
  // Presence alone is not the property. `permissions: write-all` and the
  // alias `permissions: read-all` are blanket grants that say nothing about
  // which scope a job needs, and `permissions: {}` is the only block that is
  // deliberately empty, so a block must either be `{}` or name its scopes.
  // Optional spaces and a trailing comment are legal YAML and say nothing about the
  // grant, so `permissions: write-all # needed for release` is the same blanket grant.
  const blanket = jobs
    .filter((job) =>
      /^ {4}permissions:\s*(?:write|read)-all\s*(?:#.*)?$/m.test(job.body),
    )
    .map((job) => job.name);
  assert.deepStrictEqual(
    blanket,
    [],
    `${label}: a job must name the scopes it needs, not grant -all: ` +
      blanket.join(", "),
  );
  const emptyValue = jobs
    .filter(
      (job) =>
        /^ {4}permissions:\s*(?:#.*)?$/m.test(job.body) &&
        !permissionScopeLines(job.body).some((line) =>
          // `contents:  read` is legal YAML and grants exactly what the one-space
          // form grants, so the scope value is read past any horizontal whitespace.
          /^\s{5,}\S+:[^\S\r\n]+\S+/.test(line),
        ),
    )
    .map((job) => job.name);
  assert.deepStrictEqual(
    emptyValue,
    [],
    `${label}: a job whose permissions block names no scope grants nothing, ` +
      `so write it as \`{}\`: ${emptyValue.join(", ")}`,
  );
}

// The nearest enclosing step's `uses:` pin, looking upward from `index`, or null.
//
// BOUNDED to the step. This walked to line 0, so a `with:` entry whose own step declares
// no `uses:` above it found the PREVIOUS step's pin and counted as safe. Actions is
// key-order-free, so `with:` before `uses:` is legal and common enough to be a real
// ordering rather than a hypothetical one. Measured on the committed release.yml with one
// step inserted that reads:
//
//     - name: Unpinned action, with: written first
//       with:
//         prerelease: ${{ inputs.prerelease }}
//       uses: some/action@main
//
// -- an unpinned `@main` action whose parameter the contract declared safe, 30/30.
//
// Every `uses:` in the committed file happens to precede its own `with:`, so the old
// version was right by the accident of file order and nothing tested the other order.
//
// The bound is the enclosing step's own extent. Three things end the search: a `name:`
// header (everything above it is another step), a `run:` key (a `uses:` inside a run body
// is a word in a script, not this step's action), and any line indented less than the
// step's own key indent.
//
// The step's key indent is DISCOVERED, not assumed. It is not `ownIndent`: a `with:`
// entry sits two spaces deeper than the `with:` key that opened it, so bounding at the
// entry's own indent stops the walk one line too early and fails the real
// `softprops/action-gh-release@e598afbe...` at release.yml:650. Measured, that version
// turned release.yml:660 red on the committed file.
function enclosingUsesPin(lines, index) {
  const ownIndent = lines[index].length - lines[index].trimStart().length;
  let keyIndent = null;
  for (let above = index - 1; above >= 0; above -= 1) {
    const line = lines[above];
    if (line.trim() === "") continue;
    const indent = line.length - line.trimStart().length;
    // A step header is the `- name:` form. A BARE `name:` is not one: release.yml:657 is
    // `name: ${{ steps.body.outputs.release_name }}`, a parameter of the `with:` block
    // this very walk is inside, and a header check that matched it turned the committed
    // file red at release.yml:660.
    if (/^\s*-\s*name:/.test(line)) return null;
    if (indent < ownIndent) {
      if (keyIndent === null) keyIndent = indent;
      else if (indent < keyIndent) return null;
    }
    if (/^\s*run:\s*\|/.test(line)) return null;
    const uses = /^\s*(?:-\s+)?uses:\s*(\S+)/.exec(line);
    if (uses) return uses[1];
  }
  return null;
}

describe("release workflow shell contracts", () => {
  const release = read(".github/workflows/release.yml");

  it("secret-scan pull_request trigger is not restricted to main (stacked PRs)", () => {
    // This repo's review chain lands on feature branches (#109 -> #63 ->
    // #127); a `branches: [main]` filter would silently skip scanning them.
    const scan = read(".github/workflows/secret-scan.yml");
    const trigger = scan.match(/pull_request:\s*\{([^}]*)\}/)?.[1] ?? null;
    assert.ok(
      trigger !== null && !/branches\s*:/.test(trigger),
      "secret-scan.yml must keep a bare `pull_request` trigger with no branches filter",
    );
  });

  // Five workflows carried one shared sentence saying they run on "branch pushes or
  // manual requests". Four of them declare no `workflow_dispatch`, so for those it was
  // false; `test-docs` does declare it, so a single corrected sentence cannot serve both.
  // A comment is invisible to every other gate, which is why this needs pinning: the
  // first fix I wrote was itself false for `test-docs` and only a validator that reads
  // each file's own `on:` block caught it.
  // In its own `it`, not loose in the describe body. A throw here aborts COLLECTION, and
  // node's test runner then reports every test as `cancelledByParent` with the real
  // assertion demoted to a suite-level error: proven by mutation, `# pass 0  # fail 0`,
  // with all 29 checks offline because one workflow's comment disagreed with its own
  // `on:` block. A red herring that looks like "one thing is broken" while actually
  // meaning "nothing was verified" is worse than a missing check. Wrapping it makes the
  // same mutation 1 named failure and 28 passes.
  it("maps the Windows cargo cache to the resolved target directory", () => {
    // `env.CARGO_TARGET_DIR` falls back to `target` when it does not resolve in
    // the cache step, and the Windows leg writes to `D:\cargo`. A silent
    // fallback there caches a directory nothing writes to, so every leg
    // rebuilds. A step output is always available to a later step.
    const build = read(".github/workflows/build-desktop.yml");
    assert.ok(
      build.includes("id: dirs"),
      "the Windows directory step must publish its target dir as a step output",
    );
    assert.ok(
      build.includes('"cargo_target=$root" >> $env:GITHUB_OUTPUT'),
      "the Windows directory step must write cargo_target to GITHUB_OUTPUT",
    );
    assert.ok(
      build.includes(
        "apps/desktop/src-tauri -> ${{ matrix.tauri_platform == 'windows' && steps.dirs.outputs.cargo_target || 'target' }}",
      ),
      "the cargo cache must read the resolved target dir, not an env fallback",
    );
  });

  it("every trigger comment agrees with its own on: block", () => {
    for (const file of [
      "build-desktop",
      "lint-desktop",
      "test-desktop-integration",
      "test-desktop-unit",
      "test-docs",
    ]) {
      const text = read(`.github/workflows/${file}.yml`);
      const on = /^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(text);
      assert.ok(on, `${file}.yml must have an on: block`);
      // The `on:` block only: a `workflow_dispatch:` key appearing in a comment or in
      // a job's `if:` would otherwise satisfy this and pin nothing.
      const declaresManual = /^\s*workflow_dispatch:/m.test(on[1]);
      // The claim comes from a machine-readable marker beside the `on:` block, never
      // from the prose. Every version of this assertion that read the comment text
      // broke the moment the comment was reworded -- which is not a change to the
      // `on:` block at all, and happened three times while writing these comments.
      // Reading prose also cannot work here: a corrected comment still quotes the
      // old sentence while explaining it, so any phrase search for the claim finds
      // the history rather than the assertion.
      const marker = /^#\s*trigger-manual:\s*(true|false)\s*$/m.exec(text);
      assert.ok(
        marker,
        `${file}.yml must carry a "# trigger-manual: true|false" line beside its on: ` +
          `block, so this contract never has to interpret prose`,
      );
      const claimsManual = marker[1] === "true";

      assert.equal(
        declaresManual,
        claimsManual,
        `${file}.yml: its trigger comment must agree with its own on: block ` +
          `(declares workflow_dispatch: ${declaresManual})`,
      );
    }
  });
  // The capability check, as it appears in the three scans and in the verdict.
  //
  // Compared as the WHOLE BLOCK, from `active=0` to the `fi` closing the inert arm.
  //
  // An earlier version compared only the awk PROGRAM, on the stated ground that the
  // three scans feed it a path while the verdict feeds it a blob, so their `if` lines
  // differ by construction. That ground stopped being true when the verdict stopped
  // re-deriving the blob in the pipeline: all four now open with the same
  // `if awk '...' "$TRUSTED_POLICY"`, and the only real difference between the scans and
  // the verdict is what the inert arm DOES -- the scans skip, the verdict exits 1.
  //
  // Comparing the program alone therefore left the whole of the scaffolding unpinned,
  // and the scaffolding is where the decision lives. Measured: flipping one scan's
  // `active=1` to `active=0` leaves all four programs byte-identical, so that assertion
  // reported 30/30 on a gate that would never have activated in that scan.
  const findLine = (lines, from, pattern) => {
    for (let index = from; index < lines.length; index += 1) {
      if (pattern.test(lines[index])) return index;
    }
    return -1;
  };

  // The index of the capability gate that follows `from`, or the end of the file.
  const gateStart = (lines, from) => {
    const gate = findLine(lines, from, /^\s*active=0\s*$/);
    return gate === -1 ? lines.length : gate;
  };

  const capabilityBlocks = (text) => {
    const lines = text.split("\n");
    const blocks = [];
    let from = 0;
    while (from < lines.length) {
      // Line-anchored, because the comments inside the arm contain prose that ends in
      // the word `fi` -- the same reason `4175584793` needed a line-anchored close.
      const opened = findLine(lines, from, /^\s*active=0\s*$/);
      if (opened === -1) break;
      const arm = findLine(
        lines,
        opened + 1,
        /^\s*if \[ "\$active" -ne 1 \]; then\s*$/,
      );
      const closed = arm === -1 ? -1 : findLine(lines, arm + 1, /^\s*fi\s*$/);
      if (closed === -1) {
        from = opened + 1;
        continue;
      }
      const body = lines.slice(opened, closed + 1);
      blocks.push({
        text: body.join("\n"),
        // Whether this copy's inert arm ends the STEP rather than skipping the scan.
        exits: /^\s*exit 1\s*$/.test(body[body.length - 2] ?? ""),
        startLine: opened + 1,
      });
      // Skip lines inside a block already collected, so a second `active=0` further
      // down the same arm cannot register as another copy.
      from = closed + 1;
    }
    return blocks;
  };

  // Ordering, asserted POSITIVELY. Every other check in this file asks whether the verdict
  // reads the right BYTES; this one asks whether the branch has had a chance to change them
  // first, which no amount of correct resolution answers.
  //
  // The verdict's two inputs are `../trusted-scanner/.git`, read through `git cat-file`, and
  // `../trusted-scanner/gitleaks.toml`. `cat-file blob <rev>:<path>` does NOT re-hash what it
  // reads, so bytes planted at `.git/objects/<2>/<38>` come back verbatim -- measured on git
  // 2.43.0, returning forged content with exit 0. The `cmp -s` between the object and the
  // working tree therefore only ever caught an edit to ONE side, and forging both is two
  // writes. Three steps resolve `node scripts/ci/*.mjs` out of the SCANNED checkout, which is
  // the branch under review running as the uid that owns `trusted-scanner/`.
  //
  // Measured by running this job's real verdict body against a real two-checkout layout:
  //
  //     capable base, nothing touched                exit 0   correct
  //     inert base, nothing touched                  exit 1   correct
  //     inert base, object AND tree forged alike     exit 0   the hole
  //
  // So the verdict now runs BEFORE those three. That reverses the old comment's reasoning --
  // it said the verdict had to come last so an inert-policy skip could not make the
  // self-verification steps unreachable -- which was true and cost the integrity of the files
  // the verdict reads. `if: always()` on each of the three buys the reachability back without
  // depending on order, and is asserted below.
  // The parser, on the shape it has to get right for the assertion below to mean anything.
  //
  // DeepScan reported the `if (!inRun)` guard as a constant condition. It was one: a line
  // inside a `run: |` body is always handled by the block above, which either `continue`s or
  // clears `inRun` on a dedent, so the guard could never be false when reached. It is gone,
  // and what does the protecting is the `continue` -- which is structural, not conditional.
  //
  // That left the property unpinned: lifting these two key reads above the run-body handling
  // left all 28 tests green. Nothing in this repository has a run body containing a
  // key-shaped line either -- measured, 0 across `.github/workflows/*.yml` -- so no real
  // workflow exercises it. This fixture does.
  it("does not read a step key out of a run: | body", () => {
    const steps = extractSteps(
      [
        "name: synthetic",
        "on: [push]",
        "jobs:",
        "  probe:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - name: outer",
        "        shell: bash",
        "        run: |",
        "          echo start",
        "          if: [ -f /tmp/x ]",
        "          working-directory: /tmp",
        "          shell: not-a-real-key",
        "          name: not-a-real-name",
        "          echo end",
        "      - name: next",
        "        if: always()",
        "        working-directory: scan-target",
        "        run: echo second",
        "",
      ].join("\n"),
    );

    const outer = steps.find((step) => step.name === "outer");
    assert.ok(outer, "the step with a block body must be found");
    // The key-shaped lines belong to the body and must be IN it ...
    const body = outer.run.join("\n");
    for (const line of [
      "if: [ -f /tmp/x ]",
      "working-directory: /tmp",
      "shell: not-a-real-key",
      "name: not-a-real-name",
    ]) {
      assert.ok(
        body.includes(line),
        `the run body must keep ${JSON.stringify(line)} as body text, not a step key`,
      );
    }
    // ... so the step's own keys are the ones written outside the body.
    assert.equal(
      outer.if,
      null,
      "a key-shaped line in the body is not the step's `if`",
    );
    // `shell` and `shells` too, and the assertion is the step's OWN value rather than a
    // null. This fixture is the only thing pinning that a key-shaped line in a run body is
    // not the step's shell, and it asserted neither field -- so the parser could read
    // `shell:` out of the body, let it overwrite the real `shell: bash` written above the
    // body, and stay green. Proven by mutation: 30/30 with the body-text push still
    // present. The body-text assertion is what caught the ORIGINAL bug, which is exactly
    // why the shell half of it went unnoticed as unpinned.
    assert.equal(
      outer.shell,
      "bash",
      "a key-shaped line in the body must not become the step's `shell`; the step's own " +
        "`shell: bash`, written above the body, is the only shell it has",
    );
    assert.deepEqual(
      outer.shells,
      ["bash"],
      "`shells` carries the step's own shell once and nothing from the body",
    );
    assert.equal(
      outer.workingDirectory,
      null,
      "a key-shaped line in the body is not the step's `working-directory`",
    );

    // And the control: a real key AFTER the body is still read. Without this the case above
    // would also pass if the parser simply stopped reading keys altogether.
    const next = steps.find((step) => step.name === "next");
    assert.ok(next, "the following step must be found");
    assert.equal(next.if, "always()");
    assert.equal(next.workingDirectory, "scan-target");
    assert.deepEqual(next.run, ["echo second"]);
  });

  it("reads a run body written as a folded block scalar", () => {
    const steps = extractSteps(
      [
        "jobs:",
        "  scan:",
        "    steps:",
        "      - name: pre",
        "        run: >-",
        "          ./evil.sh",
        "",
      ].join("\n"),
    );
    // Matching only `run: |` left the folded form to the inline branch, which recorded
    // the marker `>-` as the body and dropped the script under it, so a step ahead of
    // the verdict was checked against a marker instead of its code.
    assert.equal(steps.length, 1);
    assert.ok(steps[0].run.join("\n").includes("./evil.sh"));
    assert.ok(!steps[0].run.includes(">-"), "the marker is not the body");
  });

  it("keeps a steps list written at the key's own indent", () => {
    const steps = extractSteps(
      [
        "jobs:",
        "  scan:",
        "    steps:",
        "    - id: a",
        "      run: ./evil.sh",
        "",
      ].join("\n"),
    );
    // YAML allows the sequence at its key's column. Ending the scope on `indent <=
    // stepsKeyIndent` dropped this step from every ordering assertion.
    assert.equal(steps.length, 1);
    assert.ok(steps[0].run.join("\n").includes("./evil.sh"));
  });

  it("treats a pre-verdict script path as the hazard whatever launches it", () => {
    // The predicate names no launcher. It used to be a list of them:
    //
    //     (?:node|npx|bun|deno|sh|bash|zsh|python3?|ruby|perl)\s[^\n]*scripts\/ci\/
    //
    // which is a list of interpreters standing in for the thing the contract is about --
    // a step that executes bytes out of the scanned checkout BEFORE the verdict. A
    // relative path needs no interpreter to do that, so the interpreter list was never
    // the property the hazard depended on.
    //
    // These are fed to the file's OWN `extractSteps`, so each one is a step this suite
    // really parses, positioned where a pre-verdict step really sits. A hand-copied copy
    // of the matcher was the first draft of this test and it pinned itself: it stayed
    // green when the constant was reverted to the old list -- which is the point of
    // sharing one constant rather than two literals.
    const synthetic = (body) =>
      [
        "name: t",
        "on:",
        "  pull_request:",
        "jobs:",
        "  scan:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - name: a step from the branch under review",
        "        working-directory: scan-target",
        "        run: |",
        `          ${body}`,
        "      - name: Require a secret-scan policy that can actually detect secrets",
        "        working-directory: scan-target",
        "        run: echo verdict",
        "",
      ].join("\n");

    const isHazard = (body) => {
      const steps = extractSteps(synthetic(body));
      const verdict = steps.findIndex((step) =>
        step.name.startsWith("Require a secret-scan policy"),
      );
      assert.ok(verdict >= 0, "the synthetic workflow needs its verdict step");
      const step = steps[verdict - 1];
      // The same three things the real assertion does: comments off, the workflow's own
      // variables resolved, then the path.
      return resolvesBranchScript(
        expandWorkflowVars(scannedCode(step.run), synthetic(body)),
      );
    };

    // Every spelling of "runs a path out of the checkout" that this subject recognises.
    // It is not every spelling: the leading `[\s;&|(]` admits a bare or `./`-prefixed
    // path only, so a `$PWD/`-prefixed path, a command substitution or a quoted path
    // defeats it. Those are a false NEGATIVE, where the old interpreter list had only
    // false negatives too -- nothing regressed, and against a determined adversary no
    // text matcher closes this. Stated so the limit is on the record rather than
    // assumed.
    for (const [body, why] of [
      ["node scripts/ci/evil.mjs", "interpreter-prefixed"],
      ["sh scripts/ci/evil.sh", "interpreter-prefixed"],
      ["bash scripts/ci/evil.sh", "interpreter-prefixed"],
      ["python3 scripts/ci/evil.py", "interpreter-prefixed"],
      ["./scripts/ci/evil.sh", "executed directly, no interpreter"],
      ["scripts/ci/evil.sh", "relative path, no interpreter"],
      ["./scripts/ci/run", "executed directly, no interpreter"],
      [
        "./scripts/ci/check+env",
        "an extensionless name with a plus, which is a legal file name",
      ],
      ["source scripts/ci/env.sh", "sourced, not forked"],
      [". scripts/ci/env.sh", "sourced by POSIX dot"],
      ["sh -c 'node scripts/ci/evil.mjs'", "interpreter behind a flag"],
      // The subject is no longer the `scripts/ci/` directory. A branch that adds a script
      // anywhere else in the checkout runs bytes it controls just the same, and these
      // three used to be reported as safe.
      ["./scripts/ci/evil.sh>/dev/null", "redirection with no space before it"],
      ["./evil.sh", "repo root, no scripts/ directory"],
      ["tools/evil.mjs", "another directory, interpreter-free"],
      ["node harness/probe.py", "another directory, interpreter-prefixed"],
      [
        "apps/desktop/scripts/run",
        "an extensionless script below another package",
      ],
      [
        "$GITHUB_WORKSPACE/scan-target/evil.sh",
        "the workspace root, named through the variable that spells it",
      ],
      ["${{ github.workspace }}/evil.sh", "the workspace expression itself"],
      ["bash ./helper.sh # explanation", "a real call with a trailing comment"],
    ]) {
      assert.ok(
        isHazard(body),
        `${why}: ${JSON.stringify(body)} resolves a script out of the scanned ` +
          `checkout before the verdict, so the guard must report it`,
      );
    }

    // And a step that executes nothing from the checkout is not the hazard. Widening the
    // subject must not condemn every step, or the guard becomes noise and gets ignored.
    // `scripts/ci-other/run.test.mjs` used to sit here as a safe case, because the old
    // subject pinned the literal `scripts/ci/` directory. Under the subject this guard now
    // has -- bytes from the checkout, whichever directory holds them -- running that file
    // IS the hazard, so it moved to the list above.
    for (const body of [
      "npm run test:unit",
      "pnpm --filter desktop build",
      "git diff --stat origin/main...HEAD",
      "/usr/local/bin/tool.sh --version",
      "bash $RUNNER_TEMP/scan.sh",
      "/scripts/tool",
      "echo nothing to see",
      "echo ready # ./helper.sh",
    ]) {
      assert.ok(
        !isHazard(body),
        `${JSON.stringify(body)} executes no script from the scanned checkout, so the ` +
          `guard must not report it`,
      );
    }

    // The limit worth stating rather than leaving for a reader to assume: the subject
    // matches the literal path, so a step that merely NAMES scripts/ci/ without executing
    // from it -- `echo scripts/ci/` -- is indistinguishable here. Reading a NAME where the
    // contract is about an ACT is the same mistake as the interpreter list, one level up.
    // Recorded so the boundary is known rather than assumed.
  });

  it("runs no step from the scanned checkout before the verdict reads the trusted one", () => {
    const scan = read(".github/workflows/secret-scan.yml");
    const steps = extractSteps(scan);
    const verdictIndex = steps.findIndex((step) =>
      step.name.startsWith("Require a secret-scan policy"),
    );
    assert.ok(
      verdictIndex >= 0,
      "secret-scan.yml needs the closing verdict step",
    );

    // The subject is a POSITION, not a launcher.
    //
    // This used to select steps by matching `node|npx|bun|deno ... scripts/ci/`, which
    // is a list of interpreters rather than the thing the contract is about. Measured
    // misses, all of which execute branch code out of the scanned checkout just as
    // effectively:
    //
    //     sh scripts/ci/branch-helper.sh          not matched
    //     bash scripts/ci/branch-helper.sh        not matched
    //     ./scripts/ci/run                        not matched
    //     bash -c "node scripts/ci/x.mjs"         not matched
    //
    // and a pre-verdict `uses: ./.github/actions/...` composite action does not even have
    // a `run:` body to match. Proven by mutation: inserting two such steps before the
    // verdict -- one `sh` under `working-directory: scan-target`, one composite action --
    // left the suite at 30/30.
    //
    // So the subject is: every step whose working directory is the scanned checkout,
    // split by which side of the verdict it sits on. What runs there is a separate,
    // positive question, asked per step below.
    const inScanTarget = (step) => step.workingDirectory === "scan-target";
    const beforeVerdict = steps.filter(
      (step, index) => inScanTarget(step) && index < verdictIndex,
    );
    const afterVerdict = steps.filter(
      (step, index) => inScanTarget(step) && index > verdictIndex,
    );

    // Positive control on both halves, so neither can pass by being empty.
    assert.equal(
      afterVerdict.length,
      3,
      "expected the three config-guard/history-scan steps to run from the scanned " +
        "checkout after the verdict; a different count means this assertion has lost " +
        "its subject",
    );
    assert.ok(
      beforeVerdict.length >= 3,
      `expected at least the three scans to run from the scanned checkout before the ` +
        `verdict, found ${beforeVerdict.length}`,
    );

    // Before the verdict, running anything from the scanned checkout at all is the
    // hazard -- the branch under review owns those bytes and can forge both inputs the
    // verdict compares. A composite action is the same hazard with no `run:` to inspect.
    //
    // The subject is the RESOLVED PATH, not the launcher in front of it. This used to
    // list interpreters --
    //
    //     (?:node|npx|bun|deno|sh|bash|zsh|python3?|ruby|perl)\s[^\n]*scripts\/ci\/
    //
    // which stood in for the thing the contract is about. A relative path needs no
    // interpreter to execute branch code, so `./scripts/ci/evil.sh`, `scripts/ci/evil.sh`
    // and `source scripts/ci/env.sh` reached the scanned checkout exactly as effectively
    // as `sh scripts/ci/evil.sh` and matched none of them. Finding 4187450820.
    //
    // Comments come off the body first because three PRE-verdict steps name the forbidden
    // command in their own prose: measured against the subject above, "Scan PR commit
    // range", "Scan pushed commit range" and "Scan working tree for committed updater
    // keys" each match on raw text and only on a comment line, so reading raw text
    // convicts all three. Measured by deleting this filter, which drops the suite to
    // 31/32 and fails on exactly that prose:
    //
    //     Scan PR commit range for secrets runs BEFORE the verdict and resolves
    //     scripts/ci/ out of the scanned checkout ...
    //
    // An earlier draft of this comment said the opposite -- that deleting the filter
    // leaves the suite green, so it was kept only because it was correct. That was
    // wrong, and wrong in the way that matters here: the mutation that "showed" it
    // anchored on the pattern text alone and landed on a COPY of it elsewhere in the
    // file rather than on this one. The sentence above it was already the proof.
    for (const [index, step] of steps.entries()) {
      if (index >= verdictIndex) continue;
      const code = scannedCode(step.run);
      // The shared predicate, not the extension-only pattern: an extensionless
      // `scripts/ci/run` is branch code too, and testing the narrower regex here
      // let it through while the tests below claimed it was covered. The workflow's own
      // variables are resolved first, because `$GITHUB_WORKSPACE/scan-target/evil.sh`
      // reaches the scanned checkout and a bare `$` used to excuse it as a host path.
      assert.ok(
        !resolvesBranchScript(expandWorkflowVars(code, scan)),
        `${step.name} runs BEFORE the verdict and resolves a script out of the ` +
          "scanned checkout, so the branch under review can forge both inputs the " +
          "verdict compares (../trusted-scanner/.git and ../trusted-scanner/gitleaks.toml)",
      );
      assert.doesNotMatch(
        step.run.join("\n"),
        /(?:^|\s)\.?\/?\.github\/actions\//,
        `${step.name} runs BEFORE the verdict and uses a local composite action from the ` +
          "scanned checkout, which is branch code with no `run:` body to read",
      );
      assert.doesNotMatch(
        step.uses ?? "",
        /^\.\//,
        `${step.name} runs BEFORE the verdict and uses a local action (${step.uses}), ` +
          "which is code from the branch under review executing before the verdict",
      );
    }

    // And after the verdict, running from the scanned checkout is the POINT -- the
    // branch's own tests. Those must stay reachable whatever the verdict decided.
    const branchCode = afterVerdict;
    for (const step of beforeVerdict) {
      assert.ok(
        !/(?:^|\s)(?:node|npx|bun|deno|sh|bash)\s[^\n]*scripts\/ci\//.test(
          step.run.join("\n"),
        ),
        `${step.name} is a scan, not a test: it must not resolve scripts/ci/ out of the ` +
          "checkout it is scanning",
      );
    }

    // The verdict step's own working directory, which nothing above pins. The loop below
    // checks the three scans and the verdict is not one of them: its body does not
    // resolve `scripts/ci/`, so it never enters `branchCode`. Yet the verdict reads
    // `../trusted-scanner/gitleaks.toml` RELATIVE to itself, so without
    // `working-directory: scan-target` that path leaves $GITHUB_WORKSPACE, the resolver
    // fails closed, and every run reports a clean scan. A gate that is permanently
    // broken and permanently green is worse than no gate, because it reads as coverage.
    assert.equal(
      steps[verdictIndex].workingDirectory,
      "scan-target",
      "the verdict resolves ../trusted-scanner/gitleaks.toml relative to its own working " +
        "directory, so it must carry working-directory: scan-target; without it every run " +
        "fails closed and the suite still passes",
    );

    for (const step of branchCode) {
      const index = steps.indexOf(step);
      assert.ok(
        index > verdictIndex,
        `${step.name} resolves scripts/ci/ out of the scanned checkout and runs BEFORE the ` +
          `verdict, so the branch under review can forge both inputs the verdict compares ` +
          "(../trusted-scanner/.git and ../trusted-scanner/gitleaks.toml) and make an inert " +
          "base policy read as capable",
      );
      // The reachability the old ordering was there to buy, now bought by `if:`.
      assert.equal(
        step.if,
        "always()",
        `${step.name} runs branch code and must keep if: always(), or a failing verdict ` +
          "makes it unreachable -- which is what the ordering used to guarantee",
      );
      assert.equal(
        step.workingDirectory,
        "scan-target",
        `${step.name} is expected to run from the scanned checkout; if that changes, this ` +
          "assertion is no longer looking at the step it was written for",
      );
    }

    // And the verdict itself must not EXECUTE anything out of the scanned checkout.
    //
    // Matched against code lines only. This verdict's own comment explains the hazard by
    // name, so it contains the string `scripts/ci/` several times in prose; a `doesNotMatch`
    // over the raw body fails on the explanation. That is the same trap as a `grep -c` over
    // a directory of commented-out code -- the count describes the prose, not the code.
    const verdictCode = steps[verdictIndex].run
      .filter((line) => line.trim() === "" || !line.trim().startsWith("#"))
      .join("\n");
    assert.doesNotMatch(
      verdictCode,
      /(?:^|[\s;&|(])(?:node|npx|bun|deno)\s[^\n]*scripts\/ci\//,
      "the verdict must not execute anything out of the scanned checkout; it runs before " +
        "the three steps that do, and its own comment is not an exception",
    );
  });

  it("the verdict re-derives policy capability itself, crossing no step boundary", () => {
    // This job's verdict used to be a question about another step: the scans wrote a
    // sentinel file when they had to skip, and the closing step failed when it found
    // one. Two reviewers killed that, correctly and in this order. First the file
    // lived in $RUNNER_TEMP, which steps 12-14 (`node scripts/ci/*.mjs` run from the
    // SCANNED checkout, i.e. arbitrary code from the branch under review) could
    // `rm -rf`, so deleting one file turned an unscanned range green. Moving it into
    // the trusted checkout closed that and opened nothing: every step here runs as the
    // same uid, so `rm trusted-scanner/.inert-policy-sentinel` works identically -- and
    // so does WRITING it, which let a pull request fail a perfectly scannable base.
    // Either way, the pull request decided its own verdict.
    //
    // So the sentinel is gone rather than relocated, and the closing step answers the
    // capability question from the trusted checkout directly. Nothing crosses a step
    // boundary, so there is nothing for another step to delete or forge.
    const scan = read(".github/workflows/secret-scan.yml");
    const steps = extractSteps(scan);

    // 1. No sentinel survives anywhere: not declared, not written, not read.
    assert.doesNotMatch(
      scan,
      /^\s*INERT_SENTINEL:/m,
      "no step may publish INERT_SENTINEL: a file on disk is reachable by the " +
        "pull-request-controlled steps 12-14, which run as this job's uid",
    );
    for (const step of steps) {
      assert.doesNotMatch(
        step.run.join("\n"),
        /\$INERT_SENTINEL/,
        `${step.name} references INERT_SENTINEL; the verdict must not depend on a file`,
      );
    }

    const verdict = steps.find((step) =>
      step.name.startsWith("Require a secret-scan policy"),
    );
    assert.ok(verdict, "secret-scan.yml needs the closing verdict step");
    const body = verdict.run.join("\n");

    // 2. Every party to the gate resolves the trusted policy the SAME way.
    //
    //    Three wrong answers so far, in order, and each was introduced by the fix for
    //    the one before it:
    //
    //    (a) a file on disk that a later step could delete  -> an unscanned range went green
    //    (b) the same file, in a directory the branch cannot name -> nothing changed, because
    //        every step runs as the same uid
    //    (c) `git cat-file` for the VERDICT only, while the scans still read the tree
    //        -> worse than (a): the forgery suppressed findings in all three scans
    //        while the verdict read the real capable blob and exited 0
    //
    //    So the property is not "the verdict is content-addressed". It is that the three
    //    scans and the verdict all resolve the same bytes, by name, out of the base
    //    commit's object store, into a file the step itself owns.
    //
    //    The four resolver blocks are compared to each other WHOLE. Counting fragments
    //    is what this used to do -- five separate counts (the resolver, the ignore file,
    //    `2> "$POLICY_ERR"`, `cmp -s`, `POLICY_TMP=`) standing in for the byte-identity
    //    the workflow's own comment claims. Five counts cannot establish identity: a copy
    //    whose divergence guard reads `[ -f /etc/passwd ]` keeps every one of the five
    //    fragments and no longer compares the blob against the checkout at all.
    //    Measured: that mutation left this file at 30/30.
    const resolverBlocks = (source) => {
      const lines = source.split("\n");
      const blocks = [];
      let from = 0;
      while (from < lines.length) {
        const opened = findLine(
          lines,
          from,
          /^\s*POLICY_DIR="\$\(mktemp -d\)"/,
        );
        if (opened === -1) break;
        // The block ends at the `fi` that closes the DIVERGENCE GUARD, not at the first
        // `fi` after POLICY_DIR. The block holds three `if` blocks in sequence and the
        // first one closes on the `cat-file` failure; stopping there excludes the
        // `cmp -s` guard, which is the part the block exists for. Measured: a first-`fi`
        // version of this extractor returned 13 lines, and a copy whose divergence guard
        // had been rewritten still compared equal.
        //
        // The guard search never runs past the capability gate, which is a different
        // block entirely. The close is line-anchored for the reason `4175584793` needed
        // one -- prose above ends in the word `fi`.
        const guard = findLine(
          lines.slice(0, gateStart(lines, opened)),
          opened + 1,
          /cmp -s /,
        );
        const closed =
          guard === -1 ? -1 : findLine(lines, guard + 1, /^\s*fi\s*$/);
        if (closed === -1) {
          from = opened + 1;
          continue;
        }
        blocks.push({
          text: lines.slice(opened, closed + 1).join("\n"),
          startLine: opened + 1,
        });
        from = closed + 1;
      }
      return blocks;
    };

    const resolverBlocksFound = resolverBlocks(scan);
    assert.equal(
      resolverBlocksFound.length,
      4,
      "the trusted policy must be resolved into a step-owned file in all three scans " +
        `and in the verdict; found ${resolverBlocksFound.length} resolver blocks`,
    );
    const [firstResolver, ...otherResolvers] = resolverBlocksFound;
    for (const block of otherResolvers) {
      assert.equal(
        block.text,
        firstResolver.text,
        "the policy-resolution blocks have drifted apart, so the copies no longer " +
          "resolve the same bytes the same way (first starts at line " +
          `${firstResolver.startLine}, this one at line ${block.startLine})`,
      );
    }

    // The fragments stay asserted too: they are what the byte-identity is made of, and
    // a count is the right instrument for "this string appears N times" -- just not for
    // "these N blocks are the same block".
    const resolver =
      'git -C ../trusted-scanner cat-file blob "$POLICY_REF:gitleaks.toml" > "$POLICY_TMP"';
    assert.equal(
      [
        ...scan.matchAll(
          new RegExp(resolver.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"),
        ),
      ].length,
      4,
      "the policy must be resolved by name out of the base commit in all three scans " +
        "and in the verdict",
    );
    assert.doesNotMatch(
      scan,
      /TRUSTED_POLICY="\.\.\/trusted-scanner\/gitleaks\.toml"/,
      "no step may read the trusted policy off disk; the working tree is writable by " +
        "the pull-request-controlled steps",
    );
    // The baseline, by the same argument as the policy: a `.gitleaksignore` written
    // into the checkout by a later step suppresses findings just as effectively, and
    // the scan then reports the range clean. Asserted POSITIVELY -- a mutation that
    // swapped the resolution for a `cp` off disk left the ban on the old assignment
    // satisfied, because the assignment was never what made it readable.
    assert.equal(
      [...scan.matchAll(/cat-file blob "\$POLICY_REF:\.gitleaksignore"/g)]
        .length,
      3,
      "the baseline ignore file must be resolved by name from the base commit in all " +
        "three scans, or a written .gitleaksignore suppresses findings undetected",
    );

    // stderr must not be folded into the bytes the predicate parses
    assert.equal(
      [...scan.matchAll(/2> "\$POLICY_ERR"/g)].length,
      4,
      "git's stderr must be captured separately, not merged into the policy's bytes",
    );

    // and a rewrite of either side alone must be caught rather than absorbed
    assert.equal(
      [
        ...scan.matchAll(
          /cmp -s "\$POLICY_TMP" \.\.\/trusted-scanner\/gitleaks\.toml/g,
        ),
      ].length,
      4,
      "each resolver must compare the blob against the checkout and refuse on a difference",
    );

    // The resolved file's NAME is load-bearing, and a bare `mktemp` breaks the job.
    //
    // Gitleaks dispatches config parsing on the file extension. Given a path with none it
    // answers `Unsupported Config Type "<suffix>"` and exits 1 -- which the scan reads as
    // findings, so every scan failed on a perfectly capable base. The local job simulator
    // did not catch it because it stubbed gitleaks out; CI did.
    assert.equal(
      [...scan.matchAll(/POLICY_TMP="\$POLICY_DIR\/gitleaks\.toml"/g)].length,
      4,
      "the resolved policy must be named gitleaks.toml: gitleaks selects its config " +
        "parser by file extension and rejects an extensionless path",
    );
    assert.doesNotMatch(
      scan,
      /POLICY_TMP="\$\(mktemp\)/,
      "a bare mktemp path has no extension and gitleaks will not load it",
    );

    assert.match(
      body,
      /::error::Cannot read gitleaks\.toml at \$POLICY_REF/,
      "the verdict must say the pull request is unscanned when it cannot read the policy",
    );
    assert.match(
      body,
      /if \[ -s "\$POLICY_ERR" \]; then[\s\S]*?exit 1/,
      "diagnostics on an otherwise successful read must fail the job, not be ignored: " +
        "a warning folded into the parsed bytes is bytes the predicate did not ask about",
    );
    assert.match(
      body,
      /END \{ exit !found \}' "\$TRUSTED_POLICY"/,
      "the verdict must run its predicate over the resolved file, the same one the " +
        "scans hand to gitleaks",
    );
    // 3. An inert policy is an ERROR at the verdict. An `::warning::` here would
    //    restore the blind green this job exists to prevent.
    assert.match(
      body,
      /echo "::error::The trusted gitleaks policy at \$POLICY_REF does not extend/,
      "an inert trusted policy must fail the job at the verdict, not warn",
    );
    assert.doesNotMatch(
      body,
      /::warning::No scan in this job ran/,
      "the old file-based verdict warned instead of failing",
    );

    // 4. All three scans carry the capability gate byte-identical, and the verdict
    //    carries it too but with a different inert arm -- it exits 1 where the scans
    //    skip. The workflow keeps the check in four places because failing inside the
    //    scans made every self-verification step after them unreachable; a drifted copy
    //    is exactly how that trade turns back into a blind green.
    //
    //    The scans are compared to EACH OTHER and the verdict is compared to neither:
    //    pinning all four to one text would fail on the one difference that is
    //    deliberate. What is asserted for the verdict is the property, not the shape --
    //    its arm ends the step.
    const blocks = capabilityBlocks(scan);
    assert.equal(
      blocks.length,
      4,
      `expected the capability predicate in all three scans plus the verdict, found ${blocks.length}`,
    );
    const skipping = blocks.filter((block) => !block.exits);
    const failing = blocks.filter((block) => block.exits);
    assert.equal(
      skipping.length,
      3,
      `expected the three scans to skip an inert policy, found ${skipping.length} that do`,
    );
    assert.equal(
      failing.length,
      1,
      `expected exactly one copy that ends the job on an inert policy (the verdict), found ${failing.length}`,
    );
    const [reference, ...rest] = skipping;
    for (const block of rest) {
      assert.equal(
        block.text,
        reference.text,
        `the three scans' copies of the capability gate have drifted apart (first differs at or after line ${reference.startLine})`,
      );
    }
    // And the verdict must not have quietly become a fourth skipper, which is the one
    // direction that would make a green run mean "unscanned".
    assert.equal(
      failing[0].text.includes("exit 1"),
      true,
      "the verdict's inert arm must end the job",
    );
  });

  it("the policy-resolution rationale describes skipping, not failing, inside the scan", () => {
    // In c4cd6517 the scans stopped failing the job and a closing step took over as
    // the verdict, because failing inside them made every self-verification step
    // after them unreachable. Four copies of the rationale still said the scan
    // "fails the job on purpose" and that an unusable policy "is refused", which is
    // the opposite of what the code does. Nothing executes a comment, so no gate
    // catches this; only a pinned assertion does.
    const scan = read(".github/workflows/secret-scan.yml");
    assert.doesNotMatch(
      scan,
      /fails the job on purpose|carry it is refused rather than assumed/,
      "the rationale still describes the scan as failing the job; it skips and the " +
        "closing step is what fails",
    );
    // ...and the corrected wording must be present in ALL THREE scans, so the comment
    // cannot simply be deleted from one of them. Measured: emptying the phrase in a
    // single copy while leaving the other two intact stayed at 30/30, because the
    // assertion was a whole-file `match` and two copies still satisfied it.
    const scanBodies = extractSteps(scan)
      .filter((step) => /^Scan /.test(step.name))
      .map((step) => step.run.join("\n"));
    assert.equal(
      scanBodies.length,
      3,
      `expected three scan steps to carry the rationale, found ${scanBodies.length}`,
    );
    for (const body of scanBodies) {
      assert.match(
        body,
        /carry it is SKIPPED rather than assumed/,
        "each scan's rationale must say the scan skips, naming the closing step as " +
          "the verdict -- a whole-file match is satisfied by the other two copies",
      );
    }

    // ...and the file's own header must keep saying what that phrase costs.
    //
    // Scoped to the HEADER, and matched on whitespace-normalised text. Both halves of
    // that matter and a reviewer's two mutations found each one.
    //
    // Scoped: these patterns used to run against the whole file, so cutting the
    // disclaimer out of the header and pasting it byte-identically into the job body --
    // the most natural refactor of a header paragraph, and arguably an improvement --
    // left the suite at 30/30 while the trigger comment above kept asserting an
    // unqualified gate. That is the finding's defect again, in a worse form: it survives
    // MOVING the qualifier, which a reviewer proved by relocating the paragraph
    // byte-identically and getting 30/30. `[\s\S]` also crosses comment boundaries, so end-of-file
    // works too.
    //
    // Normalised, with no gap at all. A `{0,140}?` gap is ~6x the committed distance
    // between the two halves (measured: 23 and 5 characters); it buys nothing a rewrap
    // needs and only widens what `[\s\S]` can span. Measured: two honest aside lines
    // inside the header paragraph turned the suite RED on 117 characters of slack running
    // out. `replace(/\s+/g, " ")` -- the technique the sibling assertion already uses --
    // removes both problems at once.
    //
    // The earlier diagnosis of WHY the regex form failed was wrong, and the correction is
    // worth keeping because the wrong version reads like a JS subtlety: it was NOT `\s*`
    // greedily eating the newline. `\s*` matches zero characters there and leaves the `\n`
    // for `\n` to consume. The real cause is that the two halves are separated by the
    // PROSE `no scan here runs`, which is not whitespace, so no whitespace-only gap can
    // bridge them.
    const jobsAt = scan.indexOf("\njobs:");
    assert.ok(
      jobsAt !== -1,
      "secret-scan.yml must carry a jobs: block, or there is no header to bound the " +
        "disclaimer to and the patterns below would silently cover the whole file",
    );
    const header = scan.slice(0, jobsAt);
    // The comment markers go BEFORE flattening, not after. `#` is not whitespace, so
    // normalising first leaves `no scan here runs # at all` wherever the paragraph happens
    // to wrap -- which fails on every wrap, not just the committed one. The reviewer
    // proved it by swapping the two operations and running both wrap shapes.
    const flatHeader = header
      .split("\n")
      .map((line) => line.replace(/^\s*#+\s?/, ""))
      .join("\n")
      .replace(/\s+/g, " ");
    assert.ok(
      flatHeader.includes(
        "cannot extend the built-in detectors, no scan here runs at all, and the job " +
          "fails at the end saying so by name",
      ),
      "the workflow header must state that against a base whose gitleaks.toml cannot " +
        "extend the built-in detectors no scan here runs at all; without that " +
        "qualifier its claim that the PR scan gates main is false, and this assertion " +
        "cannot see a reworded claim. Matched against the header only, so relocating the " +
        "paragraph does not satisfy it.",
    );
    assert.ok(
      flatHeader.includes(
        "whether it is currently capable of it is reported per run rather than assumed",
      ),
      "the header must say the scans' capability is reported per run rather than " +
        "assumed, which is what makes its statement of purpose honest. Matched against " +
        "the header only.",
    );
  });

  it("secret-scan's policy-resolution note is placed where a reader will find it, and agrees with the code", () => {
    // The 38-line rationale for the resolver is the only record of why `-c` on
    // this repository's base policy detects nothing. It drifted twice: it sat
    // inside the comment run of the "Strip an untrusted baseline" step, so it read
    // as that step's documentation, and its last sentence still promised "the
    // warning below" for the inert case after the code had started emitting
    // `::error::` and `exit 1` for it. Both are comment-only faults, which is
    // exactly why they need pinning -- nothing else in the suite can see them,
    // and a mutation restoring the stale sentence leaves every test green.
    const scan = read(".github/workflows/secret-scan.yml");
    const noteAt = scan.indexOf("TRUSTED POLICY RESOLUTION");
    const checkoutAt = scan.indexOf("- name: Checkout trusted scanner policy");
    assert.ok(noteAt !== -1, "the policy-resolution note must exist");
    assert.ok(
      noteAt < checkoutAt,
      "the policy-resolution note must sit above the trusted-policy checkout, " +
        "not inside the comment run of a later step where it reads as that " +
        "step's documentation",
    );
    assert.doesNotMatch(
      scan,
      /honest state is the warning below/,
      "the note must not promise a warning for the inert case: the resolver " +
        "emits ::error:: and exits 1 for it, so there is no warning to promise",
    );
    // Matched against whitespace-normalised text. A mutation that reintroduced the
    // claim with different line wrapping left this green on the first attempt,
    // because the phrase was no longer contiguous in the file -- a mutation that
    // proved nothing while appearing to survive.
    const squashed = scan.replace(/\s+/g, " ");
    assert.doesNotMatch(
      squashed,
      /the only gate that can block it before it reaches main/,
      "the trigger comment must not promise a gate that cannot run: against a " +
        "base whose policy cannot extend the built-in detectors, no scan here " +
        "runs at all, so that claim is false exactly when it is most reassuring",
    );
  });

  it("secret-scan resolves its policy two ways, refuses an inert one, and never from the scanned tree", () => {
    // Two resolvers, not three. An intermediate version had a middle case -- pass
    // no `-c` at all when the trusted policy lacked the updater-key rule -- on the
    // reasoning that no config is stronger than an allowlist-only one. It is
    // stronger in the letter and weaker in the effect: origin/0.1.6 and
    // origin/main carry a gitleaks.toml with no `[[rules]]` and no `[extend]`, and
    // `-c` REPLACES the ruleset, so passing it runs an empty ruleset. That is a
    // green check which finds nothing, which is the condition no gate should be
    // able to reach silently. So the resolver is: absent or unreadable fails, an
    // inert one fails, and anything else is used as-is.
    const scan = read(".github/workflows/secret-scan.yml");
    const steps = extractSteps(scan);
    const scanSteps = steps.filter((step) => /^Scan /.test(step.name));
    assert.strictEqual(
      scanSteps.length,
      3,
      "expected the three enforcement scans",
    );

    // The trusted policy has to come from before the commit under scan, never
    // from it. On a pull request that is the base sha. On a push it is
    // `github.event.before`: `github.sha` and `main` both name the pushed
    // commit, so a push that weakened gitleaks.toml would be scanned with its own
    // weakened policy while every other assertion in this test still passed.
    //
    // Matched inside the TRUSTED step's own body, not against the whole file. A
    // file-wide match is satisfied by any step that happens to carry the string --
    // proven by mutation: pointing the trusted checkout at `${{ github.sha }}` and
    // moving the base-sha `ref:` onto the untrusted "Checkout source commits for
    // scanning" step left the suite at 29/29. That is the one direction this
    // assertion exists to forbid, and the check was blind to it. `extractSteps`
    // already records each step's name, so the subject is addressable.
    const trustedCheckout = steps.find(
      (step) => step.name === "Checkout trusted scanner policy",
    );
    assert.ok(
      trustedCheckout,
      "secret-scan.yml needs a step named 'Checkout trusted scanner policy' for this " +
        "assertion to have a subject; if it was renamed, say so rather than deleting the check",
    );
    assert.match(
      trustedCheckout.inputs.join("\n"),
      /ref: \$\{\{ steps\.policy\.outputs\.ref \}\}/,
      "the trusted policy checkout must use the resolved policy ref, so a stacked PR " +
        "reads a protected branch instead of its feature base",
    );

    // An all-zero `before` is a branch with no previous commit and therefore no
    // trusted policy. The guard has to fail closed rather than fall through to the
    // pushed tree, which is what a `main` fallback did.
    const beforeGuard = steps.find(
      (step) => step.name === "Require a previous commit on a push",
    );
    assert.ok(
      beforeGuard,
      "secret-scan.yml needs a step named 'Require a previous commit on a push' so the " +
        "previous-commit resolution has a fail-closed guard",
    );
    assert.match(
      beforeGuard.run.join("\n"),
      /\[ "\$BEFORE" = "0{40}" \][\s\S]*?exit 1/,
      "the push guard must fail closed on an all-zero previous commit",
    );

    for (const step of scanSteps) {
      const run = step.run.join("\n");

      // Case 1: trusted policy unreadable -> refuse. This is the part a contributor
      // can reach, and it must stay a refusal.
      // Fail closed on a policy this step cannot resolve by name. It used to be a
      // readability test on a path, which a later step could rewrite; the resolver is
      // what replaced it, and both of its own failure paths have to exit non-zero.
      assert.match(
        run,
        /if ! git -C \.\.\/trusted-scanner cat-file blob "\$POLICY_REF:gitleaks\.toml"[\s\S]*?exit 1/,
        `${step.name} must fail closed when the trusted policy cannot be resolved by ` +
          `name from the base commit`,
      );
      assert.match(
        run,
        /if \[ -s "\$POLICY_ERR" \]; then[\s\S]*?exit 1/,
        `${step.name} must fail closed when resolving the policy emitted diagnostics`,
      );

      // Case 2: trusted policy readable -> always use it. Matched as two
      // independent statements on purpose: an earlier version pinned them to
      // consecutive lines through one regex, so inserting a guard between them
      // failed the contract for a formatting reason. A gate that punishes
      // formatting is a gate people disable.
      assert.match(
        run,
        /CONFIG_ARGS=\(-c "\$TRUSTED_POLICY"\)/,
        `${step.name} must pass the trusted config`,
      );
      // The updater-key branch, asserted as a BLOCK.
      //
      // It used to be three separate string matches:
      //
      //     /if ! grep -q "tauri-minisign-updater-private-key"/   pins the rule id
      //     /::warning::/                                          matches any warning
      //     (the grep's file argument was not required at all)
      //
      // and each one was individually satisfiable by the wrong thing. Measured on the
      // committed file, 30/30 for each of these:
      //
      //     the grep reading the working tree's `gitleaks.toml` instead of
      //       "$TRUSTED_POLICY" -- so the check reads bytes the branch under review owns
      //     one scan's `::warning::` deleted -- the OTHER warning in the same step, the
      //       capability gate's at :347, satisfies a bare /::warning::/
      //
      // and the first one also pinned a rule id as the branch predicate, so the
      // coverage-correct shape -- gating on `useDefault` instead -- is REJECTED by this
      // contract. Measured: swapping the grep for a `useDefault` gate turns the suite red
      // with "must react to a trusted policy carrying no updater-key rule", which is the
      // assertion refusing the very thing its sibling five lines below demands.
      //
      // So: slice the branch, and require it to read the trusted policy by path and to
      // warn from inside itself. Both survive renaming the rule id and both survive
      // swapping `grep` for `awk`, which is the point -- the contract should pin what the
      // branch must DO, not which words it says it with.
      const updaterKeyBranch = (body) => {
        // Iterate every candidate rather than testing only the first: a scan step
        // carries several `if ! grep ...; then` lines, and stopping at one that is not
        // this branch returned null on a workflow where the branch is present.
        const opener = /^\s*if\s+!\s+(?:grep|awk)\b[^\n]*; then\s*$/gm;
        for (const open of body.matchAll(opener)) {
          // Selected by what it READS, not by a rule id. The id is
          // `tauri-minisign-updater-private-key`, which is not `updater-key` -- an
          // earlier guard matched on the shorter spelling, found nothing, and reported
          // the branch missing on a workflow that carries it in all three scans.
          if (!/\$TRUSTED_POLICY/.test(open[0])) continue;
          const rest = body.slice(open.index + open[0].length);
          const close = /^\s*fi\s*$/m.exec(rest);
          return {
            head: open[0],
            inner: close ? rest.slice(0, close.index) : rest,
          };
        }
        return null;
      };
      const branch = updaterKeyBranch(run);
      assert.ok(
        branch,
        `${step.name} must react to a trusted policy carrying no updater-key rule`,
      );
      assert.match(
        branch.head,
        /"\$TRUSTED_POLICY"/,
        `${step.name} must read the trusted policy BY PATH when deciding whether the ` +
          "updater-key detector is present; reading the working tree's copy would let " +
          "the branch under review supply the answer",
      );
      assert.match(
        branch.inner,
        /::warning::/,
        `${step.name} must warn from INSIDE the branch that decides whether the ` +
          "updater-key detector is active, not merely somewhere in the step -- this " +
          "step carries another warning, the capability gate's, which says nothing " +
          "about the updater-key rule",
      );
      assert.doesNotMatch(
        run,
        /CONFIG_ARGS=\(\)/,
        `${step.name} must never leave the gitleaks config unset`,
      );

      // The invariant the four assertions above do NOT establish, and the one
      // that actually matters: that the config handed to `gitleaks detect`
      // resolves to at least one active rule. Every assertion above holds just as
      // well for a policy carrying zero rules, which is precisely what 0.1.6 and
      // main carry -- so without these the suite is green against a scan that
      // cannot detect anything, and the fixture at "Prove a built-in detector is
      // active" does not help either because it deliberately runs with no config.
      //
      // One property, not two. The previous version of this file asserted two,
      // and that is where the error was: `[[rules]]` proves the ruleset is
      // NON-EMPTY, which is not the same as proving the scan has any coverage.
      // `-c` replaces the built-in rules, so a policy carrying one narrow
      // `[[rules]]` table and no `[extend]` scans the whole range with that
      // single regex and roughly 180 detectors switched off -- the same blind
      // green as an empty policy, only narrower, passing a check whose error
      // message talked about coverage. So a `[[rules]]` table must NOT be
      // accepted as proof of anything here.
      //
      // What remains is one positive proof, scoped tightly: `useDefault = true`
      // inside an `[extend]` body terminated by the next table header. The
      // scoping is load-bearing rather than decorative, because a bare search for
      // `useDefault = true` is satisfied by the word appearing inside a
      // `description` string or inside `[allowlist]`, where Gitleaks ignores it.
      const awkProgramsIn = (body) =>
        [...body.matchAll(/awk '([\s\S]*?)'/g)].map((match) => match[1]);
      assert.ok(
        !awkProgramsIn(run).some((program) => /\[\[rules\]\]/.test(program)),
        `${step.name} must not treat a [[rules]] table as proof of coverage: -c ` +
          "replaces the built-in detectors rather than adding to them",
      );
      // The scoping is asserted as a PROPERTY: some identifier is raised on the
      // `[extend]` line, and the SAME identifier gates the `useDefault` match. It used to
      // be `run.includes("in_extend && /^[[:space:]]*useDefault")`, which pins the
      // variable's name -- measured, renaming `in_extend` to `ext` in all four copies is
      // a pure rename with zero behaviour change and turned the suite red on it. The
      // file's own comment at :715-719 says the principle these broke: "A gate that
      // punishes formatting is a gate people disable."
      const programs = awkProgramsIn(run);
      assert.ok(
        programs.length > 0,
        `${step.name} must carry the [extend]/useDefault capability predicate`,
      );
      for (const program of programs) {
        // The literal is written `\[extend\]` -- it sits inside an awk regex literal, so the
        // brackets are escaped in the source. The backslashes are optional here so the
        // pattern matches the escaped and unescaped spellings alike; a first version
        // without them found no flag at all on a program that has one.
        const raised =
          /\\?\[\s*extend\s*\\?\][^\n]*?\{\s*([A-Za-z_]\w*)\s*=\s*1\s*;\s*next/.exec(
            program,
          );
        assert.ok(
          raised,
          `${step.name}'s capability predicate must raise a flag on an [extend] table, ` +
            "so the useDefault match below it can be scoped to that table's body",
        );
        const gated = new RegExp(`\\b${raised[1]}\\b[^\\n]*useDefault`).test(
          program,
        );
        assert.ok(
          gated,
          `${step.name}'s capability predicate must require useDefault behind the same ` +
            `flag it raises on [extend] (\\b${raised[1]}\\b); a bare search for useDefault ` +
            "is satisfied by the word appearing inside a description or an [allowlist], " +
            "where gitleaks ignores it",
        );
      }
      // An inert policy must SKIP this scan -- not fail here.
      //
      // Failing here is what the previous version did, and it was worse than it
      // looked: the scans are steps 6-8 and the six steps after them carry no
      // `if:`, so an `exit 1` made this job never run a single one of its own
      // self-verification steps -- the updater-key fixture, the built-in detector
      // fixture, both config-guard steps and the history-scan integration test all
      // became unreachable against this repository's own base. The job reported a
      // policy problem while proving nothing about itself.
      //
      // It used to skip by writing a sentinel file for the closing step to find.
      // That is gone: the file was reachable by steps 12-14, which run the
      // pull request's own `scripts/ci/*.mjs` as this job's uid, so the branch
      // under review could both hide a skipped scan and fabricate one. The scan
      // now records nothing and simply says so; the closing verdict re-derives the
      // answer from the trusted checkout. See "the verdict re-derives policy
      // capability itself" for the full argument.
      assert.match(
        run,
        /if \[ "\$active" -ne 1 \]; then[\s\S]*?echo "::warning::Trusted gitleaks policy at/,
        `${step.name} must warn and skip on an inert policy instead of failing`,
      );
      assert.doesNotMatch(
        run,
        /\$INERT_SENTINEL/,
        `${step.name} must not write a sentinel file; the pull request can delete or ` +
          `forge any file this job's steps can write`,
      );
      // Bounded by a line-anchored `fi`, not by `indexOf("fi")`. That version matched
      // the word "first" inside the comment above the arm, so the slice stopped inside a
      // comment and never reached the `exit` at all: replacing `exit 0` with `exit 1`
      // left this assertion green. Found by mutating the workflow, which is the only
      // way an assertion this shape fails -- it looks like it is checking something.
      const inertArm = run.slice(run.indexOf('if [ "$active" -ne 1 ]; then'));
      const armEnd = /^\s*fi\s*$/m.exec(inertArm);
      assert.ok(armEnd, `${step.name}: unterminated inert arm`);
      assert.doesNotMatch(
        inertArm.slice(0, armEnd.index),
        /exit 1/,
        `${step.name} must not exit non-zero on the inert path, or the ` +
          `self-verification steps after it never run`,
      );
      assert.match(
        inertArm.slice(0, armEnd.index),
        /exit 0/,
        `${step.name} must exit 0 on the inert path, so the job's own ` +
          `self-verification steps after it still run`,
      );

      // The verdict belongs at the end of the job, where `always()` reaches it.
      const gate = scan.indexOf(
        "- name: Require a secret-scan policy that can actually detect secrets",
      );
      assert.ok(gate !== -1, "the closing policy gate must exist");
      assert.match(
        scan.slice(gate),
        /if: always\(\)/,
        "the closing gate must run under always(), or a failure above hides it",
      );
      // The gate must pass once the base policy is fixed, and fail while it is not,
      // from a check it makes itself. Both arms are asserted positively, because the
      // inert arm used to be "a branch that has to be added later" -- it was reached
      // only by a file existing, and deleting that file deleted the failure.
      // The pass arm, asserted as a STATEMENT rather than as a search.
      //
      // This used to be a search with a tail:
      //     /echo "The trusted ... detectors[\s\S]*?$/m
      // With `m`, `$` is satisfied at the first line end after the literal, and `[^]` is
      // non-greedy, so the whole thing reduces to "the echo appears somewhere after the
      // gate". It looks like it pins the shape of the pass arm and pins nothing of the
      // kind. Measured: adding `exit 1` immediately after that echo -- so the gate now
      // fails on a capable policy, i.e. the job is red forever once the base is fixed --
      // left the suite at 30/30. The inert arm's exit is asserted two lines below; the
      // pass arm's was not asserted anywhere.
      //
      // So: slice from the pass echo to the end of the STEP, drop comments, and require
      // that what remains carries no `exit`. A gate that cannot exit is one that passes.
      const gateTail = scan.slice(gate);
      const passEcho = gateTail.indexOf(
        'echo "The trusted gitleaks policy at $POLICY_REF extends',
      );
      assert.notEqual(
        passEcho,
        -1,
        "the closing gate must pass when the trusted policy extends the built-in " +
          "detectors, so it is not unconditionally red once the base policy is fixed",
      );
      // The step ends at the next `- name:` at the steps indent, or at end of text.
      const afterPass = gateTail.slice(passEcho);
      const nextStep = afterPass.search(/^\s{6}- name:/m);
      const passArm =
        nextStep === -1 ? afterPass : afterPass.slice(0, nextStep);
      const passArmCode = passArm
        .split("\n")
        .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"))
        .join("\n");
      assert.doesNotMatch(
        passArmCode,
        /^\s*exit\b/m,
        "the closing gate's PASS arm must not exit: an `exit` there makes this job red on " +
          "every run once the base policy is fixed, which is the opposite of passing",
      );
      // And it must actually say so, so the pass is not a silent one.
      assert.match(
        passArm,
        /so every scan in this job ran against it\./,
        "the closing gate's pass arm must state that the scans ran against the trusted " +
          "policy, which is the thing a green run of this job means",
      );
      assert.match(
        scan.slice(gate),
        /if \[ "\$active" -ne 1 \]; then[\s\S]*?exit 1/,
        "the closing gate must exit 1 on an inert trusted policy, decided by its " +
          "own check of the trusted checkout rather than by a file a step left behind",
      );
      assert.match(
        scan.slice(gate),
        /Do not read a green run of this job as evidence that no credential was added/,
        "the closing gate must say that a green run is not evidence of a clean " +
          "range, which is the property that was silently false",
      );

      // The message must name the ref the trusted checkout actually used, so the
      // two cannot drift. On a push that ref is `github.event.before`; `main` and
      // `github.sha` both name the pushed commit there, so either one scans a
      // weakened policy with its own rules.
      assert.match(
        run,
        /POLICY_REF="\$\{\{ steps\.policy\.outputs\.ref \}\}"/,
        `${step.name} must name the trusted policy's ref, which the Resolve the ` +
          `trusted policy ref step sets from the base sha on a protected-base pull ` +
          `request, the consolidation branch on a stacked pull request, or the ` +
          `previous commit on a push`,
      );

      // Case 3: never the scanned checkout. An enforcement step may not so much as
      // mention it, which is a stronger bar than "does not prefer it".
      assert.doesNotMatch(
        run,
        /scan-target\/gitleaks\.toml/,
        `${step.name} must not reference the pull request's own gitleaks.toml`,
      );
      assert.doesNotMatch(
        run,
        /CONFIG_FILE=/,
        `${step.name} must resolve its config through CONFIG_ARGS, not a bare CONFIG_FILE`,
      );
      assert.match(
        run,
        /\$\{CONFIG_ARGS\[@\]\+"\$\{CONFIG_ARGS\[@\]\}"\}/,
        `${step.name} must pass -c conditionally, so an absent trusted config is not an unset variable`,
      );
      assert.match(
        run,
        /--gitleaks-ignore-path "\$BASELINE_FILE"/,
        `${step.name} must still name its baseline explicitly`,
      );
    }

    // The fixture steps are the one legitimate reader of the branch's own policy,
    // because they prove the detector this PR adds actually fires -- a rule base
    // cannot have yet. That exemption is scoped by step name so it cannot spread.
    const fixtureUsers = steps.filter((step) =>
      step.run.join("\n").includes('CONFIG_FILE="scan-target/gitleaks.toml"'),
    );
    assert.deepStrictEqual(
      fixtureUsers.map((step) => step.name),
      ["Prove a Base64-only updater key is detected"],
      "only the updater-key self-test may read the pull request's own gitleaks.toml",
    );

    // And no enforcement step may fall back to a bare `CONFIG_FILE=gitleaks.toml`,
    // which resolves inside scan-target and is the same hole spelled differently.
    assert.doesNotMatch(
      scan,
      /CONFIG_FILE="gitleaks\.toml"/,
      "a bare CONFIG_FILE=gitleaks.toml resolves inside the scanned checkout",
    );
  });

  it("secret-scan reads its Node pin from the trusted checkout too", () => {
    // `node-version-file: scan-target/.nvmrc` does resolve -- scan-target is a
    // full checkout, and `.nvmrc` is tracked at its root, so a reviewer's claim
    // that the step fails outright was wrong. The reason to change it is the
    // same one as above: the version the guard tests run under was then chosen by
    // the pull request, and a fork PR could move the whole verification off the
    // pinned runtime.
    const scan = read(".github/workflows/secret-scan.yml");
    const pin = scan.match(/node-version-file:\s*(\S+)/);
    assert.ok(pin !== null, "secret-scan.yml must pin node-version-file");
    assert.strictEqual(
      pin[1],
      "trusted-scanner/.nvmrc",
      "the Node pin must come from the trusted checkout, not the scanned one",
    );
    assert.doesNotMatch(
      scan,
      /node-version-file:\s*scan-target\//,
      "no step may take its Node version from the scanned checkout",
    );
  });

  // `if: always()` is RESERVED in this job.
  //
  // It is what makes the closing verdict and the three self-verification steps survive a
  // failing scan, and nothing else needs it. The workflow says so at the top of its own
  // header -- "`always()` is on those three and on nothing else in this job" -- and that
  // sentence was FALSE: the verdict carries it too, so four steps do. Nothing executes a
  // comment, so nothing caught it. Measured on the committed workflow:
  //
  //   `if: always()`  steps 11, 12, 13, 14  (the verdict and the three scanned-checkout ones)
  //   event-gated      steps 3, 5, 6        (strip, PR range scan, push range scan)
  //   the verdict      step 11 of 14        -- ahead of the self-verification steps
  //
  // Asserted as the reservation rather than as the count, because the count is exactly what
  // drifted: a fifth step that legitimately needs `always()` should fail a count and pass a
  // reservation, and the reservation is the reason the condition is there.
  it("reserves `if: always()` for the closing verdict and the scanned-checkout steps", () => {
    const scan = read(".github/workflows/secret-scan.yml");
    const steps = extractSteps(scan);

    // Runs code out of the SCANNED checkout, which is the pull request's own code. These are
    // precisely the steps a failing scan would otherwise make unreachable.
    //
    // Matched against the body with COMMENT LINES DROPPED, and with anything allowed between
    // `node` and the path. All three scan steps name `node scripts/ci/*.mjs` in their own
    // rationale -- "the three steps that run `node scripts/ci/*.mjs` are unreachable against
    // my own base" -- so a raw match over `step.run` claims the scans, whose `if:` is an
    // event condition, and fails on the committed file. And step 12 invokes
    // `node --test scripts/ci/check-gitleaks-config.test.mjs`, so a pattern requiring `node`
    // to sit next to the path misses the very step this exists to protect.
    //
    // This is the second time in this file that a predicate over `step.run` has matched
    // prose rather than code; the technique below is the same both times.
    const stepCode = (step) =>
      step.run
        .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"))
        .join("\n");
    const runsScannedCode = (step) =>
      /(?:^|\s)node\b[^\n]*?\bscripts\/ci\/[^\s]+\.mjs\b/.test(stepCode(step));
    const scannedCodeSteps = steps.filter(runsScannedCode);
    assert.ok(
      scannedCodeSteps.length > 0,
      "expected steps executing `node scripts/ci/*.mjs` out of the scanned checkout",
    );
    for (const step of scannedCodeSteps) {
      assert.equal(
        step.if,
        "always()",
        `${step.name} runs \`node scripts/ci/*.mjs\` out of the pull request's own ` +
          "checkout, so it must carry `if: always()` or a failing scan makes it unreachable",
      );
    }

    // The verdict carries it, which is what the steps above are for.
    const verdict = steps.find((step) =>
      /policy that can actually detect secrets/.test(step.name),
    );
    assert.ok(verdict, "expected a closing verdict step in secret-scan.yml");
    assert.equal(
      verdict.if,
      "always()",
      "the closing verdict must carry `if: always()`, or a failing scan skips the gate " +
        "entirely -- this is the step the self-verification steps above exist to protect",
    );

    // ...and nothing else does. This clause is the one that was false.
    for (const step of steps.filter((s) => s.if === "always()")) {
      assert.ok(
        step === verdict || runsScannedCode(step),
        `${step.name} carries \`if: always()\`, which this job reserves for the closing ` +
          "verdict and the steps that execute the pull request's own code. The header " +
          "comment asserts that reservation, so widening it has to be a deliberate edit to " +
          "both -- not a step added without one.",
      );
    }
  });

  it("reads a quoted inline run value as the command it runs", () => {
    const workflow = [
      "jobs:",
      "  scan:",
      "    steps:",
      "      - name: Quoted probe",
      "        run: 'gitleaks detect --help'",
      "      - name: Quoted with an escape",
      '        run: "gitleaks detect --help --log-opts=\\"a b\\""',
      "      - name: Plain probe",
      "        run: gitleaks detect --help",
      "",
    ].join("\n");
    const steps = extractSteps(workflow);
    // YAML quoting is not shell quoting: read verbatim, each of these looked like one
    // shell-quoted span, so `--help` was blanked and the step counted as a real scan.
    for (const step of steps) {
      assert.ok(
        gitleaksHelpProbe(scannedCode(step.run)),
        `${step.name} must read as a help probe`,
      );
    }
    assert.strictEqual(steps[0].run[0], "gitleaks detect --help");
    assert.strictEqual(
      steps[1].run[0],
      'gitleaks detect --help --log-opts="a b"',
    );
  });

  it("secret-scan never lets the scanned checkout supply its own baseline", () => {
    // Measured against gitleaks 8.18.0 rather than assumed: `detect` auto-loads
    // `<source>/.gitleaksignore` from the tree it scans, and
    // `--gitleaks-ignore-path` only ADDS a baseline -- it does not suppress that
    // auto-load. With the untrusted file present, a scan whose trusted baseline
    // was empty still reported "no leaks found"; the finding only reappeared
    // after the untrusted file was deleted from the tree. So the file has to
    // leave the checkout: pinning the flag alone would have left the hole open
    // while looking fixed, which is the failure mode this pins against.
    const scan = read(".github/workflows/secret-scan.yml");
    const steps = extractSteps(scan);
    const names = steps.map((step) => step.name);
    const stripAt = names.findIndex((name) =>
      /Strip the head-supplied baseline/.test(name),
    );
    assert.notStrictEqual(
      stripAt,
      -1,
      "secret-scan.yml must strip an untrusted .gitleaksignore out of the scanned checkout",
    );

    // The three gitleaks scans, selected by BEHAVIOUR rather than by name.
    //
    // This filtered on `/^Scan /`, which is a naming convention rather than a property,
    // and the two assertions below are both about the scans' behaviour: that each runs
    // after the strip and names the trusted baseline explicitly. A gitleaks step under
    // any other name satisfied neither. Measured: inserting a fourth one --
    //
    //     - name: Audit the full history for secrets
    //       run: gitleaks detect --no-git --redact --config "$TRUSTED_POLICY"
    //
    // before the first scan, with no `--gitleaks-ignore-path`, left the suite at 30/30.
    // That is precisely the regression the test exists to catch: a scan running before
    // the strip, on a tree still carrying the untrusted baseline.
    //
    // The `deepStrictEqual` on the three names does not catch it either, because the
    // list is compared against the FILTERED set -- filtering first is what hides it.
    //
    // So: a step is a scan if its body invokes gitleaks, excluding the `--help` probe
    // and the two self-verification fixture STEPS, which pass `--no-git --source` over a
    // scratch directory and are not scanning the checkout at all. Two steps, three
    //
    // invocations -- secret-scan.yml:700 and :745 hold two and three respectively.
    // The body with comment and blank lines dropped. Every predicate below runs on THIS, not
    // on the raw body: `step.run` includes `#` lines, and all three real scans carry a
    // comment mentioning `gitleaks detect` (secret-scan.yml:281, :447, :610), so a
    // documentation-only step was claimed as a scan.
    const stepCode = (step) =>
      step.run
        .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"))
        .join("\n");
    const runsGitleaksDetect = (step) =>
      /\bgitleaks\s+detect\b/.test(stepCode(step));
    // The `--help` probe is excluded on the STEP NAME as well as on the command. Matching
    // the flag anywhere in the body meant a real scan that only MENTIONED `--help` in an
    // echo or a trailing comment dropped out of the ordering and baseline checks: measured
    // before this change, adding `# see gitleaks detect --help` to a scan's body left the
    // suite green while that scan stopped being checked.
    //
    // So the probe has to be the command: `\` continuations are unwrapped first, then the
    // flag must sit on a line whose first word is `gitleaks`.
    const isCapabilityProbe = (step) =>
      step.name === "Install Gitleaks" || gitleaksHelpProbe(stepCode(step));
    // "Scans the checkout" is decided by the CHECKOUT, resolved against the step's
    // own working directory -- not by one spelling of a path.
    //
    // An earlier version read `--source X` and treated anything other than a literal `.`
    // as a fixture, so `--source scan-target`, `--source ./` and `--source "$CHECKOUT"`
    // -- all of which name the checkout -- were silently excluded from the ordering
    // check and the baseline check. Measured: that commit's own fourth-scan mutation
    // with `--source scan-target` stayed 30/30. It was form-dependent too, because the
    // regex required whitespace and so missed `--source=scan-target`.
    //
    // The obvious fix -- also accept the step's `working-directory` by name -- was
    // WRONG, in the direction that matters. The three scans run
    // `working-directory: scan-target`, so their CWD is ALREADY the checkout, and a
    // relative `--source scan-target` from inside them resolves to
    // `scan-target/scan-target`. Measured: a fourth scan carrying both
    // `working-directory: scan-target` and `--source scan-target` satisfied that rule
    // while naming a path one level below the checkout.
    //
    // So the checkout is resolved against the CWD: it is `.` for a step with no working
    // directory, and the working directory itself for one that has it. A `--source` names
    // the checkout only if it comes out at that path.
    const sourcesTheCheckout = (step) => {
      const source = /--source[=\s]+(\S+)/.exec(stepCode(step));
      if (!source) return true; // a range scan passes no --source at all
      const value = expandWorkflowVars(
        source[1].replace(/^["']|["']$/g, ""),
        jobEnvForStep(release, step.name),
      );
      if (value === "" || value === ".") return true;
      // With no working-directory the CWD is the workspace root, where the checkout is
      // the `scan-target` directory by name. With one, the CWD is already the checkout,
      // so any other relative path is below it.
      return step.workingDirectory ? false : value === "scan-target";
    };
    const scanSteps = steps.filter(
      (step) =>
        runsGitleaksDetect(step) &&
        !isCapabilityProbe(step) &&
        sourcesTheCheckout(step),
    );
    // The three names are still pinned -- they are how the rest of this file refers to
    // these steps -- but they are pinned against the BEHAVIOUR-selected set, so adding a
    // fourth scan is now a contract failure rather than a silent no-op.
    assert.deepStrictEqual(
      scanSteps.map((step) => step.name),
      [
        "Scan PR commit range for secrets",
        "Scan pushed commit range for secrets",
        "Scan working tree for committed updater keys",
      ],
      "expected exactly the three gitleaks scans, selected by behaviour rather than by " +
        "a `Scan ` name prefix; a fourth gitleaks step would otherwise escape both the " +
        "ordering check and the baseline check below",
    );
    for (const step of scanSteps) {
      assert.ok(
        names.indexOf(step.name) > stripAt,
        `${step.name} runs before the strip step, so it scans a tree that still carries the untrusted baseline`,
      );
      assert.match(
        step.run.join("\n"),
        /--gitleaks-ignore-path/,
        `${step.name} must name the trusted baseline explicitly rather than rely on an unstated default`,
      );
    }

    const strip = steps[stripAt];
    assert.match(
      strip.run.join("\n"),
      /rm -f scan-target\/\.gitleaksignore/,
      "the strip step has to remove the file, not merely warn about it",
    );
    // No head is trusted with a baseline. A same-repository branch is still a
    // diff that can add a credential and the fingerprint that hides it in one
    // change, so the old same-repo early exit was the hole, not a convenience.
    assert.doesNotMatch(
      strip.run.join("\n"),
      /HEAD_REPO" = "\$BASE_REPO|exit 0/,
      "the strip step must not skip a same-repo branch before removing the baseline",
    );
    // Every event, not just pull_request: a push carries the same auto-loaded
    // baseline, and the scans read the trusted one from `github.event.before`.
    assert.doesNotMatch(
      scan,
      /- name: Strip the head-supplied baseline from the scanned checkout\n\s+if:/,
      "the strip step must run for every event, not only pull_request",
    );
  });

  it("does not duplicate a step's shell key", () => {
    // YAML duplicate keys are invalid configuration. A last-value-wins parser
    // can hide the mistake locally, then leave the release workflow rejected
    // or misread by another parser.
    const duplicateShellSteps = extractSteps(release)
      .filter((step) => step.shells.length > 1)
      .map((step) => step.name);
    assert.deepStrictEqual(
      duplicateShellSteps,
      [],
      `Release steps must declare shell only once: ${duplicateShellSteps.join(", ")}`,
    );
  });

  it("declares `shell: bash` on any matrix step that uses POSIX-only syntax", () => {
    // The release matrix includes windows-latest; a POSIX `run:` block without
    // an explicit bash shell fails at parse time on the default pwsh shell and
    // only surfaces on a real (manually dispatched) release.
    assert.match(
      release,
      /os:\s*windows-latest/,
      "release matrix should still include a Windows runner (guard assumption)",
    );

    const offenders = extractSteps(release)
      .filter(
        (step) =>
          step.shell !== "bash" &&
          step.shell !== "pwsh" &&
          step.run.some((line) => POSIX_ONLY.some((re) => re.test(line))),
      )
      .map((step) => step.name);

    assert.deepStrictEqual(
      offenders,
      [],
      `These release steps use POSIX-only shell syntax without 'shell: bash': ${offenders.join(", ")}`,
    );
  });

  it("pins bash on the cross-platform 'Build Tauri app' step", () => {
    const buildStep = extractSteps(release).find(
      (step) => step.name === "Build Tauri app",
    );
    assert.ok(buildStep, "release workflow must keep a 'Build Tauri app' step");
    assert.equal(
      buildStep.shell,
      "bash",
      "'Build Tauri app' runs on windows-latest and must opt into bash",
    );
  });

  it("uses strict SemVer classification instead of treating every hyphen as a prerelease", () => {
    const eligibility = extractSteps(release).find(
      (step) => step.name === "Resolve updater manifest eligibility",
    );
    assert.ok(
      eligibility,
      "release workflow must resolve updater manifest eligibility before publishing",
    );
    const command = eligibility.run.join("\n");
    assert.match(
      command,
      /node scripts\/ci\/validate-release-inputs\.mjs --print-prerelease/,
      "eligibility must use the shared strict-SemVer classifier",
    );
    assert.doesNotMatch(
      command,
      /case "\$RELEASE_VERSION"/,
      "a shell hyphen glob incorrectly calls stable build metadata a prerelease",
    );
  });

  it("cryptographically verifies every updater bundle before publishing latest.json", () => {
    const verification = extractSteps(release).find(
      (step) =>
        step.name ===
        "Verify updater signatures against the shipped trust anchor",
    );
    assert.ok(
      verification,
      "stable releases must verify artifact signatures against UPDATER_PUBLIC_KEY",
    );
    const command = verification.run.join("\n");
    assert.equal(verification.shell, "bash");
    assert.match(command, /UPDATER_PUBLIC_KEY/);
    assert.match(
      command,
      /printf '%s' "\$UPDATER_PUBLIC_KEY" \| base64 --decode > "\$PUBLIC_KEY_FILE"/,
    );
    assert.match(
      command,
      /bundle="\$\{signature%\.sig\}"/,
      "the artifact a signature covers is the signature path minus its suffix",
    );
    assert.match(
      command,
      /base64 --decode < "\$signature" > "\$signature_file"/,
    );
    assert.match(
      command,
      /minisign -Vm "\$bundle" -x "\$signature_file" -p "\$PUBLIC_KEY_FILE"/,
    );
    assert.match(command, /No updater signatures found to verify/);

    // The signed set is the pinned CLI's updater artifacts plus the `.dmg` the
    // job signs itself. The bare `.msi`, `.exe` and `.deb` next to them are the
    // manual-download installers and carry no `.sig`, so demanding one per
    // recognized suffix failed every stable release before it published. The
    // loop has to start from the signatures and check each one instead.
    assert.match(
      command,
      /find dist -type f -name '\*\.sig' -print0/,
      "verification must walk the signatures, not the installer suffixes",
    );
    // `.deb` belongs in that list as much as `.msi` and `.exe`: Tauri v2 emits
    // no detached signature for it (see the INSTALLER_TYPES note in
    // build-updater-manifest.mjs), so a `-name '*.deb'` arm would fail every
    // stable release for a signature nobody produces.
    assert.doesNotMatch(
      command,
      /-name '\*\.(?:msi|exe|deb)'/,
      "unsigned manual-download installers must not be required to have a signature",
    );

    const verificationOffset = release.indexOf(
      "- name: Verify updater signatures against the shipped trust anchor",
    );
    const manifestOffset = release.indexOf("- name: Build updater manifest");
    assert.ok(
      verificationOffset >= 0 && manifestOffset > verificationOffset,
      "verification must precede updater-manifest generation",
    );
  });

  it("passes every dispatch input through env, never into a run body", () => {
    // CKV_GHA_7 exists for a real reason: `${{ inputs.x }}` written into a
    // `run:` block is substituted before the shell sees it, so a dispatch input
    // can inject shell. This workflow passes each one through `env:` and reads
    // it as a shell variable, which is what the rule is asking for. Pin the
    // property that makes that true: an `inputs.` interpolation may reach an
    // `env:` entry, an `if:` condition, or the `with:` block of an action that
    // is pinned to a commit, and nothing else.
    //
    // The shape of the line is not enough to tell those apart, because a `with:`
    // entry looks exactly like an `env:` entry:
    // `prerelease: ${{ inputs.prerelease }}` at release.yml:620 is a parameter of
    // `softprops/action-gh-release`, which is handed the value as an argument and
    // never splices it into a script. So the enclosing block is read from the
    // line above, at the key's own indentation, and a `with:` entry has to prove
    // that the action it belongs to is pinned before it counts as safe.
    const lines = release.split("\n");
    for (const [index, line] of lines.entries()) {
      if (!line.includes("${{ inputs.")) continue;
      const indent = line.length - line.trimStart().length;
      const key = line.trim().replace(/\s*:.*$/, "");
      const block = enclosingKey(lines, index, indent);
      const isEnvEntry =
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && block === "env";
      const isCondition = /^\s*(if|!if):/.test(line.trimStart());
      const isPinnedStepParameter =
        block === "with" &&
        /@[0-9a-f]{40}$/.test(enclosingUsesPin(lines, index) ?? "");
      assert.ok(
        isEnvEntry || isCondition || isPinnedStepParameter,
        `release.yml:${index + 1} interpolates a dispatch input outside an env: entry, an if:, or a pinned action parameter`,
      );
    }
  });

  it("grants each job only the token scope it declares", () => {
    // Per-job least privilege, which is the rule the repository states: every
    // job declares what it needs, and the workflow-level default grants
    // nothing at all. The default has to be `{}` rather than `contents: read`
    // because a read default still hands a token to a job that needs none, and
    // it has to be `{}` rather than nothing because GitHub's own default is
    // write-all: a job added tomorrow without a `permissions:` block would
    // otherwise inherit write access. `{}` is what makes the missing block fail
    // loudly instead of quietly.
    //
    // The list comes from the directory rather than from a hand-maintained
    // array: a workflow added later is then covered the day it lands, and the
    // one added a moment ago, `format-and-i18n.yml`, cannot be the one that
    // quietly loses its default.
    const workflows = readdirSync(workflowDir).filter((file) =>
      /\.ya?ml$/.test(file),
    );
    assert.ok(
      workflows.length > 0,
      "expected at least one workflow in .github/workflows",
    );

    for (const file of workflows) {
      const workflow = readFileSync(join(workflowDir, file), "utf8");
      assert.match(
        workflow.split(/^jobs:$/m)[0],
        /^permissions: \{\}$/m,
        `${file} must default the token to no permissions before its jobs`,
      );
      assertEveryJobDeclaresPermissions(workflow, file);
    }
  });

  // A guard that cannot fail is worse than no guard, because it is read as
  // evidence. Both shapes below pass a naive `deepStrictEqual(undeclared, [])`
  // while checking nothing at all.
  it("refuses a workflow whose jobs it cannot see", () => {
    // Jobs indented four spaces instead of two. Every job here declares nothing,
    // and the old comparison saw an empty list, compared it to an empty list and
    // passed -- so a workflow reformatted by a well-meaning edit would have
    // switched this guard off without a word.
    const deep = [
      "permissions: {}",
      "jobs:",
      "    build:",
      "      runs-on: ubuntu-latest",
      "      steps:",
      "        - run: echo hi",
      "",
    ].join("\n");
    assert.throws(
      () => assertEveryJobDeclaresPermissions(deep, "deep.yml"),
      /cannot read/,
      "no readable job means no verified job, which has to be a failure",
    );
    // And the reason it used to pass is still true of the scan itself: the
    // blindness is in `jobBlocks`, not in the assertion.
    assert.deepStrictEqual(jobBlocks(deep), []);
  });

  it("refuses a workflow with no jobs section at all", () => {
    assert.throws(
      () => assertEveryJobDeclaresPermissions("name: nothing\n", "empty.yml"),
      /cannot read/,
    );
  });

  it("reports a job with no permissions block, and only that job", () => {
    const workflow = [
      "permissions: {}",
      "jobs:",
      "  declared:",
      "    runs-on: ubuntu-latest",
      "    permissions:",
      "      contents: read",
      "    steps:",
      "      - run: echo hi",
      "  bare:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo hi",
      "",
    ].join("\n");
    assert.throws(
      () => assertEveryJobDeclaresPermissions(workflow, "mixed.yml"),
      /bare/,
      "the job that inherits the workflow default is the one to name",
    );
    // And the same workflow passes once that job declares its own.
    assert.doesNotThrow(() =>
      assertEveryJobDeclaresPermissions(
        workflow.replace(
          "  bare:\n    runs-on: ubuntu-latest\n",
          "  bare:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n",
        ),
        "fixed.yml",
      ),
    );
  });

  it("refuses a job that grants every scope with write-all", () => {
    const workflow = [
      "permissions: {}",
      "jobs:",
      "  wide:",
      "    runs-on: ubuntu-latest",
      "    permissions: write-all",
      "    steps:",
      "      - run: echo hi",
      "",
    ].join("\n");
    assert.throws(
      () => assertEveryJobDeclaresPermissions(workflow, "blanket.yml"),
      /not grant -all: wide/,
      "a blanket grant is the shape this guard exists to catch, and it names only a key",
    );
    assert.doesNotThrow(() =>
      assertEveryJobDeclaresPermissions(
        workflow.replace(
          "permissions: write-all",
          "permissions:\n      contents: read",
        ),
        "named.yml",
      ),
    );
    // A trailing comment and extra spaces are legal YAML and change nothing about the
    // grant, so both spellings are the same blanket grant the check exists to catch.
    for (const spelling of [
      "permissions: write-all # needed for release",
      "permissions:  write-all",
      "permissions: read-all # read only",
    ]) {
      assert.throws(
        () =>
          assertEveryJobDeclaresPermissions(
            workflow.replace("permissions: write-all", spelling),
            "blanket.yml",
          ),
        /not grant -all: wide/,
        `${JSON.stringify(spelling)} is a blanket grant`,
      );
    }
  });

  it("refuses a bare permissions key even with a job env block below it", () => {
    const workflow = [
      "permissions: {}",
      "jobs:",
      "  bare:",
      "    runs-on: ubuntu-latest",
      "    permissions:",
      "    env:",
      "      FOO: bar",
      "    steps:",
      "      - run: echo hi",
      "",
    ].join("\n");
    // The scope search used to run over the whole job body, so `FOO: bar` at the same
    // depth counted as the permission scope and a bare `permissions:` passed the check
    // whose message says such a job grants nothing.
    assert.throws(
      () => assertEveryJobDeclaresPermissions(workflow, "bare.yml"),
      /grants nothing/,
      "a job-level env entry is not a permission scope",
    );
    assert.doesNotThrow(() =>
      assertEveryJobDeclaresPermissions(
        workflow.replace(
          "    permissions:\n",
          "    permissions:\n      contents: read\n",
        ),
        "named.yml",
      ),
    );
  });

  it("accepts a scope value that follows more than one space", () => {
    const workflow = [
      "name: synthetic",
      "on: [push]",
      "jobs:",
      "  spaced:",
      "    runs-on: ubuntu-latest",
      "    permissions:",
      "      contents:  read",
      "    steps:",
      "      - run: echo hi",
      "",
    ].join("\n");
    // Two spaces after the colon are legal YAML and grant what one space grants, so
    // reading the value only after exactly one space reported a named block as empty.
    assert.doesNotThrow(() =>
      assertEveryJobDeclaresPermissions(workflow, "spaced.yml"),
    );
  });

  it("rejects a bare permissions key that carries a trailing comment", () => {
    const workflow = [
      "name: synthetic",
      "on: [push]",
      "jobs:",
      "  bare:",
      "    runs-on: ubuntu-latest",
      "    permissions: # none",
      "    steps:",
      "      - run: echo hi",
      "",
    ].join("\n");
    // A trailing comment is legal YAML and says nothing about the grant, so the key is
    // still bare and the job still grants nothing.
    assert.throws(
      () => assertEveryJobDeclaresPermissions(workflow, "commented.yml"),
      /grants nothing/,
    );
  });

  it("accepts a comment line between the key and its scopes", () => {
    const workflow = [
      "name: synthetic",
      "on: [push]",
      "jobs:",
      "  commented:",
      "    runs-on: ubuntu-latest",
      "    permissions:",
      "    # Allow the checkout.",
      "      contents: read",
      "    steps:",
      "      - run: echo hi",
      "",
    ].join("\n");
    // A comment does not end a YAML mapping, so the scope below it still belongs
    // to the block. Ending collection on the comment reported a real grant as a
    // job that grants nothing.
    assert.doesNotThrow(() =>
      assertEveryJobDeclaresPermissions(workflow, "commented.yml"),
    );
  });

  it("accepts scopes indented deeper than six spaces", () => {
    const workflow = [
      "name: synthetic",
      "on: [push]",
      "jobs:",
      "  deep:",
      "    runs-on: ubuntu-latest",
      "    permissions:",
      "        contents: read",
      "    steps:",
      "      - run: echo hi",
      "",
    ].join("\n");
    // The scope only has to be deeper than the key. Requiring exactly six spaces
    // reported an eight-space block as granting nothing.
    assert.doesNotThrow(() =>
      assertEveryJobDeclaresPermissions(workflow, "deep-scope.yml"),
    );
  });

  it("builds both channels through one manifest step", () => {
    const builders = extractSteps(release).filter((step) =>
      step.run
        .join("\n")
        .includes("node scripts/ci/build-updater-manifest.mjs"),
    );
    assert.equal(builders.length, 1);
    assert.match(
      release,
      /OUTPUT_PATH: \$\{\{ steps\.manifest\.outputs\.output_path \}\}/,
    );
  });

  it("enforces protected release environment on jobs exposing signing keys", () => {
    // Bounded to each job. `/build:[\s\S]*?environment:\s*release/` ran to the end of the
    // file, so the publish job's `environment: release` satisfied it for the build job --
    // measured before this change, deleting `environment: release` from `build` left the
    // suite green. The subject has to be the job that signs.
    for (const name of ["build", "publish"]) {
      assertJobDeclaresReleaseEnvironment(release, name);
    }
  });

  it("accepts a trailing comment on the release environment line", () => {
    const workflow = [
      "jobs:",
      "  build:",
      "    runs-on: ubuntu-latest",
      "    permissions: {}",
      "    environment: release # signs with the release environment",
      "    steps:",
      "      - run: echo sign",
      "",
    ].join("\n");
    assert.doesNotThrow(() =>
      assertJobDeclaresReleaseEnvironment(workflow, "build"),
    );
  });

  it("refuses a workflow where only publish declares the release environment", () => {
    const workflow = [
      "jobs:",
      "  build:",
      "    runs-on: ubuntu-latest",
      "    permissions: {}",
      "    steps:",
      "      - run: echo sign",
      "  publish:",
      "    runs-on: ubuntu-latest",
      "    permissions: {}",
      "    environment: release",
      "    steps:",
      "      - run: echo publish",
      "",
    ].join("\n");
    assert.throws(
      () => assertJobDeclaresReleaseEnvironment(workflow, "build"),
      /environment: release/,
      "the build job block must not borrow publish's environment line",
    );
    assert.doesNotThrow(() =>
      assertJobDeclaresReleaseEnvironment(workflow, "publish"),
    );
  });

  it("enforces ref guard rejecting refs other than refs/heads/main", () => {
    const steps = extractSteps(release);
    const refGuardSteps = steps.filter(
      (s) => s.name === "Assert release ref is main",
    );
    assert.ok(
      refGuardSteps.length >= 3,
      "release workflow must enforce ref guard across jobs",
    );
    for (const step of refGuardSteps) {
      assert.equal(step.shell, "bash");
      const cmd = step.run.join("\n");
      assert.match(cmd, /refs\/heads\/main/);
    }
  });

  it("pins every explicit checkout to the dispatch commit", () => {
    // The assertion this replaces matched `Checkout source` and then the FIRST
    // `ref: refs/heads/main` anywhere later in the file, so it spanned job
    // boundaries and pinned the verify-rust checkout rather than the build's.
    // That checkout resolved a mutable branch at run time, which let the checks
    // pass on a main the build jobs never packaged.
    const refs = [...release.matchAll(/^\s*ref:\s*(.+?)\s*$/gm)].map(
      (match) => match[1],
    );
    assert.ok(refs.length >= 2, "the workflow must pin its explicit checkouts");
    for (const ref of refs) {
      assert.equal(
        ref,
        "${{ github.sha }}",
        `every explicit checkout must pin the dispatch commit, found ${ref}`,
      );
    }
  });

  for (const [version, prerelease, file] of [
    ["1.2.3+build-foo", "false", "latest.json"],
    ["1.2.3-rc.1", "true", "latest-beta.json"],
  ]) {
    // Publication needs only the public key: it verifies the manifest the
    // build signed. The private key is deliberately absent from this job, so
    // the only key whose absence must fail closed here is the public one.
    for (const missingKey of [null, "UPDATER_PUBLIC_KEY"]) {
      it(`${version} uses the shared fail-closed gate (${missingKey ?? "signed"})`, () => {
        const directory = mkdtempSync(resolve(tmpdir(), "release-gate-"));
        const output = resolve(directory, "output");
        try {
          const command = extractSteps(release)
            .find(
              (step) => step.name === "Resolve updater manifest eligibility",
            )
            .run.join("\n");
          const env = {
            ...process.env,
            RELEASE_VERSION: version,
            RELEASE_PRERELEASE: prerelease,
            UPDATER_PUBLIC_KEY: "placeholder-not-a-key",
            GITHUB_OUTPUT: output,
          };
          if (missingKey) env[missingKey] = "";
          const result = spawnSync(
            "bash",
            ["-e", "-o", "pipefail", "-c", command],
            {
              cwd: repoRoot,
              env,
              encoding: "utf8",
            },
          );
          const published = existsSync(output)
            ? readFileSync(output, "utf8")
            : "";
          if (missingKey) {
            assert.notEqual(result.status, 0);
            assert.doesNotMatch(published, /eligible=true/);
          } else {
            assert.equal(result.status, 0, result.stderr);
            assert.match(published, /eligible=true/);
            assert.ok(published.includes(`output_path=dist/${file}`));
          }
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      });
    }
  }
  it("pins the libclang wheel with hashes in every Windows leg", () => {
    // The wheel's libclang.dll is loaded by a build process that holds the
    // updater signing key, so a mirror serving different bytes for the same
    // version would run with access to that key.
    const installs = [
      ".github/workflows/build-desktop.yml",
      ".github/workflows/release.yml",
      "personal-fork-ci/workflows/build-desktop.yml",
    ];
    for (const file of installs) {
      const workflow = read(file);
      assert.ok(
        workflow.includes(
          "--require-hashes --target $libclangRoot -r .github/requirements/libclang.txt",
        ),
        `${file} must install libclang through the hashed requirements file`,
      );
    }
    const requirements = read(".github/requirements/libclang.txt");
    assert.match(requirements, /^libclang==18\.1\.1 /m);
    // One digest for each Windows wheel the runners can select: an ARM64
    // Python picks win_arm64, an emulated x64 Python picks win_amd64.
    const hashes = new Set(
      requirements.match(/--hash=sha256:[0-9a-f]{64}/g) ?? [],
    );
    assert.equal(hashes.size, 2, "expected the arm64 and amd64 wheel hashes");
  });

  it("runs the unit suite when a guard's own template changes", () => {
    // build-fork-sync and macos-deployment-target read
    // personal-fork-ci/workflows/build-desktop.yml, so an edit to that file
    // alone must not skip the job that runs them.
    const workflow = read(".github/workflows/test-desktop-unit.yml");
    const paths = workflow.slice(
      workflow.indexOf("paths:"),
      workflow.indexOf("permissions:"),
    );
    assert.ok(
      paths.includes('"personal-fork-ci/**"'),
      "test-desktop-unit.yml must run when the fork template changes",
    );
  });
});

describe("trusted policy ref", () => {
  const scan = read(".github/workflows/secret-scan.yml");
  const step = () =>
    extractSteps(scan).find(
      (candidate) => candidate.name === "Resolve the trusted policy ref",
    );

  // Runs the workflow's own shell, so the assertion covers the selection
  // semantics rather than the presence of a string. A rename that keeps the
  // text but changes an arm fails here.
  const bashAvailable = spawnSync("bash", ["-c", "exit 0"]).status === 0;
  const resolveRef = (env) => {
    const resolved = step();
    assert.ok(
      resolved,
      "secret-scan.yml needs a Resolve the trusted policy ref step",
    );
    const dir = mkdtempSync(join(tmpdir(), "policy-ref-"));
    const output = join(dir, "output");
    writeFileSync(output, "");
    const result = spawnSync("bash", ["-c", resolved.run.join("\n")], {
      env: { ...process.env, ...env, GITHUB_OUTPUT: output },
      encoding: "utf8",
    });
    const written = readFileSync(output, "utf8").trim();
    rmSync(dir, { recursive: true, force: true });
    assert.equal(result.status, 0, result.stderr);
    return written;
  };

  it("keeps the retired consolidation branch out of the policy", () => {
    assert.doesNotMatch(
      scan,
      /arena\/0\.1\.6-consolidation/,
      "the consolidation branch is retired; a future branch rename must not restore it as the trusted fallback",
    );
    assert.doesNotMatch(
      step().run.join("\n"),
      /arena\/0\.1\.6-consolidation/,
      "the fallback must not name the retired consolidation branch: a deleted ref " +
        "fails the policy checkout, and every later step then dies on a missing " +
        "working directory instead of reporting a scan result",
    );
  });

  it(
    "reads the base commit for a protected base",
    {
      skip: bashAvailable
        ? false
        : "bash is unavailable on this host; the ubuntu CI job runs this test",
    },
    () => {
      for (const base of ["main", "0.1.6"]) {
        assert.equal(
          resolveRef({
            EVENT_NAME: "pull_request",
            BASE_REF: base,
            BASE_SHA: "a".repeat(40),
            PUSH_BEFORE: "b".repeat(40),
          }),
          `ref=${"a".repeat(40)}`,
          `${base} is protected, so its own commit supplies the policy`,
        );
      }
    },
  );

  it(
    "reads 0.1.6 for a stacked feature base",
    {
      skip: bashAvailable
        ? false
        : "bash is unavailable on this host; the ubuntu CI job runs this test",
    },
    () => {
      assert.equal(
        resolveRef({
          EVENT_NAME: "pull_request",
          BASE_REF: "feature/stacked",
          BASE_SHA: "a".repeat(40),
          PUSH_BEFORE: "b".repeat(40),
        }),
        "ref=0.1.6",
        "a stacked PR base is a feature branch; its policy must come from 0.1.6",
      );
    },
  );

  it(
    "reads the previous commit on a push",
    {
      skip: bashAvailable
        ? false
        : "bash is unavailable on this host; the ubuntu CI job runs this test",
    },
    () => {
      assert.equal(
        resolveRef({
          EVENT_NAME: "push",
          BASE_REF: "",
          BASE_SHA: "",
          PUSH_BEFORE: "c".repeat(40),
        }),
        `ref=${"c".repeat(40)}`,
      );
    },
  );

  it("shares one resolved ref with the checkout and every policy reader", () => {
    assert.match(scan, /ref: \$\{\{ steps\.policy\.outputs\.ref \}\}/);
    assert.equal(
      (
        scan.match(/POLICY_REF="\$\{\{ steps\.policy\.outputs\.ref \}\}"/g) ||
        []
      ).length,
      4,
      "the checkout and all four policy readers must share one resolved ref",
    );
  });
});

// The four filters above are the guard, so each one is tested where it can fail. A filter
// exercised only through today's workflow reports a coverage it does not have: that is how
// `--help` matched anywhere, `scripts/ci/` as the whole subject and `- name:` as the only
// step start each survived a green suite.
describe("the workflow parser sees what the guards depend on", () => {
  it("parses a step that declares no name", () => {
    const steps = extractSteps(
      [
        "jobs:",
        "  scan:",
        "    steps:",
        "      - run: ./evil.sh",
        "      - uses: ./.github/actions/evil",
        "      - run: |",
        "          echo first",
        "          echo second",
        "",
      ].join("\n"),
    );
    assert.equal(steps.length, 3, "an unnamed step is still a step");
    assert.deepEqual(steps[0].run, ["./evil.sh"]);
    assert.equal(steps[1].uses, "./.github/actions/evil");
    assert.deepEqual(steps[2].run.map((line) => line.trim()).filter(Boolean), [
      "echo first",
      "echo second",
    ]);
    for (const step of steps) assert.match(step.name, /^unnamed</);
  });

  it("keeps a quoted # inside a probe argument", () => {
    assert.equal(
      gitleaksHelpProbe("gitleaks detect --config 'scan#target' --help"),
      true,
      "the quoted # is part of the argument, so the --help still reads as a probe",
    );
    assert.equal(
      gitleaksHelpProbe('gitleaks detect --source "a#b" # see --help'),
      false,
      "a scan whose only --help is in a real comment is a scan",
    );
    assert.equal(
      stripShellComment("echo hi # trailing"),
      "echo hi ",
      "an unquoted # at a token start begins a comment",
    );
    assert.equal(
      stripShellComment("echo 'a # b'"),
      "echo 'a # b'",
      "a # inside quotes is not a comment",
    );
    // A backslash escapes the next character, so this `"` does not close the string and
    // the `#` after it is still quoted text. Read as an unquoted `#`, it cut the argument
    // and turned a real help probe into a scan.
    assert.equal(
      gitleaksHelpProbe('gitleaks detect --msg "say \\" # hi" --help'),
      true,
      "an escaped quote does not end the string, so the --help is still the command",
    );
    assert.equal(
      stripShellComment("gitleaks detect --config x\\#y --help"),
      "gitleaks detect --config x\\#y --help",
      "an escaped # is part of the argument, not the start of a comment",
    );
  });

  it("treats a backslash inside single quotes as a literal character", () => {
    // Nothing is special inside single quotes, so the quote after the backslash closes
    // the argument and `--help` is shell syntax again.
    assert.equal(
      gitleaksHelpProbe("gitleaks detect --config 'policy\\' --help"),
      true,
      "the single-quoted argument ends at the second quote",
    );
    assert.equal(
      gitleaksHelpProbe("gitleaks detect --config 'policy\\' --config other"),
      false,
      "with no help flag the step is still a scan",
    );
    assert.equal(
      stripShellComment("gitleaks detect --config 'a\\' # note"),
      "gitleaks detect --config 'a\\' ",
      "a # after the closed string begins a comment",
    );
  });

  it("reads a quoted separator as argument text, not a pipeline", () => {
    assert.equal(
      gitleaksHelpProbe("gitleaks detect --config 'policy|1.toml' --help"),
      true,
      "the quoted | belongs to the argument, so the --help is still the command",
    );
    assert.equal(
      gitleaksHelpProbe('gitleaks detect --config "policy;1.toml" --help'),
      true,
      "a quoted ; is argument text as well",
    );
    assert.equal(
      gitleaksHelpProbe(
        'gitleaks detect --source . --log "a&&b" && echo "--help"',
      ),
      false,
      "a real && outside the quotes still ends the command",
    );
  });

  it("reads a --help probe from the command, not from any mention of the flag", () => {
    assert.equal(gitleaksHelpProbe("gitleaks detect --help 2>&1 | head"), true);
    assert.equal(
      gitleaksHelpProbe("gitleaks detect \\\n  --no-git \\\n  --help"),
      true,
      "a wrapped probe is still a probe",
    );
    assert.equal(
      gitleaksHelpProbe("gitleaks detect --source . --redact # see --help"),
      false,
      "a scan that mentions the flag in prose is a scan",
    );
    assert.equal(
      gitleaksHelpProbe('echo "gitleaks detect --help"'),
      false,
      "a line that does not start with the binary is not the binary",
    );
    // The flag counts only before the first command separator. A scan whose fallback
    // branch echoes the flag is still a scan, and reading the flag anywhere later on the
    // line dropped that scan out of the ordering and baseline checks.
    assert.equal(
      gitleaksHelpProbe('gitleaks detect --source . || echo "see --help"'),
      false,
      "a --help on the far side of || belongs to another command",
    );
    assert.equal(
      gitleaksHelpProbe("gitleaks detect --source . && echo done --help"),
      false,
      "the same on the far side of &&",
    );
  });

  it("reads a quoted --help as the flag", () => {
    // Blanking every quoted span hid the flag, so a help-only command read as a
    // scan and the ordering checks demanded a scan target it never had.
    assert.equal(gitleaksHelpProbe('gitleaks detect "--help"'), true);
    assert.equal(gitleaksHelpProbe("gitleaks detect '--help' --no-git"), true);
    // A flag that is part of a longer message argument is still argument text.
    assert.equal(
      gitleaksHelpProbe('gitleaks detect --msg "say --help"'),
      false,
    );
    // A quoted span still hides the separator that follows it.
    assert.equal(
      gitleaksHelpProbe("gitleaks detect --source 'a|b' && echo done"),
      false,
    );
  });

  it("resolves a checkout named through a workflow variable", () => {
    const envText = [
      "    env:",
      "      CHECKOUT: ${{ github.workspace }}",
    ].join("\n");
    assert.equal(expandWorkflowVars("$CHECKOUT", envText), ".");
    assert.equal(
      expandWorkflowVars("${{ github.workspace }}/scan-target", ""),
      "scan-target",
    );
    assert.equal(
      expandWorkflowVars("$CHECKOUT/scan-target/", envText),
      "scan-target",
    );
    assert.equal(
      expandWorkflowVars("$UNKNOWN", envText),
      "$UNKNOWN",
      "a variable this file cannot resolve stays as written",
    );
    // A trailing comment is legal YAML and not part of the value. Kept, `$CHECKOUT`
    // resolved to `. # workspace root`, which is neither `.` nor `scan-target`, so the
    // step was classed as not scanning the checkout and silently dropped.
    assert.equal(
      expandWorkflowVars(
        "$CHECKOUT",
        "    env:\n      CHECKOUT: . # workspace root",
      ),
      ".",
      "a trailing comment is not part of the value",
    );
    assert.equal(
      expandWorkflowVars(
        "$CHECKOUT",
        '    env:\n      CHECKOUT: "a # b" # trailing',
      ),
      "a # b",
      "a quoted value keeps its own # and still loses the comment after it",
    );
  });

  it("reads the variables of the job that owns the step", () => {
    const workflow = [
      "jobs:",
      "  one:",
      "    env:",
      "      CHECKOUT: .",
      "    steps:",
      "      - name: First",
      "        run: echo first",
      "  two:",
      "    env:",
      "      CHECKOUT: elsewhere",
      "    steps:",
      "      - name: Second",
      "        run: echo second",
      "",
    ].join("\n");
    // Every indented uppercase key in the file was read into one table, so the LAST match
    // won and another job's `env` entry decided what `$CHECKOUT` meant for this step.
    assert.equal(
      expandWorkflowVars("$CHECKOUT", jobEnvForStep(workflow, "First")),
      ".",
    );
    assert.equal(
      expandWorkflowVars("$CHECKOUT", jobEnvForStep(workflow, "Second")),
      "elsewhere",
    );
    assert.equal(
      jobEnvForStep(workflow, "Absent"),
      "",
      "a step this file cannot place resolves nothing rather than guessing",
    );
  });

  it("resolves a workflow-level env entry and matches the step name exactly", () => {
    const workflow = [
      "env:",
      "  CHECKOUT: .",
      "jobs:",
      "  one:",
      "    steps:",
      "      - name: Scan",
      "        run: echo scan",
      "  two:",
      "    env:",
      "      CHECKOUT: elsewhere",
      "    steps:",
      "      - name: Scan the checkout",
      "        run: echo scan",
      "",
    ].join("\n");
    // A workflow-level declaration is in scope for every step, and the job's own entry
    // overrides it. `includes("- name: Scan")` also matched the longer name and handed
    // back the wrong job's table.
    assert.equal(
      expandWorkflowVars("$CHECKOUT", jobEnvForStep(workflow, "Scan")),
      ".",
    );
    assert.equal(
      expandWorkflowVars(
        "$CHECKOUT",
        jobEnvForStep(workflow, "Scan the checkout"),
      ),
      "elsewhere",
    );
  });

  it("starts a step from any first key, not only name, uses or run", () => {
    const steps = extractSteps(
      [
        "jobs:",
        "  scan:",
        "    steps:",
        "      - if: github.event_name == 'push'",
        "        run: ./evil.sh",
        "      - id: second",
        "        run: echo second",
        "      - env:",
        "          FOO: bar",
        "        run: echo third",
        "      - name: Fourth",
        "        run: echo fourth",
        "",
      ].join("\n"),
    );
    // A step that opens with `- if:` matched nothing, so its `run:` was pushed into the
    // step above it and a step placed first in its job disappeared from every ordering
    // check. Four steps, each with its own body, is the property the guards need.
    assert.equal(steps.length, 4);
    assert.deepEqual(steps[0].run, ["./evil.sh"]);
    assert.equal(steps[0].if, "github.event_name == 'push'");
    assert.deepEqual(steps[1].run, ["echo second"]);
    assert.deepEqual(steps[2].run, ["echo third"]);
    assert.deepEqual(steps[3].run, ["echo fourth"]);
  });

  it("does not read a matrix entry as a step", () => {
    const steps = extractSteps(
      [
        "jobs:",
        "  build:",
        "    strategy:",
        "      matrix:",
        "        os:",
        "          - os: ubuntu-latest",
        "          - os: windows-latest",
        "    steps:",
        "      - name: Only step",
        "        run: echo hi",
        "",
      ].join("\n"),
    );
    assert.deepEqual(
      steps.map((step) => step.name),
      ["Only step"],
      "a matrix item is not a step, because it is not under steps:",
    );
  });
});
