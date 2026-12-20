import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  resolveTauriBinary,
  resolveTauriDriver,
  shouldBuildApp,
  tauriDriverArgs,
} from "../webdriver/driver-paths.js";

const projectRoot = "/repo/apps/desktop";

describe("tauri-driver resolution", () => {
  it("falls back to the cargo bin directory", () => {
    expect(resolveTauriDriver({}, "/home/dev", "linux")).toBe(
      path.resolve("/home/dev", ".cargo", "bin", "tauri-driver"),
    );
  });

  it("prefers the vendored driver the setup script exports", () => {
    expect(
      resolveTauriDriver(
        { TAURI_DRIVER_BIN: "/tmp/vend/drivers/tauri-driver/tauri-driver" },
        "/home/dev",
      ),
    ).toBe("/tmp/vend/drivers/tauri-driver/tauri-driver");
  });

  it("uses the Windows driver filename on win32", () => {
    expect(resolveTauriDriver({}, "/home/dev", "win32")).toBe(
      path.resolve("/home/dev", ".cargo", "bin", "tauri-driver.exe"),
    );
  });

  it("passes the loader wrapper as the native driver when exported", () => {
    expect(
      tauriDriverArgs({
        MAUSVOICE_WEBKIT_WEBDRIVER:
          "/tmp/vend/runtime-libs/bin/WebKitWebDriver",
      }),
    ).toEqual([
      "--native-driver",
      "/tmp/vend/runtime-libs/bin/WebKitWebDriver",
    ]);
  });

  it("adds no arguments when the host supplies its own driver", () => {
    expect(tauriDriverArgs({})).toEqual([]);
  });
});

describe("tauri binary resolution", () => {
  it("defaults to the crate's debug target", () => {
    expect(
      resolveTauriBinary({ projectRoot, env: {}, platform: "linux" }),
    ).toBe(
      path.resolve(projectRoot, "src-tauri", "target", "debug", "mausVoice"),
    );
  });

  it("follows CARGO_TARGET_DIR, which the vendored toolchain sets", () => {
    expect(
      resolveTauriBinary({
        projectRoot,
        env: { CARGO_TARGET_DIR: "/tmp/cargo-target" },
        platform: "linux",
      }),
    ).toBe(path.resolve("/tmp/cargo-target", "debug", "mausVoice"));
  });

  it("uses the Windows binary name on win32", () => {
    expect(
      resolveTauriBinary({ projectRoot, env: {}, platform: "win32" }),
    ).toBe(
      path.resolve(
        projectRoot,
        "src-tauri",
        "target",
        "debug",
        "mausVoice.exe",
      ),
    );
  });

  it("lets an explicit application path win", () => {
    expect(
      resolveTauriBinary({
        projectRoot,
        env: { TAURI_APPLICATION_PATH: "build/mausVoice" },
        platform: "linux",
      }),
    ).toBe(path.resolve(projectRoot, "build", "mausVoice"));
  });
});

describe("build decision", () => {
  it("builds when no application path is given", () => {
    expect(shouldBuildApp({})).toBe(true);
  });

  it("skips the build when the caller points at its own binary", () => {
    expect(shouldBuildApp({ TAURI_APPLICATION_PATH: "build/mausVoice" })).toBe(
      false,
    );
  });
});
