// The Tauri OS plugin exposes synchronous getters. Keep that contract, including
// the lowercase `OsType` the plugin returns from `type()`, so shared UI copy
// (for example permission instructions) renders the same in the preview as in
// the desktop app.
//
// The platform comes from the query string so the preview can render any
// platform's window chrome, which is otherwise only reachable on that OS.
import type { OsType } from "@tauri-apps/plugin-os";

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

export const type = (): OsType => readPlatform();

export const version = (): string => "preview";
export const arch = (): string => "x86_64";
