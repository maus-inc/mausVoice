import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { validateHeldDuration } from "./lib/harness.mjs";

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
  assert.match(
    step,
    /dragTiming\.pressedAtWall - context\.started \+ dragTiming\.heldMs \/ 2/,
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
