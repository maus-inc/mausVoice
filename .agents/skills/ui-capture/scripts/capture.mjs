#!/usr/bin/env node
/**
 * ui-capture: record a browser storyboard into a frame sequence for a smooth GIF.
 *
 *   node capture.mjs <storyboard.json> [--out DIR] [--fps 30] [--capture-fps 60]
 *   node capture.mjs --example            # print the storyboard schema and exit
 *
 * The storyboard is JSON (see ../references/storyboard.md). capture.mjs launches
 * Chromium through the same resolution order as the repo's playwright.config.ts,
 * installs scripts/overlay.js before the first paint, then runs the storyboard
 * while a capture loop writes viewport JPEGs to <out>/frames/. A paced screenshot
 * loop reaches ~60fps on a headless host, so the GIF can be encoded at a true
 * 30fps from real frames rather than resampled duplicates.
 *
 * Outputs under <out>/:
 *   frames/f000001.jpg ...   captured frames, in order
 *   screenshots/<label>.png  one still per `screenshot` step (static evidence)
 *   timeline.json            per-step frame ranges, subtitles and scene markers
 *
 * Exit code is non-zero on any failed step, so a wrapper can stop before encoding.
 */
import { localeOption } from "./context-options.mjs";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const OVERLAY = join(HERE, "overlay.js");

const log = (line = "") => process.stdout.write(`${line}\n`);

/* ------------------------------------------------------------------ *
 * Browser resolution: mirror playwright.config.ts so the same sandbox
 * rules apply (explicit override, bundled, @sparticuz, vendored tree).
 * ------------------------------------------------------------------ */

const sandboxLibsEnv = () => {
  const env = { ...process.env };
  const libs = process.env.PLAYWRIGHT_SANDBOX_LIBS;
  if (libs) {
    env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${libs}:${env.LD_LIBRARY_PATH}` : libs;
  }
  return env;
};

const bundledUsable = () => {
  try {
    const { chromium } = require("playwright-core");
    const exe = chromium.executablePath();
    if (!existsSync(exe)) return false;
    execFileSync(exe, ["--version"], { stdio: "ignore", timeout: 60_000, env: sandboxLibsEnv() });
    return true;
  } catch {
    return false;
  }
};

const sparticuzPath = () => {
  try {
    const resolved = execFileSync(
      process.execPath,
      ["-e", "require('@sparticuz/chromium').default.executablePath().then((p)=>process.stdout.write(p))"],
      { encoding: "utf8" },
    ).trim();
    return resolved || "";
  } catch {
    return "";
  }
};

const SANDBOX_ARGS = ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader"];

const resolveChromium = () => {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH) {
    return { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH, args: SANDBOX_ARGS };
  }
  if (bundledUsable()) return { args: SANDBOX_ARGS };
  const sp = sparticuzPath();
  if (sp && existsSync(sp)) return { executablePath: sp, args: SANDBOX_ARGS };
  for (const guess of ["/tmp/chromium", "/usr/bin/chromium", "/usr/bin/chromium-browser"]) {
    if (existsSync(guess)) return { executablePath: guess, args: SANDBOX_ARGS };
  }
  throw new Error(
    "No Chromium found. Set PLAYWRIGHT_CHROMIUM_PATH, run `npx playwright install chromium`, " +
      "or install @sparticuz/chromium. See AGENTS.md, Blocked sandbox toolchain.",
  );
};

/* ------------------------------------------------------------------ *
 * Argument parsing
 * ------------------------------------------------------------------ */

const EXAMPLE_PATH = join(HERE, "..", "examples", "example-storyboard.json");
const EXAMPLE = existsSync(EXAMPLE_PATH)
  ? readFileSync(EXAMPLE_PATH, "utf8")
  : '{\n  "name": "capture",\n  "url": "http://127.0.0.1:1420/",\n  "steps": []\n}';

const argv = process.argv.slice(2);
if (argv.includes("--example")) {
  log(EXAMPLE);
  process.exit(0);
}

const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const storyboardPath = argv.find((a) => !a.startsWith("--") && a.endsWith(".json"));
if (!storyboardPath) {
  log("usage: node capture.mjs <storyboard.json> [--out DIR] [--fps 30] [--capture-fps 60]");
  log("       node capture.mjs --example");
  process.exit(2);
}

const board = JSON.parse(readFileSync(resolve(storyboardPath), "utf8"));
const outDir = resolve(opt("--out", board.outDir ?? ".qa-artifacts/capture"));
const targetFps = Number(opt("--fps", board.fps ?? 30));
const captureFps = Number(opt("--capture-fps", board.captureFps ?? 60));
const viewport = board.viewport ?? { width: 1280, height: 800 };
// Motion is the default because a clip exists to show the motion the code ships.
// A change that touches the reduced path needs `"reducedMotion": "reduce"` in the
// storyboard (or --reduced-motion), or that branch cannot be recorded at all.
const reducedMotion =
  board.reducedMotion === "reduce" || argv.includes("--reduced-motion")
    ? "reduce"
    : "no-preference";
// The app follows the system scheme, so a dark clip is a capture setting rather
// than a second storyboard. Light stays the default: it is what the stills in the
// repository are.
const colorScheme = board.colorScheme === "dark" || argv.includes("--dark")
  ? "dark"
  : "light";
// One origin, not "any loopback": the app's preview server. Another local port is
// another service, and a storyboard should not be able to reach it just because it
// happens to be on this machine.
const APP_ORIGIN = "http://127.0.0.1:1420";
const allowExternal = argv.includes("--allow-external-origin");
const APP = new URL(APP_ORIGIN);
// A websocket to the app's own port is the dev server's, and its origin reads
// `ws:` rather than `http:`: the rule is the host and port, not the scheme.
const SAME_ORIGIN_SCHEMES = ["http:", "https:", "ws:", "wss:"];
const isAllowed = (target) =>
  allowExternal ||
  // Generated in the page: no network, nothing to reach.
  ["data:", "blob:", "about:", "devtools:"].includes(target.protocol) ||
  (SAME_ORIGIN_SCHEMES.includes(target.protocol) && target.host === APP.host);
const scale = board.deviceScaleFactor ?? 1;

/* ------------------------------------------------------------------ *
 * Capture
 * ------------------------------------------------------------------ */

const framesDir = join(outDir, "frames");
const shotsDir = join(outDir, "screenshots");
rmSync(framesDir, { recursive: true, force: true });
mkdirSync(framesDir, { recursive: true });
mkdirSync(shotsDir, { recursive: true });

const { chromium } = require("playwright-core");

const main = async () => {
  const launch = resolveChromium();
  const browser = await chromium.launch({
    executablePath: launch.executablePath,
    args: launch.args,
    env: sandboxLibsEnv(),
  });
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: scale,
    // Motion on unless the storyboard asks for the reduced path: the capture must
    // show the animation the code ships, not an accessibility override nobody
    // asked for.
    reducedMotion,
    colorScheme,
    // Optional. The app picks its UI language from navigator.languages.
    ...localeOption(board),
    // Optional. The desktop bundle picks its platform from the user agent, and a
    // flow that depends on the platform (a macOS View Transition) must say so.
    ...(typeof board.userAgent === "string" ? { userAgent: board.userAgent } : {}),
  });
  // The initial URL is checked above, but the page can leave it after it loads:
  // a redirect, a `target="_blank"` link that opens a page of its own, or a script
  // that fetches another local service. Every request is held to the one origin,
  // and the route is on the context so popups are covered too.
  if (!allowExternal) {
    // A page can also open a socket, which is not an HTTP request and is not seen
    // by `route`: a `data:` page that opens `wss://example.com` would otherwise
    // leave this machine without the storyboard ever naming that host.
    await context.routeWebSocket(/.*/, (socket) => {
      if (isAllowed(new URL(socket.url()))) return socket.connectToServer();
      log(`[capture] blocked websocket to ${socket.url()}`);
      return socket.close();
    });
    await context.route("**/*", (route) => {
      const request = route.request();
      if (!isAllowed(new URL(request.url()))) {
        log(`[capture] blocked ${request.resourceType()} to ${request.url()}`);
        return route.abort("blockedbyclient");
      }
      return route.continue();
    });
  }
  const page = await context.newPage();
  await page.addInitScript({ path: OVERLAY });

  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  const url = board.url ?? APP_ORIGIN;
// The browser runs without a sandbox, so a storyboard is not allowed to point it
// at an arbitrary host: this capture records the app on the loopback interface.
// An external origin needs --allow-external-origin, and a reason in the PR.
{
  const target = new URL(url);
  if (!isAllowed(target)) {
    log(
      `[capture] refusing to open ${target.origin}: this capture records the app on ${APP_ORIGIN}.` +
        " Pass --allow-external-origin only when the storyboard genuinely needs it.",
    );
    process.exit(2);
  }
}
  log(`[capture] ${board.name ?? "storyboard"} -> ${url}`);
  await page.goto(url, { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(board.settleMs ?? 600);

  const framePath = (i) => join(framesDir, `f${String(i).padStart(6, "0")}.jpg`);
  const frameInterval = 1000 / captureFps;
  const started = Date.now();
  let frameIndex = 0;
  let stopped = false;

  // The capture loop runs concurrently with the storyboard so frames land
  // during mouse moves and CSS transitions, not only between steps. One
  // screenshot is taken per tick and awaited, so ticks never overlap.
  const captureLoop = (async () => {
    while (!stopped) {
      const tick = Date.now();
      try {
        const buf = await page.screenshot({ type: "jpeg", quality: board.quality ?? 90 });
        writeFileSync(framePath(frameIndex), buf);
        frameIndex++;
      } catch {
        // A screenshot can fail if the page is mid-navigation; the next
        // tick retries. A persistent failure shows up as a short timeline.
      }
      const elapsed = Date.now() - tick;
      const wait = Math.max(0, frameInterval - elapsed);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
  })();

  // A selector that matches more than one element silently takes the first, so
  // the click can land on an inert group header instead of the button. Record
  // every ambiguous match so the report names it instead of leaving the reader
  // to discover a missed click in the frames.
  const ambiguous = [];
  // Per-click geometry read back from the overlay, so a reviewer (and
  // validate.mjs) can confirm the ring and ripple landed on the intended point
  // rather than trusting the frames alone.
  const clickChecks = [];
  // An overlay that exposes no rects() cannot be checked at all. Say so once
  // rather than skipping in silence: a check that quietly stops running is the
  // kind of failure this capture exists to catch.
  let clickGeometryUnavailable = false;
  // A click whose geometry could not be attributed to the overlay we drove.
  // Reported, never scored as off target, so a correct click is not condemned.
  const unverifiedClicks = [];

  const stepToPoint = async (step) => {
    if (step.selector) {
      const el = page.locator(step.selector).first();
      await el.waitFor({ state: "visible", timeout: 15_000 });
      const matches = await page.locator(step.selector).count();
      // A move and the click that follows it name the same selector, so record
      // each selector once rather than once per step that mentions it.
      if (matches > 1 && !ambiguous.some((a) => a.selector === step.selector)) {
        ambiguous.push({ selector: step.selector, matches });
        log(`[capture] warning: ${step.selector} matches ${matches} elements; clicking the first`);
      }
      const box = await el.boundingBox();
      if (!box) throw new Error(`selector not visible: ${step.selector}`);
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    }
    return { x: Math.round(step.x ?? 0), y: Math.round(step.y ?? 0) };
  };

  // Read the overlay's rendered indicator centers right after a click and
  // compare them to the intended point. The scale animation is centered, so the
  // center stays on the point at any phase; a large offset means the indicator
  // is drawing somewhere else (the historical top-left bug). Tolerance covers
  // sub-pixel rounding only.
  const checkClickPosition = async (point, action) => {
    // Release and measure in one evaluate, so a navigation cannot slip between
    // the paint and the read. Read the overlay's own point alongside the
    // geometry: a click that triggers a full-document navigation re-runs
    // addInitScript and mounts a fresh overlay at its initial point, and
    // measuring that would condemn a click that landed correctly.
    let state = null;
    try {
      state = await page.evaluate(() => {
        const api = window.__uicap;
        if (!api) return null;
        api.up();
        return { point: api.point, rects: api.rects?.() ?? null };
      });
    } catch {
      // A click that navigates can destroy the execution context mid-evaluate.
      // The clip is still useful; say the click went unverified rather than
      // aborting the whole capture or scoring it against a page that is gone.
      unverifiedClicks.push({ action, x: point.x, y: point.y, reason: "the page navigated during the click" });
      log(`[capture] warning: ${action} at (${point.x}, ${point.y}) could not be verified; the page navigated`);
      return;
    }
    const rects = state?.rects;
    if (!rects) {
      if (!clickGeometryUnavailable) {
        clickGeometryUnavailable = true;
        log("[capture] warning: the overlay exposes no rects(); click position cannot be verified");
      }
      return;
    }
    if (state.point.x !== point.x || state.point.y !== point.y) {
      unverifiedClicks.push({ action, x: point.x, y: point.y, reason: "the page navigated and the overlay remounted" });
      log(`[capture] warning: ${action} at (${point.x}, ${point.y}) could not be verified; the overlay remounted`);
      return;
    }
    const offset = (c) => Math.hypot(c.x - point.x, c.y - point.y);
    const ringOffset = offset(rects.ring);
    const rippleOffset = offset(rects.ripple);
    const tolerance = 2;
    const ok = ringOffset <= tolerance && rippleOffset <= tolerance;
    clickChecks.push({
      action,
      x: point.x,
      y: point.y,
      ringOffset: Number(ringOffset.toFixed(2)),
      rippleOffset: Number(rippleOffset.toFixed(2)),
      ok,
    });
    if (!ok) {
      log(`[capture] warning: click indicator off target at (${point.x}, ${point.y}): ` +
          `ring ${ringOffset.toFixed(1)}px, ripple ${rippleOffset.toFixed(1)}px`);
    }
  };

  // Move the real pointer and the overlay cursor together, one interpolation
  // step at a time, so a hover state fires exactly when the cursor visually
  // reaches the element. A CSS-transition cursor with an instant real pointer
  // desyncs the two: hover styling would appear before the cursor arrives.
  const glide = async (to, ms, steps = 0) => {
    const from = await page.evaluate(() => window.__uicap?.point ?? { x: 0, y: 0 });
    const n = steps || Math.max(1, Math.round((ms || 0) / (1000 / captureFps)));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const x = Math.round(from.x + (to.x - from.x) * t);
      const y = Math.round(from.y + (to.y - from.y) * t);
      await page.evaluate(([x, y]) => window.__uicap?.move(x, y, 0), [x, y]);
      await page.mouse.move(x, y);
      if (ms) await page.waitForTimeout(ms / n);
    }
  };

  const timeline = [];
  // What the `dismiss` step closed, so the report can say the surface was clear
  // instead of leaving it to the reader to trust the frames.
  const dismissed = [];
  const record = (step, startFrame) => {
    timeline.push({ ...step, startFrame, endFrame: frameIndex });
  };

  for (const step of board.steps ?? []) {
    const startFrame = frameIndex;
    const action = step.action ?? "wait";
    switch (action) {
      case "subtitle":
        await page.evaluate((t) => window.__uicap?.setSubtitle(t), step.text ?? "");
        break;
      case "badge":
        await page.evaluate((t) => window.__uicap?.setBadge(t), step.text ?? "");
        break;
      case "move": {
        const p = await stepToPoint(step);
        const ms = step.ms ?? 500;
        await glide(p, ms, step.steps ?? 0);
        break;
      }
      case "click": {
        const p = await stepToPoint(step);
        await glide(p, step.ms ?? 450, step.steps ?? 0);
        await page.evaluate(() => window.__uicap?.down());
        await page.waitForTimeout(step.holdMs ?? 90);
        await page.mouse.down();
        await page.mouse.up();
        await checkClickPosition(p, "click");
        if (step.button === "right") await page.mouse.click(p.x, p.y, { button: "right" });
        break;
      }
      case "dblclick": {
        const p = await stepToPoint(step);
        await glide(p, step.ms ?? 450, step.steps ?? 0);
        await page.evaluate(() => window.__uicap?.down());
        await page.mouse.dblclick(p.x, p.y);
        await checkClickPosition(p, "dblclick");
        break;
      }
      case "hover": {
        const p = await stepToPoint(step);
        await glide(p, step.ms ?? 400, step.steps ?? 0);
        break;
      }
      case "drag": {
        const from = await stepToPoint(step.from ?? step);
        const to = await stepToPoint(step.to ?? step);
        await glide(from, step.ms ?? 300);
        await page.evaluate(() => window.__uicap?.down());
        await page.mouse.down();
        await glide(to, step.ms ?? 400, step.steps ?? 30);
        await page.mouse.up();
        await checkClickPosition(to, "drag");
        break;
      }
      case "type": {
        if (step.selector) {
          const p = await stepToPoint(step);
          await glide(p, step.ms ?? 400, step.steps ?? 0);
          await page.locator(step.selector).first().click();
        }
        await page.keyboard.type(step.text ?? "", { delay: step.delay ?? 45 });
        break;
      }
      case "press":
        await page.keyboard.press(step.key);
        break;
      case "scroll": {
        const p = await page.evaluate(() => window.__uicap?.point ?? { x: viewport.width / 2, y: viewport.height / 2 });
        await page.mouse.move(p.x, p.y);
        await page.mouse.wheel(step.dx ?? 0, step.dy ?? 400);
        break;
      }
      case "dismiss": {
        // Tip cards and one-time announcements sit over exactly the rows a
        // reviewer needs to see, and they render per route: a route that was
        // clean before a copy change can carry one afterwards. They are not the
        // subject of the capture, so they are closed here rather than reported as
        // a defect, and this step never fails when there is nothing to close.
        //
        // The close button is found by its own attribute, not by its label: the
        // label is translated, so a label selector stops matching the moment the
        // app is in Spanish and the loop silently dismisses nothing.
        const selector = step.selector ?? '[data-tip-card="true"]';
        const attempts = step.attempts ?? 4;
        const count = () =>
          page.evaluate((sel) => document.querySelectorAll(sel).length, selector);
        // A card can arrive after the page settles, so an empty poll is a miss,
        // not an answer: the whole attempt budget is spent even when the first
        // look finds nothing, and each look closes whatever is on screen.
        let remaining = await count();
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          await page.evaluate((sel) => {
            const card = document.querySelector(sel);
            const close = card?.querySelector("button[aria-label], button");
            close?.click();
          }, selector);
          await page.waitForTimeout(step.ms ?? 300);
          remaining = await count();
        }
        if (remaining > 0 && step.strict) {
          throw new Error(`dismiss: ${remaining} element(s) still match ${selector}`);
        }
        dismissed.push({ selector, remaining });
        break;
      }
      case "screenshot": {
        const label = (step.label ?? `shot-${timeline.length + 1}`).replace(/[^\w.-]+/g, "_");
        await page.screenshot({ path: join(shotsDir, `${label}.png`), fullPage: Boolean(step.fullPage) });
        break;
      }
      case "scene":
        // A scene marker only labels a segment for GIF splitting; no page action.
        break;
      case "wait":
      default:
        await page.waitForTimeout(step.ms ?? 400);
        break;
    }
    if (step.waitMs) await page.waitForTimeout(step.waitMs);
    record({ action, ...step }, startFrame);
  }

  await page.waitForTimeout(board.tailMs ?? 600);
  stopped = true;
  await captureLoop;
  const durationMs = Date.now() - started;

  const gifFrames = Math.max(1, Math.round((durationMs / 1000) * targetFps));
  const manifest = {
    name: board.name ?? "capture",
    url,
    viewport,
    capturedFrames: frameIndex,
    captureFps: Number((frameIndex / (durationMs / 1000)).toFixed(1)),
    durationMs,
    gifFps: targetFps,
    gifFrames,
    timeline,
    dismissed,
    ambiguous,
    clickChecks,
    clickGeometryUnavailable,
    unverifiedClicks,
    errors,
  };
  writeFileSync(join(outDir, "timeline.json"), JSON.stringify(manifest, null, 2));

  await context.close();
  await browser.close();

  for (const d of dismissed) {
    log(`[capture] dismiss ${d.selector}: ${d.remaining} left`);
  }
  for (const a of ambiguous) {
    log(`[capture] ambiguous selector ${a.selector}: ${a.matches} matches, used the first`);
  }
  const offTarget = clickChecks.filter((c) => !c.ok);
  if (clickChecks.length) {
    log(`[capture] ${clickChecks.length} click indicator position check(s): ` +
        `${clickChecks.length - offTarget.length} on target, ${offTarget.length} off`);
  }
  log(`[capture] ${frameIndex} frames in ${(durationMs / 1000).toFixed(2)}s ` +
      `(${manifest.captureFps} fps effective), target ${targetFps} fps -> ${gifFrames} gif frames`);
  if (errors.length) {
    // Console errors from a React dev build can be thousands of characters of
    // component source. Keep one line each so the terminal stays readable; the
    // full text stays in the capture report.
    log(`[capture] ${errors.length} console/page error(s):`);
    for (const e of errors.slice(0, 5)) log(`  ! ${String(e).split("\n")[0].slice(0, 200)}`);
  }
  log(`[capture] wrote ${outDir}`);
};

main().catch((err) => {
  log(`[capture] FAILED: ${err.message}`);
  process.exit(1);
});
