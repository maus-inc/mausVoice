import { chmodSync, copyFileSync, existsSync, statSync } from "node:fs";

// Which native pill binaries a build for `targetTriple` must produce.
//
// macOS links `rust_macos_pill` into the app, so it ships no sidecar. Windows
// and Linux each spawn a separate binary, and both are packaged out of
// `src-tauri/resources`, the only directory `bundle.resources` ships. A target
// with no entry here produces no pill and the app falls back to the Tauri
// overlay at runtime.
export function pillBuildTargetsFor(targetTriple) {
  if (targetTriple.includes("windows")) {
    return [
      { packageDir: "rust_windows_pill", binaryName: "mausvoice-windows-pill" },
    ];
  }
  if (targetTriple.includes("linux")) {
    return [{ packageDir: "rust_gtk_pill", binaryName: "mausvoice-gtk-pill" }];
  }
  return [];
}

// Copy the binary a pill build produced into the directory the bundle ships.
// Throws instead of returning a status: a package that lost its pill falls back
// to the Tauri overlay at runtime, which is the failure this step exists to stop.
export function installPillArtifact({ sourcePath, destPath, needsExecutable }) {
  if (!existsSync(sourcePath)) {
    throw new Error(
      `the build reported success but produced no binary at ${sourcePath}. ` +
        `Packaging a pill-less app would fall back to the Tauri overlay.`,
    );
  }

  copyFileSync(sourcePath, destPath);
  if (!needsExecutable) return;

  chmodSync(destPath, 0o755);
  const { mode } = statSync(destPath);
  if ((mode & 0o111) === 0) {
    throw new Error(
      `${destPath} is not executable (mode ${(mode & 0o777).toString(8)}); ` +
        `the app cannot spawn it.`,
    );
  }
}
