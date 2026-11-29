import { spawnSync } from "node:child_process";

/**
 * The parts every recording harness needs.
 *
 * Two harnesses live in `scripts/verify`: one drives the browser-rendered app,
 * one drives the native pill on an X display. They share the vocabulary of an
 * operator tool (a tag, a doctor table, a way to read a flag) and nothing else,
 * so that vocabulary is here rather than copied into both.
 */

/** A logger that prefixes every line with the harness's tag. */
export const createLogger = (tag) => ({
  log: (line = "") => process.stdout.write(`${line}\n`),
  say: (line = "") => process.stdout.write(`${tag} ${line}\n`),
  fail: (message, code = 2) => {
    process.stdout.write(`${tag} ${message}\n`);
    process.exit(code);
  },
});

/** Read `--name value` out of argv, with a fallback. */
export const readOption = (argv) => (name, fallback) => {
  const index = argv.indexOf(name);
  const value = index >= 0 ? argv[index + 1] : null;
  return value ? value : fallback;
};

/**
 * Whether a command answers with a version.
 *
 * The spelling is not shared: `ffmpeg` and `ffprobe` exit 8 on `--version` and 0
 * on `-version`, `gifsicle` is the reverse. Checking one spelling reports a
 * working tool as missing, which sends an agent to fix something that was never
 * broken, so both spellings are tried.
 */
export const probeTool = (binary) =>
  ["-version", "--version"].some(
    (spelling) =>
      spawnSync(binary, [spelling], { stdio: "ignore" }).status === 0,
  );

/**
 * Print a doctor table and report how many prerequisites are missing.
 *
 * The checks are data, so each harness declares what it needs without also
 * carrying the formatting and the exit rule.
 */
export const printDoctor = ({ log, say, checks }) => {
  say("doctor");
  for (const { name, ok, fix } of checks) {
    log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n       fix: ${fix}`}`);
  }
  const failed = checks.filter((check) => !check.ok);
  log("");
  if (failed.length === 0) {
    say("every prerequisite is in place.");
    return 0;
  }
  say(
    `${failed.length} prerequisite(s) missing. A recording cannot run until they are fixed.`,
  );
  return failed.length;
};
