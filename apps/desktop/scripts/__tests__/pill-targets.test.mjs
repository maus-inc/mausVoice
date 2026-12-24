import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { installPillArtifact, pillBuildTargetsFor } from "../pill-targets.mjs";

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

const GTK_PILL = {
  packageDir: "rust_gtk_pill",
  binaryName: "mausvoice-gtk-pill",
};
const WINDOWS_PILL = {
  packageDir: "rust_windows_pill",
  binaryName: "mausvoice-windows-pill",
};

describe("pillBuildTargetsFor", () => {
  it("builds the GTK pill for both Linux architectures the release ships", () => {
    expect(pillBuildTargetsFor("x86_64-unknown-linux-gnu")).toEqual([GTK_PILL]);
    expect(pillBuildTargetsFor("aarch64-unknown-linux-gnu")).toEqual([
      GTK_PILL,
    ]);
  });

  it("builds the Windows pill for Windows targets", () => {
    expect(pillBuildTargetsFor("x86_64-pc-windows-msvc")).toEqual([
      WINDOWS_PILL,
    ]);
    expect(pillBuildTargetsFor("aarch64-pc-windows-msvc")).toEqual([
      WINDOWS_PILL,
    ]);
  });

  it("builds no sidecar for macOS, which links its pill into the app", () => {
    expect(pillBuildTargetsFor("aarch64-apple-darwin")).toEqual([]);
    expect(pillBuildTargetsFor("universal-apple-darwin")).toEqual([]);
  });
});

const bundle = JSON.parse(
  readFileSync(
    join(repoRoot, "apps/desktop/src-tauri/tauri.conf.json"),
    "utf8",
  ),
).bundle;

describe("Linux packages ship a spawnable pill", () => {
  it("packages the resources directory the pill is copied into", () => {
    expect(bundle.resources).toContain("resources/*");
  });

  it("makes the deb depend on the layer-shell runtime library", () => {
    expect(bundle.linux.deb.depends).toContain("libgtk-layer-shell0");
  });

  it("makes the rpm require the 64-bit layer-shell soname", () => {
    expect(bundle.linux.rpm.depends).toContain(
      "libgtk-layer-shell.so.0()(64bit)",
    );
  });
});

describe("Linux packages declare every library the app binary loads", () => {
  it("makes the deb depend on libxdo3, which enigo links against", () => {
    expect(bundle.linux.deb.depends).toContain("libxdo3");
  });

  it("makes the rpm require the 64-bit libxdo soname", () => {
    expect(bundle.linux.rpm.depends).toContain("libxdo.so.3()(64bit)");
  });
});

describe("installPillArtifact", () => {
  const dirs = [];
  const posix = process.platform !== "win32";

  function workdir() {
    const dir = mkdtempSync(join(tmpdir(), "pill-artifact-"));
    dirs.push(dir);
    return dir;
  }

  function pillFiles(name) {
    const dir = workdir();
    const sourcePath = join(dir, name);
    const destPath = join(dir, "resources", name);
    mkdirSync(join(dir, "resources"));
    writeFileSync(sourcePath, "pill", { mode: 0o644 });
    return { sourcePath, destPath };
  }

  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  it("copies the binary the build produced", () => {
    const { sourcePath, destPath } = pillFiles("mausvoice-gtk-pill");

    installPillArtifact({ sourcePath, destPath, needsExecutable: posix });

    expect(readFileSync(destPath, "utf8")).toBe("pill");
  });

  it.skipIf(!posix)("makes the copied binary executable", () => {
    const { sourcePath, destPath } = pillFiles("mausvoice-gtk-pill");

    installPillArtifact({ sourcePath, destPath, needsExecutable: true });

    expect(statSync(destPath).mode & 0o777).toBe(0o755);
  });

  it("fails when the build produced no binary", () => {
    const dir = workdir();

    expect(() =>
      installPillArtifact({
        sourcePath: join(dir, "absent"),
        destPath: join(dir, "dest"),
        needsExecutable: true,
      }),
    ).toThrow(/produced no binary/);
  });

  it("leaves a Windows copy without an execute bit", () => {
    const { sourcePath, destPath } = pillFiles("mausvoice-windows-pill.exe");

    installPillArtifact({ sourcePath, destPath, needsExecutable: false });

    expect(readFileSync(destPath, "utf8")).toBe("pill");
    expect(statSync(destPath).mode & 0o111).toBe(0);
  });
});
