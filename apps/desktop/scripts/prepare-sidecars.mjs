#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pillBuildTargetsFor } from "./pill-targets.mjs";
import { validateSherpaRuntimeDlls } from "./sidecar-runtime-dlls.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(scriptDir, "..");
const repoRoot = resolve(desktopDir, "../..");
const sidecarManifestPath = join(
  repoRoot,
  "packages",
  "rust_transcription",
  "Cargo.toml",
);
const cargoTargetDirOverride = process.env.CARGO_TARGET_DIR?.trim() || null;
const rustTargetDir = cargoTargetDirOverride
  ? isAbsolute(cargoTargetDirOverride)
    ? cargoTargetDirOverride
    : resolve(repoRoot, cargoTargetDirOverride)
  : join(repoRoot, "packages", "rust_transcription", "target");
const tauriBinariesDir = join(desktopDir, "src-tauri", "binaries");

// These are the runtime DLLs shipped by sherpa-onnx's Windows shared build.
// Never copy arbitrary DLLs from Cargo's profile directory into the app
// bundle: build tools and unrelated native dependencies may be present there.
const WINDOWS_SHERPA_RUNTIME_DLLS = new Set([
  "onnxruntime.dll",
  "onnxruntime_providers_shared.dll",
  "sherpa-onnx-c-api.dll",
  "sherpa-onnx-cxx-api.dll",
]);

// The essential subset the sidecar imports directly. A missing entry here means
// the sidecar cannot start, so packaging fails closed on any of these.
const REQUIRED_SHERPA_RUNTIME_DLLS = new Set([
  "onnxruntime.dll",
  "sherpa-onnx-c-api.dll",
]);

const buildTarget =
  process.env.CARGO_BUILD_TARGET?.trim() ||
  process.env.TAURI_ENV_TARGET_TRIPLE?.trim() ||
  null;
const targetTriple = buildTarget || resolveHostTargetTriple();
const buildProfile =
  process.env.MAUSVOICE_SIDECAR_PROFILE === "release" ? "release" : "debug";
const requireNativeGpuSidecar =
  process.env.MAUSVOICE_REQUIRE_GPU_SIDECAR === "true";
const executableSuffix = isWindowsTarget(targetTriple) ? ".exe" : "";

if (!existsSync(sidecarManifestPath)) {
  fail(`Missing sidecar manifest at ${sidecarManifestPath}`);
}

mkdirSync(tauriBinariesDir, { recursive: true });

const cpuSidecarPath = buildAndCopy("rust-transcription-cpu", false);
prepareSherpaWindowsRuntime();
prepareOnnxRuntimeLibrary();
const gpuBuildState = resolveGpuBuildState(targetTriple);

if (gpuBuildState.canBuildNative) {
  const gpuSidecarPath = buildAndCopy("rust-transcription-gpu", true, {
    allowFailure: !requireNativeGpuSidecar,
  });

  if (!gpuSidecarPath) {
    mirrorCpuSidecarAsGpu(cpuSidecarPath);
  }
} else {
  if (requireNativeGpuSidecar) {
    fail(
      `Native GPU sidecar is required for ${targetTriple}, but unavailable: ${gpuBuildState.reason}`,
    );
  }

  console.warn(
    `[sidecar] Skipping native GPU sidecar build for ${targetTriple}: ${gpuBuildState.reason}`,
  );
  mirrorCpuSidecarAsGpu(cpuSidecarPath);
}

function sleepSync(ms) {
  try {
    const sab = new SharedArrayBuffer(4);
    const int32 = new Int32Array(sab);
    Atomics.wait(int32, 0, 0, ms);
    return;
  } catch {
    // Atomics.wait unavailable — try Node process sleep.
  }
  if (tryNodeProcessSleep(ms)) {
    return;
  }
  busyWait(ms);
}

function describeSpawnFailure(res) {
  const reason =
    res?.error?.code ||
    res?.error?.message ||
    (res?.signal ? `signal:${res.signal}` : "") ||
    (res?.status ?? "unknown");
  if (res?.error?.message && reason !== res.error.message) {
    return { reason, suffix: ` — ${res.error.message}` };
  }
  if (res?.signal) {
    return { reason, suffix: ` — killed by signal ${res.signal}` };
  }
  return { reason, suffix: "" };
}

function tryNodeProcessSleep(ms) {
  try {
    const res = spawnSync(
      process.execPath,
      ["-e", `setTimeout(()=>{}, ${ms})`],
      {
        stdio: "ignore",
      },
    );
    if (!res?.error && res?.status === 0) {
      return true;
    }
    const { reason, suffix } = describeSpawnFailure(res);
    console.warn(`[sidecar] sleepSync spawnSync failed: ${reason}${suffix}`);
    return false;
  } catch {
    return false;
  }
}

function busyWait(ms) {
  // Final spawnSync attempt before CPU busy-wait. The first attempt in
  // sleepSync may have failed on a transient issue, so a second attempt
  // can still recover before burning CPU in a tight loop.
  if (tryNodeProcessSleep(ms)) {
    return;
  }
  const start = Date.now();
  while (Date.now() - start < ms) {
    // intentional empty
  }
}

function buildAndCopy(binaryName, gpuEnabled, options = {}) {
  const allowFailure = options.allowFailure === true;
  const cargoArgs = [
    "build",
    "--locked",
    "--manifest-path",
    sidecarManifestPath,
    "--bin",
    binaryName,
  ];

  if (buildTarget) {
    cargoArgs.push("--target", buildTarget);
  }

  if (buildProfile === "release") {
    cargoArgs.push("--release");
  }

  if (gpuEnabled) {
    cargoArgs.push(
      "--features",
      resolveGpuCargoFeatures(targetTriple).join(","),
    );
  }

  // Transient network failures (e.g. GitHub 500 for sherpa-onnx) can
  // break the first attempt. Retry with back-off, reusing the existing
  // `run` helper so no new `cargo` PATH hotspot is introduced.
  const maxAttempts = 3;
  let buildOk = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const isLastAttempt = attempt === maxAttempts;
    // Intermediate failures should not abort the process; only the final
    // attempt respects the caller's allowFailure flag.
    const currentAllowFailure = isLastAttempt ? allowFailure : true;
    const ok = run("cargo", cargoArgs, repoRoot, {
      allowFailure: currentAllowFailure,
    });
    if (ok) {
      buildOk = true;
      break;
    }
    // `run` already logged the failure when allowFailure is true
    if (!isLastAttempt) {
      // Exponential backoff with jitter to reduce thundering-herd retries.
      const baseDelayMs = 5000;
      const maxDelayMs = 30000;
      const exponential = baseDelayMs * 2 ** (attempt - 1);
      const jitter = randomInt(0, 1000);
      const backoffMs = Math.min(exponential + jitter, maxDelayMs);
      console.warn(
        `[sidecar] Retrying cargo build for ${binaryName} (${attempt}/${maxAttempts}) in ${backoffMs}ms — transient network may have caused sherpa download 500`,
      );
      sleepSync(backoffMs);
    }
  }
  if (!buildOk) {
    return null;
  }

  const sourceBinaryPath = buildArtifactPath(
    `${binaryName}${executableSuffix}`,
  );
  const destinationBinaryPath = join(
    tauriBinariesDir,
    `${binaryName}-${targetTriple}${executableSuffix}`,
  );

  if (!existsSync(sourceBinaryPath)) {
    fail(`Expected sidecar binary was not produced: ${sourceBinaryPath}`);
  }

  copyFileSync(sourceBinaryPath, destinationBinaryPath);
  if (!isWindowsTarget(targetTriple)) {
    chmodSync(destinationBinaryPath, 0o755);
  }

  console.log(
    `[sidecar] Prepared ${binaryName} for ${targetTriple}: ${destinationBinaryPath}`,
  );

  return destinationBinaryPath;
}

function buildArtifactPath(fileName) {
  return join(
    rustTargetDir,
    ...(buildTarget ? [buildTarget] : []),
    buildProfile,
    fileName,
  );
}

function prepareSherpaWindowsRuntime() {
  if (!isWindowsTarget(targetTriple)) {
    return;
  }

  const profileDir = join(
    rustTargetDir,
    ...(buildTarget ? [buildTarget] : []),
    buildProfile,
  );
  if (!existsSync(profileDir)) {
    return;
  }

  // Keep on-disk names for copy (Windows filesystems may use OnnxRuntime.dll)
  // and compare required names case-insensitively in validateSherpaRuntimeDlls.
  const runtimeDlls = readdirSync(profileDir).filter((name) =>
    WINDOWS_SHERPA_RUNTIME_DLLS.has(name.toLowerCase()),
  );

  // Fail closed: the shared sherpa-onnx build must produce the DLLs the sidecar
  // actually imports. If even the essential subset is absent the sidecar would
  // exit before main()/before announcing its bound port, so surface it as a
  // hard build error rather than a warning.
  const { missingRequired, missingOptional } = validateSherpaRuntimeDlls(
    runtimeDlls,
    REQUIRED_SHERPA_RUNTIME_DLLS,
    WINDOWS_SHERPA_RUNTIME_DLLS,
  );

  if (missingRequired.length > 0) {
    fail(
      `Sherpa-onnx Windows runtime is missing required DLLs: ${missingRequired.join(", ")} ` +
        `(found: ${runtimeDlls.join(", ") || "none"}) in ${profileDir}`,
    );
  }

  if (missingOptional.length > 0) {
    console.warn(
      `[sidecar] Sherpa Windows runtime may be incomplete; missing: ${missingOptional.join(", ")}`,
    );
  }

  for (const name of runtimeDlls) {
    const destinationDir = join(tauriBinariesDir, "onnxruntime");
    mkdirSync(destinationDir, { recursive: true });
    // Always emit the canonical lowercase name the sidecar loader looks up.
    copyFileSync(
      join(profileDir, name),
      join(destinationDir, name.toLowerCase()),
    );
    console.log(`[sidecar] Prepared sherpa Windows runtime: ${name}`);
  }
}

function prepareOnnxRuntimeLibrary() {
  const libraryName = onnxRuntimeLibraryName(targetTriple);
  const sourcePath = buildArtifactPath(libraryName);
  if (!existsSync(sourcePath)) {
    fail(
      `Expected ONNX Runtime library was not provisioned by the sidecar build: ${sourcePath}`,
    );
  }

  const destinationDir = join(tauriBinariesDir, "onnxruntime");
  const destinationPath = join(destinationDir, libraryName);
  mkdirSync(destinationDir, { recursive: true });
  copyFileSync(sourcePath, destinationPath);
  console.log(
    `[sidecar] Prepared ONNX Runtime ${libraryName}: ${destinationPath}`,
  );
}

function onnxRuntimeLibraryName(target) {
  if (isWindowsTarget(target)) {
    return "onnxruntime.dll";
  }
  if (isAppleTarget(target)) {
    return "libonnxruntime.dylib";
  }
  return "libonnxruntime.so";
}

function mirrorCpuSidecarAsGpu(cpuSidecarPath) {
  const gpuDestinationPath = join(
    tauriBinariesDir,
    `rust-transcription-gpu-${targetTriple}${executableSuffix}`,
  );
  copyFileSync(cpuSidecarPath, gpuDestinationPath);
  if (!isWindowsTarget(targetTriple)) {
    chmodSync(gpuDestinationPath, 0o755);
  }

  console.warn(
    `[sidecar] Using CPU sidecar binary for rust-transcription-gpu on ${targetTriple}: ${gpuDestinationPath}`,
  );
}

function run(command, args, cwd, options = {}) {
  const allowFailure = options.allowFailure === true;
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
  });

  if (result.status !== 0) {
    const rendered = [command, ...args].join(" ");
    if (allowFailure) {
      console.warn(
        `[sidecar] Command failed (${result.status ?? "unknown"}): ${rendered}`,
      );
      return false;
    }
    fail(`Command failed (${result.status ?? "unknown"}): ${rendered}`);
  }

  return true;
}

function resolveHostTargetTriple() {
  const result = spawnSync("rustc", ["-vV"], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: process.env,
  });

  if (result.status === 0 && result.stdout) {
    const hostLine = result.stdout
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("host:"));
    const hostTriple = hostLine?.slice("host:".length).trim();
    if (hostTriple) {
      return hostTriple;
    }
  }

  const fallback = mapPlatformArchToTarget(process.platform, process.arch);
  if (fallback) {
    return fallback;
  }

  fail(
    `Unable to determine Rust host target triple for platform=${process.platform} arch=${process.arch}`,
  );
}

function mapPlatformArchToTarget(platform, arch) {
  if (platform === "darwin" && arch === "arm64") {
    return "aarch64-apple-darwin";
  }
  if (platform === "darwin" && arch === "x64") {
    return "x86_64-apple-darwin";
  }
  if (platform === "win32" && arch === "x64") {
    return "x86_64-pc-windows-msvc";
  }
  if (platform === "win32" && arch === "arm64") {
    return "aarch64-pc-windows-msvc";
  }
  return null;
}

function isWindowsTarget(target) {
  return target.includes("windows");
}

function isAppleTarget(target) {
  return target.includes("apple-darwin");
}

function supportsNativeGpuSidecar(target) {
  return isAppleTarget(target) || target.includes("windows");
}

function resolveGpuCargoFeatures(target) {
  if (isAppleTarget(target)) {
    return ["gpu", "gpu-metal"];
  }

  if (target.includes("windows")) {
    return ["gpu", "gpu-vulkan"];
  }

  fail(`No GPU cargo feature mapping exists for ${target}`);
}

function resolveGpuBuildState(target) {
  if (!supportsNativeGpuSidecar(target)) {
    return {
      canBuildNative: false,
      reason: "native GPU sidecar builds are unsupported on this platform",
    };
  }

  if (isWindowsTarget(target)) {
    const vulkanSdkDir = process.env.VULKAN_SDK?.trim();
    if (!vulkanSdkDir || !existsSync(vulkanSdkDir)) {
      return {
        canBuildNative: false,
        reason: "VULKAN_SDK is not set to an existing directory",
      };
    }
  }

  return {
    canBuildNative: true,
    reason: null,
  };
}

// --- Native pill overlays (platform-specific) ---
// macOS links its pill into the app, so only Windows and Linux produce a
// sidecar binary. Each one lands in `src-tauri/resources` for the bundle.
for (const { packageDir, binaryName } of pillBuildTargetsFor(targetTriple)) {
  buildNativePill(packageDir, binaryName);
}

/// Decide what a failed pill build means.
///
/// A failed pill build used to be a warning only, which let a release
/// ship with a stale (or missing) pill binary while the build looked
/// green: the app falls back to the Tauri overlay, so long-press, drag
/// and the pause/cancel controls silently keep their old behaviour.
/// Treat it as fatal for release/CI builds, and keep it non-fatal for
/// local dev where a developer may not have the platform toolchain
/// installed — but only when a previously built binary exists to use.
function pillBuildFailureHandled(binaryName) {
  const message = `[sidecar] ${binaryName} build FAILED`;
  const allowFailure =
    process.env.MAUSVOICE_ALLOW_PILL_BUILD_FAILURE === "true";
  const isCI = process.env.CI === "true";
  if (!allowFailure && (buildProfile === "release" || isCI)) {
    fail(
      `${message}. Refusing to package a stale or missing pill binary — ` +
        `fix the build above, or set MAUSVOICE_ALLOW_PILL_BUILD_FAILURE=true to override.`,
    );
  }

  const pillDestPath = join(
    desktopDir,
    "src-tauri",
    "resources",
    `${binaryName}${executableSuffix}`,
  );
  if (!existsSync(pillDestPath)) {
    fail(
      `${message}. No previously built binary exists at ${pillDestPath} — ` +
        `the build cannot proceed with a missing pill binary.`,
    );
  }

  console.warn(`${message}; continuing with the previously built binary.`);
}

function buildNativePill(packageDir, binaryName) {
  const pillManifestPath = join(repoRoot, "packages", packageDir, "Cargo.toml");

  if (!existsSync(pillManifestPath)) {
    fail(
      `[sidecar] ${binaryName} manifest not found at ${pillManifestPath}. ` +
        `A target that spawns a pill cannot package without its crate.`,
    );
  }

  const pillTargetDir = cargoTargetDirOverride
    ? isAbsolute(cargoTargetDirOverride)
      ? cargoTargetDirOverride
      : resolve(repoRoot, cargoTargetDirOverride)
    : join(repoRoot, "packages", packageDir, "target");

  const pillCargoArgs = [
    "build",
    "--locked",
    "--manifest-path",
    pillManifestPath,
    "--bin",
    binaryName,
  ];

  if (buildTarget) {
    pillCargoArgs.push("--target", buildTarget);
  }

  if (buildProfile === "release") {
    pillCargoArgs.push("--release");
  }

  const buildOk = run("cargo", pillCargoArgs, repoRoot, {
    allowFailure: true,
  });

  if (!buildOk) {
    // A failed pill build used to be a warning only (see helper below).
    pillBuildFailureHandled(binaryName);
    return;
  }

  const pillSourcePath = join(
    pillTargetDir,
    ...(buildTarget ? [buildTarget] : []),
    buildProfile,
    `${binaryName}${executableSuffix}`,
  );

  const resourcesDir = join(desktopDir, "src-tauri", "resources");
  mkdirSync(resourcesDir, { recursive: true });
  const pillDestPath = join(resourcesDir, `${binaryName}${executableSuffix}`);

  if (!existsSync(pillSourcePath)) {
    fail(
      `[sidecar] ${binaryName} build reported success but produced no binary at ` +
        `${pillSourcePath}. Packaging a pill-less app would fall back to the ` +
        `Tauri overlay without a build failure.`,
    );
  }

  copyFileSync(pillSourcePath, pillDestPath);
  if (!isWindowsTarget(targetTriple)) {
    chmodSync(pillDestPath, 0o755);
    const { mode } = statSync(pillDestPath);
    if ((mode & 0o111) === 0) {
      fail(
        `[sidecar] ${pillDestPath} is not executable (mode ` +
          `${(mode & 0o777).toString(8)}); the app cannot spawn it.`,
      );
    }
  }
  console.log(`[sidecar] Prepared ${binaryName}: ${pillDestPath}`);
}

function fail(message) {
  console.error(`[sidecar] ${message}`);
  process.exit(1);
}
