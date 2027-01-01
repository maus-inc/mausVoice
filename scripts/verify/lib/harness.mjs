import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  realpathSync,
  mkdirSync,
  renameSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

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
const printDoctor = ({ log, say, checks }) => {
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
 * Print the doctor table and end the process with status 2 when a prerequisite is
 * missing. Both harnesses share this, so neither can exit with its own code and a
 * caller can rely on one signal for "the capture cannot run yet".
 */
export const runDoctor = ({ log, say, checks }) => {
  if (printDoctor({ log, say, checks }) > 0) process.exit(2);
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
 * The path a directory really has, resolving the parts that already exist.
 *
 * A path can sit under an allowed root and still be a symlink pointing out of
 * it, and a recording deletes the directory it resolves to. Comparing real paths
 * is what closes that, so the check is made on the destination as the filesystem
 * resolves it, not on the text of the flag.
 */
const realish = (target) => {
  const missing = [];
  let current = resolve(target);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return resolve(target);
    missing.unshift(basename(current));
    current = parent;
  }
  try {
    return join(realpathSync(current), ...missing);
  } catch {
    return resolve(target);
  }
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
  const real = realish(dir);
  // A strict child, never the root itself: a recording clears the directory it
  // resolves to, so `--out /tmp` would empty /tmp instead of one artefact folder.
  const inside = allowedRoots.some((root) => {
    const realRoot = realish(root);
    return real !== realRoot && real.startsWith(`${realRoot}${sep}`);
  });
  if (!inside) {
    fail(
      `refusing to write into ${dir}: artifacts stay in a directory under ${allowedRoots.join(" or ")}, never the root itself`,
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
const processAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Creates the lock if it does not exist yet. Returns false when another run holds it. */
const tryCreateLock = (lock) => {
  try {
    const fd = openSync(lock, "wx");
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return false;
  }
};

/** The lock's contents, or null when another run removed it since our EEXIST. */
const readLock = (lock) => {
  try {
    return readFileSync(lock, "utf8").trim();
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

/** Fails when the lock is quarantined or names a live process other than this one. */
const assertNotHeld = ({ lock, contents, describe, fail }) => {
  if (contents.startsWith("QUARANTINED:")) {
    fail(
      `${describe} is quarantined: ${contents.slice(12).trim()}. Release the button or reset the display, then remove ${lock}.`,
    );
  }
  const holder = Number(contents || "0");
  if (holder && holder !== process.pid && processAlive(holder)) {
    fail(
      `${describe} is held by pid ${holder}. Wait for it, or pass --out / PILL_DISPLAY to record elsewhere.`,
    );
  }
};

export const claimLock = ({ lock, describe, fail }) => {
  mkdirSync(dirname(lock), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (tryCreateLock(lock)) return lock;
    // A null read means the lock vanished under us: loop and try the claim again.
    const contents = readLock(lock);
    if (contents === null) continue;
    assertNotHeld({ lock, contents, describe, fail });
    rmSync(lock, { force: true });
  }
  fail(`could not claim ${describe}: another run keeps taking the lock`);
  return lock;
};

/**
 * Where the lock files for a destination live.
 *
 * Inside the repository when the destination is, so the locks are visible with the
 * artefacts they guard. A destination under `/tmp` is shared with every other
 * checkout on this machine, and a lock in *this* checkout would not stop a second
 * one from writing the same files, so the lock goes beside the destination.
 */
export const lockRootFor = (dir, repoRoot) =>
  dir.startsWith(resolve(repoRoot, ".qa-artifacts"))
    ? resolve(repoRoot, ".qa-artifacts", ".locks")
    : resolve(dirname(dir), ".qa-locks");

export const claimArtifactDir = ({ dir, lockRoot, fail }) => {
  // A destination that contains the lock directory would be cleared by the same
  // run that holds a lock in it, and every concurrent recording would lose its
  // guard. `.qa-artifacts/.locks` is a name someone can type.
  const target = resolve(dir);
  const locks = resolve(lockRoot);
  if (
    target === locks ||
    locks.startsWith(`${target}${sep}`) ||
    basename(target) === ".locks"
  )
    fail(
      `${target} is the lock directory, or contains it; choose a directory of its own`,
    );
  return claimLock({
    // Keyed by the whole path: two recordings into different directories that
    // share a basename are different recordings and must not block each other.
    lock: resolve(
      lockRoot,
      `${createHash("sha256").update(target).digest("hex").slice(0, 12)}.pid`,
    ),
    describe: dir,
    fail,
  });
};

/**
 * Record on the display lock that a button press is about to start. The record is
 * written before `mousedown`, in the quarantine form, so a run that ends with the
 * button down leaves a quarantine that the next run refuses. A PID left in its place
 * would be taken as stale, and a display of the same size could then start with the
 * button still held. Throws when the record cannot be written; the caller must not
 * press, because a press with no record is the state this guards against.
 */
export const recordDisplayPress = ({ lock, display }) => {
  const staged = `${lock}.${process.pid}.tmp`;
  try {
    writeFileSync(
      staged,
      `QUARANTINED: mouse button press began on ${display}`,
    );
    renameSync(staged, lock);
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
  return { lock, quarantinedHere: true };
};

/**
 * Replace this run's press record with its PID once the release is confirmed. The
 * run still owns the display until it stops, so the lock goes back to the PID it
 * holds; a removed lock would let another run take a display that is still in use.
 * `releaseArtifactDir` then removes it at the end, as it does for any other run.
 * Throws when the record cannot be replaced, and the caller keeps the quarantine.
 */
export const clearDisplayPress = ({ lock }) => {
  const staged = `${lock}.${process.pid}.tmp`;
  try {
    writeFileSync(staged, String(process.pid));
    renameSync(staged, lock);
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
  return { lock, quarantinedHere: false };
};

/**
 * Whether a failed button release on this display can be ignored, because nothing
 * is left on the display to hold the button. The display's own answer decides it:
 *  - `owned` is false for a display another owner started, which is not ours to clear;
 *  - `probeAvailable` is false when the probe cannot run (no xdotool), so the state is
 *    unknown and the quarantine stays;
 *  - `stillAnswers` is the probe's result. An exit recorded by Node is not used: when
 *    the server is stopped inside a synchronous cleanup, its exit callback has not run
 *    yet, so the exit can be stale in either direction.
 */
export const displayStoppedForRelease = ({
  owned,
  probeAvailable,
  stillAnswers,
}) => Boolean(owned) && Boolean(probeAvailable) && !stillAnswers;

/**
 * Settle a display lock when a run ends. `keep` means a button release failed on a
 * display that still answers, so the lock becomes a quarantine that the next run
 * refuses to use. `quarantinedHere` says this run wrote that quarantine. When a later
 * release succeeds, the run removes its own quarantine. Without that the file would
 * stay, and every later recording would fail as quarantined on a display that is fine.
 * Returns the lock and quarantine state the run carries forward.
 */
export const finishDisplayLock = ({
  lock,
  keep,
  quarantinedHere,
  display,
  log = () => {},
}) => {
  if (!lock) return { lock: null, quarantinedHere: false };
  if (keep) {
    // Stage beside the lock and publish with a rename. Writing the lock in place left
    // it empty for a moment, and a claimant that read that moment took the display.
    // A rename on the same directory replaces it in one step, so a reader sees either
    // the live PID or the complete quarantine.
    const staged = `${lock}.${process.pid}.tmp`;
    try {
      writeFileSync(
        staged,
        `QUARANTINED: mouse button release failed on ${display}`,
      );
      renameSync(staged, lock);
      return { lock, quarantinedHere: true };
    } catch (error) {
      rmSync(staged, { force: true });
      log(`could not quarantine display ${display}: ${error.message}`);
      return { lock, quarantinedHere };
    }
  }
  if (quarantinedHere) {
    try {
      rmSync(lock, { force: true });
    } catch (error) {
      log(`could not remove quarantine ${lock}: ${error.message}`);
    }
  } else {
    releaseArtifactDir(lock, { log });
  }
  return { lock: null, quarantinedHere: false };
};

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

/**
 * The first positional argument after a command.
 *
 * A flag's value is not a positional: `--out /tmp/x.json` is a directory that
 * happens to end in `.json`, and reading it as the storyboard fails a valid
 * command. Options that take a value are listed by name, so one with no value
 * cannot swallow the argument that follows it.
 */
export const positional = (argv, from, { options = [] } = {}) => {
  for (let i = from; i < argv.length; i += 1) {
    const arg = argv[i];
    if (options.includes(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith("--")) continue;
    return arg;
  }
  return null;
};

/**
 * List the flow files a harness ships, one line each.
 *
 * Both harnesses answer "what can I record?" from a directory of JSON, and the
 * answer should not drift between them.
 */
export const listBundled = ({ dir, noun, say, log, fail }) => {
  if (!existsSync(dir)) fail(`no ${noun}s at ${dir}`);
  const files = readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort();
  if (files.length === 0) fail(`no ${noun}s at ${dir}`);
  say(`bundled ${noun}s`);
  for (const file of files) {
    const flow = JSON.parse(readFileSync(join(dir, file), "utf8"));
    log(`  ${file}`);
    log(`    ${flow.description ?? flow.name}`);
  }
  log("");
};

/**
 * Read a file through a descriptor that cannot follow a symlink, block on a
 * FIFO, or grow past the caller's bound.
 *
 * Frame captures and manifests are operator input to the verification scripts,
 * so they are read the way a hostile file would be: opened without following a
 * symlink and without blocking, checked with `fstatSync` before a byte is read,
 * and bounded while reading rather than after the whole file is in memory.
 *
 * `exact` fixes the length (a raw frame is exactly canvas width x height x 4);
 * `limit` bounds it (a manifest is at most one MiB). A short read is returned
 * as the short buffer, because the caller's own length check is the one that
 * names the expected size.
 */
export const readRegularFile = ({ path, exact, limit, what = "file" }) => {
  if (exact === undefined && limit === undefined)
    throw new Error(`${what} reads need an exact size or a limit`);
  if (constants.O_NOFOLLOW === undefined)
    throw new Error(`${what} reads require O_NOFOLLOW`);
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    const expectedSize = exact === undefined ? "" : ` of ${exact} bytes`;
    if (!stat.isFile() || (exact !== undefined && stat.size !== exact))
      throw new Error(`${what} must be a regular file${expectedSize}`);
    if (limit !== undefined && stat.size > limit)
      throw new Error(`${what} exceeds ${limit} bytes`);
    const buffer = Buffer.alloc((exact ?? limit) + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (limit !== undefined && length > limit)
      throw new Error(`${what} exceeds ${limit} bytes`);
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
};

// A scenario drives one synchronous subprocess per segment while the button is held.
// Keep malformed or hostile input from extending that gesture without bound.
export const dragSegments = (value) => {
  const steps = value === undefined ? 12 : Number(value);
  if (!Number.isInteger(steps) || steps < 1 || steps > 200) {
    throw new Error("drag.steps must be an integer from 1 to 200");
  }
  return steps;
};

/** Retry release synchronously; do not assume a failed injection released the button. */
export const releaseInjectedButton = (
  { display, xdo, env },
  run = spawnSync,
) => {
  let detail = "unknown failure";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = run(xdo, ["mouseup", "1"], {
      env,
      encoding: "utf8",
      timeout: 2000,
    });
    if (result.status === 0) return { ok: true };
    detail = (
      result.stderr ||
      result.error?.message ||
      `exit ${result.status}`
    ).slice(0, 200);
  }
  return {
    ok: false,
    error: `display ${display}: mouseup failed after 3 attempts: ${detail}`,
  };
};

/** Fail closed when a movement-only gesture lasted long enough to arm by holding. */
export const validateHeldDuration = (heldMs, maximumMs) => {
  if (maximumMs === undefined) return;
  if (
    !Number.isFinite(maximumMs) ||
    maximumMs <= 0 ||
    !Number.isFinite(heldMs) ||
    heldMs < 0
  ) {
    throw new Error(
      "drag.maxHeldMs and the measured hold must be finite positive durations",
    );
  }
  if (heldMs >= maximumMs) {
    throw new Error(
      `drag held for ${heldMs.toFixed(1)}ms; must be less than ${maximumMs}ms`,
    );
  }
};

/** Select a still after movement started and before release, never during settling. */
export const movementStillAt = (travelAtWall, releasedAtWall, started) => {
  if (
    !Number.isFinite(travelAtWall) ||
    !Number.isFinite(releasedAtWall) ||
    !Number.isFinite(started) ||
    travelAtWall < started ||
    releasedAtWall <= travelAtWall
  ) {
    throw new Error("drag has no measured moving-held interval");
  }
  return travelAtWall - started + (releasedAtWall - travelAtWall) / 2;
};
