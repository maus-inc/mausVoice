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
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  claimArtifactDir,
  listBundled,
  lockRootFor,
  createLogger,
  positional,
  runDoctor,
  probeTool,
  readOption,
  releaseArtifactDir,
  resolveArtifactDir,
  safeName,
} from "./lib/harness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const SKILL = join(ROOT, ".agents", "skills", "ui-capture");
const STORYBOARD_DIR = join(ROOT, "docs", "visual-verification", "storyboards");

// Everything a recording needs, in one place. These paths are the contract
// between `setup` and `record`, so they are constants rather than flags: a
// second location would be a second thing to explain when a run fails.
// Overrides may be relative, and every caller (setup, doctor, record, encode)
// has to agree on the same absolute path.
const CHROMIUM_DIR = resolve(
  ROOT,
  process.env.UI_CAPTURE_CHROMIUM_DIR ?? "/tmp/chr",
);
const CHROMIUM = join(CHROMIUM_DIR, "chromium");
// The payload keeps the launcher in `system/tools/bin` and its closure in
// `system/tools/lib`, so a directory named by `UI_CAPTURE_CHROMIUM_DIR` may hold
// the binary without a `lib` beside it. Fall back to the sibling that does.
const CHROMIUM_LIB_DIR = existsSync(join(CHROMIUM_DIR, "lib"))
  ? join(CHROMIUM_DIR, "lib")
  : resolve(CHROMIUM_DIR, "..", "lib");
const CHROMIUM_LIBS = `${CHROMIUM_LIB_DIR}:${CHROMIUM_DIR}`;
const DEPS_DIR = resolve(
  ROOT,
  process.env.UI_CAPTURE_DEPS_DIR ?? "/tmp/ui-capture-deps",
);
const NODE_PATH = join(DEPS_DIR, "node_modules");
const APP_URL = "http://127.0.0.1:1420";
const MEDIA_TOOLS = ["ffmpeg", "ffprobe", "gifsicle"];

const { log, say, fail } = createLogger("[harness]");

const argv = process.argv.slice(2);
const command = argv[0];
const opt = readOption(argv);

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

const chromiumRuns = () => {
  if (!existsSync(CHROMIUM)) return false;
  const result = spawnSync(CHROMIUM, ["--version"], {
    env: {
      ...process.env,
      LD_LIBRARY_PATH: `${CHROMIUM_LIBS}:${process.env.LD_LIBRARY_PATH ?? ""}`,
    },
    encoding: "utf8",
    timeout: 20_000,
  });
  return result.status === 0 && /Chrom/i.test(result.stdout ?? "");
};

/**
 * Whether `playwright-core` can be loaded, not merely whether its directory exists.
 *
 * An interrupted `npm install` leaves the directory and a missing `index.js`, and
 * a presence check then tells `setup` there is nothing to do — while every capture
 * fails to import it.
 */
const playwrightRuns = () => {
  const probe = spawnSync(
    process.execPath,
    ["-e", 'require("playwright-core")'],
    {
      env: {
        ...process.env,
        NODE_PATH,
      },
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  return probe.status === 0;
};

const appIsUp = () => {
  const probe = spawnSync(process.execPath, [
    "-e",
    `fetch("${APP_URL}/",{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))`,
  ]);
  return probe.status === 0;
};

/* --------------------------------- setup --------------------------------- */

const setup = () => {
  // Presence is not readiness: a binary whose shared libraries went missing is
  // still a file, and treating it as installed leaves `doctor` reporting a
  // failure that `setup` refuses to repair.
  if (!chromiumRuns()) {
    if (existsSync(CHROMIUM)) {
      log(`[harness] ${CHROMIUM} does not run; installing it again`);
      rmSync(CHROMIUM, { force: true });
    }
    log(
      "[harness] installing Chromium from npm into /tmp/chr (no browser CDN)",
    );
    run(
      "chromium",
      process.execPath,
      [join(HERE, "install-chromium.mjs"), "--dir", CHROMIUM_DIR],
      {
        timeout: 10 * 60 * 1000,
      },
    );
  } else {
    log(`[harness] Chromium already at ${CHROMIUM}`);
  }

  if (playwrightRuns()) {
    log(`[harness] playwright-core already at ${NODE_PATH}`);
  } else {
    if (existsSync(join(NODE_PATH, "playwright-core"))) {
      log(
        `[harness] playwright-core at ${NODE_PATH} does not load; installing it again`,
      );
      // npm leaves an existing partial package in place, so it is removed first.
      rmSync(join(NODE_PATH, "playwright-core"), {
        recursive: true,
        force: true,
      });
    }
    log("[harness] installing playwright-core into /tmp/ui-capture-deps");
    mkdirSync(DEPS_DIR, { recursive: true });
    run(
      "playwright-core",
      "npm",
      ["install", "--prefix", DEPS_DIR, "playwright-core"],
      {
        timeout: 10 * 60 * 1000,
      },
    );
  }

  log("");
  log("[harness] setup complete. Record with:");
  log(
    "  node scripts/verify/ui-harness.mjs record docs/visual-verification/storyboards/desktop-home-history.json",
  );
  log("");
  log("[harness] the same env, for a command you run by hand:");
  log(`  export NODE_PATH=${NODE_PATH}`);
  log(`  export PLAYWRIGHT_CHROMIUM_PATH=${CHROMIUM}`);
  log(`  export PLAYWRIGHT_SANDBOX_LIBS=${CHROMIUM_LIBS}`);
};

/* --------------------------------- doctor -------------------------------- */

const doctorChecks = () => [
  {
    // A file that exists but cannot start, because a shared library is missing,
    // fails the capture a second after it begins. Running it with `--version` is
    // the cheap proof that it will launch.
    name: "Chromium launches with the sandbox libraries",
    ok: chromiumRuns(),
    fix: "node scripts/verify/ui-harness.mjs setup",
  },
  {
    name: "playwright-core loads",
    ok: playwrightRuns(),
    fix: "node scripts/verify/ui-harness.mjs setup",
  },
  {
    name: "playwright-core resolves with NODE_PATH",
    ok: nodeResolvesPlaywright(),
    fix: "NODE_PATH must point at /tmp/ui-capture-deps/node_modules; capture.mjs resolves from its own folder",
  },
  ...MEDIA_TOOLS.map((name) => ({
    name: `${name} on PATH`,
    ok: probeTool(name),
    fix:
      name === "ffprobe"
        ? "ffprobe is a separate binary in the vendored payload; put system/tools/bin on PATH"
        : `install ${name}, or put the vendored system/tools/bin on PATH`,
  })),
  {
    name: "simulated desktop up on 1420",
    ok: appIsUp(),
    fix: "pnpm --filter desktop dev:preview",
  },
  {
    name: "bundled storyboards present",
    ok: hasStoryboards(),
    fix: "docs/visual-verification/storyboards/ is missing its storyboards",
  },
];

const nodeResolvesPlaywright = () =>
  spawnSync(process.execPath, ["-e", 'require.resolve("playwright-core")'], {
    env: recordingEnv(),
  }).status === 0;

const hasStoryboards = () =>
  existsSync(STORYBOARD_DIR) &&
  readdirSync(STORYBOARD_DIR).some((file) => file.endsWith(".json"));

const doctor = () => runDoctor({ log, say, checks: doctorChecks() });

/* ------------------------------- storyboards ------------------------------ */

const listStoryboards = () => {
  listBundled({ dir: STORYBOARD_DIR, noun: "storyboard", say, log, fail });
  log("[harness] record one with:");
  log(
    "  node scripts/verify/ui-harness.mjs record docs/visual-verification/storyboards/<file>",
  );
};

/* --------------------------------- record -------------------------------- */

/** Fail before any work starts when the storyboard or a prerequisite is missing. */
const requireRecordInputs = () => {
  const storyboardArg = positional(argv, 1, { options: ["--out", "--width"] });
  if (!storyboardArg)
    fail(
      "record needs a storyboard path, for example docs/visual-verification/storyboards/desktop-home-history.json",
    );
  const storyboard = resolve(ROOT, storyboardArg);
  if (!existsSync(storyboard)) fail(`no storyboard at ${storyboard}`);
  // A path is not a browser: `capture` wipes the previous screenshots and frames
  // before it launches, so a broken binary would cost the old artefacts and then
  // fail. The `--version` probe is what `setup` and `doctor` use.
  if (!chromiumRuns())
    fail(
      "Chromium is missing or does not run; run: node scripts/verify/ui-harness.mjs setup",
    );
  if (!playwrightRuns()) {
    fail(
      "playwright-core is missing or does not load; run: node scripts/verify/ui-harness.mjs setup",
    );
  }
  if (!appIsUp()) {
    fail(
      `the simulated desktop is not answering on ${APP_URL}. Start it with: pnpm --filter desktop dev:preview`,
    );
  }
  // encode.mjs cannot run without ffmpeg and ffprobe; gifsicle only makes the GIF
  // smaller, so a machine without it still records (encode.mjs says so). Checked
  // before the browser starts, because finding out after a capture wastes it.
  for (const tool of ["ffmpeg", "ffprobe"]) {
    if (!probeTool(tool)) {
      fail(
        `${tool} is required by the encode stage; run doctor for the fix, or put the vendored system/tools/bin on PATH`,
      );
    }
  }
  return storyboard;
};

/** Fail on the field that is wrong, rather than inside capture.mjs. */
const requireBoardShape = (board, label) => {
  if (typeof board.url !== "string" || !board.url) fail(`${label} has no url`);
  // The capture browser runs without a sandbox, and a storyboard is a file in the
  // repository: letting its `url` point anywhere turns a recording into a way to
  // reach whatever the sandbox can reach. The flow records this app, so the
  // origin is the app's.
  const app = new URL(APP_URL);
  let target;
  try {
    target = new URL(board.url);
  } catch {
    fail(`${label} url is not a URL: ${board.url}`);
  }
  if (target.origin !== app.origin) {
    fail(
      `${label} points at ${target.origin}; a storyboard records this app, so its url must be on ${app.origin}`,
    );
  }
  if (!Array.isArray(board.steps) || board.steps.length === 0) {
    fail(`${label} has no steps; a storyboard needs at least one`);
  }
  const invalid = board.steps.findIndex(
    (step) => !step || typeof step !== "object",
  );
  if (invalid >= 0) fail(`${label} step ${invalid + 1} is not an object`);
};

// Labels come from the storyboard, so a relabelled step would otherwise leave the
// previous run's still behind under a name nothing produces any more.
// `gif-frames/` and `timeline.json` belong to a pill recording: left in place they
// describe the pill clip's timeline, and validate's caption read-back would index
// this clip with the other one's frames.
// The encoder scales to this width for both the GIF and the MP4, and `yuv420p`
// needs an even width: an odd `--width` fails the encode after the capture has
// already run. Checked before the capture too, because a `--width` that is not a
// finite number would otherwise reach encode.mjs as "NaN" after the browser ran.
const evenWidth = (value) => {
  const requested = Number(value);
  if (!Number.isFinite(requested) || requested < 2) {
    fail("--width must be a number of at least 2");
  }
  return String(Math.round(requested / 2) * 2);
};

const clearStaleArtifacts = (outDir) => {
  rmSync(join(outDir, "screenshots"), { recursive: true, force: true });
  rmSync(join(outDir, "gif-frames"), { recursive: true, force: true });
  rmSync(join(outDir, "timeline.json"), { force: true });
};

const record = () => {
  const storyboard = requireRecordInputs();

  const board = JSON.parse(readFileSync(storyboard, "utf8"));
  requireBoardShape(board, basename(storyboard));
  const name = safeName(board.name ?? basename(storyboard, ".json"));
  const outDir = resolveArtifactDir({
    repoRoot: ROOT,
    value: opt("--out", null),
    name,
    allowedRoots: [join(ROOT, ".qa-artifacts"), "/tmp"],
    fail,
  });
  const width = evenWidth(opt("--width", "1100"));
  // Two recordings of one flow would clear each other's frames, and capture.mjs
  // would then encode a mix of both.
  const lock = claimArtifactDir({
    dir: outDir,
    lockRoot: lockRootFor(outDir, ROOT),
    fail,
  });
  process.on("exit", () => releaseArtifactDir(lock, { log }));
  mkdirSync(outDir, { recursive: true });
  clearStaleArtifacts(outDir);
  // Everything the run produces is removed first, so a failed capture or encode
  // cannot leave the previous run's clip and reports looking like this one's.
  for (const stale of [
    "out.gif",
    "out.mp4",
    "encode-report.json",
    "contact-sheet.png",
    "review",
  ])
    rmSync(join(outDir, stale), { recursive: true, force: true });

  log(`[harness] recording ${basename(storyboard)} -> ${outDir}`);
  log("");

  run("capture", process.execPath, [
    join(SKILL, "scripts", "capture.mjs"),
    storyboard,
    "--out",
    outDir,
  ]);
  run("encode", process.execPath, [
    join(SKILL, "scripts", "encode.mjs"),
    outDir,
    "--width",
    width,
  ]);
  run("validate", process.execPath, [
    join(SKILL, "scripts", "validate.mjs"),
    outDir,
  ]);

  releaseArtifactDir(lock, { log });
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
  log(
    "  1. Open the inspect sheet and check the cursor landed on the control each caption names.",
  );
  log(
    "  2. Open the gif and watch it once at speed. A clip that passes validate.mjs can still show the wrong screen.",
  );
  log(
    "  3. Attach both to the pull request per docs/visual-verification/README.md section 4.",
  );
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
    log(
      "usage: node scripts/verify/ui-harness.mjs <setup|doctor|storyboards|record <storyboard.json>>",
    );
    log("");
    log(
      "  setup        install Chromium and playwright-core outside the repository",
    );
    log(
      "  doctor       check every prerequisite, with the fix for each missing one",
    );
    log("  storyboards  list the bundled flows");
    log("  record       capture, encode, validate and print what to inspect");
    break;
  default:
    fail(`unknown command "${command}". Try --help.`);
}
