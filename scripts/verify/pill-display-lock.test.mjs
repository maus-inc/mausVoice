// The display lock is the only thing that stops a second recording from driving a
// display whose mouse button a failed release left down. These tests replay the run
// cleanup sequence `reap()` goes through, using the same helper it calls.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  claimLock,
  displayStoppedForRelease,
  finishDisplayLock,
  clearDisplayPress,
  recordDisplayPress,
  releaseArtifactDir,
} from "./lib/harness.mjs";

const DISPLAY = ":99";

const ownLock = () => {
  const lock = join(
    mkdtempSync(join(tmpdir(), "display-lock-")),
    "display.lock",
  );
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
  assert.equal(
    existsSync(lock),
    false,
    "the quarantine outlived a clean release",
  );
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
  const lock = join(
    mkdtempSync(join(tmpdir(), "display-lock-")),
    "display.lock",
  );
  writeFileSync(lock, "424242");
  finishDisplayLock({
    lock,
    keep: false,
    quarantinedHere: false,
    display: DISPLAY,
  });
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
    finishDisplayLock({
      lock: null,
      keep: true,
      quarantinedHere: true,
      display: DISPLAY,
    }),
    { lock: null, quarantinedHere: false },
  );
});

test("a display counts as stopped only when this run owns it, can be probed and no longer answers", () => {
  const stopped = { owned: true, probeAvailable: true, stillAnswers: false };
  assert.equal(displayStoppedForRelease(stopped), true);
  // A display that still answers keeps the quarantine, whatever the child's exit state.
  assert.equal(
    displayStoppedForRelease({ ...stopped, stillAnswers: true }),
    false,
  );
  // Without a probe the state is unknown, so the quarantine stays.
  assert.equal(
    displayStoppedForRelease({ ...stopped, probeAvailable: false }),
    false,
  );
  // A display another owner started is never this run's to clear.
  assert.equal(displayStoppedForRelease({ ...stopped, owned: false }), false);
});

test("a press is recorded on the lock before the button goes down", () => {
  const lock = ownLock();
  const state = recordDisplayPress({ lock, display: DISPLAY });
  assert.equal(state.quarantinedHere, true);
  // The record replaces the PID, so a later run refuses the display instead of
  // taking the lock as stale and starting with the button possibly still held.
  assert.match(readFileSync(lock, "utf8"), /^QUARANTINED: mouse button press/);
});

test("a confirmed release after a recorded press clears the record", () => {
  const lock = ownLock();
  const recorded = recordDisplayPress({ lock, display: DISPLAY });
  const state = finishDisplayLock({
    lock: recorded.lock,
    keep: false,
    quarantinedHere: recorded.quarantinedHere,
    display: DISPLAY,
  });
  assert.equal(state.lock, null);
  assert.equal(existsSync(lock), false);
});

test("a press whose release cannot be confirmed keeps the record even when the write fails", () => {
  const lock = ownLock();
  const recorded = recordDisplayPress({ lock, display: DISPLAY });
  const dir = join(lock, "..");
  // A directory that cannot take the staged write: the quarantine write fails.
  chmodSync(dir, 0o500);
  try {
    const state = finishDisplayLock({
      lock: recorded.lock,
      keep: true,
      quarantinedHere: recorded.quarantinedHere,
      display: DISPLAY,
    });
    assert.equal(state.quarantinedHere, true);
    // The record written before the press is still there, not a bare PID.
    assert.match(readFileSync(lock, "utf8"), /^QUARANTINED:/);
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("a press is refused when its record cannot be written", () => {
  const dir = mkdtempSync(join(tmpdir(), "display-lock-"));
  const lock = join(dir, "missing", "display.lock");
  assert.throws(() => recordDisplayPress({ lock, display: DISPLAY }));
  assert.equal(existsSync(lock), false);
});

test("a completed drag hands its lock back to this run, so the normal cleanup removes it", () => {
  const lock = ownLock();
  const recorded = recordDisplayPress({ lock, display: DISPLAY });
  // The release was confirmed, so the press record is replaced by this run's PID.
  const cleared = clearDisplayPress({ lock: recorded.lock });
  assert.equal(cleared.quarantinedHere, false);
  assert.equal(readFileSync(lock, "utf8"), String(process.pid));
  // The end-of-recording cleanup removes a lock that holds this run's PID.
  releaseArtifactDir(lock);
  assert.equal(existsSync(lock), false);
});

test("without the clear, the end-of-recording cleanup leaves the press record behind", () => {
  // The defect the clear prevents: a record left by a completed drag is not removed
  // by the cleanup, and the next run refuses the display.
  const lock = ownLock();
  recordDisplayPress({ lock, display: DISPLAY });
  releaseArtifactDir(lock);
  assert.equal(existsSync(lock), true);
  assert.match(readFileSync(lock, "utf8"), /^QUARANTINED:/);
});

test("a quarantined lock refuses a new claim instead of starting a recording", () => {
  // assertNotHeld is the only gate between a quarantined display and a second run
  // driving the same mouse button. Without this test, disabling that gate leaves
  // the suite green.
  const lock = join(
    mkdtempSync(join(tmpdir(), "display-lock-")),
    "display.lock",
  );
  writeFileSync(lock, "QUARANTINED: mouse button press began on :99");
  assert.throws(
    () =>
      claimLock({
        lock,
        describe: "display :99",
        fail: (message) => {
          throw new Error(message);
        },
      }),
    /quarantined/,
  );
  assert.match(readFileSync(lock, "utf8"), /^QUARANTINED:/);
});
