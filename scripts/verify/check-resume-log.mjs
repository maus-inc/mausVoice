#!/usr/bin/env node
// Decides whether a saved mausVoice log shows the resume recovery a scenario
// expects. The Windows procedures in `docs/windows-resume-manual-verification.md`
// need hardware, so the reading used to be a person's judgement. This turns it
// into a pass or fail with a rule name, and the rule names are the ones the
// document cites.
//
// The log grammar it reads, all of it written by `platform/resume.rs` and
// `pill_process.rs`:
//
//   lifecycle: resume episode 1 starting (apm_resume,display_on)
//   lifecycle: keyboard recovered in 640ms: restarted, health healthy_grab
//   lifecycle: audio skipped: no capture stream is held
//   lifecycle: pill did not recover in 12ms: ...
//   lifecycle: a session unlock arrived after the keyboard step; asking the hook again
//   lifecycle: resume episode 1 (apm_resume) recovered in 693ms: keyboard=ok, audio=ok, pill=skipped
//
// Every line is prefixed by `[date][time][level][target]`, so the parser looks
// for the message part rather than anchoring at the start of the line.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const START = /lifecycle: resume episode (\d+) starting(?: \(([^)]*)\))?/;
const SUMMARY =
  /lifecycle: resume episode (\d+) \(([^)]*)\) (recovered|degraded) in (\d+)ms: (.+)$/;
const STEP =
  /lifecycle: (keyboard|audio|pill) (recovered in \d+ms|skipped|did not recover in \d+ms)(?:: (.*))?$/;
const RECHECK = /lifecycle: a session unlock arrived after the keyboard step/;
const PILL_RESTART = /Native pill overlay restarted after its process exited/;
const DEVICE_WARNING = /the selected input device ".*" is not present on host/;

const STEP_STATUSES = new Set([
  "keyboard=ok",
  "keyboard=skipped",
  "keyboard=failed",
  "audio=ok",
  "audio=skipped",
  "audio=failed",
  "pill=ok",
  "pill=skipped",
  "pill=failed",
]);

const splitSignals = (raw) =>
  (raw ?? "")
    .split(",")
    .map((signal) => signal.trim())
    .filter(Boolean);

const splitSteps = (raw) =>
  raw
    .split(",")
    .map((step) => step.trim())
    .filter(Boolean);

const stepStatus = (verb) => {
  if (verb.startsWith("recovered")) return "ok";
  return verb === "skipped" ? "skipped" : "failed";
};

/** A line that arrives while an episode is open belongs to it. */
const attach = (state, line) => {
  if (state.open) state.open.lines.push(line);
  else {
    state.outside.push(line);
    if (state.episodes.length) state.afterEpisodes.push(line);
  }
};

const openEpisode = (state, match, line) => {
  state.open = {
    number: Number(match[1]),
    declaredSignals: splitSignals(match[2]),
    signals: splitSignals(match[2]),
    lines: [line],
  };
  state.episodes.push(state.open);
  state.afterEpisodes = [];
};

const closeEpisode = (state, match, line) => {
  const number = Number(match[1]);
  const target = state.episodes.find(
    (episode) => episode.number === number && !episode.summary,
  );
  if (!target) {
    state.outside.push(line);
    return;
  }
  target.summary = {
    signals: splitSignals(match[2]),
    status: match[3],
    durationMs: Number(match[4]),
    steps: splitSteps(match[5]),
  };
  target.lines.push(line);
  if (state.open === target) state.open = null;
};

const recordStep = (state, match, line) => {
  if (!state.open) {
    state.outside.push(line);
    return;
  }
  state.open.lines.push(line);
  state.open.steps ??= [];
  state.open.steps.push({
    subsystem: match[1],
    status: stepStatus(match[2]),
    detail: match[3] ?? "",
  });
};

const CLASSIFIERS = [
  { pattern: START, apply: openEpisode },
  { pattern: SUMMARY, apply: closeEpisode },
  { pattern: STEP, apply: recordStep },
];

const applyLine = (state, line) => {
  for (const classifier of CLASSIFIERS) {
    const match = classifier.pattern.exec(line);
    if (match) {
      classifier.apply(state, match, line);
      return;
    }
  }
  attach(state, line);
};

/**
 * Reads a log into the episodes it contains, in the order they ran.
 *
 * A line that belongs to no episode is kept in `outside`, because the pill
 * restart and the device warning are logged by their own modules and the
 * checks look for them inside the episode that caused them. `afterEpisodes`
 * holds only the ones that arrived after the last episode finished, which is
 * what separates what a person did after the final resume from what they did
 * before it or between two episodes.
 */
export function parseResumeLog(text) {
  const state = { episodes: [], outside: [], afterEpisodes: [], open: null };
  for (const line of text.split(/\r?\n/)) {
    if (line.trim()) applyLine(state, line);
  }
  return {
    episodes: state.episodes,
    outside: state.outside,
    afterEpisodes: state.afterEpisodes,
  };
}

const detailIndexes = (episode, pattern) => {
  const found = [];
  episode.lines.forEach((line, index) => {
    if (pattern.test(line)) found.push(index);
  });
  return found;
};

const stepPattern = (subsystem) =>
  new RegExp(
    `lifecycle: ${subsystem} (recovered in \\d+ms|skipped|did not recover in \\d+ms)`,
  );

const stepIndexes = (episode, subsystem) =>
  detailIndexes(episode, stepPattern(subsystem));

const appearsBetween = (episode, pattern, first, last) =>
  detailIndexes(episode, pattern).some(
    (index) => index > first && index < last,
  );

/**
 * The line the evidence has to precede. A log normally carries a per-step line
 * before the summary, and the summary is the fallback for a log that does not.
 */
const evidenceDeadline = (episode, subsystem) =>
  stepIndexes(episode, subsystem)[0] ?? episode.lines.length - 1;

const appearsBefore = (episode, pattern, index) =>
  detailIndexes(episode, pattern).some((at) => at < index);

const problem = (rule, episode, message) => ({
  rule,
  episode: episode.number,
  message: `episode ${episode.number} ${message}`,
});

const SUBSYSTEMS = ["keyboard", "audio", "pill"];

const statusProblems = (episode) => {
  const problems = episode.summary.steps
    .filter((step) => !STEP_STATUSES.has(step))
    .map((step) =>
      problem(
        "unknown-step-status",
        episode,
        `reports "${step}", which is not a step status the coordinator writes`,
      ),
    );
  for (const subsystem of SUBSYSTEMS) {
    const reported = episode.summary.steps.filter((step) =>
      step.startsWith(`${subsystem}=`),
    ).length;
    if (reported !== 1) {
      problems.push(
        problem(
          "summary-status-count",
          episode,
          `reports ${reported} ${subsystem} statuses, and the coordinator writes exactly one`,
        ),
      );
    }
  }
  return problems;
};

const keyboardProblems = (episode) => {
  const attempts = stepIndexes(episode, "keyboard");
  // Mirrors MAX_KEYBOARD_RECHECKS in platform/resume.rs: one attempt plus at
  // most two re-checks, so three attempts is a healthy episode and four is not.
  if (attempts.length > 3) {
    return [
      problem(
        "too-many-keyboard-recoveries",
        episode,
        `recovered the keyboard ${attempts.length} times, and the coordinator re-checks the hook at most twice per resume`,
      ),
    ];
  }
  if (attempts.length < 2) return [];
  const between = appearsBetween(
    episode,
    RECHECK,
    attempts[0],
    attempts[attempts.length - 1],
  );
  if (between) return [];
  return [
    problem(
      "second-keyboard-without-recheck",
      episode,
      `recovered the keyboard ${attempts.length} times with no unlock re-check line between them`,
    ),
  ];
};

const pillProblems = (episode) => {
  const pill = evidenceDeadline(episode, "pill");
  if (
    !episode.summary.steps.includes("pill=ok") ||
    appearsBefore(episode, PILL_RESTART, pill)
  ) {
    return [];
  }
  return [
    problem(
      "pill-ok-without-restart",
      episode,
      "reports pill=ok without the restart line, so the process it reports on was never replaced",
    ),
  ];
};

const reportedDevice = (episode) =>
  (episode.steps ?? []).find((step) => step.subsystem === "audio");

const audioProblems = (episode) => {
  const audio = reportedDevice(episode);
  const deviceMissing =
    audio?.status === "failed" && /no input device/.test(audio.detail);
  const audioStep = evidenceDeadline(episode, "audio");
  if (!deviceMissing || appearsBefore(episode, DEVICE_WARNING, audioStep)) {
    return [];
  }
  return [
    problem(
      "audio-device-failure-without-warning",
      episode,
      "reports the chosen device missing without naming it, which is what the reopen logs first",
    ),
  ];
};

const degradedProblems = (episode, allowDegraded) => {
  if (allowDegraded) return [];
  const failed = episode.summary.steps.filter((step) =>
    step.endsWith("=failed"),
  );
  if (failed.length > 0) {
    return failed.map((step) =>
      problem(
        "failed-step-without-degraded",
        episode,
        `reports "${step}", a failed final status; pass --allow-degraded only when the scenario expects it`,
      ),
    );
  }
  if (episode.summary.status !== "degraded") return [];
  return [
    problem(
      "degraded-episode",
      episode,
      "did not recover fully; pass --allow-degraded only when the scenario expects it",
    ),
  ];
};

const episodeProblems = (episode, allowDegraded) => [
  ...statusProblems(episode),
  ...keyboardProblems(episode),
  ...pillProblems(episode),
  ...audioProblems(episode),
  ...degradedProblems(episode, allowDegraded),
];

const stepExpectationProblems = (episodes, expectedSteps) =>
  expectedSteps
    .filter(
      (step) =>
        !episodes.some((episode) => episode.summary?.steps.includes(step)),
    )
    .map((step) => ({
      rule: "expected-step-missing",
      message: `no episode reports ${step}, which this scenario expects`,
    }));

// A failed audio step can fail for several reasons, and only one of them is the
// device that was chosen going away. A scenario about that device needs the
// reason named, or any failure at all would satisfy it.
const audioDetailProblems = (episodes, requiredAudioDetail) => {
  if (!requiredAudioDetail) return [];
  const failed = episodes
    .flatMap((episode) => episode.steps ?? [])
    .filter((step) => step.subsystem === "audio" && step.status === "failed");
  if (failed.some((step) => step.detail.includes(requiredAudioDetail))) {
    return [];
  }
  return [
    {
      rule: "expected-audio-detail-missing",
      message: failed.length
        ? `the audio step failed with ${failed
            .map((step) => `"${step.detail}"`)
            .join(", ")}, and this scenario needs "${requiredAudioDetail}"`
        : `no episode reports a failed audio step, and this scenario needs one naming "${requiredAudioDetail}"`,
    },
  ];
};

// A resume with no held stream logs `audio=skipped` and names no device, so the
// only post-resume evidence about the microphone is the line a dictation logs
// when it starts. `afterEpisodes` excludes a dictation started before the sleep,
// which would otherwise answer for the one that follows it.
const STARTED_DEVICE = /started on device '.*'/;
const deviceAfterEpisodeProblems = (afterEpisodes, expected) => {
  if (!expected) return [];
  if (afterEpisodes.some((line) => STARTED_DEVICE.test(line))) return [];
  return [
    {
      rule: "device-not-named-after-episode",
      message:
        "no dictation started after the resume episode, so the log never names the microphone that was used",
    },
  ];
};

const logProblems = (episodes, expectedEpisodes) => {
  const problems = [];
  // A log that holds no episode proves nothing about the recovery, and a caller
  // who gave no count asked this checker whether the log is good. Only an
  // explicit zero, which is what the `no-sleep` scenario names, makes it right.
  if (episodes.length === 0 && expectedEpisodes === undefined) {
    problems.push({
      rule: "no-episodes",
      message:
        "no resume episode was found, so this log shows no recovery at all: pass --scenario or --expect-episodes when zero episodes is the expected outcome",
    });
  }
  const numbers = episodes.map((episode) => episode.number);
  const dense = numbers.every((number, index) => number === index + 1);

  if (!dense) {
    problems.push({
      rule: "episode-numbers-not-dense",
      message: `episodes are numbered ${numbers.join(",")}, and the counter is per launch so they run from 1 without gaps`,
    });
  }

  if (expectedEpisodes !== undefined && numbers.length !== expectedEpisodes) {
    problems.push({
      rule: "episode-count",
      message: `${numbers.length} episodes ran, and the scenario expects ${expectedEpisodes}`,
    });
  }

  return problems;
};

/**
 * Applies the rules the manual procedure states, one rule per thing a reader
 * would otherwise have to notice by eye. Returns the problems rather than a
 * boolean, so a failure names what is wrong and where.
 */
export function checkResumeLog(parsed, options = {}) {
  const {
    expectedEpisodes,
    expectedSteps = [],
    allowDegraded = false,
    requiredAudioDetail,
    expectDeviceAfterEpisode = false,
  } = options;
  const problems = [];

  for (const episode of parsed.episodes) {
    if (!episode.summary) {
      problems.push({
        rule: "episode-without-summary",
        episode: episode.number,
        message: `episode ${episode.number} started and never reported, so the run ended inside it`,
      });
      continue;
    }
    problems.push(...episodeProblems(episode, allowDegraded));
  }

  problems.push(...logProblems(parsed.episodes, expectedEpisodes));
  problems.push(...stepExpectationProblems(parsed.episodes, expectedSteps));
  problems.push(...audioDetailProblems(parsed.episodes, requiredAudioDetail));
  problems.push(
    ...deviceAfterEpisodeProblems(
      parsed.afterEpisodes ?? [],
      expectDeviceAfterEpisode,
    ),
  );
  return { ok: problems.length === 0, problems, episodes: parsed.episodes };
}

const USAGE = `Usage: node scripts/verify/check-resume-log.mjs <log> [options]

  --scenario NAME       apply the flags resume-scenarios.json records for NAME
  --expect-episodes N   fail unless the log holds exactly N episodes
  --expect-step S       fail unless some episode reports step status S,
                        for example --expect-step audio=failed; repeatable
  --allow-degraded      accept an episode that did not recover fully
  --json                print the parsed episodes and problems as JSON
`;

const SCENARIOS_URL = new URL("./resume-scenarios.json", import.meta.url);

const scenarioNamed = (name) => {
  const { scenarios } = JSON.parse(readFileSync(SCENARIOS_URL, "utf8"));
  const scenario = scenarios.find((entry) => entry.name === name);
  if (!scenario) {
    return {
      error: `--scenario ${name} is not one; resume-scenarios.json holds ${scenarios
        .map((entry) => entry.name)
        .join(", ")}`,
    };
  }
  return {
    options: {
      expectedEpisodes: scenario.expectEpisodes,
      expectedSteps: scenario.expectSteps ?? [],
      allowDegraded: scenario.allowDegraded === true,
      requiredAudioDetail: scenario.requiredAudioDetail,
      expectDeviceAfterEpisode: scenario.expectDeviceAfterEpisode === true,
    },
  };
};

const valuesOf = (args, flag) => {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== flag) continue;
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      return { error: `${flag} needs a value` };
    }
    values.push(value);
  }
  return { values };
};

const STEP_EXPECTATION = /^(keyboard|audio|pill)=(ok|skipped|failed)$/;

const VALUE_FLAGS = new Set([
  "--scenario",
  "--expect-episodes",
  "--expect-step",
]);

const KNOWN_FLAGS = new Set([...VALUE_FLAGS, "--allow-degraded", "--json"]);

const optionProblems = (args) => {
  const unknown = args.find(
    (arg) => arg.startsWith("--") && !KNOWN_FLAGS.has(arg),
  );
  if (!unknown) return undefined;
  return unknown.includes("=")
    ? `${unknown.split("=")[0]} takes its value as the next argument, not with "="`
    : `"${unknown}" is not an option this checker takes`;
};

// The path is the first argument that is neither a flag nor a flag's value, so
// `--scenario repeated-cycles log.txt` reads the log and not the scenario name.
const pathOf = (args) => {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (VALUE_FLAGS.has(arg)) {
      index += 1;
      continue;
    }
    if (!arg.startsWith("--")) return arg;
  }
  return undefined;
};

// A named scenario carries its own expectations, so any flag beside it would be
// silently ignored. Returns undefined when the arguments name no scenario.
const scenarioOptions = (args, expectAt, expectedSteps) => {
  const scenarioAt = args.indexOf("--scenario");
  if (scenarioAt === -1) return undefined;
  const name = args[scenarioAt + 1];
  if (!name || name.startsWith("--")) {
    return { error: "--scenario needs a name" };
  }
  if (
    expectAt !== -1 ||
    expectedSteps.length > 0 ||
    args.includes("--allow-degraded")
  ) {
    return {
      error: `--scenario ${name} already carries its flags; drop the others so one of them is not silently ignored`,
    };
  }
  return scenarioNamed(name);
};

const COUNT_ERROR = "--expect-episodes needs a whole number";

// `Number("")` and `Number("  ")` are both zero, so a blank value would read as
// an explicit zero and accept a log with no episodes. Only a written count is
// converted.
const episodeCount = (raw) => {
  if (typeof raw !== "string" || raw.trim() === "") {
    return { error: COUNT_ERROR };
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) return { error: COUNT_ERROR };
  return { value };
};

const stepProblem = (steps) => {
  const unknown = steps.find((step) => !STEP_EXPECTATION.test(step));
  return unknown
    ? `--expect-step takes <subsystem>=<status>, and "${unknown}" is not one`
    : undefined;
};

const parseArgs = (args) => {
  const optionProblem = optionProblems(args);
  if (optionProblem) return { error: optionProblem };
  const path = pathOf(args);
  const expectAt = args.indexOf("--expect-episodes");
  const expectedSteps = valuesOf(args, "--expect-step");
  if (expectedSteps.error) return { error: expectedSteps.error };
  const stepIssue = stepProblem(expectedSteps.values);
  if (stepIssue) return { error: stepIssue };

  const asJson = args.includes("--json");
  const scenario = scenarioOptions(args, expectAt, expectedSteps.values);
  if (scenario?.error) return { error: scenario.error };
  if (scenario) return { path, options: scenario.options, asJson };

  const options = {
    allowDegraded: args.includes("--allow-degraded"),
    expectedSteps: expectedSteps.values,
  };
  if (expectAt === -1) return { path, options, asJson };

  const count = episodeCount(args[expectAt + 1]);
  if (count.error) return { error: count.error };
  options.expectedEpisodes = count.value;
  return { path, options, asJson };
};

const reportEpisodes = (result) => {
  for (const episode of result.episodes) {
    const status = episode.summary ? episode.summary.status : "unreported";
    const steps = episode.summary ? ` ${episode.summary.steps.join(" ")}` : "";
    process.stdout.write(`episode ${episode.number}: ${status}${steps}\n`);
  }
};

const main = (argv) => {
  const parsed = parseArgs(argv.slice(2));

  if (parsed.error) {
    process.stderr.write(`${parsed.error}\n\n${USAGE}`);
    return 2;
  }
  if (!parsed.path) {
    process.stderr.write(USAGE);
    return 2;
  }

  let text;
  try {
    text = readFileSync(parsed.path, "utf8");
  } catch (error) {
    process.stderr.write(`cannot read ${parsed.path}: ${error.message}\n`);
    return 2;
  }

  const result = checkResumeLog(parseResumeLog(text), parsed.options);
  if (parsed.asJson) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }

  reportEpisodes(result);
  if (result.ok) {
    process.stdout.write(
      `resume log ok (${result.episodes.length} episodes)\n`,
    );
    return 0;
  }
  for (const problem of result.problems) {
    process.stdout.write(`FAIL ${problem.rule}: ${problem.message}\n`);
  }
  return 1;
};

// `file://${argv[1]}` never matches on Windows, where argv[1] is `C:\...` and the
// module URL is `file:///C:/...`, and it also misses a path with a space.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv);
}
