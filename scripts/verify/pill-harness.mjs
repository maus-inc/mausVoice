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
 * Everything lives outside the repository except this file, the scenarios and
 * the artifacts. The desktop app is never built, so recording the pill does not
 * need a `cargo build` of Tauri and WebKit.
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
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  createLogger,
  printDoctor,
  probeTool,
  readOption,
} from "./lib/harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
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
const DISPLAY = `:${process.env.PILL_DISPLAY ?? "99"}`;
const SYSROOT_LIBS = `${SYSROOT}/usr/lib/x86_64-linux-gnu:${SYSROOT}/lib/x86_64-linux-gnu`;
const PKG_CONFIG_PATH = `${SYSROOT}/usr/share/pkgconfig:${SYSROOT}/usr/lib/x86_64-linux-gnu/pkgconfig`;

const { log, say, fail } = createLogger("[pill]");
const argv = process.argv.slice(2);
const command = argv[0];
const opt = readOption(argv);

/* --------------------------------- env ---------------------------------- */

/** The environment a GTK client and the X tools need on this host. */
const xEnv = (extra = {}) => ({
  ...process.env,
  LD_LIBRARY_PATH: [SYSROOT_LIBS, process.env.LD_LIBRARY_PATH]
    .filter(Boolean)
    .join(":"),
  PATH: [
    join(RUST, "bin"),
    join(SYSROOT, "usr", "bin"),
    XTOOLS,
    process.env.PATH,
  ].join(":"),
  ...extra,
});

const cargoEnv = () => ({
  ...xEnv(),
  CARGO_HOME,
  CARGO_NET_OFFLINE: "true",
  CARGO_TARGET_DIR: TARGET,
  CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? "2",
  PKG_CONFIG_PATH,
  PKG_CONFIG_SYSROOT_DIR: SYSROOT,
});

/** An executable from the payload's tools tree, or the host PATH. */
const tool = (name) => {
  const vendored = join(XTOOLS, name);
  if (existsSync(vendored)) return vendored;
  const found = spawnSync("sh", ["-lc", `command -v ${name}`], {
    encoding: "utf8",
  }).stdout.trim();
  return found || null;
};

/* ------------------------------- vendor --------------------------------- */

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
  if (result.status === 0) return outFile;
  fail(
    `fetching ${path} failed: ${(result.stderr ?? "").slice(0, 200) || `exit ${result.status}`}`,
  );
};

/** Fetch a split file and reassemble it, retrying a truncated transfer. */
const fetchParts = (prefix, count, outFile, minimumBytes) => {
  const dir = join(VENDOR, "parts", basename(outFile));
  mkdirSync(dir, { recursive: true });
  const parts = [];
  for (let i = 0; i < count; i += 1)
    parts.push(fetchPart(prefix, i, dir, minimumBytes));
  writeFileSync(
    outFile,
    Buffer.concat(parts.map((part) => readFileSync(part))),
  );
  return outFile;
};

const fetchPart = (prefix, index, dir, minimumBytes) => {
  const suffix = String(index).padStart(2, "0");
  const partPath = join(dir, `part-${suffix}`);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    fetchBranchFile(`${prefix}.part-${suffix}`, partPath);
    if (statSync(partPath).size >= minimumBytes) return partPath;
    say(`${suffix} truncated at ${statSync(partPath).size} bytes, retrying`);
  }
  return partPath;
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

/* -------------------------------- install ------------------------------- */

const installUnless = (marker, description, install) => {
  if (existsSync(marker)) {
    say(`${basename(marker)} already present`);
    return;
  }
  say(description);
  install();
};

const installSysroot = () =>
  installUnless(
    join(SYSROOT, "usr", "bin", "Xvfb"),
    "fetching the Debian 12 sysroot (416MB packed)",
    () => {
      const archive = fetchParts(
        "system/debian12-dev-sysroot.tar.xz",
        5,
        join(VENDOR, "sysroot.tar.xz"),
        30_000_000,
      );
      untar(archive, SYSROOT);
    },
  );

const installRust = () =>
  installUnless(join(RUST, "bin", "cargo"), "fetching Rust 1.88.0", () => {
    const staging = join(VENDOR, "rust-staging");
    const archives = RUST_ARCHIVES.map((pkg) => stageRustArchive(pkg, staging));
    void archives;
    for (const entry of readdirSync(staging))
      runRustInstaller(join(staging, entry));
  });

const RUST_ARCHIVES = [
  "rustc-1.88.0-x86_64-unknown-linux-gnu.tar.xz",
  "rust-std-1.88.0-x86_64-unknown-linux-gnu.tar.xz",
  "cargo-1.88.0-x86_64-unknown-linux-gnu.tar.xz",
];

const stageRustArchive = (pkg, staging) => {
  const archive = join(VENDOR, pkg);
  if (!existsSync(archive)) fetchBranchFile(`rust/toolchain/${pkg}`, archive);
  const unpacked = join(staging, pkg.replace(/\.tar\.xz$/, ""));
  if (!existsSync(unpacked)) untar(archive, staging);
  return unpacked;
};

const runRustInstaller = (dir) => {
  const installer = join(dir, "install.sh");
  if (!existsSync(installer)) return;
  // rustup's installer wants `--prefix=DIR` as one argument, and rejects the
  // two-argument form with "Option '--prefix' is not recognized".
  const result = spawnSync(
    installer,
    [`--prefix=${RUST}`, "--disable-ldconfig"],
    {
      encoding: "utf8",
      env: xEnv(),
      cwd: dir,
      timeout: 30 * 60 * 1000,
    },
  );
  if (result.status !== 0)
    fail(`rust install.sh failed: ${result.stderr?.slice(0, 300)}`);
};

const installCrates = () =>
  installUnless(
    join(CARGO_VENDOR, "gtk-0.18.2"),
    "fetching the vendored crate tree (131MB packed)",
    () => {
      const archive = fetchParts(
        "rust/cargo-vendor.tar.xz",
        2,
        join(VENDOR, "cargo-vendor.tar.xz"),
        30_000_000,
      );
      untar(archive, CARGO_VENDOR);
    },
  );

const installCargoConfig = () => {
  mkdirSync(CARGO_HOME, { recursive: true });
  const raw = gh([
    "api",
    "-H",
    "Accept: application/vnd.github.raw",
    `repos/maus-inc/mausVoice/contents/rust/cargo-config.toml?ref=${vendorSha()}`,
  ]);
  writeFileSync(
    join(CARGO_HOME, "config.toml"),
    raw.replace(/directory = ".*"/, `directory = "${CARGO_VENDOR}"`),
  );
};

const installTools = () => {
  mkdirSync(XTOOLS, { recursive: true });
  for (const name of ["xdotool", "ffmpeg", "ffprobe", "gifsicle"])
    installTool(name);
};

const installTool = (name) => {
  const path = join(XTOOLS, name);
  if (existsSync(path)) return;
  say(`fetching ${name}`);
  fetchBranchFile(`system/tools/bin/${name}`, path);
  spawnSync("chmod", ["+x", path]);
};

/**
 * Link the two paths Xvfb looks in, and cannot find here.
 *
 * The server compiles its keymap through xkbcomp at the path baked into the
 * binary, and reads xkeyboard-config from /usr/share/X11/xkb. Neither exists in
 * this sandbox, and without them it exits with "Failed to activate virtual core
 * keyboard". Both links are idempotent and need root; a host with the packages
 * installed already satisfies them.
 */
const linkXkb = () => {
  const xkbcomp = join(SYSROOT, "usr", "bin", "xkbcomp");
  if (!existsSync(xkbcomp) || existsSync("/usr/bin/xkbcomp")) return;
  say("linking xkbcomp and xkeyboard-config for Xvfb (sudo)");
  const link = spawnSync(
    "sudo",
    ["-n", "ln", "-sf", xkbcomp, "/usr/bin/xkbcomp"],
    { encoding: "utf8" },
  );
  if (link.status !== 0) {
    say("could not link /usr/bin/xkbcomp, so Xvfb will fail to start");
    say(`  fix: sudo ln -sf ${xkbcomp} /usr/bin/xkbcomp`);
  }
  spawnSync("sudo", ["-n", "mkdir", "-p", "/usr/share/X11"]);
  spawnSync("sudo", [
    "-n",
    "ln",
    "-sfn",
    join(SYSROOT, "usr", "share", "X11", "xkb"),
    "/usr/share/X11/xkb",
  ]);
};

const setup = () => {
  mkdirSync(VENDOR, { recursive: true });
  for (const install of [
    installSysroot,
    installRust,
    installCrates,
    installCargoConfig,
    installTools,
    linkXkb,
  ]) {
    install();
  }
  log("");
  say("setup complete. Next:");
  log("  node scripts/verify/pill-harness.mjs build");
  log("  node scripts/verify/pill-harness.mjs doctor");
};

/* --------------------------------- build -------------------------------- */

const build = () => {
  if (!existsSync(join(SYSROOT, "usr", "bin", "Xvfb")))
    fail("sysroot is missing; run setup");
  if (!existsSync(join(RUST, "bin", "cargo")))
    fail("Rust is missing; run setup");
  say(`building ${basename(PILL_CRATE)} against the vendored GTK sysroot`);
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
  say(`built ${BINARY} (${Math.round(statSync(BINARY).size / 1024)}KB)`);
};

/* --------------------------------- doctor ------------------------------- */

const displayUp = () =>
  spawnSync(join(XTOOLS, "xdotool"), ["getdisplaygeometry"], {
    env: xEnv({ DISPLAY }),
    encoding: "utf8",
  }).status === 0;

const mediaToolOk = (name) => {
  const binary = tool(name);
  return Boolean(binary) && probeTool(binary);
};

const ffmpegHasX11grab = () => {
  const ffmpeg = tool("ffmpeg");
  if (!ffmpeg) return false;
  const result = spawnSync(ffmpeg, ["-hide_banner", "-devices"], {
    encoding: "utf8",
  });
  return /x11grab/.test(result.stdout ?? "");
};

const doctorChecks = () => [
  {
    name: "Xvfb in the vendored sysroot",
    ok: existsSync(join(SYSROOT, "usr", "bin", "Xvfb")),
    fix: "node scripts/verify/pill-harness.mjs setup",
  },
  {
    name: "/usr/bin/xkbcomp linked",
    ok: existsSync("/usr/bin/xkbcomp"),
    fix: `node scripts/verify/pill-harness.mjs setup, or sudo ln -sf ${join(SYSROOT, "usr", "bin", "xkbcomp")} /usr/bin/xkbcomp`,
  },
  {
    name: "xkeyboard-config reachable",
    ok: existsSync("/usr/share/X11/xkb"),
    fix: `node scripts/verify/pill-harness.mjs setup, or sudo ln -sfn ${join(SYSROOT, "usr", "share", "X11", "xkb")} /usr/share/X11/xkb`,
  },
  {
    name: "Rust toolchain",
    ok: existsSync(join(RUST, "bin", "cargo")),
    fix: "node scripts/verify/pill-harness.mjs setup",
  },
  {
    name: "vendored GTK sysroot",
    ok: existsSync(join(SYSROOT, "usr", "include", "gtk-3.0")),
    fix: "node scripts/verify/pill-harness.mjs setup",
  },
  {
    name: "pill binary built",
    ok: existsSync(BINARY),
    fix: "node scripts/verify/pill-harness.mjs build",
  },
  {
    name: "xdotool",
    ok: Boolean(tool("xdotool")),
    fix: "node scripts/verify/pill-harness.mjs setup",
  },
  {
    name: "ffmpeg with x11grab",
    ok: ffmpegHasX11grab(),
    fix: "install ffmpeg, or put the vendored system/tools/bin on PATH",
  },
  {
    name: "gifsicle",
    ok: mediaToolOk("gifsicle"),
    fix: "install gifsicle, or put the vendored system/tools/bin on PATH",
  },
  {
    name: "capture font",
    ok: existsSync(FONT),
    fix: "packages/rust_gtk_pill/fonts/Satoshi-Medium.ttf is missing",
  },
  {
    name: "bundled scenarios",
    ok: hasScenarios(),
    fix: "docs/visual-verification/pill-scenarios/ is missing its scenarios",
  },
];

const hasScenarios = () =>
  existsSync(SCENARIO_DIR) &&
  readdirSync(SCENARIO_DIR).some((file) => file.endsWith(".json"));

const doctor = () => {
  if (printDoctor({ log, say, checks: doctorChecks() }) > 0) process.exit(2);
};

/* ------------------------------- scenarios ------------------------------ */

const listScenarios = () => {
  if (!hasScenarios()) fail(`no scenarios at ${SCENARIO_DIR}`);
  say("bundled scenarios");
  for (const file of readdirSync(SCENARIO_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const scenario = JSON.parse(readFileSync(join(SCENARIO_DIR, file), "utf8"));
    log(`  ${file}`);
    log(`    ${scenario.description ?? scenario.name}`);
  }
  log("");
  say("record one with:");
  log(
    "  node scripts/verify/pill-harness.mjs record docs/visual-verification/pill-scenarios/<file>",
  );
};

/* -------------------------------- display ------------------------------- */

let xvfb = null;
const xvfbLog = join(VENDOR, "Xvfb.log");

const displayGeometry = () => {
  const out = spawnSync(join(XTOOLS, "xdotool"), ["getdisplaygeometry"], {
    env: xEnv({ DISPLAY }),
    encoding: "utf8",
  });
  const [width, height] = (out.stdout ?? "").trim().split(/\s+/).map(Number);
  return { width, height };
};

const spawnXvfb = (width, height) => {
  appendFileSync(xvfbLog, "\n--- new Xvfb ---\n");
  const server = spawn(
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
  server.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  xvfb = server;
  return () => stderr;
};

const awaitDisplay = async (stderr) => {
  for (let i = 0; i < 100; i += 1) {
    if (displayUp()) return;
    if (xvfb?.exitCode !== null)
      fail(
        `Xvfb exited (${xvfb?.exitCode}): ${stderr().split("\n").filter(Boolean).slice(-3).join(" | ")}`,
      );
    await sleep(100);
  }
  fail(`Xvfb did not come up on ${DISPLAY}. See ${xvfbLog}`);
};

/**
 * A display of exactly the size a scenario asks for.
 *
 * The pill anchors to the bottom of the screen and keeps one window size for
 * every panel, so sharing an existing display of a different size would clip the
 * panel or move the subject out of the crop.
 */
const startDisplay = async (width, height) => {
  const size = displayUp() ? displayGeometry() : null;
  const matches = size && size.width === width && size.height === height;
  if (matches) {
    say(`display ${DISPLAY} is already up at ${width}x${height}, reusing it`);
    return;
  }
  if (size) {
    say(
      `display ${DISPLAY} is ${size.width}x${size.height}, restarting at ${width}x${height}`,
    );
    spawnSync("pkill", ["-f", `Xvfb ${DISPLAY} `]);
    await sleep(300);
  }
  const stderr = spawnXvfb(width, height);
  await awaitDisplay(stderr);
  say(`display ${DISPLAY} up at ${width}x${height}`);
};

const stopDisplay = () => {
  if (xvfb && xvfb.exitCode === null) xvfb.kill("SIGTERM");
  xvfb = null;
};

/* --------------------------------- pill --------------------------------- */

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
  const state = { stderr: "", stdout: "" };
  pill.stderr.on("data", (chunk) => {
    state.stderr += String(chunk);
  });
  const ready = new Promise((done) => {
    pill.stdout.on("data", (chunk) => {
      state.stdout += String(chunk);
      if (state.stdout.includes('"ready"')) done();
    });
  });
  pill.on("exit", (code) => {
    if (code !== 0 && code !== null)
      say(`the pill exited with ${code}: ${state.stderr.slice(-400)}`);
  });
  return { pill, ready, stderr: () => state.stderr };
};

const send = (pill, message) =>
  pill.stdin.write(`${JSON.stringify(message)}\n`);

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
  const [id] = (search.stdout ?? "").trim().split("\n").filter(Boolean);
  if (!id) return null;
  return { id, ...windowGeometry(xdotool, id) };
};

const windowGeometry = (xdotool, id) => {
  const out = spawnSync(xdotool, ["getwindowgeometry", "--shell", id], {
    env: xEnv({ DISPLAY }),
    encoding: "utf8",
  });
  const pairs = (out.stdout ?? "")
    .split("\n")
    .filter((line) => line.includes("="));
  return Object.fromEntries(
    pairs
      .map((line) => line.split("="))
      .map(([key, value]) => [key, Number(value)]),
  );
};

const waitForWindow = async (pill, stderr) => {
  for (let i = 0; i < 100; i += 1) {
    const window = pillWindow();
    if (window) return window;
    if (pill.exitCode !== null)
      fail(
        `the pill exited before showing a window: ${stderr().slice(-400)}`,
        1,
      );
    await sleep(100);
  }
  fail(
    "the pill never mapped a window; the display or GDK backend is wrong",
    1,
  );
};

/** Emit synthetic microphone levels the way the host does, so the bars move. */
const sendLevels = async (pill, durationMs) => {
  const frames = Math.max(1, Math.round(durationMs / 66));
  for (let i = 1; i <= frames; i += 1) {
    if (pill.exitCode !== null) return;
    send(pill, { type: "levels", levels: levelTriple(i) });
    await sleep(66);
  }
};

const levelTriple = (frame) =>
  [0.15, 0.2, 0.25].map((rate, index) =>
    Number((0.4 + 0.4 * Math.sin(frame * rate + index)).toFixed(2)),
  );

/* -------------------------------- capture ------------------------------- */

const startCapture = (framesDir, width, height, fps) =>
  spawn(
    tool("ffmpeg"),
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
      DISPLAY,
      "-pix_fmt",
      "rgb24",
      join(framesDir, "f%06d.png"),
    ],
    { env: xEnv(), stdio: ["ignore", "ignore", "pipe"] },
  );

const stopCapture = async (capture) => {
  capture.kill("SIGINT");
  await new Promise((done) => capture.on("exit", done));
};

/* --------------------------------- steps -------------------------------- */

const runStep = async (context, step) => {
  const startMs = Date.now() - context.started;
  for (const message of step.send ?? []) send(context.pill, message);
  if (step.levelsMs) await sendLevels(context.pill, step.levelsMs);
  if (step.holdMs) await sleep(step.holdMs);
  const endMs = Date.now() - context.started;
  context.segments.push({ caption: step.caption ?? "", startMs, endMs });
  // Sample stills inside the step, never at its edge: a frame on the boundary
  // carries the next segment's caption and makes the screenshot contradict the
  // thing it is filed under. `sampleAt` moves the point, because the interesting
  // instant of an animation is not always the middle.
  const sampleAt = Number(step.sampleAt ?? 0.6);
  if (step.label)
    context.marks.push({
      label: step.label,
      atMs: startMs + (endMs - startMs) * sampleAt,
    });
  say(`${(endMs / 1000).toFixed(1)}s  ${step.caption ?? ""}`);
};

/* ------------------------------- captions ------------------------------- */

const assTimestamp = (ms) => {
  const total = Math.max(0, ms) / 1000;
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = (total % 60).toFixed(2).padStart(5, "0");
  return `${Math.floor(total / 3600)}:${String(minutes).padStart(2, "0")}:${seconds}`;
};

const escapeAss = (text) =>
  text.replace(/\{/g, "(").replace(/\}/g, ")").replace(/\r?\n/g, "\\N");

/**
 * The caption track.
 *
 * The vendored ffmpeg is a static build without drawtext but with libass, so the
 * captions are an ASS track rather than text drawn inline. The text is pure
 * white because the validator looks for luma above 225 and `#F2F2F2` lands at
 * 224, which made the caption check pass or fail by clip.
 */
const assScript = ({ segments, width, height, bandHeight }) => {
  const dialogue = segments
    .filter((segment) => segment.caption)
    .map(
      (segment) =>
        `Dialogue: 0,${assTimestamp(segment.startMs)},${assTimestamp(segment.endMs)},Caption,,0,0,0,,${escapeAss(segment.caption)}`,
    );
  return [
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
    ...dialogue,
    "",
  ].join("\n");
};

const captionFilters = (focus, bandHeight, assFile) => {
  const stages = [];
  if (focus.crop)
    stages.push(`crop=${focus.width}:${focus.height}:${focus.x}:${focus.y}`);
  if (focus.scale !== 1)
    stages.push(`scale=iw*${focus.scale}:ih*${focus.scale}:flags=lanczos`);
  stages.push(`pad=iw:ih+${bandHeight}:0:0:0x14161a`);
  stages.push(`subtitles=filename=${assFile}:fontsdir=${dirname(FONT)}`);
  return stages.join(",");
};

/** Crop, caption and pad the captured frames, appending a caption band. */
const renderCaptions = ({
  framesRaw,
  framesDir,
  segments,
  bandHeight,
  fps,
  focus,
}) => {
  const width = Math.round(focus.width * focus.scale);
  const height = Math.round(focus.height * focus.scale);
  const assDir = "/tmp/pill-captions";
  mkdirSync(assDir, { recursive: true });
  const assFile = join(assDir, "captions.ass");
  writeFileSync(assFile, assScript({ segments, width, height, bandHeight }));
  const result = spawnSync(
    tool("ffmpeg"),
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
      captionFilters(focus, bandHeight, assFile),
      "-start_number",
      "1",
      join(framesDir, "f%06d.png"),
    ],
    { env: xEnv(), encoding: "utf8", timeout: 30 * 60 * 1000 },
  );
  if (result.status !== 0)
    fail(`caption pass failed: ${(result.stderr ?? "").slice(-500)}`, 1);
};

/* ------------------------------- artifacts ------------------------------ */

const writeStills = ({
  marks,
  framesDir,
  shotsDir,
  frameCount,
  measuredFps,
}) => {
  for (const mark of marks) {
    const index = Math.max(
      1,
      Math.min(frameCount, Math.round((mark.atMs / 1000) * measuredFps)),
    );
    copyFileSync(
      join(framesDir, `f${String(index).padStart(6, "0")}.png`),
      join(shotsDir, `${mark.label}.png`),
    );
  }
};

const runStage = (label, args) => {
  say(label);
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: xEnv(),
    timeout: 30 * 60 * 1000,
  });
  if (result.status !== 0)
    fail(`${label} failed with exit ${result.status}`, 1);
};

const reportArtifacts = (outDir) => {
  const gif = join(outDir, "out.gif");
  log("");
  say("recorded");
  log(`  gif        ${gif}  (${Math.round(statSync(gif).size / 1024)}KB)`);
  log(`  inspect    ${join(outDir, "review", "inspect-sheet.png")}`);
  log(`  report     ${join(outDir, "review", "validate-report.json")}`);
  log("");
  say(
    "next: open the inspect sheet, then watch the gif. The checks prove it moves;",
  );
  log(
    "       only the frames prove the pill is right. Attach per docs/visual-verification/README.md section 4.",
  );
};

/* -------------------------------- scenario ------------------------------ */

const requireRecordInputs = () => {
  const scenarioArg = argv
    .slice(1)
    .find((a) => !a.startsWith("--") && a.endsWith(".json"));
  if (!scenarioArg)
    fail(
      "record needs a scenario path, for example docs/visual-verification/pill-scenarios/dictation-phases.json",
    );
  const path = resolve(ROOT, scenarioArg);
  if (!existsSync(path)) fail(`no scenario at ${path}`);
  if (!existsSync(BINARY))
    fail(
      "the pill is not built; run: node scripts/verify/pill-harness.mjs build",
    );
  if (!ffmpegHasX11grab()) fail("ffmpeg with x11grab is required; run doctor");
  return path;
};

/**
 * The crop a scenario asks for, taken from the screen's bottom centre, where the
 * pill anchors itself. Without a focus the whole screen is the crop.
 */
const focusOf = (scenario, screen) => {
  if (!scenario.focus) return { ...screen, x: 0, y: 0, scale: 1, crop: false };
  const width = Number(scenario.focus.width);
  const height = Number(scenario.focus.height);
  return {
    width,
    height,
    scale: Number(scenario.focus.scale ?? 1),
    x: Math.round((screen.width - width) / 2),
    y: screen.height - height,
    crop: true,
  };
};

const parseScenario = (path) => {
  const scenario = JSON.parse(readFileSync(path, "utf8"));
  const screen = {
    width: Number(scenario.screen?.width ?? 640),
    height: Number(scenario.screen?.height ?? 400),
  };
  return {
    scenario,
    name: String(scenario.name ?? basename(path, ".json")).replace(
      /[^\w.-]+/g,
      "-",
    ),
    screen,
    focus: focusOf(scenario, screen),
    fps: Number(scenario.fps ?? 30),
    bandHeight: Number(scenario.captionBand ?? 36),
  };
};

const record = async () => {
  const scenarioPath = requireRecordInputs();
  const { scenario, name, screen, focus, fps, bandHeight } =
    parseScenario(scenarioPath);
  const outDir = resolve(ROOT, opt("--out", join(".qa-artifacts", name)));
  const framesRaw = join(outDir, "frames-raw");
  const framesDir = join(outDir, "frames");
  const shotsDir = join(outDir, "screenshots");
  rmSync(outDir, { recursive: true, force: true });
  for (const dir of [framesRaw, framesDir, shotsDir])
    mkdirSync(dir, { recursive: true });

  say(
    `recording ${basename(scenarioPath)} on ${DISPLAY} at ${screen.width}x${screen.height}`,
  );
  await startDisplay(screen.width, screen.height);

  const { pill, ready, stderr } = startPill(scenario.env ?? {});
  await Promise.race([ready, sleep(20_000)]);
  // The window is only mapped once the host says the pill should be visible.
  send(pill, { type: "visibility", visibility: "persistent" });
  const window = await waitForWindow(pill, stderr);
  say(
    `window ${window.id} at ${window.X},${window.Y} ${window.WIDTH}x${window.HEIGHT}`,
  );
  if (window.Y < 0 || window.HEIGHT > screen.height) {
    say(
      `warning: the ${window.WIDTH}x${window.HEIGHT} window does not fit ${screen.width}x${screen.height}`,
    );
    say(
      "         raise the scenario's screen height so the panel is not clipped.",
    );
  }

  const capture = startCapture(framesRaw, screen.width, screen.height, fps);
  let captureErr = "";
  capture.stderr.on("data", (chunk) => {
    captureErr += String(chunk);
  });
  await sleep(400);

  const context = { pill, started: Date.now(), segments: [], marks: [] };
  // The encoder, the pill and the display are owned by this run, so they are
  // released on the failure path too: a scenario that throws must not leave an
  // ffmpeg writing frames or a display holding the port for the next attempt.
  try {
    for (const step of scenario.steps ?? []) await runStep(context, step);
    await sleep(Number(scenario.tailMs ?? 600));
  } finally {
    send(pill, { type: "quit" });
    await sleep(200);
    await stopCapture(capture);
    if (pill.exitCode === null) pill.kill("SIGTERM");
    stopDisplay();
  }

  const frameCount = readdirSync(framesRaw).filter((file) =>
    file.endsWith(".png"),
  ).length;
  if (frameCount < 20)
    fail(
      `only ${frameCount} frames were captured. ${captureErr.slice(-300)}`,
      1,
    );
  const measuredFps = Number(
    (frameCount / ((Date.now() - context.started) / 1000)).toFixed(1),
  );

  renderCaptions({
    framesRaw,
    framesDir,
    segments: context.segments,
    bandHeight,
    fps,
    focus,
  });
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
        capturedFrames: frameCount,
        captureFps: measuredFps,
        gifFps: fps,
        segments: context.segments,
        marks: context.marks,
        window,
      },
      null,
      2,
    ),
  );
  writeStills({
    marks: context.marks,
    framesDir,
    shotsDir,
    frameCount,
    measuredFps,
  });

  say("encoding the GIF");
  const gifWidth = opt("--width", String(Math.min(outWidth, 640)));
  runStage("encode", [
    join(SKILL, "scripts", "encode.mjs"),
    outDir,
    "--width",
    gifWidth,
  ]);
  runStage("validate", [join(SKILL, "scripts", "validate.mjs"), outDir]);
  reportArtifacts(outDir);
};

/* ---------------------------------- main -------------------------------- */

const USAGE = () => {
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
};

const COMMANDS = {
  setup,
  build,
  doctor,
  scenarios: listScenarios,
  record: () => record(),
};

if (!command || command === "--help" || command === "-h") {
  USAGE();
} else if (COMMANDS[command]) {
  await COMMANDS[command]();
} else {
  fail(`unknown command "${command}". Try --help.`);
}
