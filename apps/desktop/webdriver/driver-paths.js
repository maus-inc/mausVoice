import os from "node:os";
import path from "node:path";

// The three paths the WebDriver run depends on, kept pure so they can be
// tested without spawning a driver or building the app.

// tauri-driver resolves `WebKitWebDriver` from PATH on Linux. The vendored
// payload keeps its driver behind the G28 loader wrapper, which PATH
// resolution cannot start unaided, so the wrapper is passed as
// --native-driver when setup-toolchain.sh exported it.
export const tauriDriverArgs = (env = process.env) =>
  env.MAUSVOICE_WEBKIT_WEBDRIVER
    ? ["--native-driver", env.MAUSVOICE_WEBKIT_WEBDRIVER]
    : [];

export const resolveTauriDriver = (
  env = process.env,
  home = os.homedir(),
  platform = process.platform,
) => {
  if (env.TAURI_DRIVER_BIN) return path.resolve(env.TAURI_DRIVER_BIN);
  const binaryName = platform === "win32" ? "tauri-driver.exe" : "tauri-driver";
  return path.join(home, ".cargo", "bin", binaryName);
};

// A caller that built the app itself points TAURI_APPLICATION_PATH at it, and
// rebuilding inside the run would discard that work and fail where pnpm is not
// on PATH.
export const shouldBuildApp = (env = process.env) =>
  !env.TAURI_APPLICATION_PATH;

export const resolveTauriBinary = ({
  projectRoot,
  env = process.env,
  platform = process.platform,
}) => {
  if (env.TAURI_APPLICATION_PATH) {
    return path.resolve(projectRoot, env.TAURI_APPLICATION_PATH);
  }

  const binaryName = platform === "win32" ? "mausVoice.exe" : "mausVoice";
  const targetDir = env.CARGO_TARGET_DIR
    ? path.resolve(env.CARGO_TARGET_DIR)
    : path.resolve(projectRoot, "src-tauri", "target");
  return path.join(targetDir, "debug", binaryName);
};
