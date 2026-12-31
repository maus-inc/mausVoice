// Tests for the resume-log checker. The Windows procedures need hardware, so
// this checker is what decides their outcome, which makes a checker that always
// says ok worse than none: each rule is tested with a log that should fail it,
// and the clean log is asserted to pass every rule at once.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

import { checkResumeLog, parseResumeLog } from "../verify/check-resume-log.mjs";

const line = (target, message) =>
  `[2026-12-26][10:00:00][INFO][${target}] ${message}`;

const audioLine = (steps, detail) => {
  if (steps.includes("audio=ok"))
    return `lifecycle: audio recovered in 120ms: ${detail}`;
  if (steps.includes("audio=failed")) {
    return `lifecycle: audio did not recover in 120ms: ${detail}`;
  }
  return `lifecycle: audio skipped: ${detail}`;
};

const episode = ({
  number = 1,
  signals = "apm_resume",
  status,
  steps = "keyboard=ok, audio=skipped, pill=skipped",
  duration = 693,
  audioDetail = "no capture stream is held",
  deviceWarning = false,
} = {}) => {
  const derivedStatus = steps.includes("=failed") ? "degraded" : "recovered";
  return [
    line(
      "lifecycle",
      `lifecycle: resume episode ${number} starting (${signals})`,
    ),
    line(
      "lifecycle",
      `lifecycle: keyboard recovered in 640ms: restarted, health healthy_grab`,
    ),
    ...(deviceWarning
      ? [
          line(
            "lifecycle",
            `lifecycle: the selected input device "Studio Mic" is not present on host`,
          ),
        ]
      : []),
    line("lifecycle", audioLine(steps, audioDetail)),
    line(
      "lifecycle",
      `lifecycle: pill skipped: the pill process is still running`,
    ),
    line(
      "lifecycle",
      `lifecycle: resume episode ${number} (${signals}) ${status ?? derivedStatus} in ${duration}ms: ${steps}`,
    ),
  ].join("\n");
};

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

test("a log that holds no episode fails when no count was asked for", () => {
  // The bare form asks "is this log good". A log that lost its lines, or a
  // launch where the feature never ran, must not read as a pass.
  for (const text of ["", line("lifecycle", "nothing resumed here")]) {
    const result = checkResumeLog(parseResumeLog(text));

    assert.equal(result.ok, false);
    assert.deepEqual(
      result.problems.map((problem) => problem.rule),
      ["no-episodes"],
    );
  }
});

test("a log that holds no episode passes when zero is the expectation", () => {
  // `no-sleep` proves a display blink starts no episode, so it asks for zero.
  const result = checkResumeLog(
    parseResumeLog(line("lifecycle", "nothing resumed here")),
    { expectedEpisodes: 0 },
  );

  assert.equal(result.ok, true, JSON.stringify(result.problems));
});

test("the log grammar the script documents parses as one episode", () => {
  // The header comment is what a reader builds a fixture from, and it once put
  // the signal list before `starting`, which parses to zero episodes.
  const source = readFileSync(
    fileURLToPath(new URL("../verify/check-resume-log.mjs", import.meta.url)),
    "utf8",
  );
  const documented = source
    .split("\n")
    .filter((text) => text.startsWith("//   lifecycle: "))
    .map((text) => line("lifecycle", text.slice("//   ".length)));

  assert.ok(documented.length >= 5, "the header comment lost its log grammar");
  const parsed = parseResumeLog(documented.join("\n"));

  assert.equal(parsed.episodes.length, 1);
  assert.equal(parsed.episodes[0].steps.length, 3);
  assert.equal(parsed.episodes[0].summary.status, "recovered");
  assert.deepEqual(
    parsed.outside,
    [],
    "a documented line belongs to no episode, so the comment and the parser disagree",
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
    ["failed-step-without-degraded"],
  );

  assert.equal(
    checkResumeLog(parseResumeLog(text), { allowDegraded: true }).ok,
    true,
  );
});

test("a recovered summary that hides a failed step still fails", () => {
  // The summary line is what the coordinator writes, so a `recovered` status
  // with a failed step is an inconsistent record rather than a healthy resume.
  const text = episode({
    status: "recovered",
    steps: "keyboard=ok, audio=failed, pill=skipped",
  });

  const strict = checkResumeLog(parseResumeLog(text));
  assert.equal(strict.ok, false);
  assert.deepEqual(
    strict.problems.map((problem) => problem.rule),
    ["failed-step-without-degraded"],
  );

  assert.equal(
    checkResumeLog(parseResumeLog(text), { allowDegraded: true }).ok,
    true,
  );
});

test("a degraded summary with no failed step is still rejected", () => {
  const text = episode({ status: "degraded" });

  assert.deepEqual(
    checkResumeLog(parseResumeLog(text)).problems.map((p) => p.rule),
    ["degraded-episode"],
  );
});

test("a summary with one status repeated is rejected", () => {
  // The coordinator writes exactly one status per subsystem, so a duplicated
  // status is a fabricated or corrupted summary, and the checker is the
  // verdict on the hardware run.
  const text = episode({
    steps: "keyboard=ok, keyboard=ok, audio=skipped, pill=skipped",
  });

  assert.deepEqual(
    checkResumeLog(parseResumeLog(text)).problems.map((p) => p.rule),
    ["summary-status-count"],
  );
});

test("a summary that omits a subsystem is rejected", () => {
  const text = episode({ steps: "keyboard=ok, audio=skipped" });

  assert.deepEqual(
    checkResumeLog(parseResumeLog(text)).problems.map((p) => p.rule),
    ["summary-status-count"],
  );
});

test("a clean summary reports exactly one status per subsystem", () => {
  const text = episode({
    steps: "keyboard=ok, audio=ok, pill=skipped",
  });

  assert.equal(checkResumeLog(parseResumeLog(text)).ok, true);
});

const keyboardEpisode = (count) => {
  const attempts = Array.from({ length: count }, (_, index) =>
    line(
      "lifecycle",
      `lifecycle: keyboard recovered in ${600 + index}ms: restarted, health healthy_grab`,
    ),
  );
  const lines = [
    line("lifecycle", "lifecycle: resume episode 1 starting (apm_resume)"),
  ];
  attempts.forEach((attempt, index) => {
    if (index > 0) {
      lines.push(
        line(
          "lifecycle",
          "lifecycle: a session unlock arrived after the keyboard step; asking the hook again",
        ),
      );
    }
    lines.push(attempt);
  });
  lines.push(
    line("lifecycle", "lifecycle: audio skipped: no capture stream is held"),
    line(
      "lifecycle",
      "lifecycle: resume episode 1 (apm_resume) recovered in 900ms: keyboard=ok, audio=skipped, pill=skipped",
    ),
  );
  return lines.join("\n");
};

test("three keyboard recoveries pass, because the coordinator re-checks twice", () => {
  // One attempt plus two re-checks is what a session that locks twice inside one
  // episode produces, and the coordinator allows exactly that.
  const result = checkResumeLog(parseResumeLog(keyboardEpisode(3)));
  assert.equal(result.ok, true);
});

test("more than three keyboard recoveries fail the episode", () => {
  const result = checkResumeLog(parseResumeLog(keyboardEpisode(4)));
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => problem.rule),
    ["too-many-keyboard-recoveries"],
  );
});

test("an unsupported option fails instead of being ignored", () => {
  const dir = mkdtempSync(join(tmpdir(), "resume-options-"));
  const logPath = join(dir, "log.txt");
  writeFileSync(
    logPath,
    `${episode({ steps: "keyboard=ok, audio=skipped, pill=skipped" })}\n`,
  );

  const equals = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../verify/check-resume-log.mjs", import.meta.url)),
      logPath,
      "--expect-episodes=10",
    ],
    { encoding: "utf8" },
  );
  assert.equal(equals.status, 2);
  assert.match(equals.stderr, /--expect-episodes takes its value/);

  const unknown = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../verify/check-resume-log.mjs", import.meta.url)),
      logPath,
      "--expect-episode",
    ],
    { encoding: "utf8" },
  );
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /is not an option this checker takes/);

  const documented = execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL("../verify/check-resume-log.mjs", import.meta.url)),
      "--expect-episodes",
      "1",
      logPath,
    ],
    { encoding: "utf8" },
  );
  assert.match(documented, /resume log ok/);

  // An empty value is not a count. `Number("")` is zero, so without the blank
  // check this would quietly accept a log that holds no episode at all.
  for (const blank of ["", "   "]) {
    const empty = spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL("../verify/check-resume-log.mjs", import.meta.url),
        ),
        "--expect-episodes",
        blank,
        logPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(
      empty.status,
      2,
      `an empty count (${JSON.stringify(blank)}) is a usage error`,
    );
    assert.match(empty.stderr, /--expect-episodes needs a whole number/);
  }

  const zero = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../verify/check-resume-log.mjs", import.meta.url)),
      "--expect-episodes",
      "0",
      logPath,
    ],
    { encoding: "utf8" },
  );
  assert.equal(
    zero.status,
    1,
    "an explicit zero still runs the check and fails the one-episode log",
  );
  assert.match(
    zero.stdout,
    /episode-count: 1 episodes ran, and the scenario expects 0/,
  );

  rmSync(dir, { recursive: true, force: true });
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

const withLog = (text, run) => {
  const dir = mkdtempSync(join(tmpdir(), "resume-scenario-"));
  const log = join(dir, "resume.log");
  writeFileSync(log, text);
  try {
    return run(log, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("a named scenario applies the flags the manifest records", () => {
  const tenCycles = Array.from({ length: 10 }, (_, index) =>
    episode({ number: index + 1 }),
  ).join("\n");

  withLog(episode(), (log) => {
    const one = runChecker([log, "--scenario", "sleep-resume"]);
    assert.equal(one.status, 0, one.stderr);
    assert.match(one.stdout, /resume log ok/);

    const short = runChecker([log, "--scenario", "repeated-cycles"]);
    assert.equal(short.status, 1, short.stdout);
    assert.match(short.stdout, /FAIL episode-count/);
  });

  withLog(tenCycles, (log) => {
    const ten = runChecker([log, "--scenario", "repeated-cycles"]);
    assert.equal(ten.status, 0, ten.stderr);
    assert.match(ten.stdout, /resume log ok \(10 episodes\)/);
  });
});

test("a scenario that expects a failed audio step rejects one that worked", () => {
  const recovered = episode({ steps: "keyboard=ok, audio=ok, pill=skipped" });

  withLog(recovered, (log) => {
    const run = runChecker([log, "--scenario", "device-disconnected"]);
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stdout, /audio=failed/);
  });
});

test("the disconnected-device scenario needs the missing-device reason", () => {
  const busy = episode({
    steps: "keyboard=ok, audio=failed, pill=skipped",
    audioDetail: "stream build: device busy",
  });
  const gone = episode({
    steps: "keyboard=ok, audio=failed, pill=skipped",
    audioDetail: "no input device is available",
    deviceWarning: true,
  });

  withLog(busy, (log) => {
    const run = runChecker([log, "--scenario", "device-disconnected"]);
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stdout, /FAIL expected-audio-detail-missing/);
    assert.match(run.stdout, /device busy/);
  });

  withLog(gone, (log) => {
    const run = runChecker([log, "--scenario", "device-disconnected"]);
    assert.equal(run.status, 0, run.stdout);
  });

  for (const text of [busy, gone]) {
    const parsed = parseResumeLog(text);
    assert.equal(
      parsed.episodes[0].summary.status,
      "degraded",
      "a failed step means the episode reports degraded",
    );
    const strict = checkResumeLog(parsed, {
      expectedEpisodes: 1,
      expectedSteps: ["audio=failed"],
    });
    assert.deepEqual(
      strict.problems.map((problem) => problem.rule),
      ["failed-step-without-degraded"],
      "without allowDegraded the failed audio step is rejected",
    );
  }
});

test("a scenario name that no manifest entry carries is rejected", () => {
  withLog(episode(), (log) => {
    const run = runChecker([log, "--scenario", "sleep-hibernate"]);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /--scenario sleep-hibernate is not one/);
    assert.match(run.stderr, /repeated-cycles/);
  });
});

test("--scenario refuses to be combined with flags it already carries", () => {
  withLog(episode(), (log) => {
    for (const extra of [
      ["--expect-episodes", "1"],
      ["--expect-step", "audio=skipped"],
      ["--allow-degraded"],
    ]) {
      const run = runChecker([log, "--scenario", "sleep-resume", ...extra]);
      assert.equal(run.status, 2, `for ${JSON.stringify(extra)}`);
      assert.match(run.stderr, /already carries its flags/);
    }
  });
});

test("the log path is read whether it comes before or after the flags", () => {
  withLog(episode(), (log) => {
    const before = runChecker([log, "--scenario", "sleep-resume"]);
    const after = runChecker(["--scenario", "sleep-resume", log]);
    assert.equal(before.status, 0, before.stderr);
    assert.equal(after.status, 0, after.stderr);
    assert.match(after.stdout, /resume log ok/);
  });
});

test("a dictation started before the resume cannot answer for the microphone", () => {
  const log = [
    line("audio", "started on device 'Studio Mic'"),
    episode({ steps: "keyboard=ok, audio=skipped, pill=skipped" }),
  ].join("\n");
  const result = checkResumeLog(parseResumeLog(log), {
    expectDeviceAfterEpisode: true,
  });

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => problem.rule),
    ["device-not-named-after-episode"],
  );
});

test("a dictation started after the resume names the microphone", () => {
  const log = [
    episode({ steps: "keyboard=ok, audio=skipped, pill=skipped" }),
    line("audio", "started on device 'Studio Mic'"),
  ].join("\n");
  const result = checkResumeLog(parseResumeLog(log), {
    expectDeviceAfterEpisode: true,
  });

  assert.equal(result.ok, true, JSON.stringify(result.problems));
});

test("a dictation between two episodes cannot answer for the last one", () => {
  const log = [
    episode({ number: 1, signals: "apm_resume" }),
    line("audio", "started on device 'Studio Mic'"),
    episode({ number: 2, signals: "apm_resume" }),
  ].join("\n");
  const result = checkResumeLog(parseResumeLog(log), {
    expectedEpisodes: 2,
    expectDeviceAfterEpisode: true,
  });

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => problem.rule),
    ["device-not-named-after-episode"],
  );
});

test("a dictation after the last of two episodes names the microphone", () => {
  const log = [
    episode({ number: 1, signals: "apm_resume" }),
    line("audio", "started on device 'Studio Mic'"),
    episode({ number: 2, signals: "apm_resume" }),
    line("audio", "started on device 'Studio Mic' on the held stream"),
  ].join("\n");
  const result = checkResumeLog(parseResumeLog(log), {
    expectedEpisodes: 2,
    expectDeviceAfterEpisode: true,
  });

  assert.equal(result.ok, true, JSON.stringify(result.problems));
});

test("the microphone rule stays off for scenarios that do not ask for it", () => {
  const result = checkResumeLog(parseResumeLog(episode({})));

  assert.equal(result.ok, true, JSON.stringify(result.problems));
});

test("every manifest entry is a complete scenario", () => {
  const { scenarios } = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL("../verify/resume-scenarios.json", import.meta.url),
      ),
      "utf8",
    ),
  );

  const names = scenarios.map((scenario) => scenario.name);
  assert.equal(new Set(names).size, names.length, "a scenario name repeats");

  for (const name of [
    "sleep-resume",
    "hibernation-restore",
    "repeated-cycles",
    "sleep-idle",
    "sleep-minimized",
    "sleep-pill-active",
    "keep-ready-hold",
    "lock-unlock",
    "mic-connected",
    "device-disconnected",
  ]) {
    assert.ok(names.includes(name), `the issue's scenario ${name} is missing`);
  }

  for (const scenario of scenarios) {
    assert.match(
      scenario.description,
      /\w/,
      `${scenario.name} has no description`,
    );
    assert.ok(
      Number.isInteger(scenario.expectEpisodes) && scenario.expectEpisodes >= 0,
      `${scenario.name} has no episode count`,
    );
  }
});

test("every scenario the procedure names exists in the manifest", () => {
  const doc = readFileSync(
    fileURLToPath(
      new URL(
        "../../docs/windows-resume-manual-verification.md",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const { scenarios } = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL("../verify/resume-scenarios.json", import.meta.url),
      ),
      "utf8",
    ),
  );
  const names = new Set(scenarios.map((scenario) => scenario.name));
  const cited = [...doc.matchAll(/--scenario ([a-z-]+)/g)].map(
    (match) => match[1],
  );

  assert.ok(
    cited.length >= 10,
    "the procedure cites fewer scenarios than it runs",
  );
  for (const name of cited) {
    assert.ok(names.has(name), `the procedure cites unknown scenario ${name}`);
  }
});
