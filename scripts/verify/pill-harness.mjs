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
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  claimArtifactDir,
  lockRootFor,
  claimLock,
  clearDisplayPress,
  recordDisplayPress,
  finishDisplayLock,
  listBundled,
  positional,
  createLogger,
  dragSegments,
  runDoctor,
  releaseInjectedButton,
  probeTool,
  readOption,
  releaseArtifactDir,
  displayStoppedForRelease,
  movementStillAt,
  resolveArtifactDir,
  safeName,
  validateHeldDuration,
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
 * a second thing to explain when a display fails to start. The subtree is
 * derived from PILL_SCRATCH so two agents recording at once on one host do not
 * clear each other's 400MB vendor tree. */
const SCRATCH = process.env.PILL_SCRATCH ?? "/tmp";
const VENDOR = join(SCRATCH, "pill-vendor");
const SYSROOT = join(VENDOR, "sysroot");
const RUST = join(VENDOR, "rust");
const CARGO_VENDOR = join(VENDOR, "cargo-vendor");
const CARGO_HOME = join(VENDOR, "cargo-home");
const XTOOLS = join(VENDOR, "xtools");
const TARGET = join(SCRATCH, "pill-target");
const BINARY = join(TARGET, "release", "mausvoice-gtk-pill");
const VENDOR_BRANCH = "vendor/sandbox-toolchain";
const DISPLAY = `:${process.env.PILL_DISPLAY ?? "99"}`;
const SYSROOT_LIBS = `${SYSROOT}/usr/lib/x86_64-linux-gnu:${SYSROOT}/lib/x86_64-linux-gnu`;
const PKG_CONFIG_PATH = `${SYSROOT}/usr/share/pkgconfig:${SYSROOT}/usr/lib/x86_64-linux-gnu/pkgconfig`;

const { log, say, fail } = createLogger("[pill]");
const argv = process.argv.slice(2);
const command = argv[0];
const opt = readOption(argv);

/* A recording clears its output directory before it writes, so every path that
 * reaches `rmSync` is reachable from a scenario name or a flag. Both are pinned
 * to the two places artifacts may live: a scenario named `..` used to resolve
 * the output to the repository root. */
const ARTIFACT_ROOTS = [join(ROOT, ".qa-artifacts"), "/tmp"];

const artifactDir = (raw, name) =>
  resolveArtifactDir({
    repoRoot: ROOT,
    value: raw,
    name,
    allowedRoots: ARTIFACT_ROOTS,
    fail,
  });

/* The lock itself lives in the shared harness library, because both harnesses
 * clear an output directory and both need the same guarantee. Where the lock file
 * goes depends on the destination: a `/tmp` directory is shared with every other
 * checkout, and a lock kept in this one would not stop the other from clearing the
 * same frames. */
const claimOutput = (outDir) =>
  claimArtifactDir({
    dir: outDir,
    lockRoot: lockRootFor(outDir, ROOT),
    fail,
  });

const releaseOutput = (lock) => releaseArtifactDir(lock, { log: say });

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

/**
 * An executable from the payload's tools tree, or the host PATH.
 *
 * The name reaches the shell as a positional argument, never interpolated into
 * the command text: a helper that builds `command -v ${name}` is a command
 * injection waiting for its first dynamic caller, even when every caller today
 * passes a literal.
 */
const tool = (name) => {
  const vendored = join(XTOOLS, name);
  if (existsSync(vendored)) return vendored;
  const found = spawnSync("sh", ["-c", 'command -v "$1"', "sh", name], {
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
const fetchRawBranchFile = (path, outFile) => {
  const sha = vendorSha();
  // Through a `.part` file, renamed only once the transfer reports success. A
  // payload written straight to its final name is indistinguishable from a cached
  // one after an interruption, and the manifest would then parse the truncated
  // bytes and lose the entries it was supposed to verify.
  const partFile = `${outFile}.part`;
  let lastError = "";
  // A transport failure (a reset stream, a 5xx from the contents API) is the
  // same class of problem as a payload that arrived damaged: worth another
  // attempt here, where the transfer lives, rather than one flake failing the
  // whole setup. The digest check in `fetchBranchFile` still guards what lands.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const fd = openSync(partFile, "w");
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
    if (result.status === 0) {
      renameSync(partFile, outFile);
      return outFile;
    }
    rmSync(partFile, { force: true });
    lastError = (result.stderr ?? "").slice(0, 200) || `exit ${result.status}`;
    if (attempt < 3) say(`retrying ${path}: ${lastError}`);
  }
  fail(`fetching ${path} failed after 3 attempts: ${lastError}`);
};

/**
 * Fetch a payload and check it, retrying a transfer that arrived damaged.
 *
 * A truncated download is a transfer that succeeded and a file that is wrong,
 * which is exactly what a retry fixes: giving up on the first mismatch turns a
 * flaky link into a broken sandbox.
 */
const fetchBranchFile = (path, outFile, attempts = 3) => {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    fetchRawBranchFile(path, outFile);
    const problem = digestProblem(outFile, path);
    if (!problem) return outFile;
    rmSync(outFile, { force: true });
    if (attempt === attempts) fail(`${problem} after ${attempts} attempts`);
    say(`retrying ${path}: ${problem}`);
  }
  return outFile;
};

/**
 * The trust anchor for every download.
 *
 * The payload is a build artifact served from a branch, not a package a registry
 * resolved for us, so a truncated or substituted transfer would otherwise reach
 * the linker. The manifest is fetched once, then every file this harness
 * downloads is checked against it, including the reassembled archives.
 */
const MANIFEST = join(VENDOR, "MANIFEST.sha256");
let manifestEntries = null;

const manifest = () => {
  if (manifestEntries) return manifestEntries;
  if (!existsSync(MANIFEST)) fetchRawBranchFile("MANIFEST.sha256", MANIFEST);
  manifestEntries = new Map(
    readFileSync(MANIFEST, "utf8")
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .filter((parts) => parts.length === 2)
      .map(([digest, path]) => [path, digest]),
  );
  return manifestEntries;
};

const sha256 = (file) =>
  spawnSync("sha256sum", [file], { encoding: "utf8" }).stdout.split(/\s+/)[0] ??
  "";

/**
 * What is wrong with this file, or an empty string when it matches. */
const digestProblem = (file, manifestPath) => {
  const expected = manifest().get(manifestPath);
  if (!expected)
    return `${manifestPath} is not in MANIFEST.sha256, so its transfer cannot be trusted`;
  const actual = sha256(file);
  if (actual === expected) return "";
  return `${basename(file)} failed its digest check: expected ${expected}, got ${actual}`;
};

const verifyDigest = (file, manifestPath) => {
  const problem = digestProblem(file, manifestPath);
  if (problem) fail(problem);
};

/**
 * The manifest rows for one split archive, in order.
 *
 * FETCH.md records only the parts: the joined file is never stored on the
 * branch, so the manifest is both the list of what to fetch and the count.
 * Hardcoding either drifts the moment an archive is re-split.
 */
const partRows = (prefix) =>
  [...manifest().keys()]
    .filter((path) => path.startsWith(`${prefix}.part-`))
    .sort();

/** The `part-XX` suffix of a manifest row for `prefix`. */
const partSuffix = (prefix, row) => row.slice(`${prefix}.part-`.length);

/**
 * Fetch a split archive and reassemble it.
 *
 * Each part is checked against its own manifest row as it arrives, which is
 * the integrity check FETCH.md specifies for a split archive: the joined
 * bytes are the concatenation of verified parts. When the manifest also
 * carries a row for the joined file, that row is checked too, but a parts-only
 * manifest is the documented convention, not an error.
 */
const fetchParts = (prefix, outFile) => {
  const rows = partRows(prefix);
  if (rows.length === 0)
    fail(
      `MANIFEST.sha256 lists no ${prefix}.part-* rows, so the archive cannot be fetched`,
    );
  const dir = join(VENDOR, "parts", basename(outFile));
  mkdirSync(dir, { recursive: true });
  const parts = rows.map((row) => fetchPart(prefix, row, dir));
  writeFileSync(
    outFile,
    Buffer.concat(parts.map((part) => readFileSync(part))),
  );
  if (manifest().has(prefix)) verifyDigest(outFile, prefix);
  return outFile;
};

/**
 * One part, fetched under its manifest row.
 *
 * The digest check inside `fetchBranchFile` is the truncation check too: a
 * short transfer fails it and is retried there, so a byte-count threshold
 * would only re-download a valid short last part.
 */
const fetchPart = (prefix, row, dir) => {
  const partPath = join(dir, `part-${partSuffix(prefix, row)}`);
  return fetchBranchFile(row, partPath);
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

/**
 * Install something once, and prove it finished.
 *
 * One extracted file is not proof that the archive unpacked: an interrupted
 * `tar` leaves the tree half written and the marker present, and every later run
 * skips the repair. The marker is written after the install returns, so it means
 * the install completed rather than started.
 */
const installUnless = (marker, description, install) => {
  const done = `${marker}.complete`;
  if (existsSync(marker) && existsSync(done)) {
    say(`${basename(marker)} already present`);
    return;
  }
  if (existsSync(marker)) {
    say(`${basename(marker)} is incomplete, installing it again`);
    rmSync(marker, { recursive: true, force: true });
  }
  say(description);
  install();
  mkdirSync(dirname(done), { recursive: true });
  writeFileSync(done, "");
};

/**
 * Whether a cached archive is the one the manifest vouches for.
 *
 * Re-unpacking is cheap and local; re-downloading 416MB because a marker was
 * missing is not. A whole-file archive has its own row and is checked against
 * it. A split archive has none -- FETCH.md records only the parts -- so the
 * cache counts as whole when every part on disk still matches its row and the
 * joined file is exactly their concatenation, the same procedure FETCH.md
 * gives a fresh download.
 */
const archiveCacheValid = (prefix, outFile) => {
  if (!existsSync(outFile)) return false;
  if (manifest().has(prefix)) return !digestProblem(outFile, prefix);
  const rows = partRows(prefix);
  if (rows.length === 0) return false;
  const dir = join(VENDOR, "parts", basename(outFile));
  const parts = [];
  for (const row of rows) {
    const part = join(dir, `part-${partSuffix(prefix, row)}`);
    if (!existsSync(part)) return false;
    if (digestProblem(part, row)) return false;
    parts.push(part);
  }
  // Equal length would only prove that something of the right size sits at
  // outFile: a stale or damaged join of the correct byte count would pass.
  // Hashing the concatenation of the verified parts and comparing it with the
  // cached archive checks exactly what FETCH.md specifies for a fresh download.
  const hash = createHash("sha256");
  for (const part of parts) hash.update(readFileSync(part));
  return hash.digest("hex") === sha256(outFile);
};

const ensureArchive = (prefix, outFile) => {
  if (archiveCacheValid(prefix, outFile)) return outFile;
  rmSync(outFile, { force: true });
  return fetchParts(prefix, outFile);
};

const installSysroot = () =>
  installUnless(
    join(SYSROOT, "usr", "bin", "Xvfb"),
    "fetching the Debian 12 sysroot (416MB packed)",
    () => {
      const archive = ensureArchive(
        "system/debian12-dev-sysroot.tar.xz",
        join(VENDOR, "sysroot.tar.xz"),
      );
      untar(archive, SYSROOT);
    },
  );

const installRust = () =>
  // The marker is the fmt component, not `cargo`: a toolchain installed before
  // the fmt/clippy archives joined the list has to run the install again, or
  // the gates that need them stay missing on every later setup.
  installUnless(join(RUST, "bin", "cargo-fmt"), "fetching Rust 1.88.0", () => {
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
  // The repository's Rust gates run `cargo fmt --check` and
  // `cargo clippy -- -D warnings`; a toolchain without these two components
  // can build the pill but cannot run the gates the preflight requires.
  "rustfmt-1.88.0-x86_64-unknown-linux-gnu.tar.xz",
  "clippy-1.88.0-x86_64-unknown-linux-gnu.tar.xz",
];

const stageRustArchive = (pkg, staging) => {
  const archive = join(VENDOR, pkg);
  const source = `rust/toolchain/${pkg}`;
  // A transfer that died half way leaves a file that exists and is not the
  // archive. Skipping it because of its name would fail later, inside `tar`, with
  // nothing pointing at the download.
  if (existsSync(archive) && digestProblem(archive, source)) {
    say(`${pkg} did not match its digest, fetching it again`);
    rmSync(archive, { force: true });
  }
  if (!existsSync(archive)) fetchBranchFile(source, archive);
  const unpacked = join(staging, pkg.replace(/\.tar\.xz$/, ""));
  const done = `${unpacked}.complete`;
  if (!existsSync(done)) {
    rmSync(unpacked, { recursive: true, force: true });
    untar(archive, staging);
    writeFileSync(done, "");
  }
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
      const archive = ensureArchive(
        "rust/cargo-vendor.tar.xz",
        join(VENDOR, "cargo-vendor.tar.xz"),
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
  const source = `system/tools/bin/${name}`;
  // A direct download that was interrupted leaves a file that exists. Checking
  // the digest is what tells a tool from its first half.
  if (existsSync(path) && digestProblem(path, source)) {
    say(`${name} did not match its digest, fetching it again`);
    rmSync(path, { force: true });
  }
  if (!existsSync(path)) {
    say(`fetching ${name}`);
    fetchBranchFile(source, path);
  }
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
  // The two lookups Xvfb makes are independent: a host can ship xkbcomp and no
  // xkeyboard-config, and the server still dies on the missing keymap data.
  linkIfMissing(
    join(SYSROOT, "usr", "bin", "xkbcomp"),
    "/usr/bin/xkbcomp",
    "xkbcomp",
  );
  linkIfMissing(
    join(SYSROOT, "usr", "share", "X11", "xkb"),
    "/usr/share/X11/xkb",
    "xkeyboard-config",
  );
};

const linkIfMissing = (target, linkPath, label) => {
  if (!existsSync(target) || existsSync(linkPath)) return;
  say(`linking ${label} so Xvfb can start (sudo)`);
  spawnSync("sudo", ["-n", "mkdir", "-p", dirname(linkPath)]);
  const link = spawnSync("sudo", ["-n", "ln", "-sfn", target, linkPath], {
    encoding: "utf8",
  });
  if (link.status === 0) return;
  say(`could not link ${linkPath}, so Xvfb will fail to start`);
  say(`  fix: sudo ln -sfn ${target} ${linkPath}`);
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

const xdotool = () => tool("xdotool");

// Three answers, because cleanup must not read a probe that could not finish as proof
// the display is gone. A timeout or a failed spawn is "unknown", and the caller keeps
// the quarantine for it.
const displayState = () => {
  if (!xdotool()) return "unknown";
  const probe = spawnSync(xdotool(), ["getdisplaygeometry"], {
    env: xEnv({ DISPLAY }),
    encoding: "utf8",
    timeout: 2000,
  });
  if (probe.error || probe.signal) return "unknown";
  return probe.status === 0 ? "up" : "down";
};

const displayUp = () => displayState() === "up";

const mediaToolOk = (name) => {
  const binary = tool(name);
  return Boolean(binary) && probeTool(binary);
};

/** The subtitles filter comes from libass, which a static build can lack. */
const ffmpegHasSubtitles = () => {
  const ffmpeg = tool("ffmpeg");
  if (!ffmpeg) return false;
  const result = spawnSync(ffmpeg, ["-hide_banner", "-filters"], {
    encoding: "utf8",
  });
  return /\bsubtitles\b/.test(`${result.stdout ?? ""}${result.stderr ?? ""}`);
};

const ffmpegHasX11grab = () => {
  const ffmpeg = tool("ffmpeg");
  if (!ffmpeg) return false;
  const result = spawnSync(ffmpeg, ["-hide_banner", "-devices"], {
    encoding: "utf8",
  });
  // ffmpeg prints the device list on whichever stream it feels like, and a build
  // that logs it to stderr would otherwise read as "x11grab is missing".
  return /x11grab/.test(`${result.stdout ?? ""}${result.stderr ?? ""}`);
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
    name: "ffmpeg with the subtitles filter",
    ok: ffmpegHasSubtitles(),
    fix: "the vendored build has libass; a system ffmpeg without it cannot burn captions",
  },
  {
    name: "ffprobe",
    ok: mediaToolOk("ffprobe"),
    fix: "ffprobe is a separate binary in the vendored payload; put system/tools/bin on PATH, or run setup",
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

const doctor = () => runDoctor({ log, say, checks: doctorChecks() });

/* ------------------------------- scenarios ------------------------------ */

const listScenarios = () => {
  listBundled({ dir: SCENARIO_DIR, noun: "scenario", say, log, fail });
  say("record one with:");
  log(
    "  node scripts/verify/pill-harness.mjs record docs/visual-verification/pill-scenarios/<file>",
  );
};

/* -------------------------------- display ------------------------------- */

let xvfb = null;
const xvfbLog = join(VENDOR, "Xvfb.log");

/* Children that outlive a single call. A Ctrl-C at the wrong moment used to
 * leave Xvfb holding the display and ffmpeg writing frames, which the next run
 * then trips over, so every long-lived child is tracked and reaped on exit. */
const children = new Set();

// The output and display locks this run holds, released with the children.
let heldLock = null;
let displayLock = null;
// Whether this run wrote the quarantine on `displayLock`. A later successful release
// in the exit cleanup removes only a quarantine this run wrote.
let displayQuarantinedHere = false;
// True when `awaitDisplay` adopted a server this process did not start. Our child
// exiting then says nothing about the display, which is still running.
let displayReused = false;

const track = (child) => {
  children.add(child);
  child.on("exit", () => children.delete(child));
  return child;
};

/** Sleep without the event loop, which is not available while reaping. */
const sleepSync = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * Stop children and wait for them, without the event loop.
 *
 * SIGTERM first, SIGKILL for anything still alive after a second: a lock released
 * while a child is writing lets the next run clear the directory under it.
 */
const waitChildren = (pending) => {
  for (let round = 0; round < 40; round += 1) {
    const alive = pending.filter((child) => child.exitCode === null);
    if (alive.length === 0) return;
    for (const child of alive) child.kill(round < 20 ? "SIGTERM" : "SIGKILL");
    sleepSync(50);
  }
};

// Every child is waited for, not only the display: the encoder is one of them,
// and a lock released while it is still writing lets the next run clear the
// directory under it. A child that ignores SIGTERM is killed rather than waited
// for forever.
const stopChildren = () => {
  for (const child of children) {
    try {
      child.kill("SIGTERM");
    } catch {
      // Already gone, which is the state we wanted.
    }
  }
  const pending = [...children];
  children.clear();
  waitChildren(pending);
};

// The display lock is released only once the server has exited: a display that
// still answers a probe would be picked up by the next run and then vanish under
// it when this one's SIGTERM lands. This wait is synchronous, and Node records a
// child's exit from the event loop, which does not run during it, so the loop can
// see an exit only if it already happened. Otherwise the quarantine is kept, which
// is the safe default.
const waitForDisplayExit = (server) => {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  for (let i = 0; i < 40 && server.exitCode === null; i += 1) sleepSync(50);
};

// A display this process started and that no longer answers cannot keep a button
// held, so a failed release there needs no quarantine. The probe decides, not the
// child's exit state: see displayStoppedForRelease. A display that still answers, a
// display another owner started, or a state that cannot be probed keeps the
// quarantine. The probe runs only when a release failed on a display this run owns.
// A release that succeeded keeps no quarantine whatever the display does.
const displayGoneAfterFailedRelease = (released, server) =>
  !released &&
  displayStoppedForRelease({
    owned: server !== null && !displayReused,
    probeAvailable: Boolean(xdotool()),
    stillAnswers: displayState() !== "down",
  });

const reap = () => {
  // Release while a display we started is still alive. Whether a failed release
  // needs a quarantine depends on what happens to that display below.
  const released = releaseHeldButton();
  const server = xvfb;
  stopChildren();
  waitForDisplayExit(server);
  const displayGone = displayGoneAfterFailedRelease(released, server);
  xvfb = null;
  releaseOutput(heldLock);
  heldLock = null;
  const next = finishDisplayLock({
    lock: displayLock,
    keep: Boolean(displayLock && !released && !displayGone),
    quarantinedHere: displayQuarantinedHere,
    display: DISPLAY,
    log: say,
  });
  displayLock = next.lock;
  displayQuarantinedHere = next.quarantinedHere;
};

// The button this process pressed and has not released yet, if any.
//
// `reap()` runs from the signal handlers and from `exit`, and neither unwinds
// through `runDrag`'s `finally` -- the process is gone before it can. A press left
// down is inherited by every later run on the same display as a drag that never
// ends, which is worse than a lost recording, so the release is owned here where the
// cleanup can reach it. `runDrag` sets it on the press and clears it once its own
// `mouseup` succeeds.
let heldButton = null;

// Release a press this process still owns. Synchronous on purpose: it runs inside a
// signal handler, where nothing after it is guaranteed to execute.
const releaseHeldButton = () => {
  if (!heldButton) return true;
  const { display, xdo } = heldButton;
  const result = releaseInjectedButton({
    display,
    xdo,
    env: xEnv({ DISPLAY: display }),
  });
  if (!result.ok) {
    say(result.error);
    return false;
  }
  heldButton = null;
  return true;
};

for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
]) {
  process.on(signal, () => {
    reap();
    process.exit(code);
  });
}
process.on("exit", reap);

const displayGeometry = () => {
  const out = spawnSync(xdotool(), ["getdisplaygeometry"], {
    env: xEnv({ DISPLAY }),
    encoding: "utf8",
  });
  const [width, height] = (out.stdout ?? "").trim().split(/\s+/).map(Number);
  return { width, height };
};

const spawnXvfb = (width, height) => {
  appendFileSync(xvfbLog, "\n--- new Xvfb ---\n");
  const server = track(
    spawn(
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
    ),
  );
  let stderr = "";
  server.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  xvfb = server;
  return () => stderr;
};

/**
 * Wait for the display to answer.
 *
 * The check for an existing server and the spawn are not atomic, so a second
 * process can win the display number first. That is not a failure: the server
 * exits with "already active" and the display is up, which is all this needs.
 */
const awaitDisplay = async (stderr) => {
  for (let i = 0; i < 100; i += 1) {
    if (displayUp()) return;
    if (xvfb?.exitCode !== null) {
      if (/already active|in use/i.test(stderr()) && displayUp()) {
        say(`display ${DISPLAY} was started concurrently, reusing it`);
        displayReused = true;
        return;
      }
      fail(
        `Xvfb exited (${xvfb?.exitCode}): ${stderr().split("\n").filter(Boolean).slice(-3).join(" | ")}`,
      );
    }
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
// The display is a machine-wide resource: two checkouts both start `:99`, and a
// lock kept in one of them would let the other restart the server mid-recording.
// It goes in the same machine-wide place as a `/tmp` destination's lock.
const DISPLAY_LOCKS = "/tmp/.qa-locks";

const displayLockPath = () =>
  join(DISPLAY_LOCKS, `display-${DISPLAY.replace(/[^\w]+/g, "")}.pid`);

const startDisplay = async (width, height) => {
  // The lock is claimed before anything is reused or restarted: a display that
  // another run is recording on must not be killed to make room, and it must not
  // be reused either, because the run that started it stops it when it finishes
  // and would cut this capture off half way through.
  displayLock = claimLock({
    lock: displayLockPath(),
    describe: `display ${DISPLAY}`,
    fail,
  });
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
    // Only the server this harness installed is restarted. Killing whatever
    // answers on the display number would take a desktop session that happens to
    // use it down with it.
    spawnSync("pkill", [
      "-f",
      `${join(SYSROOT, "usr", "bin", "Xvfb")} ${DISPLAY} `,
    ]);
    await sleep(300);
    if (displayUp())
      fail(
        `display ${DISPLAY} is ${size.width}x${size.height} and is not this harness's Xvfb. Stop it, or record with PILL_DISPLAY=101.`,
      );
  }
  displayReused = false;
  const stderr = spawnXvfb(width, height);
  await awaitDisplay(stderr);
  say(`display ${DISPLAY} up at ${width}x${height}`);
};

const stopDisplay = async () => {
  if (xvfb && xvfb.exitCode === null) {
    const server = xvfb;
    const exited = new Promise((done) => server.once("exit", done));
    server.kill("SIGTERM");
    // The lock is released only once the server is gone: a display that still
    // answers a probe after the signal would be reused by the next run and then
    // disappear under it.
    await Promise.race([
      exited,
      sleep(5_000).then(() => server.kill("SIGKILL")),
    ]);
    await Promise.race([exited, sleep(2_000)]);
  }
  xvfb = null;
  releaseArtifactDir(displayLock, { log: say });
  displayLock = null;
};

/* --------------------------------- pill --------------------------------- */

// The pipe error a pill raised, keyed by process, so `send` can report it
// without taking the whole pill handle apart.
const stdinErrors = new WeakMap();

const startPill = (extraEnv = {}) => {
  const pill = track(
    spawn(BINARY, [], {
      env: xEnv({
        DISPLAY,
        GDK_BACKEND: "x11",
        GDK_SCALE: "1",
        GSK_RENDERER: "cairo",
        ...extraEnv,
      }),
      stdio: ["pipe", "pipe", "pipe"],
    }),
  );
  const state = { stderr: "", stdout: "", stdinError: "" };
  // A write into a pipe the pill has already closed fails asynchronously, and an
  // unhandled stream error would end the run with a stack instead of the message
  // that could not be delivered; `send` reports it on the next attempt.
  pill.stdin.on("error", (error) => {
    state.stdinError = error.message;
  });
  stdinErrors.set(pill, state);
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

/**
 * Write one message to the pill, and fail loudly when it cannot land.
 *
 * A write into a closed pipe raises EPIPE asynchronously, which would otherwise
 * surface as an unhandled error far from the step that caused it; a write that
 * returns false means the pipe is full and the message is still buffered.
 */
const send = (pill, message) => {
  if (pill.exitCode !== null)
    fail(
      `cannot send ${message.type}: the pill exited with ${pill.exitCode}`,
      1,
    );
  if (pill.stdin.destroyed)
    fail(`cannot send ${message.type}: the pill's stdin is closed`, 1);
  const piped = stdinErrors.get(pill);
  if (piped?.stdinError)
    fail(`cannot send ${message.type}: ${piped.stdinError}`, 1);
  try {
    pill.stdin.write(`${JSON.stringify(message)}\n`);
  } catch (error) {
    fail(`cannot send ${message.type}: ${error.message}`, 1);
  }
};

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

const startCapture = (framesDir, width, height, fps, cursor = false) =>
  track(
    spawn(
      tool("ffmpeg"),
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "x11grab",
        // A gesture clip is about where the pointer went, so a scenario that
        // drives one asks for the cursor. `import` cannot draw it at all: the
        // cursor is not part of the root window, so only x11grab has it.
        "-draw_mouse",
        cursor ? "1" : "0",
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
    ),
  );

/**
 * How the encoder ended, said the way a log can use it.
 *
 * A child killed by a signal has no exit code: `exitCode` is null and the signal
 * lives in `signalCode`. Reporting "exit null" for the one case this check exists
 * for would send the reader looking for the wrong thing.
 */
const captureEnd = (capture) => {
  if (capture.exitCode !== null) return `exit ${capture.exitCode}`;
  if (capture.signalCode) return `SIG${capture.signalCode}`;
  return "no status";
};

const stopCapture = async (capture) => {
  if (capture.exitCode !== null) return captureEnd(capture);
  const exited = new Promise((done) => capture.once("exit", done));
  capture.kill("SIGINT");
  // A child that never answers SIGINT must not hang the run.
  await Promise.race([
    exited,
    sleep(5_000).then(() => capture.kill("SIGKILL")),
  ]);
  return captureEnd(capture);
};

/* --------------------------------- steps -------------------------------- */

/** Long enough for GTK to draw one frame of a state change. */
const PAINT_MS = 250;

/**
 * How long a step waits.
 *
 * Its own hold when it has one. When it only sends, one paint: a step that ends
 * before the toolkit has drawn the state its message asked for would be followed by
 * a message that replaces it unseen, and its caption and still would show a phase
 * it never reached.
 */
const holdFor = (step) => step.holdMs || (step.send?.length ? PAINT_MS : 0);

/**
 * The pointer half of a scenario.
 *
 * A step can send messages, but a drag is not a message: it is a press, a hold
 * past the long press, a path across the screen and a release. `xdotool` drives
 * all four on the display the capture is reading, so the frames show the pill
 * answering a real pointer instead of a sequence of states.
 *
 * The defaults are the gesture the docs describe by hand: press the pill's body,
 * hold past the 0.45s long press so the drag arms by the hold, travel at about
 * the speed a hand does, hold briefly at the boundary, then let go so release
 * settling can move the pill to the resting line. A `pressHoldMs` below the long press is not a
 * click on its own: the first travel step crosses `DRAG_SLOP`, which arms the
 * drag too.
 */
const MAX_DRAG_DURATION_MS = 60_000;

// A duration is either absent, and the default stands, or a finite number of
// milliseconds. Anything else fails with the field named: a coerced `NaN` reaches
// `setTimeout` as zero, so the gesture would run with a stage missing and the clip
// would be evidence for a drag that never happened. The bound keeps a scenario from
// holding the button down for days: a finite value is still a hold, and
// `pressHoldMs`, `moveMs` and `dwellMs` run with the button down. `settleMs` is
// capped the same way for consistency.
const dragDuration = (drag, label, fallback, fail) => {
  const value = drag[label];
  if (value === undefined) return fallback;
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms < 0)
    fail(`drag.${label} must be a number of milliseconds`);
  if (ms > MAX_DRAG_DURATION_MS)
    fail(`drag.${label} must be at most ${MAX_DRAG_DURATION_MS} milliseconds`);
  return ms;
};

// The press is recorded on the display lock before it is issued. If the record
// cannot be written, the button is not pressed: a press no run can find on the
// lock is the state this guards against.
const recordPressOnLock = (fail) => {
  if (!displayLock) return;
  try {
    displayQuarantinedHere = recordDisplayPress({
      lock: displayLock,
      display: DISPLAY,
    }).quarantinedHere;
  } catch (error) {
    fail(`cannot record the press on display ${DISPLAY}: ${error.message}`);
  }
};

/** One `[x, y]` drag endpoint, or a failure naming the field that is wrong. */
const dragPoint = (value, label) => {
  const isPoint =
    Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
  if (!isPoint) fail(`drag.${label} must be [x, y] in screen pixels`);
  return value;
};

/**
 * Replace this run's press record with its own PID, so the normal cleanup at the
 * end of the recording removes the lock. Left as it is, the record would outlive
 * the run that forgot the lock path and the next recording would refuse to start.
 */
const settlePressRecord = () => {
  if (!displayLock || !displayQuarantinedHere) return;
  try {
    displayQuarantinedHere = clearDisplayPress({
      lock: displayLock,
    }).quarantinedHere;
  } catch (error) {
    say(
      `could not clear the press record on display ${DISPLAY}: ${error.message}. The display stays locked until it is reset.`,
    );
  }
};

const runDrag = async (drag) => {
  const xdo = tool("xdotool");
  if (!xdo) fail("a drag step needs xdotool; run doctor");
  const from = dragPoint(drag.from, "from");
  const to = dragPoint(drag.to, "to");
  const pressHoldMs = dragDuration(drag, "pressHoldMs", 700, fail);
  const moveMs = dragDuration(drag, "moveMs", 300, fail);
  const dwellMs = dragDuration(drag, "dwellMs", 220, fail);
  const settleMs = dragDuration(drag, "settleMs", 900, fail);
  // Validate before pressing: each segment is a synchronous subprocess while
  // the button is down, so an unbounded count could leave it held indefinitely.
  let segments;
  try {
    segments = dragSegments(drag.steps);
  } catch (error) {
    fail(error.message);
  }
  // A failed command while the button is down cannot exit here: the gesture has
  // to be abandoned through the `finally`, or the pointer stays pressed after
  // the process is gone and every later run inherits a drag that never ended.
  // The failure is carried out instead, and raised once the release has run.
  let buttonDown = false;
  const run = (...args) => {
    const result = spawnSync(xdo, args, {
      env: xEnv({ DISPLAY }),
      encoding: "utf8",
      timeout: 2000,
    });
    if (result.status !== 0) {
      const message = `xdotool ${args[0]} failed: ${(result.stderr ?? "").slice(0, 200) || result.error?.message || `exit ${result.status}`}`;
      if (buttonDown) throw new Error(message);
      fail(message);
    }
  };
  run("mousemove", String(from[0]), String(from[1]));
  // The pill picks the pointer up on a motion event: a press delivered on a
  // pointer that never moved shows no hover state and no press dip.
  await sleep(120);
  // Include both subprocess calls in the bound; this conservatively brackets the
  // time the X server could have held the button, rather than trusting sleep totals.
  const pressedAt = performance.now();
  // A timed-out command may have delivered the press before it failed. Retain
  // cleanup ownership before issuing it, not only after a successful exit.
  heldButton = { display: DISPLAY, xdo };
  // The press is recorded on the display lock first. If the record cannot be
  // written, the button is not pressed: a press no run can find on the lock is the
  // state this guards against. The record is cleared by the normal settle once a
  // release is confirmed, and kept as a quarantine when it is not.
  recordPressOnLock(fail);
  run("mousedown", "1");
  buttonDown = true;
  let gestureError = null;
  let travelAtWall;
  let releasedAtWall;
  try {
    // Either way in arms the drag: this hold, if it is long enough, and the
    // first travel step below, which crosses `DRAG_SLOP` whatever the hold was.
    await sleep(pressHoldMs);
    for (let index = 1; index <= segments; index += 1) {
      const t = index / segments;
      run(
        "mousemove",
        String(Math.round(from[0] + (to[0] - from[0]) * t)),
        String(Math.round(from[1] + (to[1] - from[1]) * t)),
      );
      if (index === 1) travelAtWall = Date.now();
      await sleep(moveMs / segments);
    }
    // Hold still at the boundary before releasing; this also exposes held drift.
    await sleep(dwellMs);
  } catch (error) {
    gestureError = error;
  } finally {
    // Released on the failure path too: a button left down turns every later run
    // into a drag that never ends.
    releasedAtWall = Date.now();
    buttonDown = false;
    run("mouseup", "1");
    // Only now is nothing pressed: the tracker has to outlive the `try` so a signal
    // arriving mid-gesture can still release it.
    heldButton = null;
  }
  settlePressRecord();
  const heldMs = performance.now() - pressedAt;
  if (gestureError) fail(gestureError.message);
  try {
    validateHeldDuration(heldMs, drag.maxHeldMs);
  } catch (error) {
    fail(error.message);
  }
  await sleep(settleMs);
  return { heldMs, travelAtWall, releasedAtWall };
};

/** The xdotool arguments one pointer action needs, or null for an unknown one. */
const pointerCommand = (action, window) => {
  if (action.action === "move") {
    const { x, y, dx = 0, dy = 0 } = action;
    const absolute = Number.isFinite(x) && Number.isFinite(y);
    const cx = window.X + window.WIDTH / 2;
    const cy = window.Y + window.HEIGHT / 2;
    const px = absolute ? x : cx + dx;
    const py = absolute ? y : cy + dy;
    return [
      "mousemove",
      "--sync",
      String(Math.round(px)),
      String(Math.round(py)),
    ];
  }
  if (action.action === "down") return ["mousedown", "1"];
  if (action.action === "up") return ["mouseup", "1"];
  return null;
};

/**
 * Drive the real pointer over the pill with xdotool, the way a hand would.
 *
 * `x`/`y` are absolute screen pixels, measured from a recorded idle frame:
 * the capture screen size is fixed per scenario and the pill is bottom
 * anchored, so the pixel it sits at is stable - while window-relative guesses
 * drift with layer-shell sizing (the window surface is far larger than the
 * visible pill). The press-feedback and long-press states this harness has to
 * show are pointer-driven, so a scenario that only writes stdin messages
 * cannot reach them at all.
 */
const runPointer = async (actions) => {
  const xdotool = tool("xdotool");
  const run = (args) => {
    const result = spawnSync(xdotool, args, {
      env: xEnv({ DISPLAY }),
      encoding: "utf8",
    });
    if (result.status !== 0)
      fail(
        `xdotool ${args[0]} failed: ${(result.stderr ?? "").slice(0, 200) || `exit ${result.status}`}`,
        1,
      );
  };
  for (const action of actions) {
    if (action.action === "wait") {
      await sleep(action.ms ?? 50);
      continue;
    }
    const window = pillWindow();
    if (!window) fail("the pill has no window to point at", 1);
    const args = pointerCommand(action, window);
    if (!args) fail(`unknown pointer action ${action.action}`, 1);
    run(args);
    // One frame for GTK to deliver and paint the event before whatever comes
    // next, unless the action asks for its own pause.
    await sleep(action.after ?? 30);
  }
};

// Sample stills inside the step, never at its edge: a frame on the boundary
// carries the next segment's caption and makes the screenshot contradict the
// thing it is filed under. `sampleAt` moves the point, because the interesting
// instant of an animation is not always the middle. A drag samples only after the
// first move and before release: the whole step includes a long settle, while the
// held interval includes mousedown setup.
const stillAtMs = ({ step, dragTiming, startMs, endMs, context }) => {
  if (dragTiming && step.drag.maxHeldMs !== undefined) {
    return movementStillAt(
      dragTiming.travelAtWall,
      dragTiming.releasedAtWall,
      context.started,
    );
  }
  const sampleAt = Number(step.sampleAt ?? 0.6);
  return startMs + (endMs - startMs) * sampleAt;
};

// A segment is what the caption track draws and a mark is what the screenshot is
// filed under, so both are written together from the measured step window.
const recordStep = (context, step, { startMs, endMs, heldMs, dragTiming }) => {
  const held = heldMs === undefined ? {} : { heldMs };
  context.segments.push({
    caption: step.caption ?? "",
    startMs,
    endMs,
    ...held,
  });
  if (!step.label) return;
  context.marks.push({
    // The label names a file inside `screenshots/`; `..` in it would write
    // outside the artefacts directory.
    label: safeName(step.label, `shot-${context.marks.length + 1}`),
    atMs: stillAtMs({ step, dragTiming, startMs, endMs, context }),
  });
};

const runStep = async (context, step) => {
  const startMs = Date.now() - context.started;
  for (const message of step.send ?? []) send(context.pill, message);
  if (step.pointer) await runPointer(step.pointer);
  if (step.levelsMs) await sendLevels(context.pill, step.levelsMs);
  const dragTiming = step.drag ? await runDrag(step.drag) : undefined;
  // A step that holds for nothing ends before the toolkit has drawn the state its
  // message asked for, and the next message can replace it unseen: the caption and
  // the still then show a phase this step never reached. One paint is the floor.
  const hold = holdFor(step);
  if (hold) await sleep(hold);
  const endMs = Date.now() - context.started;
  recordStep(context, step, {
    startMs,
    endMs,
    heldMs: dragTiming?.heldMs,
    dragTiming,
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
  text
    // A backslash is ASS's own escape character, so it is doubled before the
    // other rewrites; otherwise `\N` in a caption becomes a line break.
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "(")
    .replace(/\}/g, ")")
    .replace(/\r?\n/g, "\\N");

/**
 * The caption track.
 *
 * The vendored ffmpeg is a static build without drawtext but with libass, so the
 * captions are an ASS track rather than text drawn inline. The text is pure
 * white because the validator looks for luma above 225 and `#F2F2F2` lands at
 * 224, which made the caption check pass or fail by clip.
 *
 * `scale` is how much the frames are shrunk on the way to the delivered GIF.
 * The captions are drawn before that resize, so a 20px style arrives at 10px
 * when a 1280 capture is delivered at 640 wide: the glyph strokes average down
 * to grey, and the validator's luma test then reads no caption at all. That
 * reported `captions: only 5% of frames carry a caption` for a clip whose
 * captions were on every frame. Authoring the band and the type at the capture
 * size and letting the whole frame shrink keeps the delivered proportions and
 * gives every stroke enough pixels to stay white.
 */
const FONT_SIZE = 20;

const assScript = ({
  segments,
  width,
  height,
  bandHeight,
  scale = 1,
  totalMs,
}) => {
  const captioned = segments.filter((segment) => segment.caption);
  const dialogue = captioned.map((segment, index) => {
    // A caption stays up until the next subtitle replaces it, and the validator
    // reads the last one from the middle of the clip — which lands in the tail
    // after the final step. Ending the last caption at the step instead of the
    // clip's end left that read staring at a blank band.
    const endMs =
      index === captioned.length - 1
        ? Math.max(segment.endMs, totalMs)
        : segment.endMs;
    return `Dialogue: 0,${assTimestamp(segment.startMs)},${assTimestamp(endMs)},Caption,,0,0,0,,${escapeAss(segment.caption)}`;
  });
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
    "Style: Caption,Satoshi," +
      [
        Math.round(FONT_SIZE * scale),
        "&H00FFFFFF,&H00FFFFFF,&H00161617,&H00161617,0,0,0,0,100,100,0,0,1,0,0,2",
        Math.round(12 * scale),
        Math.round(12 * scale),
        Math.round(8 * scale),
        "1",
      ].join(","),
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
  stages.push(`pad=iw:ih+${bandHeight}:0:0:0x161617`);
  stages.push(`subtitles=filename=${assFile}:fontsdir=${dirname(FONT)}`);
  return stages.join(",");
};

/** Crop, caption and pad the captured frames, appending a caption band. */
const renderCaptions = ({
  framesRaw,
  framesDir,
  segments,
  bandHeight,
  captureFps,
  focus,
  captionScale = 1,
}) => {
  const width = Math.round(focus.width * focus.scale);
  const height = Math.round(focus.height * focus.scale);
  // The band is reserved in the capture's own pixels, then shrunk with
  // everything else, so the delivered clip keeps the same proportions and the
  // type keeps the pixels it needs to stay white. Returns the band it drew.
  const band = Math.max(1, Math.round(bandHeight * captionScale));
  // Keyed by display: two concurrent runs must not overwrite each other's
  // subtitle file mid-encode.
  const assDir = join(
    SCRATCH,
    `pill-captions${DISPLAY.replace(/[^\w]+/g, "-")}`,
  );
  mkdirSync(assDir, { recursive: true });
  const assFile = join(assDir, "captions.ass");
  const totalMs =
    (readdirSync(framesRaw).filter((name) => name.endsWith(".png")).length /
      captureFps) *
    1000;
  writeFileSync(
    assFile,
    assScript({
      segments,
      width,
      height,
      bandHeight: band,
      scale: captionScale,
      totalMs,
    }),
  );
  const result = spawnSync(
    tool("ffmpeg"),
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-framerate",
      String(captureFps),
      "-start_number",
      "1",
      "-i",
      join(framesRaw, "f%06d.png"),
      "-vf",
      captionFilters(focus, band, assFile),
      "-start_number",
      "1",
      join(framesDir, "f%06d.png"),
    ],
    { env: xEnv(), encoding: "utf8", timeout: 30 * 60 * 1000 },
  );
  if (result.status !== 0)
    fail(`caption pass failed: ${(result.stderr ?? "").slice(-500)}`, 1);
  return band;
};

/* ------------------------------- artifacts ------------------------------ */

const writeTimeline = (outDir, value) =>
  writeFileSync(join(outDir, "timeline.json"), JSON.stringify(value, null, 2));

/**
 * Describe the clip that was actually delivered.
 *
 * encode.mjs resamples the capture to the GIF rate, so a caption's start frame
 * in the capture is not its start frame in the GIF. The frames are extracted
 * beside the GIF and the timeline is expressed in the GIF's own frame base;
 * validate.mjs reads that instead of the capture when the directory is present,
 * which is what lets an installed tesseract check a pill clip.
 */
const recordDeliveredTimeline = ({ outDir, facts, segments }) => {
  const report = JSON.parse(
    readFileSync(join(outDir, "encode-report.json"), "utf8"),
  );
  const { file, fps: gifFps, frames: gifFrames } = report.gif;
  const gifFramesDir = join(outDir, "gif-frames");
  mkdirSync(gifFramesDir, { recursive: true });
  for (const stale of readdirSync(gifFramesDir))
    rmSync(join(gifFramesDir, stale));
  // Decode the delivered GIF on a regular time grid. Optimized GIF frames can
  // carry unequal delays, so their frame numbers are not timestamps. Reading
  // the GIF itself also checks the output rather than its pre-encode source.
  const result = spawnSync(tool("ffmpeg"), [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    join(outDir, file),
    "-vf",
    `fps=${gifFps}`,
    "-q:v",
    "2",
    "-start_number",
    "0",
    join(gifFramesDir, "f%06d.jpg"),
  ]);
  if (result.status !== 0) {
    fail(
      `could not re-time the capture to the GIF: ${String(result.stderr).slice(-300)}`,
    );
  }
  const extracted = readdirSync(gifFramesDir).filter((name) =>
    name.endsWith(".jpg"),
  ).length;
  // The optimized GIF's frame count is unrelated to the size of this time
  // grid. A zero-sample decode, however, cannot verify any caption.
  if (extracted === 0) fail(`no frames could be sampled from ${file}`, 1);
  return {
    ...facts,
    gif: { file, fps: gifFps, frames: gifFrames, sampledFrames: extracted },
    timeline: segments.map((segment) => {
      const endFrame = Math.round((segment.endMs / 1000) * gifFps);
      return {
        action: "subtitle",
        text: segment.caption,
        startFrame: Math.round((segment.startMs / 1000) * gifFps),
        endFrame,
        captionEndFrame: endFrame,
      };
    }),
  };
};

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
  const scenarioArg = positional(argv, 1, { options: ["--out", "--width"] });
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
  // Captions are burned in with libass, after the capture. Finding out then
  // wastes the recording.
  if (!ffmpegHasSubtitles())
    fail("ffmpeg with the subtitles filter is required; run doctor");
  // The encoder probes the GIF after writing it, so a missing ffprobe would
  // surface after the capture and the encode have already been paid for.
  if (!mediaToolOk("ffprobe"))
    fail("ffprobe is required by encode.mjs; run doctor");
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

/** Fail with the field that is wrong, rather than three steps later. */
const requireSteps = (scenario, label) => {
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) {
    fail(`${label} has no steps; a scenario needs at least one`);
  }
  const invalid = scenario.steps.findIndex(
    (step) => !step || typeof step !== "object",
  );
  if (invalid >= 0) fail(`${label} step ${invalid + 1} is not an object`);
};

const parseScenario = (path) => {
  const scenario = JSON.parse(readFileSync(path, "utf8"));
  requireSteps(scenario, basename(path));
  const screen = {
    width: Number(scenario.screen?.width ?? 640),
    height: Number(scenario.screen?.height ?? 400),
  };
  return {
    scenario,
    name: safeName(scenario.name ?? basename(path, ".json")),
    screen,
    focus: focusOf(scenario, screen),
    fps: Number(scenario.fps ?? 30),
    bandHeight: Number(scenario.captionBand ?? 36),
  };
};

// ffmpeg can stop early on a full disk or a display that went away and still leave
// 20 frames behind: enough to encode, and not enough to be the flow. ffmpeg exits
// 255 when SIGINT ends it, which is how every recording ends; any other ending
// means it stopped on its own, and it can do that with a partial frame sequence
// that still looks like a complete capture. A child that ignored SIGINT and had to
// be killed reports its signal instead of a code.
const assertCaptureEnded = ({ framesRaw, captureEnded, captureErr }) => {
  const frameCount = readdirSync(framesRaw).filter((file) =>
    file.endsWith(".png"),
  ).length;
  if (frameCount < 20)
    fail(
      `only ${frameCount} frames were captured. ${captureErr.slice(-300)}`,
      1,
    );
  if (!["exit 0", "exit 255"].includes(captureEnded))
    fail(
      `the capture ended with ${captureEnded} after ${frameCount} frames. ${captureErr.slice(-300)}`,
      1,
    );
  return frameCount;
};

// The rate is the spacing of the frames themselves. `context.started` is before
// ffmpeg is up and the measurement is after the display is down, so dividing by it
// counts setup and teardown as capture, understates the rate, and shifts every
// caption after the first.
const measureCaptureFps = ({ framesRaw, frameCount, requested }) => {
  const stamps = readdirSync(framesRaw)
    .filter((file) => file.endsWith(".png"))
    .map((file) => statSync(join(framesRaw, file)).mtimeMs)
    .sort((a, b) => a - b);
  const span = (stamps.at(-1) - stamps[0]) / 1000;
  return span > 0 ? Number(((frameCount - 1) / span).toFixed(1)) : requested;
};

const record = async () => {
  const scenarioPath = requireRecordInputs();
  const { scenario, name, screen, focus, fps, bandHeight } =
    parseScenario(scenarioPath);
  // Checked before the display starts, so a bad value fails before the capture
  // is paid for rather than after the GIF is written.
  const outWidth = Math.round(focus.width * focus.scale);
  const widthArg = opt("--width", String(Math.min(outWidth, 640)));
  if (!Number.isFinite(Number(widthArg))) {
    fail(`--width must be a number, got "${widthArg}"`);
  }
  const outDir = artifactDir(opt("--out", null), name);
  const framesRaw = join(outDir, "frames-raw");
  const framesDir = join(outDir, "frames");
  const shotsDir = join(outDir, "screenshots");
  const lock = claimOutput(outDir);
  heldLock = lock;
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

  // The clock starts with the capture, not after the lead-in below: frames are
  // already being written while ffmpeg settles, and a clock started afterwards
  // shifts every caption and every named still about 400ms early.
  const started = Date.now();
  const capture = startCapture(
    framesRaw,
    screen.width,
    screen.height,
    fps,
    Boolean(scenario.cursor),
  );
  let captureErr = "";
  // Assigned in the `finally` below, on the success path as well as the failure
  // path: an initial value here would never be read.
  let captureEnded;
  capture.stderr.on("data", (chunk) => {
    captureErr += String(chunk);
  });
  await sleep(400);

  const context = { pill, started, segments: [], marks: [] };
  // The encoder, the pill and the display are owned by this run, so they are
  // released on the failure path too: a scenario that throws must not leave an
  // ffmpeg writing frames or a display holding the port for the next attempt.
  try {
    for (const step of scenario.steps ?? []) await runStep(context, step);
    await sleep(Number(scenario.tailMs ?? 600));
  } finally {
    // A scenario that ends with `quit` has already closed the pipe, and a
    // second message is not an error worth failing a finished recording over.
    if (pill.exitCode === null && pill.stdin.writable)
      pill.stdin.write(`${JSON.stringify({ type: "quit" })}\n`);
    await sleep(200);
    captureEnded = await stopCapture(capture);
    if (pill.exitCode === null) pill.kill("SIGTERM");
    await stopDisplay();
  }

  const frameCount = assertCaptureEnded({
    framesRaw,
    captureEnded,
    captureErr,
  });
  const measuredFps = measureCaptureFps({
    framesRaw,
    frameCount,
    requested: fps,
  });

  const outHeight = Math.round(focus.height * focus.scale);
  // `encode.mjs` writes a `yuv420p` MP4 at this width, which cannot hold an odd
  // number: an odd `--width` fails the encode after the GIF is already written.
  // It is resolved before the captions are drawn, because the type has to be
  // authored at the size the resize leaves it.
  const gifWidth = String(Math.max(2, Math.round(Number(widthArg) / 2) * 2));
  const band = renderCaptions({
    framesRaw,
    framesDir,
    segments: context.segments,
    bandHeight,
    // The rate the frames actually arrived at: giving ffmpeg the requested rate
    // makes a slow capture a fast clip and every caption after the first arrives
    // late.
    captureFps: measuredFps,
    focus,
    captionScale: Math.max(1, outWidth / Number(gifWidth)),
  });
  const facts = {
    name,
    scenario: basename(scenarioPath),
    url: `x11grab:${DISPLAY}`,
    viewport: { width: outWidth, height: outHeight + band },
    focus,
    capturedFrames: frameCount,
    captureFps: measuredFps,
    gifFps: fps,
    segments: context.segments,
    marks: context.marks,
    window,
  };
  // Written before the encode because encode.mjs reads captureFps, gifFps and
  // viewport from it, then rewritten once the delivery exists so the caption
  // read-back indexes the frames a reviewer actually sees.
  writeTimeline(outDir, facts);
  writeStills({
    marks: context.marks,
    framesDir,
    shotsDir,
    frameCount,
    measuredFps,
  });

  say("encoding the GIF");
  runStage("encode", [
    join(SKILL, "scripts", "encode.mjs"),
    outDir,
    "--width",
    gifWidth,
  ]);
  const delivered = recordDeliveredTimeline({
    outDir,
    facts,
    segments: context.segments,
  });
  writeTimeline(outDir, delivered);
  runStage("validate", [join(SKILL, "scripts", "validate.mjs"), outDir]);
  releaseOutput(lock);
  heldLock = null;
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
