import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { movementStillAt, validateHeldDuration } from "./lib/harness.mjs";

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
  const start = drag.indexOf("const pressedAt = performance.now()");
  const down = drag.indexOf('run("mousedown", "1")');
  const up = drag.indexOf('run("mouseup", "1")');
  const end = drag.indexOf("const heldMs = performance.now() - pressedAt");
  const check = drag.indexOf("validateHeldDuration(heldMs, drag.maxHeldMs)");
  assert.ok(start >= 0 && start < down && down < up && up < end && end < check);
  const step = source.slice(
    source.indexOf("const runStep ="),
    source.indexOf("/* ------------------------------- captions"),
  );
  assert.match(step, /dragTiming = step\.drag \? await runDrag\(step\.drag\)/);
  assert.match(step, /\{ heldMs \}/);
  assert.match(drag, /if \(index === 1\) travelAtWall = Date\.now\(\)/);
  assert.match(
    drag,
    /releasedAtWall = Date\.now\(\);\s*buttonDown = false;\s*run\("mouseup", "1"\)/,
  );
  assert.match(
    step,
    /movementStillAt\(\s*dragTiming\.travelAtWall,\s*dragTiming\.releasedAtWall,\s*context\.started/,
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
