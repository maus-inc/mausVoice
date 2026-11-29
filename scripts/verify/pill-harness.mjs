#!/usr/bin/env node
/**
 * pill-harness: record the native pill on a real X display, with no mocks.
 *
 * The pill is Cairo and GTK. It has no DOM, so no browser can capture it, and a
 * redrawn HTML imitation is not evidence: it drifts from the pixels the Rust
 * layer paints and nothing notices. This harness records the shipped binary
 * itself, inside an Xvfb display, and turns the capture into the same artifacts
 * the web pipeline produces, so one review habit covers both surfaces.
 *
 *   setup      fetch and install what a headless GTK session needs, all under /tmp
 *   build      build packages/rust_gtk_pill against the vendored GTK sysroot
 *   doctor     report every prerequisite, with the fix for each one missing
 *   scenarios  list the bundled pill flows
 *   record     drive a scenario, capture it, encode it, validate it
 *
 * Usage:
 *   node scripts/verify/pill-harness.mjs setup
 *   node scripts/verify/pill-harness.mjs build
 *   node scripts/verify/pill-harness.mjs doctor
 *   node scripts/verify/pill-harness.mjs record docs/visual-verification/pill-scenarios/dictation-phases.json
 *
 * Everything lives outside the repository except this file, the scenarios and
 * the artifacts. The desktop app is never built, so recording the pill does not
 * need `cargo build` of thirty minutes of Tauri and WebKit.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const SKILL = join(ROOT, ".agents", "skills", "ui-capture");
const SCENARIO_DIR = join(
  ROOT,
  "docs",
  "visual-verification",
  "pill-scenarios",
);
const PILL_CRATE = join(ROOT, "packages", "rust_gtk_pill");
const FONT = join(PILL_CRATE, "fonts", "Satoshi-Medium.ttf");

/* Everything installed for the harness, in one place. A second location would be
 * a second thing to explain when a display fails to start. */
const VENDOR = "/tmp/pill-vendor";
const SYSROOT = join(VENDOR, "sysroot");
const RUST = join(VENDOR, "rust");
const CARGO_VENDOR = join(VENDOR, "cargo-vendor");
const CARGO_HOME = join(VENDOR, "cargo-home");
const XTOOLS = join(VENDOR, "xtools");
const TARGET = "/tmp/pill-target";
const BINARY = join(TARGET, "release", "mausvoice-gtk-pill");
const VENDOR_BRANCH = "vendor/sandbox-toolchain";
const DISPLAY_NUMBER = process.env.PILL_DISPLAY ?? "99";
const DISPLAY = `:${DISPLAY_NUMBER}`;

const SYSROOT_LIBS = `${SYSROOT}/usr/lib/x86_64-linux-gnu:${SYSROOT}/lib/x86_64-linux-gnu`;
const PKG_CONFIG_PATH = `${SYSROOT}/usr/share/pkgconfig:${SYSROOT}/usr/lib/x86_64-linux-gnu/pkgconfig`;

const log = (line = "") => process.stdout.write(`${line}\n`);
const fail = (message, code = 2) => {
  log(`[pill] ${message}`);
  process.exit(code);
};

const argv = process.argv.slice(2);
const command = argv[0];
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

/** An executable from the payload's tools tree, or the host PATH. */
const tool = (name) => {
  const vendored = join(XTOOLS, name);
  if (existsSync(vendored)) return vendored;
  const found = spawnSync("sh", ["-lc", `command -v ${name}`], {
    encoding: "utf8",
  }).stdout.trim();
  return found || null;
};

const have = (name) => {
  const binary = tool(name);
  if (!binary) return false;
  return ["-version", "--version"].some(
    (flag) =>
      spawnSync(binary, [flag], { stdio: "ignore", env: xEnv() }).status === 0,
  );
};

/** The environment a GTK client and the X tools need on this host. */
const xEnv = (extra = {}) => ({
  ...process.env,
  LD_LIBRARY_PATH: [SYSROOT_LIBS, process.env.LD_LIBRARY_PATH]
    .filter(Boolean)
    .join(":"),
  PATH: [
    join(RUST, "bin"),
    join(SYSROOT, "usr", "bin"),
    join(XTOOLS),
    process.env.PATH,
  ].join(":"),
  ...extra,
});

const cargoEnv = (extra = {}) => ({
  ...xEnv(),
  CARGO_HOME,
  CARGO_NET_OFFLINE: "true",
  CARGO_TARGET_DIR: TARGET,
  CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? "2",
  PKG_CONFIG_PATH,
  PKG_CONFIG_SYSROOT_DIR: SYSROOT,
  ...extra,
});

const gh = (args) => {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    timeout: 10 * 60 * 1000,
  });
  if (result.status !== 0)
    fail(`gh ${args.join(" ")} failed: ${result.stderr?.slice(0, 200)}`);
  return result.stdout;
};

let cachedSha = null;
const vendorSha = () => {
  if (process.env.VENDOR_SHA) return process.env.VENDOR_SHA;
  cachedSha ??= gh([
    "api",
    `repos/maus-inc/mausVoice/git/ref/heads/${VENDOR_BRANCH}`,
    "--jq",
    ".object.sha",
  ]).trim();
  return cachedSha;
};

/**
 * Download one file from the vendor branch straight to disk.
 *
 * Written through a file descriptor rather than captured stdout: the payload
 * includes an 80MB ffmpeg, and a captured buffer of that size trips the default
 * spawnSync limit before the transfer finishes.
 */
const fetchBranchFile = (path, outFile) => {
  const sha = vendorSha();
  const fd = openSync(outFile, "w");
  const result = spawnSync(
    "gh",
    [
      "api",
      "-H",
      "Accept: application/vnd.github.raw",
      `repos/maus-inc/mausVoice/contents/${path}?ref=${sha}`,
    ],
    {
      stdio: ["ignore", fd, "pipe"],
      encoding: "utf8",
      timeout: 30 * 60 * 1000,
    },
  );
  closeSync(fd);
  if (result.status !== 0)
    fail(
      `fetching ${path} failed: ${(result.stderr ?? "").slice(0, 200) || `exit ${result.status}`}`,
    );
  return outFile;
};

/** Fetch a split file and reassemble it, retrying a truncated transfer. */
const fetchParts = (prefix, count, outFile, minimumBytes) => {
  const dir = join(VENDOR, "parts", basename(outFile));
  mkdirSync(dir, { recursive: true });
  const parts = [];
  for (let i = 0; i < count; i += 1) {
    const suffix = String(i).padStart(2, "0");
    const partPath = join(dir, `part-${suffix}`);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      fetchBranchFile(`${prefix}.part-${suffix}`, partPath);
      if (statSync(partPath).size >= minimumBytes) break;
      log(
        `[pill] ${suffix} truncated at ${statSync(partPath).size} bytes, retrying`,
      );
    }
    parts.push(partPath);
  }
  const buffer = Buffer.concat(parts.map((p) => readFileSync(p)));
  writeFileSync(outFile, buffer);
  return outFile;
};

const untar = (file, into, args = []) => {
  mkdirSync(into, { recursive: true });
  const result = spawnSync("tar", ["-xJf", file, "-C", into, ...args], {
    encoding: "utf8",
    timeout: 30 * 60 * 1000,
  });
  if (result.status !== 0)
    fail(`tar failed on ${basename(file)}: ${result.stderr?.slice(0, 300)}`);
};

/* --------------------------------- setup --------------------------------- */

const setup = () => {
  mkdirSync(VENDOR, { recursive: true });

  if (existsSync(join(SYSROOT, "usr", "bin", "Xvfb"))) {
    log(`[pill] sysroot already at ${SYSROOT}`);
  } else {
    log(
      "[pill] fetching the Debian 12 sysroot from the vendor branch (416MB packed)",
    );
    const archive = join(VENDOR, "sysroot.tar.xz");
    fetchParts("system/debian12-dev-sysroot.tar.xz", 5, archive, 30_000_000);
    untar(archive, SYSROOT);
  }

  if (existsSync(join(RUST, "bin", "cargo"))) {
    log(`[pill] rust already at ${RUST}`);
  } else {
    log("[pill] fetching Rust 1.88.0 from the vendor branch");
    const staging = join(VENDOR, "rust-staging");
    mkdirSync(staging, { recursive: true });
    for (const pkg of [
      "rustc-1.88.0-x86_64-unknown-linux-gnu.tar.xz",
      "rust-std-1.88.0-x86_64-unknown-linux-gnu.tar.xz",
      "cargo-1.88.0-x86_64-unknown-linux-gnu.tar.xz",
    ]) {
      const archive = join(VENDOR, pkg);
      if (!existsSync(archive))
        fetchBranchFile(`rust/toolchain/${pkg}`, archive);
      const unpacked = join(staging, pkg.replace(/\.tar\.xz$/, ""));
      if (!existsSync(unpacked)) untar(archive, staging);
    }
    for (const entry of readdirSync(staging)) {
      const installer = join(staging, entry, "install.sh");
      if (!existsSync(installer)) continue;
      const result = spawnSync(
        installer,
        // rustup's installer wants `--prefix=DIR` as one argument, and rejects the
        // two-argument form with "Option '--prefix' is not recognized".
        [`--prefix=${RUST}`, "--disable-ldconfig"],
        {
          encoding: "utf8",
          env: xEnv(),
          cwd: join(staging, entry),
          timeout: 30 * 60 * 1000,
        },
      );
      if (result.status !== 0)
        fail(`rust install.sh failed: ${result.stderr?.slice(0, 300)}`);
    }
  }

  if (existsSync(join(CARGO_VENDOR, "gtk-0.18.2"))) {
    log(`[pill] vendored crates already at ${CARGO_VENDOR}`);
  } else {
    log("[pill] fetching the vendored crate tree (131MB packed)");
    const archive = join(VENDOR, "cargo-vendor.tar.xz");
    fetchParts("rust/cargo-vendor.tar.xz", 2, archive, 30_000_000);
    untar(archive, CARGO_VENDOR);
  }

  mkdirSync(CARGO_HOME, { recursive: true });
  const cargoConfig = gh([
    "api",
    "-H",
    "Accept: application/vnd.github.raw",
    `repos/maus-inc/mausVoice/contents/rust/cargo-config.toml?ref=${vendorSha()}`,
  ]).replace(/directory = ".*"/, `directory = "${CARGO_VENDOR}"`);
  writeFileSync(join(CARGO_HOME, "config.toml"), cargoConfig);

  mkdirSync(XTOOLS, { recursive: true });
  for (const name of ["xdotool", "ffmpeg", "ffprobe", "gifsicle"]) {
    if (!existsSync(join(XTOOLS, name))) {
      log(`[pill] fetching ${name}`);
      fetchBranchFile(`system/tools/bin/${name}`, join(XTOOLS, name));
      spawnSync("chmod", ["+x", join(XTOOLS, name)]);
    }
  }

  // Xvfb compiles its keymap through xkbcomp at the path baked into the server,
  // and reads xkeyboard-config from /usr/share/X11/xkb. Neither exists in this
  // sandbox, and without them the server exits with "Failed to activate virtual
  // core keyboard". Both links are idempotent and need root, which the sandbox
  // has; a host with the packages installed already satisfies them.
  const xkbcomp = join(SYSROOT, "usr", "bin", "xkbcomp");
  if (existsSync(xkbcomp) && !existsSync("/usr/bin/xkbcomp")) {
    log("[pill] linking xkbcomp and xkeyboard-config for Xvfb (sudo)");
    const link = spawnSync(
      "sudo",
      ["-n", "ln", "-sf", xkbcomp, "/usr/bin/xkbcomp"],
      { encoding: "utf8" },
    );
    if (link.status !== 0) {
      log("[pill] could not link /usr/bin/xkbcomp. Xvfb will fail to start.");
      log("       fix: sudo ln -sf " + xkbcomp + " /usr/bin/xkbcomp");
    }
    spawnSync("sudo", ["-n", "mkdir", "-p", "/usr/share/X11"]);
    spawnSync("sudo", [
      "-n",
      "ln",
      "-sfn",
      join(SYSROOT, "usr", "share", "X11", "xkb"),
      "/usr/share/X11/xkb",
    ]);
  }

  log("");
  log("[pill] setup complete. Next:");
  log("  node scripts/verify/pill-harness.mjs build");
  log("  node scripts/verify/pill-harness.mjs doctor");
};

/* --------------------------------- build --------------------------------- */

const build = () => {
  if (!existsSync(join(SYSROOT, "usr", "bin", "Xvfb")))
    fail("sysroot is missing; run: node scripts/verify/pill-harness.mjs setup");
  if (!existsSync(join(RUST, "bin", "cargo")))
    fail("Rust is missing; run setup");
  log(
    `[pill] building ${basename(PILL_CRATE)} against the vendored GTK sysroot`,
  );
  const result = spawnSync(
    join(RUST, "bin", "cargo"),
    ["build", "--release", "--locked"],
    {
      cwd: PILL_CRATE,
      env: cargoEnv(),
      stdio: "inherit",
      timeout: 60 * 60 * 1000,
    },
  );
  if (result.status !== 0) fail("cargo build failed", 1);
  if (!existsSync(BINARY))
    fail("cargo reported success but the binary is missing", 1);
  log(`[pill] built ${BINARY} (${Math.round(statSync(BINARY).size / 1024)}KB)`);
};

/* --------------------------------- doctor -------------------------------- */

const displayUp = () =>
  spawnSync(join(XTOOLS, "xdotool"), ["getdisplaygeometry"], {
    env: xEnv({ DISPLAY }),
    encoding: "utf8",
  }).status === 0;

const doctor = () => {
  const checks = [];
  const check = (name, ok, fix) => checks.push({ name, ok, fix });

  check(
    "Xvfb in the vendored sysroot",
    existsSync(join(SYSROOT, "usr", "bin", "Xvfb")),
    "node scripts/verify/pill-harness.mjs setup",
  );
  check(
    "/usr/bin/xkbcomp linked",
    existsSync("/usr/bin/xkbcomp"),
    "setup links it with sudo; or sudo ln -sf " +
      join(SYSROOT, "usr", "bin", "xkbcomp") +
      " /usr/bin/xkbcomp",
  );
  check(
    "xkeyboard-config reachable",
    existsSync("/usr/share/X11/xkb"),
    "setup links it with sudo; or sudo ln -sfn " +
      join(SYSROOT, "usr", "share", "X11", "xkb") +
      " /usr/share/X11/xkb",
  );
  check(
    "Rust toolchain",
    existsSync(join(RUST, "bin", "cargo")),
    "node scripts/verify/pill-harness.mjs setup",
  );
  check(
    "vendored GTK sysroot",
    existsSync(join(SYSROOT, "usr", "include", "gtk-3.0")),
    "node scripts/verify/pill-harness.mjs setup",
  );
  check(
    "pill binary built",
    existsSync(BINARY),
    "node scripts/verify/pill-harness.mjs build",
  );
  check(
    "xdotool",
    Boolean(tool("xdotool")),
    "node scripts/verify/pill-harness.mjs setup",
  );
  check(
    "ffmpeg with x11grab",
    ffmpegHasX11grab(),
    "install ffmpeg, or put the vendored system/tools/bin on PATH",
  );
  check(
    "gifsicle",
    Boolean(tool("gifsicle")),
    "install gifsicle, or put the vendored system/tools/bin on PATH",
  );
  check(
    "capture font",
    existsSync(FONT),
    "packages/rust_gtk_pill/fonts/Satoshi-Medium.ttf is missing",
  );
  check(
    "bundled scenarios",
    existsSync(SCENARIO_DIR) &&
      readdirSync(SCENARIO_DIR).some((f) => f.endsWith(".json")),
    "docs/visual-verification/pill-scenarios/ is missing its scenarios",
  );

  log("[pill] doctor");
  for (const { name, ok, fix } of checks)
    log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n       fix: ${fix}`}`);
  const failed = checks.filter((c) => !c.ok);
  log("");
  if (failed.length === 0) {
    log("[pill] every prerequisite is in place.");
    return;
  }
  log(
    `[pill] ${failed.length} prerequisite(s) missing. A recording cannot run until they are fixed.`,
  );
  process.exit(2);
};

const ffmpegHasX11grab = () => {
  const ffmpeg = tool("ffmpeg");
  if (!ffmpeg) return false;
  const result = spawnSync(ffmpeg, ["-hide_banner", "-devices"], {
    encoding: "utf8",
  });
  return /x11grab/.test(result.stdout ?? "");
};

/* -------------------------------- scenarios ------------------------------- */

const listScenarios = () => {
  if (!existsSync(SCENARIO_DIR)) fail(`no scenarios at ${SCENARIO_DIR}`);
  log("[pill] bundled scenarios");
  for (const file of readdirSync(SCENARIO_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const scenario = JSON.parse(readFileSync(join(SCENARIO_DIR, file), "utf8"));
    log(`  ${file}`);
    log(`    ${scenario.description ?? scenario.name}`);
  }
  log("");
  log("[pill] record one with:");
  log(
    "  node scripts/verify/pill-harness.mjs record docs/visual-verification/pill-scenarios/<file>",
  );
};

/* --------------------------------- display -------------------------------- */

let xvfb = null;
let xvfbLog = null;

const displayGeometry = () => {
  const out = spawnSync(join(XTOOLS, "xdotool"), ["getdisplaygeometry"], {
    env: xEnv({ DISPLAY }),
    encoding: "utf8",
  }).stdout;
  const [width, height] = (out ?? "").trim().split(/\s+/).map(Number);
  return { width, height };
};

const startDisplay = async (width, height) => {
  if (displayUp()) {
    const size = displayGeometry();
    if (size.width === width && size.height === height) {
      log(
        `[pill] display ${DISPLAY} is already up at ${width}x${height}, reusing it`,
      );
      return;
    }
    // A scenario that asks for a different screen cannot share an existing one:
    // the pill anchors to the screen bottom, so a short screen clips the panel
    // and a tall one moves the subject out of the crop.
    log(
      `[pill] display ${DISPLAY} is ${size.width}x${size.height}, restarting at ${width}x${height}`,
    );
    spawnSync("pkill", ["-f", `Xvfb ${DISPLAY} `]);
    for (let i = 0; i < 50 && displayUp(); i += 1) await sleep(100);
  }
  xvfbLog = join(VENDOR, "Xvfb.log");
  appendFileSync(xvfbLog, "\n--- new Xvfb ---\n");
  xvfb = spawn(
    join(SYSROOT, "usr", "bin", "Xvfb"),
    [
      DISPLAY,
      "-screen",
      "0",
      `${width}x${height}x24`,
      "-nolisten",
      "tcp",
      "-noreset",
    ],
    { env: xEnv({ DISPLAY: "" }), stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  xvfb.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  for (let i = 0; i < 100; i += 1) {
    if (displayUp()) {
      log(`[pill] display ${DISPLAY} up at ${width}x${height}`);
      return;
    }
    if (xvfb.exitCode !== null) {
      fail(
        `Xvfb exited (${xvfb.exitCode}): ${stderr.split("\n").filter(Boolean).slice(-3).join(" | ")}`,
      );
    }
    await sleep(100);
  }
  fail(`Xvfb did not come up on ${DISPLAY}. See ${xvfbLog}`);
};

const stopDisplay = () => {
  if (xvfb && xvfb.exitCode === null) xvfb.kill("SIGTERM");
  xvfb = null;
};

/* -------------------------------- recording ------------------------------- */

/** The pill window's id and geometry, or null while it has not mapped yet. */
const pillWindow = () => {
  const xdotool = tool("xdotool");
  const search = spawnSync(
    xdotool,
    ["search", "--onlyvisible", "--class", "mausvoice-gtk-pill"],
    {
      env: xEnv({ DISPLAY }),
      encoding: "utf8",
    },
  );
  const ids = (search.stdout ?? "").trim().split("\n").filter(Boolean);
  if (ids.length === 0) return null;
  const id = ids[0];
  const geometry = spawnSync(xdotool, ["getwindowgeometry", "--shell", id], {
    env: xEnv({ DISPLAY }),
    encoding: "utf8",
  }).stdout;
  const parsed = Object.fromEntries(
    (geometry ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [key, value] = line.split("=");
        return [key, Number(value)];
      }),
  );
  return { id, ...parsed };
};

const startPill = (extraEnv = {}) => {
  const pill = spawn(BINARY, [], {
    env: xEnv({
      DISPLAY,
      GDK_BACKEND: "x11",
      GDK_SCALE: "1",
      GSK_RENDERER: "cairo",
      ...extraEnv,
    }),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  let stdout = "";
  pill.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  let markReady;
  const ready = new Promise((done) => {
    markReady = done;
  });
  pill.stdout.on("data", (chunk) => {
    stdout += String(chunk);
    if (stdout.includes('"ready"')) markReady();
  });
  pill.on("exit", (code) => {
    if (code !== 0 && code !== null)
      log(`[pill] the pill exited with ${code}: ${stderr.slice(-400)}`);
  });
  return { pill, ready, stderr: () => stderr, stdout: () => stdout };
};

const send = (pill, message) => {
  pill.stdin.write(`${JSON.stringify(message)}\n`);
};

/** Emit synthetic microphone levels the way the host does, so the bars move. */
const sendLevels = async (pill, durationMs) => {
  const frames = Math.max(1, Math.round(durationMs / 66));
  for (let i = 1; i <= frames; i += 1) {
    if (pill.exitCode !== null) return;
    const a = 0.4 + 0.4 * Math.sin(i * 0.15);
    const b = 0.4 + 0.4 * Math.sin(i * 0.2 + 1);
    const c = 0.4 + 0.4 * Math.sin(i * 0.25 + 2);
    send(pill, {
      type: "levels",
      levels: [a, b, c].map((v) => Number(v.toFixed(2))),
    });
    await sleep(66);
  }
};

const record = async () => {
  const scenarioArg = argv
    .slice(1)
    .find((a) => !a.startsWith("--") && a.endsWith(".json"));
  if (!scenarioArg)
    fail(
      "record needs a scenario path, for example docs/visual-verification/pill-scenarios/dictation-phases.json",
    );
  const scenarioPath = resolve(ROOT, scenarioArg);
  if (!existsSync(scenarioPath)) fail(`no scenario at ${scenarioPath}`);
  if (!existsSync(BINARY))
    fail(
      "the pill is not built; run: node scripts/verify/pill-harness.mjs build",
    );
  if (!ffmpegHasX11grab()) fail("ffmpeg with x11grab is required; run doctor");

  const scenario = JSON.parse(readFileSync(scenarioPath, "utf8"));
  const name = String(scenario.name ?? basename(scenarioPath, ".json")).replace(
    /[^\w.-]+/g,
    "-",
  );
  const width = Number(scenario.screen?.width ?? 640);
  const height = Number(scenario.screen?.height ?? 400);
  const fps = Number(scenario.fps ?? 30);
  const bandHeight = Number(scenario.captionBand ?? 36);
  // The pill keeps one window size for every panel, so dictation states leave
  // most of the screen empty. A scenario can zoom its own subject: the crop is
  // taken from the bottom centre of the screen, where the pill anchors itself.
  const focus = scenario.focus
    ? {
        width: Number(scenario.focus.width),
        height: Number(scenario.focus.height),
        scale: Number(scenario.focus.scale ?? 1),
        x: Math.round((width - Number(scenario.focus.width)) / 2),
        y: height - Number(scenario.focus.height),
      }
    : { width, height, scale: 1, x: 0, y: 0, crop: false };
  focus.crop = Boolean(scenario.focus);
  const outDir = resolve(ROOT, opt("--out", join(".qa-artifacts", name)));
  const framesRaw = join(outDir, "frames-raw");
  const framesDir = join(outDir, "frames");
  const shotsDir = join(outDir, "screenshots");
  rmSync(outDir, { recursive: true, force: true });
  for (const dir of [framesRaw, framesDir, shotsDir])
    mkdirSync(dir, { recursive: true });

  log(
    `[pill] recording ${basename(scenarioPath)} on ${DISPLAY} at ${width}x${height}`,
  );
  await startDisplay(width, height);

  const { pill, ready, stderr } = startPill(scenario.env ?? {});
  await Promise.race([ready, sleep(20_000)]);
  // The window is only mapped once the host says the pill should be visible, so
  // the recorder asks for visibility before it looks for the window.
  send(pill, { type: "visibility", visibility: "persistent" });

  let window = null;
  for (let i = 0; i < 100; i += 1) {
    window = pillWindow();
    if (window) break;
    if (pill.exitCode !== null)
      fail(
        `the pill exited before showing a window: ${stderr().slice(-400)}`,
        1,
      );
    await sleep(100);
  }
  if (!window)
    fail(
      "the pill never mapped a window; the display or GDK backend is wrong",
      1,
    );
  log(
    `[pill] window ${window.id} at ${window.X},${window.Y} ${window.WIDTH}x${window.HEIGHT}`,
  );
  // The pill anchors itself to the bottom of the screen and keeps one window size
  // for every panel, so the capture rectangle is the whole screen. A window that
  // starts above it would mean the panel has outgrown the scenario's screen.
  if (window.Y < 0 || window.HEIGHT > height) {
    log(
      `[pill] warning: the ${window.WIDTH}x${window.HEIGHT} window does not fit ${width}x${height};`,
    );
    log(
      `[pill]          raise the scenario's screen height so the panel is not clipped.`,
    );
  }

  const ffmpeg = tool("ffmpeg");
  const capture = spawn(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "x11grab",
      "-draw_mouse",
      "0",
      "-framerate",
      String(fps),
      "-video_size",
      `${width}x${height}`,
      "-i",
      `${DISPLAY}`,
      "-pix_fmt",
      "rgb24",
      join(framesRaw, "f%06d.png"),
    ],
    { env: xEnv(), stdio: ["ignore", "ignore", "pipe"] },
  );
  let captureErr = "";
  capture.stderr.on("data", (chunk) => {
    captureErr += String(chunk);
  });
  await sleep(400);

  const started = Date.now();
  const segments = [];
  const marks = [];

  const runStep = async (step) => {
    const startMs = Date.now() - started;
    for (const message of step.send ?? []) send(pill, message);
    if (step.levelsMs) await sendLevels(pill, step.levelsMs);
    if (step.holdMs) await sleep(step.holdMs);
    const endMs = Date.now() - started;
    segments.push({ caption: step.caption ?? "", startMs, endMs });
    // Sample stills inside the step, never at its edge: a frame on the boundary
    // carries the next segment's caption and makes the screenshot contradict
    // the thing it is filed under. An animation can move the sample point with
    // `sampleAt`, because the interesting instant is not always the middle.
    const sampleAt = Number(step.sampleAt ?? 0.6);
    if (step.label)
      marks.push({
        label: step.label,
        atMs: startMs + (endMs - startMs) * sampleAt,
      });
    log(`[pill] ${(endMs / 1000).toFixed(1)}s  ${step.caption ?? ""}`);
  };

  for (const step of scenario.steps ?? []) await runStep(step);
  await sleep(Number(scenario.tailMs ?? 600));

  send(pill, { type: "quit" });
  await sleep(200);
  capture.kill("SIGINT");
  await new Promise((done) => capture.on("exit", done));
  if (pill.exitCode === null) pill.kill("SIGTERM");
  stopDisplay();

  const rawFrames = readdirSync(framesRaw)
    .filter((f) => f.endsWith(".png"))
    .sort();
  if (rawFrames.length < 20)
    fail(
      `only ${rawFrames.length} frames were captured. ${captureErr.slice(-300)}`,
      1,
    );
  const measuredFps = Number(
    (rawFrames.length / ((Date.now() - started) / 1000)).toFixed(1),
  );

  captionFrames({ framesRaw, framesDir, segments, bandHeight, fps, focus });
  const outWidth = Math.round(focus.width * focus.scale);
  const outHeight = Math.round(focus.height * focus.scale);
  writeFileSync(
    join(outDir, "timeline.json"),
    JSON.stringify(
      {
        name,
        scenario: basename(scenarioPath),
        url: `x11grab:${DISPLAY}`,
        viewport: { width: outWidth, height: outHeight + bandHeight },
        focus,
        capturedFrames: rawFrames.length,
        captureFps: measuredFps,
        gifFps: fps,
        segments,
        marks,
        window,
      },
      null,
      2,
    ),
  );

  for (const mark of marks) {
    const index = Math.max(
      1,
      Math.min(rawFrames.length, Math.round((mark.atMs / 1000) * measuredFps)),
    );
    copyFileSync(
      join(framesDir, `f${String(index).padStart(6, "0")}.png`),
      join(shotsDir, `${mark.label}.png`),
    );
  }

  log("[pill] encoding the GIF");
  runStage("encode", [
    join(SKILL, "scripts", "encode.mjs"),
    outDir,
    "--width",
    opt("--width", String(Math.min(outWidth, 640))),
  ]);
  runStage("validate", [join(SKILL, "scripts", "validate.mjs"), outDir]);

  const gif = join(outDir, "out.gif");
  log("");
  log("[pill] recorded");
  log(`  gif        ${gif}  (${Math.round(statSync(gif).size / 1024)}KB)`);
  log(`  inspect    ${join(outDir, "review", "inspect-sheet.png")}`);
  log(`  report     ${join(outDir, "review", "validate-report.json")}`);
  log("");
  log(
    "[pill] next: open the inspect sheet, then watch the gif. The checks prove it moves;",
  );
  log(
    "       only the frames prove the pill is right. Attach per docs/visual-verification/README.md section 4.",
  );
};

/**
 * Composite the caption band onto the captured frames.
 *
 * The pill has no subtitle surface of its own, so the caption is drawn below the
 * captured region rather than over it: a band is appended under the frames and
 * the pill's pixels are never touched. This is the same annotation the web
 * overlay draws, and it is labelled as the harness's in every artifact.
 */
const captionFrames = ({
  framesRaw,
  framesDir,
  segments,
  bandHeight,
  fps,
  focus,
}) => {
  const width = Math.round(focus.width * focus.scale);
  const height = Math.round(focus.height * focus.scale);
  const ffmpeg = tool("ffmpeg");
  // The vendored ffmpeg is a static build without drawtext, but it carries
  // libass, so captions are written as an ASS track rather than drawn inline.
  const assDir = "/tmp/pill-captions";
  mkdirSync(assDir, { recursive: true });
  const assFile = join(assDir, "captions.ass");
  const stamp = (ms) => {
    const total = Math.max(0, ms) / 1000;
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = (total % 60).toFixed(2).padStart(5, "0");
    return `${h}:${String(m).padStart(2, "0")}:${s}`;
  };
  const escapeAss = (text) =>
    text.replace(/\{/g, "(").replace(/\}/g, ")").replace(/\r?\n/g, "\\N");
  const lines = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height + bandHeight}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Caption,Satoshi,20,&H00FFFFFF,&H00FFFFFF,&H0014161A,&H0014161A,0,0,0,0,100,100,0,0,1,0,0,2,12,12,8,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...segments
      .filter((segment) => segment.caption)
      .map(
        (segment) =>
          `Dialogue: 0,${stamp(segment.startMs)},${stamp(segment.endMs)},Caption,,0,0,0,,${escapeAss(segment.caption)}`,
      ),
    "",
  ];
  writeFileSync(assFile, lines.join("\n"));

  const stages = [];
  if (focus.crop)
    stages.push(`crop=${focus.width}:${focus.height}:${focus.x}:${focus.y}`);
  if (focus.scale !== 1)
    stages.push(`scale=iw*${focus.scale}:ih*${focus.scale}:flags=lanczos`);
  stages.push(`pad=iw:ih+${bandHeight}:0:0:0x14161a`);
  stages.push(`subtitles=filename=${assFile}:fontsdir=${dirname(FONT)}`);

  const result = spawnSync(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-framerate",
      String(fps),
      "-start_number",
      "1",
      "-i",
      join(framesRaw, "f%06d.png"),
      "-vf",
      stages.join(","),
      "-start_number",
      "1",
      join(framesDir, "f%06d.png"),
    ],
    { env: xEnv(), encoding: "utf8", timeout: 30 * 60 * 1000 },
  );
  if (result.status !== 0)
    fail(`caption pass failed: ${(result.stderr ?? "").slice(-500)}`, 1);
};

const runStage = (label, args) => {
  log(`[pill] ${label}`);
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...xEnv(), NODE_PATH: "/tmp/ui-capture-deps/node_modules" },
    timeout: 30 * 60 * 1000,
  });
  if (result.status !== 0) {
    log(`[pill] ${label} failed with exit ${result.status}`);
    process.exit(1);
  }
};

/* ---------------------------------- main --------------------------------- */

switch (command) {
  case "setup":
    setup();
    break;
  case "build":
    build();
    break;
  case "doctor":
    doctor();
    break;
  case "scenarios":
    listScenarios();
    break;
  case "record":
    await record();
    break;
  case undefined:
  case "--help":
  case "-h":
    log(
      "usage: node scripts/verify/pill-harness.mjs <setup|build|doctor|scenarios|record <scenario.json>>",
    );
    log("");
    log(
      "  setup      sysroot, Rust, vendored crates, xkb links, X tools, all under /tmp",
    );
    log("  build      build the GTK pill against the vendored sysroot");
    log("  doctor     every prerequisite, with the fix for each one missing");
    log("  scenarios  list the bundled pill flows");
    log("  record     drive a scenario, capture it, encode it, validate it");
    break;
  default:
    fail(`unknown command "${command}". Try --help.`);
}
