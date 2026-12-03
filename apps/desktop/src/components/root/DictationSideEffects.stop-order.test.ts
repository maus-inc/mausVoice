import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The pill's text-only loading style draws nothing without a stage label, so
// the stop path must label the pill "Finalizing audio" before it enters the
// loading phase. The helper that sends the loading phase is defined earlier in
// the file than the callback that labels the pill, so the check follows the
// call chain inside each function body rather than comparing file offsets:
//
//   stopRecording  --labels "Finalizing audio", then calls-->  stopRecordingRaw()
//   stopRecordingRaw  --awaits-->  captureStopRecordingInfo()
//   captureStopRecordingInfo  --sends-->  sendPhaseToPill("loading")
const source = readFileSync(
  new URL("./DictationSideEffects.tsx", import.meta.url),
  "utf8",
);

const bodyBetween = (startMarker: string, endMarker: string): string => {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) {
    throw new Error(`Missing marker: ${startMarker} / ${endMarker}`);
  }
  return source.slice(start, end);
};

const stopRecordingBody = () =>
  bodyBetween(
    "const stopRecording = useCallback(",
    "const startUserRecordingTimers",
  );
const stopRecordingRawBody = () =>
  bodyBetween(
    "const stopRecordingRaw = useCallback(",
    "const stopRecording = useCallback(",
  );
const captureBody = () =>
  bodyBetween(
    "const captureStopRecordingInfo = useCallback(",
    "const processFinalizedRecording",
  );

const publishIdleBody = () =>
  bodyBetween(
    "const publishIdle = useCallback(",
    "const releaseStopGate = useCallback(",
  );
const releaseStopGateBody = () =>
  bodyBetween(
    "const releaseStopGate = useCallback(",
    "// Idle-reconciliation heartbeat",
  );

/**
 * The idle phase is the one signal that tells the user the pill is ready, and
 * the stop gate is the only thing that may hold it back. These checks pin the
 * wiring rather than the behaviour: the behaviour is covered from the outside in
 * `DictationSideEffects.idle-handoff.test.ts`, and this is what stops a new
 * finalization path from going around it.
 */
describe("idle phase publication", () => {
  it("sends idle from exactly one place", () => {
    // Every extra call site is a path that can publish an idle the stop gate has
    // not approved, which is the defect this guards against. Patching one of
    // them was never the fix.
    const occurrences = source.match(/sendPhaseToPill\("idle"\)/g) ?? [];
    expect(occurrences).toHaveLength(1);
    expect(publishIdleBody()).toContain('sendPhaseToPill("idle")');
  });

  it("asks the stop gate before it publishes", () => {
    expect(publishIdleBody()).toContain("requestIdle()");
    expect(publishIdleBody()).toContain('=== "defer"');
  });

  it("opens the gate before it publishes the owed idle", () => {
    const body = releaseStopGateBody();
    // The order is the fix: a phase that reaches the pill first would invite a
    // click the app still refuses.
    expect(body.indexOf(".release()")).toBeGreaterThanOrEqual(0);
    expect(body.indexOf(".release()")).toBeLessThan(
      body.indexOf("publishIdle()"),
    );
  });

  it("keeps the stop gate as the only stopping flag", () => {
    // Two flags is how the pill's phase and the start guard drifted apart.
    expect(source).not.toContain("isStoppingRef");
  });
});

describe("stop path pill ordering", () => {
  it("labels 'Finalizing audio' before stopRecording enters the stop chain", () => {
    const body = stopRecordingBody();
    const label = body.indexOf('defaultMessage: "Finalizing audio"');
    const chain = body.indexOf("stopRecordingRaw()");
    expect(label).toBeGreaterThanOrEqual(0);
    expect(chain).toBeGreaterThan(label);
  });

  it("routes stopRecordingRaw through captureStopRecordingInfo", () => {
    // Removing this call would leave the loading phase unreachable from the
    // stop path, which the test below would not catch on its own.
    expect(stopRecordingRawBody()).toContain(
      "await captureStopRecordingInfo()",
    );
  });

  it("sends the loading phase from captureStopRecordingInfo", () => {
    expect(captureBody()).toContain('sendPhaseToPill("loading")');
  });
});
