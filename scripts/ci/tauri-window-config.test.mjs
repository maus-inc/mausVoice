#!/usr/bin/env node
/**
 * Window config parity guard.
 *
 * `tauri.<platform>.conf.json` is merged with `tauri.conf.json` by JSON Merge Patch
 * (RFC 7396), and a merge patch *replaces* an array rather than merging it. So the moment a
 * platform file names `app.windows`, that file owns the whole window definition and the base
 * file's copy stops applying on that platform. Every field the platform file forgets silently
 * reverts to the schema default: `visible` back to true, `additionalBrowserArgs` gone, the
 * minimum size back to Tauri's own.
 *
 * The alternative would be to leave the windows out of the platform files and configure the
 * frame at runtime, which cannot express `titleBarStyle: Overlay` (a build-time macOS style).
 *
 * So the duplication is real and the only honest guard is a test that keeps it exact: the three
 * window objects must be identical except for the keys listed below, and each exception must
 * have a stated reason.
 *
 * Run with `node --test scripts/ci/tauri-window-config.test.mjs`.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const CONFIG_DIR = path.join(ROOT, "apps", "desktop", "src-tauri");

const readWindow = (file) => {
  const config = JSON.parse(readFileSync(path.join(CONFIG_DIR, file), "utf8"));
  const windows = config?.app?.windows;
  assert.ok(Array.isArray(windows), `${file} must declare app.windows`);
  assert.equal(windows.length, 1, `${file} must declare exactly one window`);
  return windows[0];
};

const BASE = readWindow("tauri.conf.json");
const MACOS = readWindow("tauri.macos.conf.json");
const LINUX = readWindow("tauri.linux.conf.json");

/**
 * The only keys a platform file may change, and why.
 *
 * A frame is either the OS's or ours. Windows keeps ours, so it takes the base file unchanged.
 * macOS keeps a native title bar and draws the traffic lights over the content, which is the
 * only combination Tauri accepts for `trafficLightPosition`. Linux hands the frame to the
 * window manager, so it only needs decorations turned on.
 */
const ALLOWED = {
  "tauri.macos.conf.json": [
    "decorations",
    "titleBarStyle",
    "hiddenTitle",
    "trafficLightPosition",
  ],
  "tauri.linux.conf.json": ["decorations"],
};

const differences = (file, window) => {
  const allowed = new Set(ALLOWED[file] ?? []);
  const keys = new Set([...Object.keys(BASE), ...Object.keys(window)]);
  return [...keys].filter(
    (key) =>
      !allowed.has(key) &&
      JSON.stringify(BASE[key]) !== JSON.stringify(window[key]),
  );
};

test("the minimum width keeps the shell's navigation reachable", () => {
  // `apps/desktop/src/components/dashboard/DashboardPage.tsx` hides the sidebar
  // at MUI's `sm` breakpoint and nothing replaces it, so a window narrower than
  // 600 has no way to reach Settings or any other destination. Microsoft asks
  // for a minimum of at most 500 epx so the narrower snap zones accept the
  // window, and this app cannot go there until a compact navigation surface
  // exists, so the minimum stays at the widest of the two constraints and the
  // Snap Layouts claim stops at zones at least this wide.
  // https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/ui/apply-snap-layout-menu
  assert.ok(
    BASE.minWidth >= 600,
    `minWidth ${BASE.minWidth} is below the shell's navigation breakpoint`,
  );
});

test("the base window stays frameless so Windows keeps the custom caption", () => {
  assert.equal(BASE.decorations, false);
  assert.equal(BASE.titleBarStyle, undefined);
  assert.equal(BASE.trafficLightPosition, undefined);
});

test("the macOS window keeps a native title bar with the traffic lights over it", () => {
  // Tauri documents `trafficLightPosition` as requiring both of these, and a
  // mismatch shows up as the lights sitting in the wrong place rather than as a
  // build error.
  assert.equal(MACOS.decorations, true);
  assert.equal(MACOS.titleBarStyle, "Overlay");
  // AppKit draws the window title centred in that bar, and the renderer draws
  // the wordmark at the leading edge, so without this the name appears twice.
  assert.equal(MACOS.hiddenTitle, true);
  assert.ok(MACOS.trafficLightPosition, "the lights need a stated position");
});

test("the Linux window lets the desktop environment draw its frame", () => {
  assert.equal(LINUX.decorations, true);
  assert.equal(LINUX.titleBarStyle, undefined);
});

/**
 * The renderer's side of the pairing, read out of the module that owns it.
 *
 * Copying `40` and `20` into this file would assert that two literals still
 * equal each other, which stays green while the renderer moves. Reading the
 * source means a changed bar height fails here until `trafficLightPosition`
 * follows it, which is the whole point of the guard.
 */
const GEOMETRY = readFileSync(
  path.join(
    ROOT,
    "apps",
    "desktop",
    "src",
    "components",
    "root",
    "titleBarGeometry.ts",
  ),
  "utf8",
);

const geometryNumber = (name) => {
  const match = GEOMETRY.match(new RegExp(`export const ${name} = (\\d+);`));
  assert.ok(match, `titleBarGeometry.ts must export a numeric ${name}`);
  return Number(match[1]);
};

const geometryLeadingInset = () => {
  // `MAC_TRAFFIC_LIGHT_INSET` is a sum whose first term is where the first
  // light starts: `20 + 3 * 12 + 2 * 8 + 12`.
  const match = GEOMETRY.match(
    /export const MAC_TRAFFIC_LIGHT_INSET = (\d+) \+/,
  );
  assert.ok(match, "MAC_TRAFFIC_LIGHT_INSET must start with the leading inset");
  return Number(match[1]);
};

test("the macOS traffic lights sit centred in the bar the renderer draws", () => {
  // A 14pt AppKit button centred in the bar starts at (barHeight - 14) / 2. If
  // the bar height or the inset moves in the renderer, the lights and the
  // branding stop lining up, and nothing else catches it.
  const barHeight = geometryNumber("TITLE_BAR_HEIGHT");
  const lightHeight = 14;
  assert.equal(
    MACOS.trafficLightPosition.y,
    (barHeight - lightHeight) / 2,
    "trafficLightPosition.y must centre the lights in the bar",
  );
  assert.equal(
    MACOS.trafficLightPosition.x,
    geometryLeadingInset(),
    "the first light must start where MAC_TRAFFIC_LIGHT_INSET reserves room",
  );
});

for (const [file, window] of [
  ["tauri.macos.conf.json", MACOS],
  ["tauri.linux.conf.json", LINUX],
]) {
  test(`${file} differs from the base only in its frame keys`, () => {
    assert.deepEqual(
      differences(file, window),
      [],
      `${file} must repeat every base window field it does not intentionally change`,
    );
  });
}
