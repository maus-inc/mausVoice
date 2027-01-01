import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  claimLock,
  dragSegments,
  movementStillAt,
  releaseInjectedButton,
  validateHeldDuration,
} from "./lib/harness.mjs";

it("bounds gesture segments before injecting a press", () => {
  assert.equal(dragSegments(undefined), 12);
  assert.equal(dragSegments(1), 1);
  assert.equal(dragSegments(200), 200);
  for (const value of [0, 201, 1000000, Infinity, NaN, 1.5]) {
    assert.throws(() => dragSegments(value), /drag.steps/);
  }
});

it("retries failed button releases and refuses a quarantined display lock", () => {
  const calls = [];
  const attempt = (xdo, args, options) => {
    calls.push([xdo, args, options]);
    return { status: calls.length === 2 ? 0 : 1, stderr: "failed" };
  };
  const result = releaseInjectedButton(
    { display: ":89", xdo: "xdotool", env: {} },
    attempt,
  );
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][2].timeout, 2000);
  let failures = 0;
  const failed = releaseInjectedButton(
    { display: ":89", xdo: "xdotool", env: {} },
    () => {
      failures += 1;
      return { status: 1, stderr: "lost connection" };
    },
  );
  assert.equal(failures, 3);
  assert.match(failed.error, /:89.*lost connection/);
  const dir = mkdtempSync(join(tmpdir(), "pill-lock-test-"));
  try {
    const lock = join(dir, "display.pid");
    writeFileSync(lock, "QUARANTINED: button release failed");
    assert.throws(
      () =>
        claimLock({
          lock,
          describe: "display :89",
          fail: (message) => {
            throw new Error(message);
          },
        }),
      /quarantined/i,
    );
    assert.match(readFileSync(lock, "utf8"), /QUARANTINED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("requires a measured movement-only press shorter than the hold-to-arm threshold", () => {
  const scenario = JSON.parse(
    readFileSync(
      new URL(
        "../../docs/visual-verification/pill-scenarios/drag-without-hold.json",
        import.meta.url,
      ),
    ),
  );
  const drag = scenario.steps.find((step) => step.drag).drag;
  assert.equal(drag.maxHeldMs, 450);
  assert.ok(drag.pressHoldMs + drag.moveMs + drag.dwellMs < drag.maxHeldMs);
  assert.doesNotThrow(() => validateHeldDuration(449.9, drag.maxHeldMs));
  assert.throws(
    () => validateHeldDuration(450, drag.maxHeldMs),
    /must be less/,
  );
  assert.throws(() => validateHeldDuration(NaN, drag.maxHeldMs), /finite/);
  assert.doesNotThrow(() => validateHeldDuration(900, undefined));
});

it("brackets the real button commands and stores the measured hold in the timeline", () => {
  const source = readFileSync(
    new URL("./pill-harness.mjs", import.meta.url),
    "utf8",
  );
  const drag = source.slice(
    source.indexOf("const runDrag ="),
    source.indexOf("const runStep ="),
  );
  // indexOf answers -1 for an absent operation, and -1 orders before everything,
  // so every position must be found before any ordering is compared.
  const found = (text, needle) => {
    const at = text.indexOf(needle);
    assert.ok(at >= 0, `expected ${needle} in the drag path`);
    return at;
  };
  const start = found(drag, "const pressedAt = performance.now()");
  const down = found(drag, 'run("mousedown", "1")');
  const up = found(drag, 'run("mouseup", "1")');
  const end = found(drag, "const heldMs = performance.now() - pressedAt");
  const check = found(drag, "validateHeldDuration(heldMs, drag.maxHeldMs)");
  assert.ok(start < down && down < up && up < end && end < check);
  const press = found(drag, "heldButton = { display: DISPLAY, xdo }");
  const segments = found(drag, "dragSegments(drag.steps)");
  assert.ok(press < down && segments < down);
  // The press is recorded on the display lock before the button goes down. The
  // write lives in `recordPressOnLock`, so the ordering that matters is its call
  // site in the drag path, and the helper itself must still write the record.
  const record = found(drag, "recordPressOnLock(fail)");
  assert.ok(press < record && record < down);
  assert.match(
    source,
    /const recordPressOnLock = \(fail\) => \{[\s\S]*?recordDisplayPress\(\{/,
  );
  // A confirmed release hands the lock back to this run before the gesture is judged.
  // The clear lives in `settlePressRecord`, so the ordering that matters is its call
  // site in the drag path, and the helper itself must still clear the record.
  const clear = found(drag, "settlePressRecord()");
  const heldAt = found(drag, "const heldMs = performance.now() - pressedAt");
  assert.ok(up < clear && clear < heldAt);
  assert.match(
    source,
    /const settlePressRecord = \(\) => \{[\s\S]*?clearDisplayPress\(\{/,
  );
  const reap = source.slice(
    source.indexOf("const reap ="),
    source.indexOf("// The button this process pressed"),
  );
  // The kill lives in `stopChildren`, so the ordering is release, then the call
  // that stops the children, and the helper itself must still send the signal.
  const cleanup = found(reap, "releaseHeldButton()");
  const stop = found(reap, "stopChildren()");
  assert.ok(cleanup < stop);
  assert.match(
    source,
    /const stopChildren = \(\) => \{[\s\S]*?child\.kill\("SIGTERM"\)/,
  );
  // The quarantine is written and cleared by one helper, so the run's own quarantine
  // is removed by the exit retry that releases the button.
  assert.match(reap, /finishDisplayLock\(/);
  const lib = readFileSync(
    new URL("./lib/harness.mjs", import.meta.url),
    "utf8",
  );
  assert.match(lib, /QUARANTINED: mouse button release failed/);
  const release = source.slice(
    source.indexOf("const releaseHeldButton ="),
    source.indexOf("for (const [signal, code]"),
  );
  assert.match(
    release,
    /if \(!result\.ok\)[\s\S]*?return false;[\s\S]*?heldButton = null/,
  );
  const step = source.slice(
    source.indexOf("const runStep ="),
    source.indexOf("/* ------------------------------- captions"),
  );
  assert.match(step, /dragTiming = step\.drag \? await runDrag\(step\.drag\)/);
  assert.match(step, /heldMs: dragTiming\?\.heldMs/);
  assert.match(drag, /if \(index === 1\) travelAtWall = Date\.now\(\)/);
  assert.match(
    drag,
    /releasedAtWall = Date\.now\(\);\s*buttonDown = false;\s*run\("mouseup", "1"\)/,
  );
  // The step hands its measured window to `recordStep`, which writes the caption
  // segment and the still mark together. The still point stays drag-aware.
  assert.match(step, /recordStep\(context, step, \{/);
  assert.match(
    source,
    /const recordStep = \(context, step, \{[\s\S]*?atMs: stillAtMs\(\{ step, dragTiming, startMs, endMs, context \}\)/,
  );
  assert.match(
    source,
    /const stillAtMs = \(\{[\s\S]*?movementStillAt\(\s*dragTiming\.travelAtWall,\s*dragTiming\.releasedAtWall,\s*context\.started/,
  );
});

it("runs the capture suites when either of their scenario inputs changes", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/test-desktop-unit.yml", import.meta.url),
    "utf8",
  );
  const trigger = workflow.slice(
    workflow.indexOf("  push:"),
    workflow.indexOf("\npermissions:"),
  );
  for (const path of [
    "docs/visual-verification/pill-sheets/lean.json",
    "docs/visual-verification/pill-scenarios/drag-without-hold.json",
  ]) {
    assert.ok(
      trigger.includes(`- "${path}"`),
      `${path} must trigger the workflow`,
    );
  }
  assert.match(
    workflow,
    /node --test scripts\/verify\/pill-gesture-timing\.test\.mjs|node --test scripts\/verify\/pill-boundary-recordings\.test\.mjs scripts\/verify\/pill-gesture-timing\.test\.mjs/,
  );
  assert.match(
    workflow,
    /node --test scripts\/verify\/pill-capture-sheet\.test\.mjs/,
  );
});

it("selects the still after movement and before release, excluding setup and settle", () => {
  assert.equal(movementStillAt(1200, 1400, 1000), 300);
  assert.throws(
    () => movementStillAt(1400, 1400, 1000),
    /no measured moving-held interval/,
  );
  assert.throws(
    () => movementStillAt(undefined, 1400, 1000),
    /no measured moving-held interval/,
  );
  assert.throws(
    () => movementStillAt(999, 1400, 1000),
    /no measured moving-held interval/,
  );
});

it("samples bounded native captions before the blank tail without changing browser subtitles", async () => {
  const { subtitleSampleFrame } =
    await import("../../.agents/skills/ui-capture/scripts/subtitle-timing.mjs");
  // The native capture paints the last caption only through frame 95; the
  // remaining frames are an intentionally blank tail.
  assert.equal(
    subtitleSampleFrame({ startFrame: 84, captionEndFrame: 96 }, 126, 126),
    91,
  );
  // Browser subtitle actions persist until replaced. Their endFrame describes
  // only the action, not the end of the caption's visible lifetime.
  assert.equal(
    subtitleSampleFrame({ startFrame: 84, endFrame: 85 }, 126, 126),
    106,
  );
  assert.equal(
    subtitleSampleFrame({ startFrame: 24, captionEndFrame: 100 }, 84, 126),
    55,
  );
  assert.equal(
    subtitleSampleFrame({ startFrame: 8, captionEndFrame: 9 }, 24, 126),
    8,
  );
});

it("supplies the native caption's end separately from an action duration", () => {
  const source = readFileSync(
    new URL("./pill-harness.mjs", import.meta.url),
    "utf8",
  );
  const timeline = source.slice(
    source.indexOf("const recordDeliveredTimeline ="),
    source.indexOf("const writeStills ="),
  );
  assert.match(
    timeline,
    /const endFrame = Math\.round\(\(segment\.endMs \/ 1000\) \* gifFps\)/,
  );
  assert.match(timeline, /captionEndFrame:\s*endFrame/);
  const validator = readFileSync(
    new URL(
      "../../.agents/skills/ui-capture/scripts/validate.mjs",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(validator, /subtitleSampleFrame\(s, nextStart, totalFrames\)/);
});

it("samples the delivered GIF over time instead of compressed frame numbers", async () => {
  const { uniformFrameIndices } =
    await import("../../.agents/skills/ui-capture/scripts/subtitle-timing.mjs");
  assert.deepEqual(uniformFrameIndices(148, 4), [0, 49, 98, 147]);
  assert.deepEqual(uniformFrameIndices(2, 4), [0, 1]);
  assert.deepEqual(uniformFrameIndices(1, 4), [0]);
  const harness = readFileSync(
    new URL("./pill-harness.mjs", import.meta.url),
    "utf8",
  );
  const delivered = harness.slice(
    harness.indexOf("const recordDeliveredTimeline ="),
    harness.indexOf("const writeStills ="),
  );
  assert.match(delivered, /"-i",\s*join\(outDir, file\)/);
  assert.doesNotMatch(delivered, /join\(outDir, "frames", "f%06d\.png"\)/);
  const validator = readFileSync(
    new URL(
      "../../.agents/skills/ui-capture/scripts/validate.mjs",
      import.meta.url,
    ),
    "utf8",
  );
  // Source frames, not a grid re-timed at the average fps: a short final state can
  // fall between two of that grid's ticks.
  assert.match(validator, /select='\$\{sampleSelect\}'/);
  assert.doesNotMatch(validator, /fps=\$\{samplingFps\}/);
  assert.match(validator, /caption-frames-stale/);
  assert.match(validator, /caption-frame-missing/);
});

it("refuses wrong, missing and stale caption samples at the validator entry point", () => {
  const root = mkdtempSync(join(tmpdir(), "pill-caption-validation-"));
  try {
    const bin = join(root, "bin");
    const capture = join(root, "capture");
    const frames = join(capture, "gif-frames");
    mkdirSync(bin);
    mkdirSync(frames, { recursive: true });
    const tool = (name, program) => {
      const path = join(bin, name);
      writeFileSync(path, `#!${process.execPath}\n${program}`);
      chmodSync(path, 0o755);
    };
    // The stand-ins control only media I/O. The real validator still chooses
    // the sample, checks it exists, compares the returned text and sets exit.
    tool(
      "ffmpeg",
      `
      const fs = require('fs');
      const a = process.argv.slice(2);
      if (a.includes('-version') || a.includes('--version')) process.exit(0);
      fs.appendFileSync(process.env.CAPTURE_TEST_CALLS, JSON.stringify(a) + '\\n');
      if (a.includes('null')) { console.log('pblack:99 YAVG=1'); process.exit(0); }
      const input = a[a.indexOf('-i') + 1];
      const output = a[a.length - 1];
      fs.writeFileSync(output, input.endsWith('.jpg') ? fs.readFileSync(input) : 'image');
      console.log('ok');
    `,
    );
    tool(
      "ffprobe",
      `
      const a = process.argv.slice(2);
      if (a.includes('-version') || a.includes('--version')) process.exit(0);
      console.log(a.includes('json')
        ? JSON.stringify({streams:[{width:640,height:436,nb_frames:30,avg_frame_rate:'30/1',duration:1}]})
        : '0.02');
    `,
    );
    tool(
      "tesseract",
      `
      const fs = require('fs');
      if (process.argv.includes('-version') || process.argv.includes('--version')) process.exit(0);
      console.log(fs.readFileSync(process.argv[2], 'utf8'));
    `,
    );
    const gif = join(capture, "out.gif");
    writeFileSync(gif, "gif");
    utimesSync(gif, new Date(1_000), new Date(1_000));
    writeFileSync(
      join(capture, "timeline.json"),
      JSON.stringify({
        gif: { sampledFrames: 30 },
        timeline: [
          {
            action: "subtitle",
            text: "Parked on the resting line",
            startFrame: 5,
            captionEndFrame: 10,
          },
        ],
      }),
    );
    const sample = join(frames, "f000008.jpg");
    writeFileSync(sample, "Parked on the resting line");
    const calls = join(root, "ffmpeg-calls.ndjson");
    const validate = () =>
      spawnSync(
        process.execPath,
        [
          fileURLToPath(
            new URL(
              "../../.agents/skills/ui-capture/scripts/validate.mjs",
              import.meta.url,
            ),
          ),
          capture,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            CAPTURE_TEST_CALLS: calls,
          },
        },
      );

    const valid = validate();
    assert.equal(valid.status, 0, valid.stderr + valid.stdout);
    const recorded = readFileSync(calls, "utf8");
    assert.match(recorded, /select='eq\(n/);
    assert.doesNotMatch(recorded, /fps=30,select=/);
    writeFileSync(sample, "Wrong caption");
    const wrong = validate();
    assert.equal(wrong.status, 1, wrong.stderr + wrong.stdout);
    assert.match(wrong.stdout, /FAIL caption-text/);
    rmSync(sample);
    const missing = validate();
    assert.equal(missing.status, 1, missing.stderr + missing.stdout);
    assert.match(missing.stdout, /FAIL caption-frame-missing/);
    writeFileSync(sample, "Parked on the resting line");
    utimesSync(
      gif,
      new Date(Date.now() + 10_000),
      new Date(Date.now() + 10_000),
    );
    const stale = validate();
    assert.equal(stale.status, 1, stale.stderr + stale.stdout);
    assert.match(stale.stdout, /FAIL caption-frames-stale/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
