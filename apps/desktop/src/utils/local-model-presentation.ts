/**
 * The subset of a sidecar download snapshot the presentation needs.
 *
 * Structural rather than imported so this module stays pure: the store, the
 * sidecar and the tests all pass their own object and no transport module is
 * pulled in to answer what a row should show.
 */
export type ModelDownloadState = {
  status:
    "pending" | "running" | "paused" | "completed" | "failed" | "canceled";
  bytesDownloaded: number;
  totalBytes: number | null;
  progress: number | null;
  error: string | null;
};

/** The subset of a sidecar model status the presentation needs. */
export type ModelStatusState = {
  downloaded: boolean;
  valid: boolean;
  checked: boolean;
  validationError: string | null;
};

export type ModelDownloadProgress = {
  /** 0 to 100, or null when the backend has not reported a fraction. */
  percent: number | null;
  downloadedBytes: number;
  totalBytes: number | null;
};

/**
 * What one catalogue row shows.
 *
 * A single discriminated union so no row can render a control its state does
 * not allow: a model under verification has no Download, a failed download has
 * no spinner, and only an installed, validated model offers selection.
 */
export type LocalModelPresentation =
  /** The first status read has not answered yet. */
  | { kind: "unknown" }
  /** No artifact on disk, and no failed attempt recorded. */
  | { kind: "not-installed" }
  /** The download request was accepted; no fraction exists yet. */
  | { kind: "pending" }
  | { kind: "downloading"; progress: ModelDownloadProgress }
  | { kind: "paused"; progress: ModelDownloadProgress }
  /**
   * The bytes arrived and the sidecar is loading the model to prove it works,
   * or a manual selection is being validated. Selection stays blocked.
   */
  | { kind: "verifying"; cause: "download" | "validation" }
  /** Downloaded, validated and usable. */
  | { kind: "ready"; active: boolean }
  /** Downloaded but never loaded through its runtime. Selection validates it. */
  | { kind: "unchecked" }
  | {
      kind: "validation-failed";
      message: string | null;
      /** The runtime could not load any model, so a re-download cannot fix it. */
      runtimeUnavailable: boolean;
    }
  | { kind: "download-failed"; message: string | null }
  | { kind: "deleting" };

export type LocalModelPresentationInput = {
  status: ModelStatusState | null;
  download: ModelDownloadState | undefined;
  /** True while the delete request for this model is in flight. */
  deleting: boolean;
  /** True while a selection-triggered validation is in flight. */
  validating: boolean;
  /** False until the first status list has answered. */
  statusesLoaded: boolean;
  /** True when this model is the saved transcription model. */
  active: boolean;
};

const clampPercent = (progress: number | null): number | null => {
  if (progress == null || !Number.isFinite(progress)) {
    return null;
  }
  return Math.round(Math.max(0, Math.min(1, progress)) * 100);
};

export const toDownloadProgress = (
  download: ModelDownloadState,
): ModelDownloadProgress => ({
  percent: clampPercent(download.progress),
  downloadedBytes: download.bytesDownloaded,
  totalBytes:
    download.totalBytes != null && download.totalBytes > 0
      ? download.totalBytes
      : null,
});

/**
 * Whether a validation error names a broken runtime rather than a bad artifact.
 *
 * The sidecar reports both through the same `validationError` string, and only
 * the ONNX path distinguishes them in text (`cannot validate ... without a
 * working ONNX Runtime`, `ONNX Runtime library ... not found or unusable`).
 * Re-downloading cannot fix a missing runtime, so the row must not offer it as
 * the recovery.
 */
export const isValidationRuntimeUnavailable = (
  message: string | null,
): boolean => {
  if (!message) {
    return false;
  }
  return /onnx runtime/i.test(message);
};

const isConfirmedReady = (status: ModelStatusState | null): boolean =>
  Boolean(status?.downloaded && status.checked && status.valid);

const resolveTransferPresentation = (
  download: ModelDownloadState,
): LocalModelPresentation | null => {
  switch (download.status) {
    case "pending":
      return { kind: "pending" };
    case "running":
      return { kind: "downloading", progress: toDownloadProgress(download) };
    case "paused":
      return { kind: "paused", progress: toDownloadProgress(download) };
    case "completed":
      // The job finished writing bytes; the runtime has not confirmed the
      // artifact yet. This is its own state, not "Downloaded".
      return { kind: "verifying", cause: "download" };
    case "failed":
      return { kind: "download-failed", message: download.error };
    case "canceled":
      // A cancelled attempt leaves nothing behind; the status decides.
      return null;
  }
};

const resolveStatusPresentation = (
  status: ModelStatusState,
  active: boolean,
): LocalModelPresentation => {
  if (!status.downloaded) {
    // No artifact on disk, and the latest job failed. The backend keeps that
    // error after the job is gone, so the failure survives a dialog reopen.
    return status.validationError
      ? { kind: "download-failed", message: status.validationError }
      : { kind: "not-installed" };
  }

  if (!status.checked) {
    // A timeout is not a failure. The load keeps running, so the row shows
    // verification instead of a verdict.
    return status.validationError
      ? { kind: "verifying", cause: "validation" }
      : { kind: "unchecked" };
  }

  if (status.valid) {
    return { kind: "ready", active };
  }

  return {
    kind: "validation-failed",
    message: status.validationError,
    runtimeUnavailable: isValidationRuntimeUnavailable(status.validationError),
  };
};

export const resolveLocalModelPresentation = (
  input: LocalModelPresentationInput,
): LocalModelPresentation => {
  const { status, download, deleting, validating, statusesLoaded } = input;

  if (deleting) {
    return { kind: "deleting" };
  }

  // A model the runtime has already loaded is ready even if an older failed
  // attempt is still in the snapshot, for example when a dictation start
  // downloaded it in the background.
  if (isConfirmedReady(status)) {
    return { kind: "ready", active: input.active };
  }

  if (download) {
    const transfer = resolveTransferPresentation(download);
    if (transfer) {
      return transfer;
    }
  }

  if (validating) {
    return { kind: "verifying", cause: "validation" };
  }

  if (!status) {
    return statusesLoaded ? { kind: "not-installed" } : { kind: "unknown" };
  }

  return resolveStatusPresentation(status, input.active);
};

/**
 * True for the states in which this model can be used for dictation, whether
 * it is the saved model or another installed one. Overview and the dictation
 * tip ask this, not whether a row offers a Use action.
 */
export const isLocalModelUsable = (
  presentation: LocalModelPresentation,
): boolean =>
  presentation.kind === "unchecked" || presentation.kind === "ready";

/**
 * Whether the row may become the active model. An unchecked model qualifies
 * because selecting it runs validation first; a model already active does not.
 */
export const isLocalModelActionable = (
  presentation: LocalModelPresentation,
): boolean => {
  switch (presentation.kind) {
    case "ready":
      return !presentation.active;
    case "unchecked":
      return true;
    default:
      return false;
  }
};

/** Whether the row reports a failure the user has to act on. */
export const isLocalModelFailure = (
  presentation: LocalModelPresentation,
): boolean =>
  presentation.kind === "download-failed" ||
  presentation.kind === "validation-failed";
