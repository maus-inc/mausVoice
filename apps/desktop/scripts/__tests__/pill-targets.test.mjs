import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { pillBuildTargetsFor } from "../pill-targets.mjs";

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

describe("Linux packages ship a spawnable pill", () => {
  const bundle = JSON.parse(
    readFileSync(
      join(repoRoot, "apps/desktop/src-tauri/tauri.conf.json"),
      "utf8",
    ),
  ).bundle;

  it("packages the resources directory the pill is copied into", () => {
    expect(bundle.resources).toContain("resources/*");
  });

  it("makes the deb depend on the layer-shell runtime library", () => {
    expect(bundle.linux.deb.depends).toContain("libgtk-layer-shell0");
  });

  it("makes the rpm require the layer-shell soname", () => {
    expect(bundle.linux.rpm.depends).toContain("libgtk-layer-shell.so.0");
  });
});
