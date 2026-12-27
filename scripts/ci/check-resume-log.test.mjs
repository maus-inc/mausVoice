// Tests for the resume-log checker. The Windows procedures need hardware, so
// this checker is what decides their outcome, which makes a checker that always
// says ok worse than none: each rule is tested with a log that should fail it,
// and the clean log is asserted to pass every rule at once.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

import { checkResumeLog, parseResumeLog } from "../verify/check-resume-log.mjs";

const line = (target, message) =>
  `[2026-12-26][10:00:00][INFO][${target}] ${message}`;

const episode = ({
  number = 1,
  signals = "apm_resume",
  status = "recovered",
  steps = "keyboard=ok, audio=skipped, pill=skipped",
  duration = 693,
} = {}) =>
  [
    line(
      "lifecycle",
      `lifecycle: resume episode ${number} starting (${signals})`,
    ),
    line(
      "lifecycle",
      `lifecycle: keyboard recovered in 640ms: restarted, health healthy_grab`,
    ),
    line("lifecycle", `lifecycle: audio skipped: no capture stream is held`),
    line(
      "lifecycle",
      `lifecycle: pill skipped: the pill process is still running`,
    ),
    line(
      "lifecycle",
      `lifecycle: resume episode ${number} (${signals}) ${status} in ${duration}ms: ${steps}`,
    ),
  ].join("\n");

test("a clean episode passes, and its steps and signals are read out", () => {
  const parsed = parseResumeLog(episode({ signals: "apm_resume,display_on" }));
  const result = checkResumeLog(parsed);

  assert.equal(result.ok, true, JSON.stringify(result.problems));
  assert.equal(result.episodes.length, 1);
  assert.deepEqual(result.episodes[0].summary.signals, [
    "apm_resume",
    "display_on",
  ]);
  assert.deepEqual(result.episodes[0].summary.steps, [
    "keyboard=ok",
    "audio=skipped",
    "pill=skipped",
  ]);
  assert.equal(result.episodes[0].steps.length, 3);
});

test("an episode that started and never reported fails", () => {
  const text = [
    line("lifecycle", "lifecycle: resume episode 1 starting (apm_resume)"),
    line("lifecycle", "lifecycle: keyboard recovered in 640ms: restarted"),
  ].join("\n");

  const result = checkResumeLog(parseResumeLog(text));

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => problem.rule),
    ["episode-without-summary"],
  );
});

test("a summary with no start line does not count as an episode", () => {
  const text = line(
    "lifecycle",
    "lifecycle: resume episode 1 (apm_resume) recovered in 693ms: keyboard=ok, audio=skipped, pill=skipped",
  );

  const result = checkResumeLog(parseResumeLog(text), { expectedEpisodes: 1 });

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => problem.rule),
    ["episode-count"],
  );
});

test("episode numbers have to run from one without gaps", () => {
  const text = [episode({ number: 1 }), episode({ number: 3 })].join("\n");

  const result = checkResumeLog(parseResumeLog(text));

  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some(
      (problem) => problem.rule === "episode-numbers-not-dense",
    ),
    JSON.stringify(result.problems),
  );
});

test("an unexpected episode count fails the scenario that states one", () => {
  const text = [episode({ number: 1 }), episode({ number: 2 })].join("\n");

  assert.equal(
    checkResumeLog(parseResumeLog(text), { expectedEpisodes: 2 }).ok,
    true,
  );

  const result = checkResumeLog(parseResumeLog(text), { expectedEpisodes: 10 });
  assert.equal(result.ok, false);
  assert.equal(result.problems[0].rule, "episode-count");
});

test("a recovered pill needs the restart line that proves it was replaced", () => {
  const withoutRestart = episode({
    steps: "keyboard=ok, audio=skipped, pill=ok",
  });
  const failed = checkResumeLog(parseResumeLog(withoutRestart));

  assert.equal(failed.ok, false);
  assert.deepEqual(
    failed.problems.map((problem) => problem.rule),
    ["pill-ok-without-restart"],
  );

  const withRestart = [
    line("lifecycle", "lifecycle: resume episode 1 starting (apm_resume)"),
    line("lifecycle", "lifecycle: keyboard recovered in 640ms: restarted"),
    line("lifecycle", "lifecycle: audio skipped: no capture stream is held"),
    line(
      "pill_process",
      "Native pill overlay restarted after its process exited (spawned in 0.2s, ready in 0.5s)",
    ),
    line(
      "lifecycle",
      "lifecycle: pill recovered in 500ms: the process had exited and was replaced",
    ),
    line(
      "lifecycle",
      "lifecycle: resume episode 1 (apm_resume) recovered in 900ms: keyboard=ok, audio=skipped, pill=ok",
    ),
  ].join("\n");

  assert.equal(checkResumeLog(parseResumeLog(withRestart)).ok, true);
});

test("the restart line from another episode does not excuse a pill=ok", () => {
  const first = [
    line("lifecycle", "lifecycle: resume episode 1 starting (apm_resume)"),
    line(
      "pill_process",
      "Native pill overlay restarted after its process exited (spawned in 0.2s, ready in 0.5s)",
    ),
    line(
      "lifecycle",
      "lifecycle: resume episode 1 (apm_resume) recovered in 900ms: keyboard=ok, audio=ok, pill=ok",
    ),
  ].join("\n");
  const second = [
    line("lifecycle", "lifecycle: resume episode 2 starting (session_unlock)"),
    line(
      "lifecycle",
      "lifecycle: resume episode 2 (session_unlock) recovered in 300ms: keyboard=ok, audio=ok, pill=ok",
    ),
  ].join("\n");

  const result = checkResumeLog(parseResumeLog(`${first}\n${second}`));

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => [problem.rule, problem.episode]),
    [["pill-ok-without-restart", 2]],
  );
});

test("a device that went missing during the suspend has to be named", () => {
  const text = [
    line("lifecycle", "lifecycle: resume episode 1 starting (apm_resume)"),
    line(
      "lifecycle",
      "lifecycle: audio did not recover in 8ms: no input device",
    ),
    line(
      "lifecycle",
      "lifecycle: resume episode 1 (apm_resume) degraded in 900ms: keyboard=ok, audio=failed, pill=skipped",
    ),
  ].join("\n");

  const result = checkResumeLog(parseResumeLog(text), { allowDegraded: true });

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => problem.rule),
    ["audio-device-failure-without-warning"],
  );

  const withWarning = [
    line("lifecycle", "lifecycle: resume episode 1 starting (apm_resume)"),
    line(
      "audio",
      'the selected input device "USB Microphone" is not present on host Windows',
    ),
    line(
      "lifecycle",
      "lifecycle: audio did not recover in 8ms: no input device",
    ),
    line(
      "lifecycle",
      "lifecycle: resume episode 1 (apm_resume) degraded in 900ms: keyboard=ok, audio=failed, pill=skipped",
    ),
  ].join("\n");

  assert.equal(
    checkResumeLog(parseResumeLog(withWarning), { allowDegraded: true }).ok,
    true,
  );
});

test("a degraded episode fails unless the scenario expects it", () => {
  const text = episode({
    status: "degraded",
    steps: "keyboard=ok, audio=failed, pill=skipped",
  });

  const strict = checkResumeLog(parseResumeLog(text));
  assert.equal(strict.ok, false);
  assert.deepEqual(
    strict.problems.map((problem) => problem.rule),
    ["degraded-episode"],
  );

  assert.equal(
    checkResumeLog(parseResumeLog(text), { allowDegraded: true }).ok,
    true,
  );
});

test("a second keyboard recovery needs the unlock re-check line", () => {
  const withoutRecheck = [
    line("lifecycle", "lifecycle: resume episode 1 starting (apm_resume)"),
    line("lifecycle", "lifecycle: keyboard recovered in 640ms: restarted"),
    line("lifecycle", "lifecycle: keyboard recovered in 300ms: restarted"),
    line(
      "lifecycle",
      "lifecycle: resume episode 1 (apm_resume) recovered in 900ms: keyboard=ok, audio=skipped, pill=skipped",
    ),
  ].join("\n");

  const failed = checkResumeLog(parseResumeLog(withoutRecheck));
  assert.equal(failed.ok, false);
  assert.deepEqual(
    failed.problems.map((problem) => problem.rule),
    ["second-keyboard-without-recheck"],
  );

  const withRecheck = withoutRecheck.replace(
    line("lifecycle", "lifecycle: keyboard recovered in 300ms: restarted"),
    [
      line(
        "lifecycle",
        "lifecycle: a session unlock arrived after the keyboard step; asking the hook again",
      ),
      line("lifecycle", "lifecycle: keyboard recovered in 300ms: restarted"),
    ].join("\n"),
  );

  assert.equal(checkResumeLog(parseResumeLog(withRecheck)).ok, true);
});

test("a step status the coordinator never writes is rejected", () => {
  const text = episode({
    steps: "keyboard=healthy, audio=skipped, pill=skipped",
  });

  const result = checkResumeLog(parseResumeLog(text));

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => problem.rule),
    ["unknown-step-status"],
  );
});

test("a log with no episode is not a pass for a scenario that expects one", () => {
  const text = [
    line("lifecycle", "lifecycle: WM_POWERBROADCAST resume (event=18)"),
    line("lifecycle", "lifecycle: apm_resume reported"),
  ].join("\n");

  const result = checkResumeLog(parseResumeLog(text), { expectedEpisodes: 1 });

  assert.equal(result.ok, false);
  assert.equal(result.problems[0].rule, "episode-count");
});

test("two episodes for one wake with a proven hook are a failure", () => {
  const text = [episode({ number: 1 }), episode({ number: 2 })].join("\n");

  const result = checkResumeLog(parseResumeLog(text), { expectedEpisodes: 1 });

  assert.equal(result.ok, false);
  assert.equal(result.problems[0].rule, "episode-count");
});

test("the unlock re-check after the last keyboard attempt does not excuse it", () => {
  const text = [
    line("lifecycle", "lifecycle: resume episode 1 starting (apm_resume)"),
    line("lifecycle", "lifecycle: keyboard recovered in 640ms: restarted"),
    line("lifecycle", "lifecycle: keyboard recovered in 300ms: restarted"),
    line(
      "lifecycle",
      "lifecycle: a session unlock arrived after the keyboard step; asking the hook again",
    ),
    line(
      "lifecycle",
      "lifecycle: resume episode 1 (apm_resume) recovered in 900ms: keyboard=ok, audio=skipped, pill=skipped",
    ),
  ].join("\n");

  const result = checkResumeLog(parseResumeLog(text));

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => problem.rule),
    ["second-keyboard-without-recheck"],
  );
});

test("a pill restart line after the pill step does not excuse a pill=ok", () => {
  const text = [
    line("lifecycle", "lifecycle: resume episode 1 starting (apm_resume)"),
    line(
      "lifecycle",
      "lifecycle: pill recovered in 120ms: the process had exited",
    ),
    line(
      "pill_process",
      "Native pill overlay restarted after its process exited (spawned in 0.2s)",
    ),
    line(
      "lifecycle",
      "lifecycle: resume episode 1 (apm_resume) recovered in 900ms: keyboard=ok, audio=skipped, pill=ok",
    ),
  ].join("\n");

  const result = checkResumeLog(parseResumeLog(text));

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => problem.rule),
    ["pill-ok-without-restart"],
  );
});

test("a device warning logged after the audio step does not excuse the failure", () => {
  const text = [
    line("lifecycle", "lifecycle: resume episode 1 starting (apm_resume)"),
    line(
      "lifecycle",
      "lifecycle: audio did not recover in 8ms: no input device",
    ),
    line(
      "audio",
      'the selected input device "USB Microphone" is not present on host Windows',
    ),
    line(
      "lifecycle",
      "lifecycle: resume episode 1 (apm_resume) degraded in 900ms: keyboard=ok, audio=failed, pill=skipped",
    ),
  ].join("\n");

  const result = checkResumeLog(parseResumeLog(text), { allowDegraded: true });

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => problem.rule),
    ["audio-device-failure-without-warning"],
  );
});

test("a step the scenario expects has to be reported by some episode", () => {
  const text = episode({ steps: "keyboard=ok, audio=skipped, pill=skipped" });

  const missing = checkResumeLog(parseResumeLog(text), {
    expectedSteps: ["audio=failed"],
  });
  assert.equal(missing.ok, false);
  assert.deepEqual(
    missing.problems.map((problem) => problem.rule),
    ["expected-step-missing"],
  );

  const present = checkResumeLog(parseResumeLog(text), {
    expectedSteps: ["audio=skipped"],
  });
  assert.equal(present.ok, true);
});

test("the checker runs when its own path contains a space", () => {
  const dir = mkdtempSync(join(tmpdir(), "resume log "));
  const copy = join(dir, "check resume log.mjs");
  copyFileSync(
    new URL("../verify/check-resume-log.mjs", import.meta.url),
    copy,
  );
  const log = join(dir, "resume.log");
  writeFileSync(log, episode());

  try {
    const output = execFileSync(process.execPath, [copy, log], {
      encoding: "utf8",
    });
    assert.match(output, /resume log ok \(1 episodes\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a scenario that expects no episode passes only on a log with none", () => {
  const empty = [
    line("lifecycle", "lifecycle: WM_POWERBROADCAST resume (event=18)"),
  ].join("\n");

  assert.equal(
    checkResumeLog(parseResumeLog(empty), { expectedEpisodes: 0 }).ok,
    true,
  );

  const oneEpisode = checkResumeLog(parseResumeLog(episode()), {
    expectedEpisodes: 0,
  });
  assert.equal(oneEpisode.ok, false);
  assert.deepEqual(
    oneEpisode.problems.map((problem) => problem.rule),
    ["episode-count"],
  );
});

const CHECKER_URL = new URL("../verify/check-resume-log.mjs", import.meta.url);

const runChecker = (args, url = CHECKER_URL) =>
  spawnSync(process.execPath, [fileURLToPath(url), ...args], {
    encoding: "utf8",
  });

test("a trailing --expect-step is rejected instead of ignored", () => {
  const log = join(mkdtempSync(join(tmpdir(), "resume-expect-")), "resume.log");
  writeFileSync(log, episode());

  try {
    for (const args of [
      [log, "--expect-step"],
      [log, "--expect-step", ""],
      [log, "--expect-step", "audio=skipped", "--expect-step"],
    ]) {
      const run = runChecker(args);
      assert.equal(run.status, 2, `for ${JSON.stringify(args.slice(1))}`);
      assert.match(run.stderr, /--expect-step needs a value/);
    }

    const repeated = runChecker([
      log,
      "--expect-step",
      "audio=skipped",
      "--expect-step",
      "pill=skipped",
    ]);
    assert.equal(repeated.status, 0);
    assert.match(repeated.stdout, /resume log ok/);
  } finally {
    rmSync(join(log, ".."), { recursive: true, force: true });
  }
});

test("the helper runs a checker whose path needs encoding", () => {
  const dir = mkdtempSync(join(tmpdir(), "resume url "));
  const copy = join(dir, "check resume log.mjs");
  copyFileSync(fileURLToPath(CHECKER_URL), copy);
  const log = join(dir, "resume.log");
  writeFileSync(log, episode());

  try {
    const run = runChecker([log], pathToFileURL(copy));
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /resume log ok/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
