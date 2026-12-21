// The display lock is the only thing that stops a second recording from driving a
// display whose mouse button a failed release left down. These tests replay the run
// cleanup sequence `reap()` goes through, using the same helper it calls.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { finishDisplayLock } from "./lib/harness.mjs";

const DISPLAY = ":99";

const ownLock = () => {
  const lock = join(mkdtempSync(join(tmpdir(), "display-lock-")), "display.lock");
  writeFileSync(lock, String(process.pid));
  return lock;
};

test("a quarantine this run wrote is removed once a later release succeeds", () => {
  const lock = ownLock();
  // Signal cleanup: the release fails and the display still answers.
  let state = finishDisplayLock({
    lock,
    keep: true,
    quarantinedHere: false,
    display: DISPLAY,
  });
  assert.equal(state.quarantinedHere, true);
  assert.match(readFileSync(lock, "utf8"), /^QUARANTINED:/);

  // The exit cleanup retries the release, and it still fails.
  state = finishDisplayLock({
    lock: state.lock,
    keep: true,
    quarantinedHere: state.quarantinedHere,
    display: DISPLAY,
  });
  assert.match(readFileSync(lock, "utf8"), /^QUARANTINED:/);

  // The next exit retry succeeds. The quarantine must go, or every later recording
  // on this healthy display fails as quarantined.
  state = finishDisplayLock({
    lock: state.lock,
    keep: false,
    quarantinedHere: state.quarantinedHere,
    display: DISPLAY,
  });
  assert.equal(state.lock, null);
  assert.equal(state.quarantinedHere, false);
  assert.equal(existsSync(lock), false, "the quarantine outlived a clean release");
});

test("a clean release with no quarantine removes this run's own lock", () => {
  const lock = ownLock();
  const state = finishDisplayLock({
    lock,
    keep: false,
    quarantinedHere: false,
    display: DISPLAY,
  });
  assert.equal(state.lock, null);
  assert.equal(existsSync(lock), false);
});

test("a lock held by another run is never removed by this run's release", () => {
  const lock = join(mkdtempSync(join(tmpdir(), "display-lock-")), "display.lock");
  writeFileSync(lock, "424242");
  finishDisplayLock({ lock, keep: false, quarantinedHere: false, display: DISPLAY });
  assert.equal(readFileSync(lock, "utf8"), "424242");
});

test("a quarantine whose release keeps failing stays in place", () => {
  const lock = ownLock();
  let state = { lock, quarantinedHere: false };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    state = finishDisplayLock({
      lock: state.lock,
      keep: true,
      quarantinedHere: state.quarantinedHere,
      display: DISPLAY,
    });
  }
  assert.equal(state.quarantinedHere, true);
  assert.match(readFileSync(lock, "utf8"), /^QUARANTINED:/);
});

test("no lock means nothing to settle", () => {
  assert.deepEqual(
    finishDisplayLock({ lock: null, keep: true, quarantinedHere: true, display: DISPLAY }),
    { lock: null, quarantinedHere: false },
  );
});
