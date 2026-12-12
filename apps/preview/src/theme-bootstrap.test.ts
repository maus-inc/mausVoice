// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const preview = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const desktop = readFileSync(
  new URL("../../desktop/index.html", import.meta.url),
  "utf8",
);
const scriptOf = (html: string) =>
  html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
const bootstrap = scriptOf(preview);

describe("preview startup theme", () => {
  it("shares the desktop bootstrap logic and scheme-specific canvas fallbacks", () => {
    expect(bootstrap).toBeTruthy();
    expect(bootstrap).toBe(scriptOf(desktop));
    expect(preview).toContain(
      'html[data-mui-color-scheme="dark"] body {\n        background-color: var(--app-palette-level0, #0c0c0d);',
    );
    expect(preview).toContain(
      'html[data-mui-color-scheme="light"] body {\n        background-color: var(--app-palette-level0, #f3f4f6);',
    );
  });

  it.each([
    ["light", true, "light"],
    ["dark", false, "dark"],
    ["system", false, "light"],
    ["system", true, "dark"],
    [undefined, false, "light"],
  ])(
    "resolves %s against system dark=%s before rendering",
    (mode, systemDark, expected) => {
      const dataset: Record<string, string> = {};
      runInNewContext(bootstrap!, {
        localStorage: {
          getItem: (key: string) => (key === "mui-mode" ? mode : null),
        },
        window: { matchMedia: () => ({ matches: systemDark }) },
        document: { documentElement: { dataset } },
      });
      expect(dataset.muiColorScheme).toBe(expected);
    },
  );

  it("falls back to system when storage is inaccessible", () => {
    const dataset: Record<string, string> = {};
    runInNewContext(bootstrap!, {
      localStorage: {
        getItem: () => {
          throw new Error("blocked");
        },
      },
      window: { matchMedia: () => ({ matches: true }) },
      document: { documentElement: { dataset } },
    });
    expect(dataset.muiColorScheme).toBe("dark");
  });
});
