#!/usr/bin/env node
/**
 * ui-harness: drive the simulated desktop and record it, without a desktop build.
 *
 * The "simulated desktop" is `pnpm --filter desktop dev:preview`: the real React
 * app, the real router, the real MUI theme, and a fake Tauri bridge in place of
 * the native layer. It runs in a browser, so recording a flow needs no installer,
 * no WebView, no microphone and nothing downloaded from a browser CDN. That is
 * what makes one-to-one reproduction cheap: the pixels are the app's own.
 *
 * This script wires the three prerequisites the ui-capture skill cannot supply
 * itself, then runs its pipeline:
 *
 *   setup     Chromium into /tmp/chr (from npm, never a CDN) and playwright-core
 *             into /tmp/ui-capture-deps. Both live outside the repository.
 *   doctor    Report every prerequisite that recording needs, with the fix for
 *             each one that is missing. Run this before blaming the storyboard.
 *   record    capture.mjs, encode.mjs, validate.mjs over one storyboard, with the
 *             env each stage needs, then print what to look at.
 *   storyboards  List the bundled storyboards with what each one walks.
 *
 * Usage:
 *   node scripts/verify/ui-harness.mjs setup
 *   node scripts/verify/ui-harness.mjs doctor
 *   node scripts/verify/ui-harness.mjs record docs/visual-verification/storyboards/desktop-home-history.json
 *   node scripts/verify/ui-harness.mjs record <storyboard> --out .qa-artifacts/demo --width 1100
 *
 * Exit codes: 0 success, 1 a stage failed, 2 bad usage or a missing prerequisite.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const SKILL = join(ROOT, ".agents", "skills", "ui-capture");
const STORYBOARD_DIR = join(ROOT, "docs", "visual-verification", "storyboards");

// Everything a recording needs, in one place. These paths are the contract
// between `setup` and `record`, so they are constants rather than flags: a
// second location would be a second thing to explain when a run fails.
const CHROMIUM_DIR = "/tmp/chr";
const CHROMIUM = join(CHROMIUM_DIR, "chromium");
const CHROMIUM_LIBS = `${CHROMIUM_DIR}/lib:${CHROMIUM_DIR}`;
const DEPS_DIR = "/tmp/ui-capture-deps";
const NODE_PATH = join(DEPS_DIR, "node_modules");
const APP_URL = "http://127.0.0.1:1420";
const MEDIA_TOOLS = ["ffmpeg", "ffprobe", "gifsicle"];

const log = (line = "") => process.stdout.write(`${line}\n`);
const fail = (message) => {
  log(`[harness] ${message}`);
  process.exit(2);
};

const argv = process.argv.slice(2);
const command = argv[0];
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

/** The env every recording stage runs under. */
const recordingEnv = (extra = {}) => ({
  ...process.env,
  NODE_PATH,
  PLAYWRIGHT_CHROMIUM_PATH: CHROMIUM,
  PLAYWRIGHT_SANDBOX_LIBS: CHROMIUM_LIBS,
  ...extra,
});

const run = (label, cmd, args, opts = {}) => {
  log(`[harness] ${label}: ${cmd} ${args.map((a) => basename(a)).join(" ")}`);
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: recordingEnv(opts.env),
    timeout: opts.timeout ?? 15 * 60 * 1000,
  });
  if (result.error) fail(`${label} could not start: ${result.error.message}`);
  if (result.status !== 0) {
    log(`[harness] ${label} failed with exit ${result.status}`);
    process.exit(1);
  }
};

/**
 * Whether a media tool answers on PATH.
 *
 * The flag spelling is not shared: `ffmpeg` and `ffprobe` exit 8 on `--version`
 * and 0 on `-version`, `gifsicle` is the reverse. Checking one spelling reports a
 * working tool as missing, which is how a doctor sends an agent to fix something
 * that was never broken. Both spellings are tried, as encode.mjs does.
 */
const toolOnPath = (name) =>
  ["-version", "--version"].some(
    (spelling) => spawnSync(name, [spelling], { stdio: "ignore", env: process.env }).status === 0,
  );

const appIsUp = () => {
  const probe = spawnSync(process.execPath, [
    "-e",
    `fetch("${APP_URL}/",{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))`,
  ]);
  return probe.status === 0;
};

/* --------------------------------- setup --------------------------------- */

const setup = () => {
  if (!existsSync(CHROMIUM)) {
    log("[harness] installing Chromium from npm into /tmp/chr (no browser CDN)");
    run("chromium", process.execPath, [join(HERE, "install-chromium.mjs"), "--dir", CHROMIUM_DIR], {
      timeout: 10 * 60 * 1000,
    });
  } else {
    log(`[harness] Chromium already at ${CHROMIUM}`);
  }

  if (existsSync(join(NODE_PATH, "playwright-core"))) {
    log(`[harness] playwright-core already at ${NODE_PATH}`);
  } else {
    log("[harness] installing playwright-core into /tmp/ui-capture-deps");
    mkdirSync(DEPS_DIR, { recursive: true });
    run("playwright-core", "npm", ["install", "--prefix", DEPS_DIR, "playwright-core"], {
      timeout: 10 * 60 * 1000,
    });
  }

  log("");
  log("[harness] setup complete. Record with:");
  log("  node scripts/verify/ui-harness.mjs record docs/visual-verification/storyboards/desktop-home-history.json");
  log("");
  log("[harness] the same env, for a command you run by hand:");
  log(`  export NODE_PATH=${NODE_PATH}`);
  log(`  export PLAYWRIGHT_CHROMIUM_PATH=${CHROMIUM}`);
  log(`  export PLAYWRIGHT_SANDBOX_LIBS=${CHROMIUM_LIBS}`);
};

/* --------------------------------- doctor -------------------------------- */

const doctor = () => {
  const checks = [];
  const check = (name, ok, fix) => checks.push({ name, ok, fix });

  check(
    "Chromium at /tmp chr",
    existsSync(CHROMIUM),
    "node scripts/verify/ui-harness.mjs setup",
  );
  check(
    "playwright-core installed",
    existsSync(join(NODE_PATH, "playwright-core")),
    "node scripts/verify/ui-harness.mjs setup",
  );
  check(
    "playwright-core resolves with NODE_PATH",
    spawnSync(process.execPath, ["-e", 'require.resolve("playwright-core")'], { env: recordingEnv() }).status === 0,
    "NODE_PATH must point at /tmp/ui-capture-deps/node_modules; capture.mjs resolves from its own folder",
  );
  for (const tool of MEDIA_TOOLS) {
    check(
      `${tool} on PATH`,
      toolOnPath(tool),
      tool === "ffprobe"
        ? "ffprobe is a separate binary in the vendored payload; put system/tools/bin on PATH"
        : `install ${tool}, or put the vendored system/tools/bin on PATH`,
    );
  }
  check(
    "simulated desktop up on 1420",
    appIsUp(),
    "pnpm --filter desktop dev:preview",
  );
  check(
    "bundled storyboards present",
    existsSync(STORYBOARD_DIR) && readdirSync(STORYBOARD_DIR).some((f) => f.endsWith(".json")),
    "docs/visual-verification/storyboards/ is missing its storyboards",
  );

  log("[harness] doctor");
  for (const { name, ok, fix } of checks) {
    log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n       fix: ${fix}`}`);
  }
  const failed = checks.filter((c) => !c.ok);
  log("");
  if (failed.length === 0) {
    log("[harness] every prerequisite is in place.");
    return;
  }
  log(`[harness] ${failed.length} prerequisite(s) missing. A recording cannot run until they are fixed.`);
  process.exit(2);
};

/* ------------------------------- storyboards ------------------------------ */

const listStoryboards = () => {
  if (!existsSync(STORYBOARD_DIR)) fail(`no storyboards at ${STORYBOARD_DIR}`);
  log("[harness] bundled storyboards");
  for (const file of readdirSync(STORYBOARD_DIR).filter((f) => f.endsWith(".json")).sort()) {
    const board = JSON.parse(readFileSync(join(STORYBOARD_DIR, file), "utf8"));
    log(`  ${file}`);
    log(`    ${board.description ?? board.name}`);
  }
  log("");
  log("[harness] record one with:");
  log("  node scripts/verify/ui-harness.mjs record docs/visual-verification/storyboards/<file>");
};

/* --------------------------------- record -------------------------------- */

const record = () => {
  const storyboardArg = argv.slice(1).find((a) => !a.startsWith("--") && a.endsWith(".json"));
  if (!storyboardArg) fail("record needs a storyboard path, for example docs/visual-verification/storyboards/desktop-home-history.json");
  const storyboard = resolve(ROOT, storyboardArg);
  if (!existsSync(storyboard)) fail(`no storyboard at ${storyboard}`);

  if (!existsSync(CHROMIUM)) fail("Chromium is missing; run: node scripts/verify/ui-harness.mjs setup");
  if (!existsSync(join(NODE_PATH, "playwright-core"))) {
    fail("playwright-core is missing; run: node scripts/verify/ui-harness.mjs setup");
  }
  if (!appIsUp()) {
    fail(`the simulated desktop is not answering on ${APP_URL}. Start it with: pnpm --filter desktop dev:preview`);
  }

  const board = JSON.parse(readFileSync(storyboard, "utf8"));
  const name = String(board.name ?? basename(storyboard, ".json")).replace(/[^\w.-]+/g, "-");
  const outDir = resolve(ROOT, opt("--out", join(".qa-artifacts", name)));
  const width = opt("--width", "1100");
  mkdirSync(outDir, { recursive: true });

  log(`[harness] recording ${basename(storyboard)} -> ${outDir}`);
  log("");

  run("capture", process.execPath, [join(SKILL, "scripts", "capture.mjs"), storyboard, "--out", outDir]);
  run("encode", process.execPath, [join(SKILL, "scripts", "encode.mjs"), outDir, "--width", width]);
  run("validate", process.execPath, [join(SKILL, "scripts", "validate.mjs"), outDir]);

  const gif = join(outDir, "out.gif");
  const inspect = join(outDir, "review", "inspect-sheet.png");
  const stepReport = join(outDir, "review", "validate-report.json");
  const kb = existsSync(gif) ? Math.round(statSync(gif).size / 1024) : 0;

  log("");
  log("[harness] recorded");
  log(`  gif        ${gif}  (${kb}KB)`);
  log(`  inspect    ${inspect}`);
  log(`  report     ${stepReport}`);
  log("");
  log("[harness] next, and this is the part that is not mechanical:");
  log("  1. Open the inspect sheet and check the cursor landed on the control each caption names.");
  log("  2. Open the gif and watch it once at speed. A clip that passes validate.mjs can still show the wrong screen.");
  log("  3. Attach both to the pull request per docs/visual-verification/README.md section 4.");
};

/* ---------------------------------- main --------------------------------- */

switch (command) {
  case "setup":
    setup();
    break;
  case "doctor":
    doctor();
    break;
  case "storyboards":
    listStoryboards();
    break;
  case "record":
    record();
    break;
  case undefined:
  case "--help":
  case "-h":
    log("usage: node scripts/verify/ui-harness.mjs <setup|doctor|storyboards|record <storyboard.json>>");
    log("");
    log("  setup        install Chromium and playwright-core outside the repository");
    log("  doctor       check every prerequisite, with the fix for each missing one");
    log("  storyboards  list the bundled flows");
    log("  record       capture, encode, validate and print what to inspect");
    break;
  default:
    fail(`unknown command "${command}". Try --help.`);
}
