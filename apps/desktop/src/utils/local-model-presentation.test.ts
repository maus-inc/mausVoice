import { describe, expect, it } from "vitest";
import {
  isLocalModelActionable,
  isLocalModelFailure,
  isLocalModelUsable,
  isValidationRuntimeUnavailable,
  resolveLocalModelPresentation,
  toDownloadProgress,
  type LocalModelPresentation,
  type LocalModelPresentationInput,
  type ModelDownloadState,
  type ModelStatusState,
} from "./local-model-presentation";

const snapshot = (
  status: ModelDownloadState["status"],
  overrides: Partial<ModelDownloadState> = {},
): ModelDownloadState => ({
  status,
  bytesDownloaded: 0,
  totalBytes: null,
  progress: null,
  error: null,
  ...overrides,
});

const modelStatus = (
  overrides: Partial<ModelStatusState> = {},
): ModelStatusState => ({
  downloaded: false,
  valid: false,
  checked: false,
  validationError: null,
  ...overrides,
});

const input = (
  overrides: Partial<LocalModelPresentationInput> = {},
): LocalModelPresentationInput => ({
  status: null,
  download: undefined,
  deleting: false,
  validating: false,
  statusesLoaded: true,
  active: false,
  ...overrides,
});

const kindOf = (overrides: Partial<LocalModelPresentationInput>) =>
  resolveLocalModelPresentation(input(overrides)).kind;

describe("resolveLocalModelPresentation", () => {
  it("reports an unanswered first status read as unknown, not missing", () => {
    expect(kindOf({ statusesLoaded: false })).toBe("unknown");
    expect(kindOf({ status: null, statusesLoaded: true })).toBe(
      "not-installed",
    );
  });

  it("lets deletion block every other state", () => {
    expect(
      kindOf({
        deleting: true,
        status: modelStatus({ downloaded: true, checked: true, valid: true }),
        download: snapshot("running", { progress: 0.5 }),
      }),
    ).toBe("deleting");
  });

  it("keeps a validated model ready over a stale failed snapshot", () => {
    // A dictation start can download the model in the background while an
    // older attempt's failure is still in the snapshot.
    expect(
      kindOf({
        status: modelStatus({ downloaded: true, checked: true, valid: true }),
        download: snapshot("failed", { error: "boom" }),
      }),
    ).toBe("ready");
  });

  it("reports pending without inventing a fraction", () => {
    const presentation = resolveLocalModelPresentation(
      input({ download: snapshot("pending") }),
    );
    expect(presentation).toEqual({ kind: "pending" });
  });

  it("carries bytes and a rounded percentage while downloading", () => {
    const presentation = resolveLocalModelPresentation(
      input({
        download: snapshot("running", {
          bytesDownloaded: 12,
          totalBytes: 226,
          progress: 0.435,
        }),
      }),
    );
    expect(presentation).toEqual({
      kind: "downloading",
      progress: { percent: 44, downloadedBytes: 12, totalBytes: 226 },
    });
  });

  it("reports a paused job as paused, with the fraction it stopped at", () => {
    const presentation = resolveLocalModelPresentation(
      input({
        download: snapshot("paused", {
          bytesDownloaded: 100,
          totalBytes: 200,
          progress: 0.5,
        }),
      }),
    );
    expect(presentation.kind).toBe("paused");
    expect(
      presentation.kind === "paused" ? presentation.progress.percent : null,
    ).toBe(50);
  });

  it("treats a completed job as verification, not as downloaded", () => {
    // The bytes are on disk but the runtime has not loaded them yet.
    expect(kindOf({ download: snapshot("completed", { progress: 1 }) })).toBe(
      "verifying",
    );
    const presentation = resolveLocalModelPresentation(
      input({ download: snapshot("completed", { progress: 1 }) }),
    );
    expect(presentation.kind === "verifying" ? presentation.cause : null).toBe(
      "download",
    );
  });

  it("keeps a failed attempt visible with its message", () => {
    const presentation = resolveLocalModelPresentation(
      input({ download: snapshot("failed", { error: "network down" }) }),
    );
    expect(presentation).toEqual({
      kind: "download-failed",
      message: "network down",
    });
  });

  it("prefers a live attempt over an older failure", () => {
    expect(
      kindOf({ download: snapshot("pending"), status: modelStatus() }),
    ).toBe("pending");
  });

  it("falls through a cancelled job to the status it left behind", () => {
    expect(
      kindOf({
        download: snapshot("canceled"),
        status: modelStatus({ downloaded: false }),
      }),
    ).toBe("not-installed");
  });

  it("shows selection validation as verification", () => {
    const presentation = resolveLocalModelPresentation(
      input({ validating: true, status: modelStatus({ downloaded: true }) }),
    );
    expect(presentation).toEqual({ kind: "verifying", cause: "validation" });
  });

  it("distinguishes downloaded-but-unchecked from ready", () => {
    expect(kindOf({ status: modelStatus({ downloaded: true }) })).toBe(
      "unchecked",
    );
    expect(
      kindOf({ status: modelStatus({ downloaded: true, checked: true }) }),
    ).toBe("validation-failed");
  });

  it("treats a timed-out check as still running", () => {
    // checked stays false when validation times out; that is not a verdict.
    expect(
      kindOf({
        status: modelStatus({
          downloaded: true,
          validationError: "validation timed out",
        }),
      }),
    ).toBe("verifying");
  });

  it("reports a checked model that failed to load", () => {
    const presentation = resolveLocalModelPresentation(
      input({
        status: modelStatus({
          downloaded: true,
          checked: true,
          valid: false,
          validationError:
            "cannot validate 'canary-1b' without a working ONNX Runtime",
        }),
      }),
    );
    expect(presentation).toEqual({
      kind: "validation-failed",
      message: "cannot validate 'canary-1b' without a working ONNX Runtime",
      runtimeUnavailable: true,
    });
  });

  it("carries the backend's failure for a model with no artifact", () => {
    expect(
      kindOf({
        status: modelStatus({ validationError: "download failed" }),
      }),
    ).toBe("download-failed");
  });

  it("marks the active model inside the ready state", () => {
    const presentation = resolveLocalModelPresentation(
      input({
        active: true,
        status: modelStatus({ downloaded: true, checked: true, valid: true }),
      }),
    );
    expect(presentation).toEqual({ kind: "ready", active: true });
  });
});

describe("toDownloadProgress", () => {
  it("clamps a backend fraction to a whole percentage", () => {
    expect(
      toDownloadProgress(
        snapshot("running", { progress: 1.4, bytesDownloaded: 4 }),
      ).percent,
    ).toBe(100);
    expect(
      toDownloadProgress(
        snapshot("running", { progress: -0.2, bytesDownloaded: 0 }),
      ).percent,
    ).toBe(0);
  });

  it("treats an absent or non-numeric fraction as unknown", () => {
    expect(
      toDownloadProgress(snapshot("running", { progress: null })).percent,
    ).toBeNull();
    expect(
      toDownloadProgress(snapshot("running", { progress: Number.NaN })).percent,
    ).toBeNull();
  });

  it("drops a zero or negative total instead of dividing by it", () => {
    expect(
      toDownloadProgress(snapshot("running", { totalBytes: 0 })).totalBytes,
    ).toBeNull();
    expect(
      toDownloadProgress(snapshot("running", { totalBytes: -5 })).totalBytes,
    ).toBeNull();
  });
});

describe("isLocalModelUsable", () => {
  const cases: Array<[LocalModelPresentation, boolean]> = [
    [{ kind: "ready", active: false }, true],
    [{ kind: "ready", active: true }, true],
    [{ kind: "unchecked" }, true],
    [{ kind: "unknown" }, false],
    [{ kind: "not-installed" }, false],
    [{ kind: "pending" }, false],
    [
      {
        kind: "downloading",
        progress: { percent: 10, downloadedBytes: 1, totalBytes: 10 },
      },
      false,
    ],
    [
      {
        kind: "paused",
        progress: { percent: 10, downloadedBytes: 1, totalBytes: 10 },
      },
      false,
    ],
    [{ kind: "verifying", cause: "download" }, false],
    [{ kind: "verifying", cause: "validation" }, false],
    [
      { kind: "validation-failed", message: null, runtimeUnavailable: false },
      false,
    ],
    [{ kind: "download-failed", message: null }, false],
    [{ kind: "deleting" }, false],
  ];

  it.each(cases)("marks %o usable: %s", (presentation, expected) => {
    expect(isLocalModelUsable(presentation)).toBe(expected);
  });
});

describe("isLocalModelActionable", () => {
  it("offers an action everywhere the model is usable, except on itself", () => {
    expect(isLocalModelActionable({ kind: "unchecked" })).toBe(true);
    expect(isLocalModelActionable({ kind: "ready", active: false })).toBe(true);
    // The active row already is the selection, so it carries no Use action.
    expect(isLocalModelActionable({ kind: "ready", active: true })).toBe(false);
    expect(isLocalModelActionable({ kind: "not-installed" })).toBe(false);
    expect(
      isLocalModelActionable({
        kind: "validation-failed",
        message: null,
        runtimeUnavailable: false,
      }),
    ).toBe(false);
  });
});

describe("isLocalModelFailure", () => {
  it("counts both failure states and nothing else", () => {
    expect(
      isLocalModelFailure({
        kind: "download-failed",
        message: "x",
      }),
    ).toBe(true);
    expect(
      isLocalModelFailure({
        kind: "validation-failed",
        message: "x",
        runtimeUnavailable: false,
      }),
    ).toBe(true);
    expect(isLocalModelFailure({ kind: "unchecked" })).toBe(false);
    expect(isLocalModelFailure({ kind: "deleting" })).toBe(false);
  });
});

describe("isValidationRuntimeUnavailable", () => {
  it("recognises the ONNX runtime messages the sidecar emits", () => {
    expect(
      isValidationRuntimeUnavailable(
        "cannot validate 'canary-1b' without a working ONNX Runtime: missing",
      ),
    ).toBe(true);
    expect(
      isValidationRuntimeUnavailable(
        "ONNX Runtime library '/x/libonnxruntime.so' not found or unusable",
      ),
    ).toBe(true);
  });

  it("does not mistake an artifact failure for a broken runtime", () => {
    expect(
      isValidationRuntimeUnavailable("digest mismatch for model_int8.onnx"),
    ).toBe(false);
    expect(isValidationRuntimeUnavailable(null)).toBe(false);
  });
});
