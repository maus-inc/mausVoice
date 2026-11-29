import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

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

/**
 * A scenario or storyboard name, made safe to use as a directory.
 *
 * Stripping `..` is the point: `..` survives a `[^\w.-]+` filter, and a flow
 * named `..` would resolve its output to the repository root, which the
 * recording then clears before it writes.
 */
export const safeName = (raw, fallback = "capture") => {
  const cleaned = String(raw)
    .replace(/[^\w.-]+/g, "-")
    .replace(/^[.-]+/, "")
    .replace(/[.-]+$/, "");
  return cleaned || fallback;
};

/**
 * Resolve an output directory and refuse anything outside the artifact roots.
 *
 * A recording deletes its output directory before writing, so the path is not a
 * preference: it is a delete target reachable from a flag or a flow name.
 */
export const resolveArtifactDir = ({
  repoRoot,
  value,
  name,
  allowedRoots,
  fail,
}) => {
  const dir = resolve(repoRoot, value ?? join(".qa-artifacts", safeName(name)));
  const inside = allowedRoots.some((root) => dir.startsWith(`${root}${sep}`));
  if (!inside) {
    fail(
      `refusing to write into ${dir}: artifacts stay under ${allowedRoots.join(" or ")}`,
    );
  }
  return dir;
};

/**
 * Claim a lock file for this process.
 *
 * A recording clears its output directory before it writes, so two recordings of
 * one flow would delete each other's frames half way through and both would fail
 * with an error that blames the encoder. The lock names the run that owns the
 * directory; a lock left by a process that is gone is taken over.
 *
 * `open(…, "wx")` is the claim: it creates the file only if it does not exist, so
 * two runs cannot both win between a check and a write.
 */
export const claimLock = ({ lock, describe, fail }) => {
  mkdirSync(dirname(lock), { recursive: true });
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = openSync(lock, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return lock;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const holder = Number(readFileSync(lock, "utf8").trim() || "0");
    if (holder && holder !== process.pid && alive(holder)) {
      fail(
        `${describe} is held by pid ${holder}. Wait for it, or pass --out / PILL_DISPLAY to record elsewhere.`,
      );
    }
    rmSync(lock, { force: true });
  }
  fail(`could not claim ${describe}: another run keeps taking the lock`);
  return lock;
};

export const claimArtifactDir = ({ dir, lockRoot, fail }) =>
  claimLock({
    lock: resolve(lockRoot, `${dir.split(/[\\/]/).pop()}.pid`),
    describe: dir,
    fail,
  });

export const releaseArtifactDir = (lock, { log = () => {} } = {}) => {
  if (!lock) return;
  try {
    if (
      existsSync(lock) &&
      Number(readFileSync(lock, "utf8").trim()) === process.pid
    ) {
      rmSync(lock, { force: true });
    }
  } catch (error) {
    log(`could not release ${lock}: ${error.message}`);
  }
};
