#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const androidRoot = join(repoRoot, "apps", "android");
const sdkRoot =
  process.env.ANDROID_HOME ||
  process.env.ANDROID_SDK_ROOT ||
  "/tmp/android-sdk";
const adb = join(sdkRoot, "platform-tools", "adb");
const emulator = join(sdkRoot, "emulator", "emulator");
const avd = process.env.ANDROID_AVD || "mausui";
const defaultOut = join(repoRoot, "artifacts", "android-visual");
const packageName = "com.mausvoice.mobile.debug";
const previewActivity = `${packageName}/com.mausvoice.mobile.preview.PreviewPlaneActivity`;

const screens = [
  "onboarding",
  "home",
  "history",
  "settings",
  "provider",
  "styles",
  "dictionary",
  "permissions",
  "link",
  "sync",
  "chat",
  "diagnostics",
  "gallery",
];

function parseArgs(argv) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) {
      args._.push(value);
      continue;
    }
    const key = value.slice(2);
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      args[key] = next;
      index += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || repoRoot,
    encoding: "utf8",
    timeout: options.timeout || 120_000,
    stdio: options.stdio || "pipe",
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure) {
    const detail = [result.stdout, result.stderr]
      .filter(Boolean)
      .join("\n")
      .trim();
    throw new Error(
      `${basename(command)} ${args.join(" ")} failed (${result.status})\n${detail}`,
    );
  }
  return result;
}

function adbRun(args, options = {}) {
  return run(adb, args, options);
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

function connectedDevices() {
  const result = adbRun(["devices"], { allowFailure: true });
  return (result.stdout || "")
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 2 && parts[1] === "device")
    .map((parts) => parts[0]);
}

function targetSerial(args) {
  const requested = args.serial || process.env.ANDROID_SERIAL;
  if (requested) {
    const devices = connectedDevices();
    if (!devices.includes(requested)) {
      throw new Error(
        `Device ${requested} is not attached (${devices.join(", ") || "none"}).`,
      );
    }
    return requested;
  }
  const devices = connectedDevices();
  if (devices.length === 1) return devices[0];
  if (devices.length === 0) return null;
  throw new Error(
    `More than one device is attached (${devices.join(", ")}). Pass --serial or set ANDROID_SERIAL.`,
  );
}

function adbTarget(serial, args, options = {}) {
  return adbRun(["-s", serial, ...args], options);
}

async function waitForDevice(serial, timeoutMs = 300_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const state = adbRun(["-s", serial, "get-state"], {
      allowFailure: true,
    }).stdout.trim();
    if (state === "device") {
      const boot = adbTarget(
        serial,
        ["shell", "getprop", "sys.boot_completed"],
        {
          allowFailure: true,
        },
      ).stdout.trim();
      if (boot === "1") return;
    }
    await sleep(3000);
  }
  throw new Error(
    `Device ${serial} did not finish booting within ${timeoutMs}ms.`,
  );
}

async function boot(args) {
  const existing = targetSerial(args);
  if (existing) {
    await waitForDevice(existing);
    console.log(`Using attached device ${existing}.`);
    return existing;
  }
  if (!existsSync(emulator)) {
    throw new Error(`Emulator binary not found at ${emulator}. Run doctor.`);
  }
  console.log(
    `Booting ${avd} without hardware acceleration. This takes a few minutes.`,
  );
  const child = spawn(
    emulator,
    [
      "-avd",
      avd,
      "-no-window",
      "-gpu",
      "swiftshader_indirect",
      "-accel",
      "off",
      "-memory",
      "2048",
      "-cores",
      "2",
      "-no-snapshot",
      "-no-audio",
      "-no-boot-anim",
    ],
    {
      cwd: repoRoot,
      detached: true,
      stdio: "ignore",
      env: { ...process.env, ANDROID_I_WANT_MY_TCG: "yes" },
    },
  );
  child.unref();
  const serial = "emulator-5554";
  await waitForDevice(serial, 360_000);
  console.log(`Booted ${serial}.`);
  return serial;
}

function simulateBattery(serial) {
  adbTarget(serial, ["shell", "dumpsys", "battery", "unplug"], {
    allowFailure: true,
  });
  adbTarget(serial, ["shell", "dumpsys", "battery", "set", "level", "38"], {
    allowFailure: true,
  });
  adbTarget(serial, ["shell", "dumpsys", "battery", "set", "status", "3"], {
    allowFailure: true,
  });
}

function wakeDevice(serial) {
  adbTarget(
    serial,
    ["shell", "settings", "put", "system", "screen_off_timeout", "2147483647"],
    {
      allowFailure: true,
    },
  );
  adbTarget(serial, ["shell", "svc", "power", "stayon", "true"], {
    allowFailure: true,
  });
  adbTarget(serial, ["shell", "input", "keyevent", "224"], {
    allowFailure: true,
  });
  adbTarget(serial, ["shell", "wm", "dismiss-keyguard"], {
    allowFailure: true,
  });
}

function prepareDevice(serial) {
  simulateBattery(serial);
  wakeDevice(serial);
  adbTarget(serial, ["shell", "input", "keyevent", "82"]);
  adbTarget(serial, [
    "shell",
    "settings",
    "put",
    "global",
    "window_animation_scale",
    "0",
  ]);
  adbTarget(serial, [
    "shell",
    "settings",
    "put",
    "global",
    "transition_animation_scale",
    "0",
  ]);
  adbTarget(serial, [
    "shell",
    "settings",
    "put",
    "global",
    "animator_duration_scale",
    "0",
  ]);
  adbTarget(
    serial,
    ["shell", "settings", "put", "global", "hide_error_dialogs", "0"],
    { allowFailure: true },
  );
  adbTarget(
    serial,
    ["shell", "settings", "put", "secure", "anr_show_background", "0"],
    { allowFailure: true },
  );
}

function install(serial) {
  console.log("Building the debug APK.");
  run(join(androidRoot, "gradlew"), ["--no-daemon", ":app:assembleDebug"], {
    cwd: androidRoot,
    timeout: 900_000,
    stdio: "inherit",
  });
  const apk = join(
    androidRoot,
    "app",
    "build",
    "outputs",
    "apk",
    "debug",
    "app-debug.apk",
  );
  if (!existsSync(apk)) throw new Error(`APK missing at ${apk}`);
  console.log(`Installing ${apk}.`);
  adbTarget(serial, ["install", "-r", apk], { timeout: 180_000 });
  adbTarget(serial, ["shell", "pm", "clear", packageName], {
    allowFailure: true,
  });
  adbTarget(
    serial,
    ["shell", "pm", "grant", packageName, "android.permission.RECORD_AUDIO"],
    {
      allowFailure: true,
    },
  );
  adbTarget(
    serial,
    [
      "shell",
      "pm",
      "grant",
      packageName,
      "android.permission.POST_NOTIFICATIONS",
    ],
    {
      allowFailure: true,
    },
  );
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function launchPreview(serial, screen, theme) {
  adbTarget(serial, ["shell", "am", "force-stop", packageName], {
    allowFailure: true,
  });
  wakeDevice(serial);
  const power = adbTarget(serial, ["shell", "dumpsys", "power"], {
    allowFailure: true,
  }).stdout;
  if (!power.includes("mWakefulness=Awake")) return false;
  adbTarget(
    serial,
    [
      "shell",
      "am",
      "start",
      "-W",
      "-n",
      previewActivity,
      "--es",
      "preview_screen",
      screen,
      "--es",
      "preview_theme",
      theme,
    ],
    { allowFailure: true, timeout: 90_000 },
  );
  return true;
}

function dumpUi(serial) {
  return (
    adbTarget(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"], {
      allowFailure: true,
      timeout: 60_000,
    }).stdout || ""
  );
}

function dismissAnrIfVisible(serial) {
  const focus = adbTarget(serial, ["shell", "dumpsys", "window"], {
    allowFailure: true,
  }).stdout;
  if (!focus.includes("Application Not Responding")) return false;
  const xml = dumpUi(serial);
  const wait = xml.match(
    /text="Wait"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/,
  );
  if (!wait) return false;
  const x = Math.round((Number(wait[1]) + Number(wait[3])) / 2);
  const y = Math.round((Number(wait[2]) + Number(wait[4])) / 2);
  adbTarget(serial, ["shell", "input", "tap", String(x), String(y)], {
    allowFailure: true,
  });
  console.log("Dismissed an Android ANR dialog.");
  return true;
}

function waitForPreviewFocus(serial) {
  let focus = "";
  for (let attempt = 0; attempt < 60; attempt += 1) {
    dismissAnrIfVisible(serial);
    focus = adbTarget(serial, ["shell", "dumpsys", "window"], {
      allowFailure: true,
    }).stdout;
    if (
      focus.includes("mCurrentFocus") &&
      focus.includes("PreviewPlaneActivity")
    )
      return true;
    sleepSync(2000);
  }
  return false;
}

function screenshotPng(serial) {
  const png = spawnSync(adb, ["-s", serial, "exec-out", "screencap", "-p"], {
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (png.error) throw png.error;
  return png.status === 0 && png.stdout && png.stdout.length >= 12_000
    ? png.stdout
    : null;
}

function captureScreen(serial, theme, screen, dir) {
  const label = `${theme}/${screen}`;
  console.log(`Capturing ${label}.`);
  if (!launchPreview(serial, screen, theme))
    return `${label}: device is not awake`;
  if (!waitForPreviewFocus(serial))
    return `${label}: preview activity did not become focused`;
  let settled = false;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    sleepSync(attempt === 0 ? 12_000 : 6_000);
    dismissAnrIfVisible(serial);
    const xml = dumpUi(serial);
    if (xml.includes("Application Not Responding")) continue;
    const labels = [...xml.matchAll(/text="([^"]+)"/g)]
      .map((match) => match[1].trim())
      .filter((text) => text && !/^\d{1,2}:\d{2}$/.test(text));
    if (labels.length >= 3) {
      settled = true;
      break;
    }
  }
  if (!settled) return `${label}: preview never left the splash screen`;
  const png = screenshotPng(serial);
  if (!png) return `${label}: screenshot was empty or captured the splash`;
  writeFileSync(join(dir, `${screen}.png`), png);
  const xml = adbTarget(
    serial,
    ["exec-out", "uiautomator", "dump", "/dev/tty"],
    { allowFailure: true, timeout: 60_000 },
  );
  if (xml.stdout) writeFileSync(join(dir, `${screen}.xml`), xml.stdout);
  return `${label}: captured`;
}

function capture(serial, args) {
  const themes = String(args.themes || "light,dark")
    .split(",")
    .filter(Boolean);
  const selected = String(args.screens || screens.join(","))
    .split(",")
    .filter(Boolean);
  const outRoot = resolve(args.out || defaultOut);
  const log = [];
  for (const theme of themes) {
    const dir = join(outRoot, theme);
    mkdirSync(dir, { recursive: true });
    for (const screen of selected)
      log.push(captureScreen(serial, theme, screen, dir));
  }
  const meta = {
    capturedAt: new Date().toISOString(),
    serial,
    packageName,
    themes,
    screens: selected,
    result: log,
  };
  writeFileSync(
    join(outRoot, "capture.json"),
    `${JSON.stringify(meta, null, 2)}\n`,
  );
  writeFileSync(join(outRoot, "capture.log"), `${log.join("\n")}\n`);
  console.log(`Wrote ${log.length} capture results to ${outRoot}.`);
  return outRoot;
}

function report(outRoot) {
  const entries = [];
  for (const theme of ["light", "dark"]) {
    const dir = join(outRoot, theme);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)
      .filter((name) => name.endsWith(".png"))
      .sort()) {
      const screen = file.replace(/\.png$/, "");
      entries.push({ theme, screen, src: `${theme}/${file}` });
    }
  }
  if (entries.length === 0) {
    console.log("No captures to report.");
    return;
  }
  const sections = ["light", "dark"].map((theme) => {
    const cards = entries
      .filter((entry) => entry.theme === theme)
      .map(
        (entry) =>
          `<figure><a href="${entry.src}"><img src="${entry.src}" alt="${theme} ${entry.screen}"></a><figcaption>${theme} / ${entry.screen}</figcaption></figure>`,
      )
      .join("\n");
    return `<h2>${theme}</h2><div class="grid">${cards}</div>`;
  });
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>mausVoice Android preview evidence</title>
<style>
body{font-family:ui-sans-serif,system-ui,sans-serif;margin:24px;background:#f5f2ed;color:#1a1712}
h1{font-size:24px;margin:0 0 4px}p{color:#6b6760;margin:0 0 24px}
h2{font-size:16px;text-transform:uppercase;letter-spacing:.08em;margin:32px 0 12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px}
figure{margin:0;background:#fdfbf8;border:1px solid #e0dbd2;border-radius:12px;padding:12px}
img{width:100%;display:block;border-radius:8px;border:1px solid #e0dbd2}
figcaption{font-size:12px;color:#6b6760;padding-top:8px}
</style></head><body>
<h1>mausVoice Android preview evidence</h1>
<p>Debug preview plane, generated by <code>scripts/android/visual-harness.mjs</code>.</p>
${sections.join("\n")}
</body></html>
`;
  writeFileSync(join(outRoot, "index.html"), html);
  console.log(`Wrote ${join(outRoot, "index.html")}.`);
}

function doctor() {
  const checks = [
    ["adb", adb],
    ["emulator", emulator],
    ["android project", androidRoot],
    ["gradle wrapper", join(androidRoot, "gradlew")],
  ];
  let failed = false;
  for (const [label, path] of checks) {
    const ok = existsSync(path);
    console.log(`${ok ? "ok" : "missing"}  ${label}: ${path}`);
    if (!ok) failed = true;
  }
  const devices = connectedDevices();
  console.log(`devices: ${devices.length ? devices.join(", ") : "none"}`);
  if (!existsSync(join(sdkRoot, "emulator"))) {
    console.log(
      `fix: install the Android command-line tools and an emulator image into ${sdkRoot}`,
    );
  }
  if (devices.length === 0) {
    console.log(
      `fix: start ${avd} with "node scripts/android/visual-harness.mjs boot", or attach a device.`,
    );
  }
  if (failed) process.exitCode = 1;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || "help";
  if (command === "help") {
    console.log(`mausVoice Android visual harness

  node scripts/android/visual-harness.mjs doctor
  node scripts/android/visual-harness.mjs boot
  node scripts/android/visual-harness.mjs install
  node scripts/android/visual-harness.mjs capture [--themes light,dark] [--screens home,settings] [--out DIR]
  node scripts/android/visual-harness.mjs report [--out DIR]
  node scripts/android/visual-harness.mjs all

Environment: ANDROID_HOME, ANDROID_AVD, ANDROID_SERIAL.
`);
    return;
  }
  if (command === "doctor") return doctor();
  if (command === "boot") return void (await boot(args));
  const serial = targetSerial(args);
  if (!serial) throw new Error("No device. Run boot or pass --serial.");
  if (command === "install") return install(serial);
  if (command === "capture") {
    prepareDevice(serial);
    return capture(serial, args);
  }
  if (command === "report") return report(resolve(args.out || defaultOut));
  if (command === "all") {
    const device = await boot(args);
    prepareDevice(device);
    install(device);
    const outRoot = capture(device, args);
    report(outRoot);
    return;
  }
  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
