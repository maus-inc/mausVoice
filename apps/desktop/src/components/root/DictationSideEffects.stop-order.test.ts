import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The pill's text-only loading style draws nothing without a stage label, so
// the stop path must label the pill "Finalizing audio" before it enters the
// loading phase. The helper that sends the loading phase is defined earlier in
// the file than the callback that labels the pill, so the check follows the
// call chain inside each function body rather than comparing file offsets.
const source = readFileSync(
  new URL("./DictationSideEffects.tsx", import.meta.url),
  "utf8",
);

function bodyBetween(startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) {
    throw new Error(`Missing marker: ${startMarker} / ${endMarker}`);
  }
  return source.slice(start, end);
}

describe("stop path pill ordering", () => {
  it("labels 'Finalizing audio' before the stop chain reaches the loading phase", () => {
    const stopRecording = bodyBetween(
      "const stopRecording = useCallback(",
      "const startUserRecordingTimers",
    );
    const label = stopRecording.indexOf('defaultMessage: "Finalizing audio"');
    const chain = stopRecording.indexOf("stopRecordingRaw()");
    expect(label).toBeGreaterThanOrEqual(0);
    expect(chain).toBeGreaterThan(label);

    const capture = bodyBetween(
      "const captureStopRecordingInfo = useCallback(",
      "const processFinalizedRecording",
    );
    expect(capture).toContain('sendPhaseToPill("loading")');
  });
});
