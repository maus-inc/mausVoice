# Overlay tests observe a state instead of sleeping a guessed duration

Date: 2027-01-01

## What happened

`apps/desktop/src/components/settings/LocalStyleProfilesSettings.test.tsx` waited
for every menu with a fixed `setTimeout(250)` inside `act`. On a four-core host
the full desktop suite failed 26 of that file's 52 tests with `Test timed out in
5000ms`, while the same file passed alone in 15 seconds. The tests were not slow
by nature. The fixed sleeps ran in full on every menu open and close, and under
suite-wide CPU contention they pushed each test past the 5 second budget.

## Decision

A test waits on the observable state, not on a duration. The file now waits for
`[role="listbox"]` to appear or disappear through one helper,
`waitForMenuState(open)`, with a deadline that only exists to fail loudly rather
than hang.

Measured on the same four-core host, before and after:

- the file alone: 15.5 seconds, 52 passed
- the file alone after: 10.9 seconds, 52 passed
- the full desktop suite before: 1 file failed, 26 tests timed out
- the full desktop suite after: 619 files passed, 8087 tests passed

## What future work reuses

- A sleep in a test is a claim that nothing else can be slower. Write the
  condition instead, and keep a deadline so a regression fails rather than hangs.
- A file that passes alone and times out in the suite is a symptom of duration
  guessing, not of the runner. Measure the file alone first, then fix the waits.
