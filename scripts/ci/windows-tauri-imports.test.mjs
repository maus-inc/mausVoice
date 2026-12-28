import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

// `apps/desktop/src-tauri/src/platform/windows/**` is `cfg(windows)` and is
// never compiled by the Linux, macOS or Windows-lint jobs that run here, so a
// name it calls without importing it is invisible until a Windows build.
// `position.rs` is the module that lost its own copy of the placement helpers to
// the shared `platform::common` ones, so it is the one whose imports this guard
// reads; the other files in that tree never imported them.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(resolve(repoRoot, p), "utf8");

// Every `cargo clippy` command in a workflow, with a backslash continuation
// joined first so flags on a following line are judged with the command they
// belong to. A line-split reader saw only `cargo clippy \` and so missed a
// wrapped `--all-targets` on the desktop crate.
const clippyCommands = (workflowText) =>
  workflowText
    .replace(/\\\r?\n\s*/g, " ")
    .split("\n")
    .filter(
      (line) => /cargo clippy/.test(line) && !line.trimStart().startsWith("#"),
    );

const MODULES = ["apps/desktop/src-tauri/src/platform/windows/position.rs"];

// The one job in this repository that compiles that tree.
const WINDOWS_JOB_WORKFLOW = ".github/workflows/test-desktop-unit.yml";
const WINDOWS_JOB = "rust-windows-gated";

// The crate whose `cfg(windows)` unit tests this record is about. The scan is
// scoped to it because "no job runs them" is a claim about this crate: a Windows
// runner running the pill crates' own tests is not the step this record says
// does not exist, and `lint-desktop.yml` runs several of those under a Windows
// matrix entry. Without the scope, resolving that matrix -- which the previous
// version could not see at all -- would fail the guard on correct work.
const GATED_CRATE_MANIFEST = "apps/desktop/src-tauri";

// Every `cargo test` against that crate in a job pinned to a Windows runner,
// across every workflow. The claim being checked is about the runner, not just
// the line: a `cargo test` in the same file under `ubuntu-latest` runs the
// desktop crate's Linux-gated tests and is wanted.
function windowsRunnerCargoTests(workflowDir) {
  const found = [];
  for (const file of readdirSync(workflowDir).filter((f) =>
    /\.ya?ml$/.test(f),
  )) {
    found.push(
      ...windowsRunnerCargoTestsIn(read(`${workflowDir}/${file}`), file),
    );
  }
  return found;
}

// The same scan over one workflow's text, so a synthetic workflow can be fed
// to it. `label` names the source in each record.
//
// Refuses a workflow it read no job out of. `jobBlocks` cannot see a `jobs:`
// key carrying an anchor, a comment or an inline `{}`, and a workflow it cannot
// see is not a workflow without Windows jobs -- it is a workflow this guard has
// no opinion about, and reporting no opinion as "no `cargo test` anywhere" is
// the direction that reassures. `windowsJobBody` below refuses a missing job for
// the same reason; this is the same refusal for every other workflow, so the
// walk above cannot pass without having read something from each file it names.
function windowsRunnerCargoTestsIn(text, label) {
  const jobs = jobBlocks(text);
  assert.ok(jobs.length > 0, `${label}: no job this scan could read`);
  const found = [];
  for (const job of jobs) {
    if (!runsOnWindows(job.text)) continue;
    for (const line of job.text.split("\n")) {
      if (/cargo test\b/.test(line) && line.includes(GATED_CRATE_MANIFEST)) {
        found.push(`${label}:${job.name}: ${line.trim()}`);
      }
    }
  }
  return found;
}

// The jobs of one workflow, as { name, start, lines, text } records.
//
// Two of the guards below read a job's own body, so where one job ends and the
// next begins is decided once, here. Each of the three rules below is a rule the
// two hand-rolled splitters this replaced did not agree on, and the disagreement
// was invisible because no workflow in this tree violates the difference:
//
//   * A job is a two-space key *under `jobs:`*. Scanning from the top of the
//     file instead also matches `on:`'s own two-space keys, so `push`,
//     `pull_request` and `workflow_dispatch` were read as jobs -- in all nine
//     workflows here. Harmless today only because an event block carries no
//     `runs-on:` to resolve.
//   * A body ends at the next two-space key *or at the next top-level key*. A
//     top-level `env:` or `defaults:` after `jobs:` is legal, and GitHub's own
//     documentation puts `env:` at the top level; one splitter stopped there and
//     the other swallowed it into the last job's body.
//   * `start` and `lines` are carried so a caller can read what sits around a
//     job, which the note above `rust-windows-gated` needs.
function jobBlocks(workflowText) {
  const lines = workflowText.split("\n");
  const jobsAt = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsAt === -1) return [];
  const jobs = [];
  for (let index = jobsAt + 1; index < lines.length; index += 1) {
    const opened = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(lines[index]);
    if (!opened) continue;
    let end = index + 1;
    while (
      end < lines.length &&
      !/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[end]) &&
      !/^\S/.test(lines[end])
    ) {
      end += 1;
    }
    jobs.push({
      name: opened[1],
      start: index,
      lines: lines.slice(index, end),
      text: lines.slice(index, end).join("\n"),
    });
    index = end - 1;
  }
  return jobs;
}

// The body of one `- name:` step, from its own line to the start of the next
// step or the next job.
//
// Steps are six-space-indented inside a job, and their bodies are eight, so the
// boundary is unambiguous from indentation alone -- which matters because a
// guard has to see a step's OWN keys. A regex over the whole file would match
// `working-directory:` or an `if:` belonging to a different step and report
// coverage that step does not have.
function stepBlock(workflowText, name) {
  const lines = workflowText.split("\n");
  const opener = new RegExp(`^ {6}- name: ${name}\\s*$`);
  const start = lines.findIndex((line) => opener.test(line));
  if (start === -1) return null;
  let end = start + 1;
  while (
    end < lines.length &&
    !/^ {6}- /.test(lines[end]) &&
    !/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[end]) &&
    !/^\S/.test(lines[end])
  ) {
    end += 1;
  }
  return lines.slice(start, end).join("\n");
}

// Whether a job body can run on a Windows runner.
//
// `runs-on: ${{ matrix.os }}` was invisible to the previous version, so a
// `cargo test` added under one of these jobs would not have been found and the
// guard would have kept passing. A matrix value is therefore resolved against
// the job's own `strategy.matrix`, through both spellings a workflow can use:
// the `include:` list of whole entries and a bare `key: [a, b]` list.
//
// An expression that cannot be resolved from the job body -- one fed by a
// `needs` output, say -- reads as "not Windows", because guessing would invent
// a run that may not exist. `unresolvedRunnerExpressions` counts them so a test
// can assert the resolver is not simply blind, and so a job that changes shape
// is visible rather than silent.
const unresolvedRunnerExpressions = [];
function runsOnWindows(jobText) {
  const runsOn = /^ {4}runs-on:\s*(.+)$/m.exec(jobText);
  if (!runsOn) return false;
  const value = runsOn[1].trim();
  if (!/windows/i.test(value)) {
    // The only expression this resolves is a matrix reference; anything else in
    // `${{ }}` is fed from somewhere the job body does not carry.
    const matrix = /\bmatrix\.([A-Za-z0-9_-]+)/.exec(value);
    if (!matrix || !/\$\{\{/.test(value)) {
      if (/\$\{\{/.test(value)) unresolvedRunnerExpressions.push(value);
      return false;
    }
    const values = matrixValues(jobText, matrix[1]);
    if (values === null) {
      unresolvedRunnerExpressions.push(value);
      return false;
    }
    return values.some((entry) => /windows/i.test(entry));
  }
  return true;
}

// Every value `matrix.<key>` can take in this job, from an `include:` entry list
// or a bare list. Null when the key appears in neither.
function matrixValues(jobText, key) {
  const lines = jobText.split("\n");
  const matrixAt = lines.findIndex((line) => /^ {6}matrix:\s*$/.test(line));
  if (matrixAt === -1) return null;
  // One rule for both spellings, because they are the same fact written twice:
  // `include:` entries carry `- label: Windows` then `  os: windows-latest` at a
  // deeper indent, and a bare list is `os: [ubuntu-22.04, windows-latest]`. Only
  // the trailing value is wanted, and only from inside the matrix block -- a
  // `key:` elsewhere in the job is not what `matrix.key` resolves to.
  const values = [];
  const depth = 6; // the indent of the `matrix:` key this block sits under
  for (let index = matrixAt + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const indent = /^ */.exec(line)[0].length;
    if (indent <= depth) break;
    if (line.trim() === "") continue;
    const assignment = new RegExp(`^ *-? *${key}: *(.*)$`).exec(line);
    if (!assignment) continue;
    for (const part of assignment[1].split(",")) {
      const value = part
        .trim()
        .replace(/^\[/, "")
        .replace(/\]$/, "")
        .replace(/^["']|["']$/g, "");
      if (value) values.push(value);
    }
  }
  return values.length > 0 ? values : null;
}

// The shared placement helpers and the rectangle type, in every shape a call
// site can take them: `Rect::visible_area_of(...)` and the bare
// `anchor_rect(...)` and `anchored_bounds(...)` the module actually calls.
// The `::` is optional on purpose. Written as `::?` it would require the colon
// and match only the qualified form, so unimporting either bare helper left the
// guard green.
const CALLED = /\b(Rect|anchor_rect|anchored_bounds)(?:::)?[a-zA-Z_]*\b/g;

describe("windows-only Rust modules import what they call", () => {
  for (const module of MODULES) {
    it(`${module} has no undeclared path`, () => {
      const source = read(module);
      const imports = [...source.matchAll(/use\s+[\w:]*\{?([^};]*)\}?;/g)]
        .flatMap((m) => m[1].split(","))
        .map((part) => part.split("::").pop()?.trim())
        .filter(Boolean);
      const localImports = [...source.matchAll(/^use\s+([\w:]+)\s*;/gm)]
        .flatMap((m) => m[1].split("::"))
        .filter(Boolean);
      const available = new Set([...imports, ...localImports]);
      const body = source
        .replace(/^use\s+[^;]+;$/gm, "")
        .replace(/\/\/.*$/gm, "");
      const called = new Set([...body.matchAll(CALLED)].map((m) => m[0]));
      for (const name of called) {
        const symbol = name.split("::")[0];
        assert.ok(
          available.has(symbol),
          `${module} uses ${symbol} without importing it`,
        );
      }
      // And nothing imported is dead, which is what `-D warnings` turns fatal.
      for (const symbol of ["anchored_bounds", "anchor_rect", "Rect"]) {
        const used = new RegExp(`\\b${symbol}\\b`).test(body);
        if (imports.includes(symbol) || localImports.includes(symbol)) {
          assert.ok(used, `${module} imports ${symbol} but never uses it`);
        }
      }
    });
  }

  // The guard is only as good as its view of the module, and a call site the
  // regex cannot see is one it cannot check. Pin that the view covers every
  // shape the module uses today: the qualified type call and the two bare
  // helper calls.
  it("sees the qualified and the bare call sites it has to check", () => {
    const body = read(MODULES[0])
      .replace(/^use\s+[^;]+;$/gm, "")
      .replace(/\/\/.*$/gm, "");
    const seen = new Set(
      [...body.matchAll(CALLED)].map((m) => m[0].split("::")[0]),
    );
    assert.deepEqual(
      [...seen].sort(),
      ["Rect", "anchor_rect", "anchored_bounds"],
      "a call shape the regex cannot match is a call shape the guard cannot check",
    );
  });
});

describe("Windows-gated coverage is recorded, not silent", () => {
  // The desktop crate's `cfg(windows)` unit tests are compiled and executed on
  // the Windows runner. The test binary links the whole lib, which reaches
  // `tauri` -> `wry` -> `webview2-com` -> `WebView2Loader.dll`, so the job
  // provisions the Evergreen runtime before running them. While the runtime was
  // missing the process failed to load before libtest could report anything, and
  // the record here said the tests executed nowhere; it now pins the four halves
  // that keep that from silently regressing: the compile step, the runtime
  // provisioning, the two filters that name the executed modules, and the count
  // check that refuses a filter which matched nothing.
  //
  // A compile step that stops covering `cfg(test)` must not pass unnoticed, and
  // dropping the runtime step must fail here rather than turn the run into a
  // loader error nobody reads.
  const windowsJobBody = (() => {
    const lines = read(WINDOWS_JOB_WORKFLOW).split("\n");
    const job = jobBlocks(lines.join("\n")).find(
      (entry) => entry.name === WINDOWS_JOB,
    );
    assert.ok(job, `${WINDOWS_JOB} must exist in the workflow`);
    return { lines, start: job.start, text: job.text };
  })();

  it("compiles the cfg(windows) test modules on a Windows runner", () => {
    assert.match(
      windowsJobBody.text,
      /cargo clippy --locked --all-targets -- -D warnings/,
      "--all-targets is what compiles the `cfg(test)` modules; --lib or --bin " +
        "would leave every Windows-gated unit test unchecked",
    );
    assert.match(
      windowsJobBody.text,
      /working-directory: apps\/desktop\/src-tauri/,
      "the lint must run against the desktop crate, not a pill crate",
    );
  });

  it("runs the standalone WASAPI priority test on Windows", () => {
    assert.match(
      windowsJobBody.text,
      /rustc --edition=2021 --test patches\/cpal-0\.15\.3\/tests\/wasapi_thread_priority_adapter\.rs/,
      "the native priority test must be compiled independently of WebView2",
    );
    assert.match(
      windowsJobBody.text,
      /--list \| grep -Fx 'native_tests::boosts_the_running_thread_and_restores_its_priority: test'/,
      "a zero-test binary must not silently pass",
    );
    assert.match(
      windowsJobBody.text,
      /wasapi-priority-test\.exe" --exact native_tests::boosts_the_running_thread_and_restores_its_priority/,
      "the Windows test must actually execute",
    );
  });

  it("executes them natively, with the runtime provisioned first", () => {
    // Executing through `cargo test` needs the WebView2 runtime, because the
    // test binary links the whole lib. The provisioning step comes before the
    // tests, and either an existing runtime or a completed install is required,
    // so a runner without one fails at the install rather than inside libtest.
    const provision = windowsJobBody.text.indexOf(
      "Provision the WebView2 runtime",
    );
    const runTests = windowsJobBody.text.indexOf(
      "Run the Windows-gated keepalive",
    );
    assert.ok(provision > -1, "the job must provision the WebView2 runtime");
    assert.ok(
      runTests > provision,
      "the runtime must be provisioned before the run",
    );
    assert.match(
      windowsJobBody.text,
      /webview2setup\.exe" \/silent \/install/,
      "the install has to be the silent Evergreen installer",
    );
    assert.match(
      windowsJobBody.text,
      /the WebView2 runtime did not install/,
      "an install that produced no runtime must fail the job",
    );
    for (const filter of ["platform::windows::", "system::dispatch_health::"]) {
      assert.ok(
        windowsJobBody.text.includes(`'${filter}'`),
        `${filter} names a module whose tests execute on Windows; dropping it ` +
          "would leave that module covered by compilation alone again",
      );
    }
    assert.match(
      windowsJobBody.text,
      /test result: ok\\. \[1-9\]\[0-9\]\* passed/,
      "a filter that matched no test must fail the step instead of passing it",
    );
    // The note sits above the job, where a reader of the workflow meets it.
    let above = windowsJobBody.start - 1;
    while (above >= 0 && windowsJobBody.lines[above].trim() === "") above -= 1;
    const note = [];
    while (above >= 0 && /^\s*#/.test(windowsJobBody.lines[above])) {
      note.unshift(windowsJobBody.lines[above]);
      above -= 1;
    }
    assert.match(
      note.join("\n"),
      /WebView2/,
      "the note above the job has to name the runtime it depends on",
    );
    assert.doesNotMatch(
      note.join("\n"),
      /It does not execute those tests/,
      "the old compile-only claim must not survive the step that executes them",
    );
  });

  // The scan used to read a job's runner off its own `runs-on:` line and nothing
  // else, so `runs-on: ${{ matrix.os }}` was invisible: `lint-desktop.yml` and
  // `test-package-rust-transcription.yml` both use it, and both carry a
  // `windows-latest` matrix entry. A `cargo test` added under such a job would
  // have gone unnoticed while this guard kept passing, which is the one way a
  // record like this rots -- silently, in the direction that reassures.
  it("sees a Windows runner that arrives through a matrix", () => {
    const workflow = [
      "jobs:",
      "  build:",
      "    runs-on: ${{ matrix.os }}",
      "    strategy:",
      "      matrix:",
      "        include:",
      "          - label: Linux",
      "            os: ubuntu-22.04",
      "          - label: Windows",
      "            os: windows-latest",
      "    steps:",
      "      - run: cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib",
      "",
    ].join("\n");
    assert.deepEqual(
      windowsRunnerCargoTestsIn(workflow, "synthetic.yml"),
      [
        // The whole step line, `- run:` and all: this record is read by a
        // person deciding whether the note above the job is still true, and a
        // rewritten line would not match what they see in the workflow.
        "synthetic.yml:build: - run: cargo test --locked --manifest-path " +
          "apps/desktop/src-tauri/Cargo.toml --lib",
      ],
      "a Windows runner expressed as a matrix value is still a Windows runner",
    );
  });

  it("resolves a matrix given as a bare list", () => {
    const workflow = [
      "jobs:",
      "  build:",
      "    runs-on: ${{ matrix.os }}",
      "    strategy:",
      "      matrix:",
      "        os: [ubuntu-22.04, windows-latest]",
      "    steps:",
      "      - run: cargo test --locked --working-directory: apps/desktop/src-tauri",
      "",
    ].join("\n");
    assert.equal(
      windowsRunnerCargoTestsIn(workflow, "synthetic.yml").length,
      1,
    );
  });

  it("calls a matrix with no Windows entry a non-Windows job", () => {
    const workflow = [
      "jobs:",
      "  build:",
      "    runs-on: ${{ matrix.os }}",
      "    strategy:",
      "      matrix:",
      "        include:",
      "          - os: ubuntu-22.04",
      "          - os: macos-14",
      "    steps:",
      "      - run: cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml",
      "",
    ].join("\n");
    assert.deepEqual(
      windowsRunnerCargoTestsIn(workflow, "synthetic.yml"),
      [],
      "a matrix with no Windows runner runs nothing on Windows",
    );
  });

  it("ignores a Windows job that tests a crate this record is not about", () => {
    // `lint-desktop.yml` runs the pill crates' tests under its Windows matrix
    // entry. Those are wanted, and the scan has to be scoped to the desktop
    // crate for the guard to be able to resolve that matrix at all -- otherwise
    // fixing the blindness would fail the guard on correct work.
    const workflow = [
      "jobs:",
      "  lint:",
      "    runs-on: ${{ matrix.os }}",
      "    strategy:",
      "      matrix:",
      "        include:",
      "          - os: windows-latest",
      "    steps:",
      "      - run: cargo test --locked --manifest-path packages/rust_windows_pill/Cargo.toml",
      "",
    ].join("\n");
    assert.deepEqual(
      windowsRunnerCargoTestsIn(workflow, "synthetic.yml"),
      [],
      "the pill crates' Windows tests are not the step this record says is absent",
    );
  });

  it("records a runner expression it cannot resolve instead of guessing", () => {
    const before = unresolvedRunnerExpressions.length;
    const workflow = [
      "jobs:",
      "  build:",
      "    runs-on: ${{ needs.setup.outputs.os }}",
      "    steps:",
      "      - run: cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml",
      "",
    ].join("\n");
    assert.deepEqual(windowsRunnerCargoTestsIn(workflow, "synthetic.yml"), []);
    assert.ok(
      unresolvedRunnerExpressions.length > before,
      "a runner fed by a `needs` output must be visible to a reader, not silently " +
        "counted as a non-Windows job",
    );
  });

  it("runs the desktop crate's Windows tests in that job and nowhere else", () => {
    // The executed coverage is one record: the gated job's two filters. A
    // second `cargo test` against this crate on any Windows runner would be a
    // different claim about where the tests run, so it fails here and the reader
    // decides whether it belongs.
    const elsewhere = windowsRunnerCargoTests(`${repoRoot}/.github/workflows`);
    assert.deepEqual(
      elsewhere,
      [
        "test-desktop-unit.yml:rust-windows-gated: cargo test --locked " +
          '--manifest-path apps/desktop/src-tauri/Cargo.toml --lib -- "$filter" ' +
          '>"$log" 2>&1',
      ],
      "the only Windows `cargo test` against the desktop crate is the gated " +
        "job's filtered run; anything else has to be recorded here on purpose",
    );
  });

  // The three above are about the splitter reading the wrong jobs. These three
  // are about it reading none at all, which is worse: a scan that returns only
  // what it managed to parse reports "no Windows `cargo test` anywhere" just as
  // confidently over a file it never opened.
  it("refuses a workflow whose jobs key this splitter cannot read", () => {
    // `jobs: &anchor`, `jobs: # comment` and `jobs: {}` are all valid YAML and
    // valid Actions, and `/^jobs:\s*$/` matches none of them. Refusing the scan
    // is the fix rather than widening the pattern, because a wider pattern is
    // one more shape to get wrong and it fails the same silent way.
    const workflow = [
      "jobs: &windows",
      "  build:",
      "    runs-on: windows-2022",
      "    steps:",
      "      - run: cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml",
      "",
    ].join("\n");
    assert.throws(
      () => windowsRunnerCargoTestsIn(workflow, "synthetic.yml"),
      /no job this scan could read/,
      "a `jobs:` key this splitter cannot read must fail the scan, not empty it",
    );
  });

  it("the directory walk refuses a workflow it cannot read", () => {
    // The gap was in this walk rather than in the single-workflow scan: it
    // collects from every file and asserts nothing about any of them, so one
    // unreadable file counted as a file with no Windows jobs in it.
    const dir = mkdtempSync(join(tmpdir(), "windows-tauri-imports-"));
    try {
      writeFileSync(
        join(dir, "anchored.yml"),
        [
          "jobs: &windows",
          "  build:",
          "    runs-on: windows-2022",
          "    steps:",
          "      - run: cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml",
          "",
        ].join("\n"),
      );
      assert.throws(
        () => windowsRunnerCargoTests(dir),
        /anchored\.yml/,
        "the walk has to name the file it could not read, not skip it",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a job out of every workflow in this tree", () => {
    // Every workflow here carries a plain `jobs:`, which is the only reason the
    // walk above has anything to scan at all. Pinned so the day one stops being
    // readable the failure names that file, instead of surfacing later as a
    // guard that quietly stopped guarding.
    const workflowDir = ".github/workflows";
    const files = readdirSync(resolve(repoRoot, workflowDir)).filter((file) =>
      /\.ya?ml$/.test(file),
    );
    assert.ok(files.length > 0, "there must be workflows to scan");
    for (const file of files) {
      assert.ok(
        jobBlocks(read(`${workflowDir}/${file}`)).length > 0,
        `${file} has no job this splitter can read, so the Windows scan cannot ` +
          "see it at all",
      );
    }
  });
});

// The two guards above read a job body through one splitter between them, and
// these are the rules it has to hold. Each one is a rule the two hand-rolled
// splitters disagreed about, and neither disagreement was visible in this
// repository: every workflow here triggers on `push` and none carries a
// top-level key after `jobs:`, so both wrong answers were the right answer for
// every file in the tree. That is the shape of a bug that ships.
describe("the job splitter both guards share", () => {
  it("does not read a trigger's own keys as jobs", () => {
    // `on:`'s children are two-space keys too. Reading from the top of the file
    // rather than from `jobs:` collects `push`, `pull_request` and
    // `workflow_dispatch` as jobs -- which is what it did for all nine
    // workflows here, and only stayed harmless because an event block has no
    // `runs-on:` for the resolver to misread.
    const workflow = [
      "on:",
      "  push:",
      "    paths:",
      "      - scripts/ci/anything.test.mjs",
      "  workflow_dispatch:",
      "permissions: {}",
      "jobs:",
      "  build:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo hi",
      "",
    ].join("\n");
    assert.deepEqual(
      jobBlocks(workflow).map((job) => job.name),
      ["build"],
      "only a key under `jobs:` is a job",
    );
  });

  it("ends a job at a top-level key that follows jobs:", () => {
    // A top-level `env:` after `jobs:` is legal, and GitHub documents `env:` as
    // a top-level key. Swallowing it into the last job's body puts text in a job
    // block that the job never declared, which is the direction that reassures:
    // a `cargo test` or a `runs-on:` in a top-level block would be read as
    // belonging to the job above it.
    const workflow = [
      "permissions: {}",
      "jobs:",
      "  build:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo hi",
      "env:",
      "  NOT_A_JOB_STEP: true",
      "",
    ].join("\n");
    const jobs = jobBlocks(workflow);
    assert.deepEqual(
      jobs.map((job) => job.name),
      ["build"],
    );
    assert.doesNotMatch(
      jobs[0].text,
      /NOT_A_JOB_STEP/,
      "a top-level key after `jobs:` is not part of the last job's body",
    );
  });

  it("keeps the line a job starts on, so a caller can read what sits above it", () => {
    // `windowsJobBody` reads the comment above `rust-windows-gated` by walking up
    // from the job's first line, so `start` has to be the index in the whole
    // file rather than an offset into the jobs section.
    const workflow = [
      "permissions: {}",
      "jobs:",
      "  first:",
      "    runs-on: ubuntu-latest",
      "  second:",
      "    runs-on: windows-2022",
      "",
    ].join("\n");
    assert.deepEqual(
      jobBlocks(workflow).map((job) => job.start),
      [2, 4],
    );
    assert.equal(jobBlocks(workflow)[0].lines[0], "  first:");
  });
});

describe("macOS-gated coverage is recorded, not silent", () => {
  // This block used to assert that a dedicated `rust-macos-gated` job existed,
  // and it did -- because an audit told me `platform/macos/` was "compiled but
  // never linted". That was wrong, and a reviewer caught it. `lint-desktop.yml`
  // has a matrix that includes `os: macos-14`, its "Lint Rust" step has no `if:`
  // guard, and it runs `cargo clippy --locked -- -D warnings` with
  // `working-directory: apps/desktop/src-tauri`. So the directory was linted on a
  // macOS runner the whole time. What I had actually read was line 101 of that
  // same file, which lints `packages/rust_macos_pill` -- a different crate.
  //
  // The job I added on top was therefore a duplicate of two existing gates:
  // `--all-targets` is equivalent to a plain clippy for this crate, because
  // `src-tauri`'s Cargo.toml declares no `[[bench]]`, no `[[example]]` and no
  // `[[test]]` target, so there is nothing for the extra flag to add; and
  // `Check Rust formatting` in the same workflow already loops
  // `apps/desktop/src-tauri`, so the `fmt` step was an exact copy. A full macOS
  // runner and cargo cache spent to run the same two commands twice is not a
  // gate, it is a bill.
  //
  // So the invariant worth pinning is the real one, and it is the one a
  // "consolidate the lint jobs" or "trim the slow matrix" refactor would break:
  // macOS lint coverage of the desktop crate exists ONLY as a matrix entry. Drop
  // the macOS entry from that matrix and `cfg(target_os = "macos")` silently
  // stops being linted anywhere, with no job left to notice the absence. The
  // image label itself is matched generically because GitHub retires runner
  // images (macos-14 left service in November 2026) and the matrix has to be
  // able to move without losing this guard. That is the failure this file is
  // for.
  const LINT_WORKFLOW = ".github/workflows/lint-desktop.yml";
  const lintText = read(LINT_WORKFLOW);

  it("keeps a macOS runner in the lint matrix", () => {
    assert.match(
      lintText,
      /os: macos-\d+/,
      "`lint-desktop.yml` must keep a macOS entry in its matrix: that entry is " +
        'the ONLY thing that lints `cfg(target_os = "macos")`, since Linux ' +
        "clippy exits 0 without compiling it",
    );
  });

  it("lints the desktop crate on every matrix entry, macOS included", () => {
    const step = stepBlock(lintText, "Lint Rust");
    assert.ok(step, "`lint-desktop.yml` must keep a `Lint Rust` step");
    // No `if:` is the load-bearing part. A guard such as
    // `if: matrix.os == 'ubuntu-22.04'` would leave the macOS half compiled but
    // unlinted while this file still passed.
    assert.doesNotMatch(
      step,
      /^\s*if:/m,
      "the `Lint Rust` step must not be OS-guarded: it is the only lint of " +
        "`apps/desktop/src-tauri` on macOS, and a guard would silently " +
        "uncover `platform/macos/` again",
    );
    assert.match(
      step,
      /working-directory: apps\/desktop\/src-tauri/,
      "the step must run against the desktop crate -- the one holding " +
        "`platform/macos/` -- and not only the standalone pill crates",
    );
    assert.match(
      step,
      /cargo clippy .*--locked.* -D warnings/,
      "the step must deny warnings, since the defect this exists to catch " +
        "(`clippy::needless_borrow` from commit 849b979f) is a warning",
    );
  });

  it("reads a wrapped clippy command as one command", () => {
    const wrapped = [
      "      - name: Lint desktop",
      "        run: |",
      "          cargo clippy \\",
      "            --all-targets \\",
      "            --locked -- -D warnings",
    ].join("\n");
    const commands = clippyCommands(wrapped);
    assert.equal(commands.length, 1, "one wrapped command, not three lines");
    assert.match(commands[0], /--all-targets/);
    assert.doesNotMatch(commands[0], /--manifest-path/);
  });

  it("keeps formatting checked for the desktop crate", () => {
    // The macOS job's `fmt` step was removed as an exact duplicate of this, so
    // this is now the only thing asserting `src-tauri` formatting.
    assert.match(
      read(WINDOWS_JOB_WORKFLOW),
      /Check Rust[\s\S]*?apps\/desktop\/src-tauri/,
      "`Check Rust formatting` must keep covering `apps/desktop/src-tauri`",
    );
  });

  it("keeps the Windows job, which is the only --all-targets authority", () => {
    // The Windows record above already asserts its own job exists. This is the
    // other direction: `lint-desktop.yml` lints the desktop crate without
    // `--all-targets` on every platform, and passes the flag only for the three
    // native pill crates. The Windows job is therefore the only authority for the
    // desktop crate's test and bench code, and dropping it would remove that.
    const windowsJob = jobBlocks(read(WINDOWS_JOB_WORKFLOW)).find(
      (entry) => entry.name === WINDOWS_JOB,
    );
    assert.ok(windowsJob, `${WINDOWS_JOB} must exist in the workflow`);
    assert.match(
      windowsJob.text,
      /runs-on: windows-2022/,
      `${WINDOWS_JOB} must stay on a Windows runner`,
    );
    assert.match(
      windowsJob.text,
      /cargo clippy .*--all-targets.* -D warnings/,
      `${WINDOWS_JOB} must keep --all-targets: \`lint-desktop.yml\` lints the ` +
        "desktop crate without that flag on every platform, so this job is the " +
        "only authority for the crate's test and bench code",
    );
    // The rationale above is checkable, so check it. Every `--all-targets` clippy
    // line in `lint-desktop.yml` must name a native pill crate; the desktop crate's
    // own clippy line must stay flag-free. If the workflow starts covering the
    // desktop crate, this assertion fails and the comment above is re-derived
    // rather than left stating a property that no longer holds.
    const lintLines = clippyCommands(
      read(".github/workflows/lint-desktop.yml"),
    );
    const desktopLint = lintLines.filter(
      (line) => !/--manifest-path/.test(line),
    );
    assert.ok(
      desktopLint.length > 0,
      "`lint-desktop.yml` must keep a clippy run for the desktop crate itself",
    );
    for (const line of desktopLint) {
      assert.doesNotMatch(
        line,
        /--all-targets/,
        "`lint-desktop.yml` must leave --all-targets to the pill manifests, " +
          `because the Windows job is the desktop crate's only coverage there: ${line.trim()}`,
      );
    }
    for (const line of lintLines.filter((entry) =>
      /--all-targets/.test(entry),
    )) {
      assert.match(
        line,
        /--manifest-path packages\/rust_/,
        "`--all-targets` in `lint-desktop.yml` must stay scoped to a native pill crate",
      );
    }
  });
});
