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
