// The Tauri OS plugin exposes synchronous getters. Keep that contract so
// shared UI copy (for example permission instructions) renders consistently.
//
// The platform comes from the query string so the preview can render any
// platform's window chrome, which is otherwise only reachable on that OS.
export type PreviewPlatform = "macos" | "windows" | "linux";

const readPlatform = (): PreviewPlatform => {
  const requested = new URLSearchParams(window.location.search).get("platform");
  if (
    requested === "windows" ||
    requested === "linux" ||
    requested === "macos"
  ) {
    return requested;
  }
  return "macos";
};

export const platform = (): PreviewPlatform => readPlatform();

export const type = (): "Darwin" | "Windows_NT" | "Linux" => {
  const current = readPlatform();
  if (current === "windows") return "Windows_NT";
  if (current === "linux") return "Linux";
  return "Darwin";
};

export const version = (): string => "preview";
export const arch = (): string => "x86_64";
