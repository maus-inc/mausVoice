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
//   lifecycle: resume episode 1 (apm_resume,display_on) starting
//   lifecycle: keyboard recovered in 640ms: restarted, health healthy_grab
//   lifecycle: audio skipped: no capture stream is held
//   lifecycle: pill did not recover in 12ms: ...
//   lifecycle: a session unlock arrived after the keyboard step; asking the hook again
//   lifecycle: resume episode 1 (apm_resume) recovered in 693ms: keyboard=ok, audio=ok, pill=skipped
//
// Every line is prefixed by `[date][time][level][target]`, so the parser looks
// for the message part rather than anchoring at the start of the line.

import { readFileSync } from "node:fs";

const START = /lifecycle: resume episode (\d+) starting(?: \(([^)]*)\))?/;
const SUMMARY =
  /lifecycle: resume episode (\d+) \(([^)]*)\) (recovered|degraded) in (\d+)ms: (.+)$/;
const STEP =
  /lifecycle: (keyboard|audio|pill) (recovered in \d+ms|skipped|did not recover in \d+ms)(?:: (.*))?$/;
const RECHECK = /lifecycle: a session unlock arrived after the keyboard step/;
const PILL_RESTART = /Native pill overlay restarted after its process exited/;
const DEVICE_WARNING = /the selected input device ".*" is not present on host/;

const STEP_STATUS = {
  "keyboard=ok": "ok",
  "keyboard=skipped": "skipped",
  "keyboard=failed": "failed",
  "audio=ok": "ok",
  "audio=skipped": "skipped",
  "audio=failed": "failed",
  "pill=ok": "ok",
  "pill=skipped": "skipped",
  "pill=failed": "failed",
};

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

/**
 * Reads a log into the episodes it contains, in the order they ran.
 *
 * A line that belongs to no episode is kept in `outside`, because the pill
 * restart and the device warning are logged by their own modules and the
 * checks look for them inside the episode that caused them.
 */
export function parseResumeLog(text) {
  const episodes = [];
  const outside = [];
  let open = null;

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;

    const start = START.exec(line);
    if (start) {
      open = {
        number: Number(start[1]),
        declaredSignals: splitSignals(start[2]),
        signals: splitSignals(start[2]),
        lines: [line],
      };
      episodes.push(open);
      continue;
    }

    const summary = SUMMARY.exec(line);
    if (summary) {
      const target = episodes.find(
        (episode) => episode.number === Number(summary[1]) && !episode.summary,
      );
      if (!target) {
        outside.push(line);
        continue;
      }
      target.summary = {
        signals: splitSignals(summary[2]),
        status: summary[3],
        durationMs: Number(summary[4]),
        steps: splitSteps(summary[5]),
      };
      target.lines.push(line);
      if (open === target) open = null;
      continue;
    }

    const step = STEP.exec(line);
    if (step && open) {
      open.lines.push(line);
      open.steps ??= [];
      open.steps.push({
        subsystem: step[1],
        status: step[2].startsWith("recovered")
          ? "ok"
          : step[2] === "skipped"
            ? "skipped"
            : "failed",
        detail: step[3] ?? "",
      });
      continue;
    }

    if (open) open.lines.push(line);
    else outside.push(line);
  }

  return { episodes, outside };
}

const hasDetail = (episode, pattern) =>
  episode.lines.some((line) => pattern.test(line));

/**
 * Applies the rules the manual procedure states, one rule per thing a reader
 * would otherwise have to notice by eye. Returns the problems rather than a
 * boolean, so a failure names what is wrong and where.
 */
export function checkResumeLog(parsed, options = {}) {
  const problems = [];
  const { expectedEpisodes, allowDegraded = false } = options;

  for (const episode of parsed.episodes) {
    const at = `episode ${episode.number}`;
    const where = { episode: episode.number };

    if (!episode.summary) {
      problems.push({
        rule: "episode-without-summary",
        ...where,
        message: `${at} started and never reported, so the run ended inside it`,
      });
      continue;
    }

    for (const step of episode.summary.steps) {
      if (!(step in STEP_STATUS)) {
        problems.push({
          rule: "unknown-step-status",
          ...where,
          message: `${at} reports "${step}", which is not a step status the coordinator writes`,
        });
      }
    }

    const keyboardLines =
      episode.steps?.filter((step) => step.subsystem === "keyboard") ?? [];
    if (keyboardLines.length > 1 && !hasDetail(episode, RECHECK)) {
      problems.push({
        rule: "second-keyboard-without-recheck",
        ...where,
        message: `${at} recovered the keyboard ${keyboardLines.length} times with no unlock re-check line between them`,
      });
    }

    if (
      episode.summary.steps.includes("pill=ok") &&
      !hasDetail(episode, PILL_RESTART)
    ) {
      problems.push({
        rule: "pill-ok-without-restart",
        ...where,
        message: `${at} reports pill=ok without the restart line, so the process it reports on was never replaced`,
      });
    }

    const audio = episode.steps?.find((step) => step.subsystem === "audio");
    if (
      audio?.status === "failed" &&
      /no input device/.test(audio.detail) &&
      !hasDetail(episode, DEVICE_WARNING)
    ) {
      problems.push({
        rule: "audio-device-failure-without-warning",
        ...where,
        message: `${at} reports the chosen device missing without naming it, which is what the reopen logs first`,
      });
    }

    if (episode.summary.status === "degraded" && !allowDegraded) {
      problems.push({
        rule: "degraded-episode",
        ...where,
        message: `${at} did not recover fully; pass --allow-degraded only when the scenario expects it`,
      });
    }
  }

  const numbers = parsed.episodes.map((episode) => episode.number);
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

  const summaries = parsed.episodes.filter((episode) => episode.summary).length;
  if (summaries > numbers.length) {
    problems.push({
      rule: "summary-without-start",
      message: `${summaries} summaries for ${numbers.length} starts`,
    });
  }

  return { ok: problems.length === 0, problems, episodes: parsed.episodes };
}

const usage = `Usage: node scripts/verify/check-resume-log.mjs <log> [options]

  --expect-episodes N   fail unless the log holds exactly N episodes
  --allow-degraded      accept an episode that did not recover fully
  --json                print the parsed episodes and problems as JSON
`;

const main = (argv) => {
  const args = argv.slice(2);
  const path = args.find((arg) => !arg.startsWith("--"));
  const options = {};
  const asJson = args.includes("--json");
  options.allowDegraded = args.includes("--allow-degraded");
  const expectAt = args.indexOf("--expect-episodes");
  if (expectAt !== -1) {
    const value = Number(args[expectAt + 1]);
    if (!Number.isInteger(value) || value < 0) {
      process.stderr.write(
        `--expect-episodes needs a whole number\n\n${usage}`,
      );
      return 2;
    }
    options.expectedEpisodes = value;
  }

  if (!path) {
    process.stderr.write(usage);
    return 2;
  }

  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    process.stderr.write(`cannot read ${path}: ${error.message}\n`);
    return 2;
  }

  const result = checkResumeLog(parseResumeLog(text), options);
  if (asJson) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }

  for (const episode of result.episodes) {
    const status = episode.summary ? episode.summary.status : "unreported";
    const steps = episode.summary ? ` ${episode.summary.steps.join(" ")}` : "";
    process.stdout.write(`episode ${episode.number}: ${status}${steps}\n`);
  }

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

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main(process.argv);
}
