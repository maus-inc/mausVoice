import { describe, expect, it } from "vitest";
import type { Platform } from "../../utils/platform.utils";
import { type TitleBarChrome, titleBarChrome } from "./titleBarGeometry";

/**
 * The dialog overlay fix reads this contract instead of the platform name, so
 * the chrome each platform owns is pinned here once. macOS is the platform no
 * automated native run reaches: `tauri-driver` drives Windows and Linux only,
 * so this table plus the macOS packaging job are what hold that path honest.
 */
describe("title bar chrome ownership", () => {
  it.each<[Platform, TitleBarChrome]>([
    [
      "windows",
      {
        captionCells: true,
        reserveTrafficLights: false,
        dragRegion: true,
        resizeGrips: true,
      },
    ],
    [
      "macos",
      {
        captionCells: false,
        reserveTrafficLights: true,
        dragRegion: true,
        resizeGrips: false,
      },
    ],
    [
      "linux",
      {
        captionCells: false,
        reserveTrafficLights: false,
        dragRegion: false,
        resizeGrips: false,
      },
    ],
    [
      "unknown",
      {
        captionCells: true,
        reserveTrafficLights: false,
        dragRegion: true,
        resizeGrips: true,
      },
    ],
  ])("%s", (platform, expected) => {
    expect(titleBarChrome(platform)).toEqual(expected);
  });

  it("never claims both painted cells and a reserved native cluster", () => {
    for (const platform of ["windows", "macos", "linux", "unknown"] as const) {
      const chrome = titleBarChrome(platform);
      expect(chrome.captionCells && chrome.reserveTrafficLights).toBe(false);
    }
  });
});
