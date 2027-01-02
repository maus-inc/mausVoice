import type { Nullable, UpdateChannel } from "@maus-inc/types";

/**
 * The updater's lifecycle.
 *
 * `available` and `awaitingInstall` are deliberately separate: the first means
 * the app holds an offer it has not downloaded, the second means a verified
 * package is on disk and only a safe moment to restart is missing. Overloading
 * one value for both made the sidebar promise a download that had already
 * happened.
 *
 * `cancelled` still carries a live offer, so the control keeps its
 * update-available appearance and the dialog can offer a retry.
 */
export type UpdaterStatus =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "cancelled"
  | "awaitingInstall"
  | "installing"
  | "error";

export type UpdaterState = {
  dialogOpen: boolean;
  status: UpdaterStatus;
  currentVersion: string | null;
  availableVersion: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
  manualInstallerUrl: string | null;
  manualInstallerSignatureUrl: string | null;
  requiresManualInstall: boolean;
  downloadedBytes: number | null;
  totalBytes: number | null;
  downloadProgress: number | null;
  /**
   * Native resource holding the downloaded, signature-verified package. It
   * outlives the dialog and the download call, and is released on install, on
   * cancel, or by a newer check. Never persisted: the resource belongs to this
   * process.
   */
  bytesRid: number | null;
  errorMessage: string | null;
  dismissedUntil: number | null;
  lastCheckedAt: number | null;
  /** Channel that offered the pending update, if any. Drives the dialog badge. */
  offeredChannel: Nullable<UpdateChannel>;
  /**
   * True once a user-initiated check completed and found nothing. Cleared by
   * the next check so the "You're up to date" confirmation does not linger.
   */
  upToDateConfirmed: boolean;
  /**
   * Counter behind the transfer ids. The native side emits progress per chunk
   * carrying the transfer's id, so an id that outlives every attempt is what
   * tells a late event from an abandoned attempt apart from a retry's.
   */
  lastOperationId: number;
  /** The transfer the native side is running, or null when none is. */
  activeOperationId: number | null;
  /** The person asked for the live transfer to stop. Cleared when it settles. */
  cancelRequested: boolean;
  /**
   * True while the new bundle is in place and only the relaunch is missing. The
   * install replaces the app on disk before it returns, so a take that starts
   * during that call would be ended by the relaunch; this flag lets the relaunch
   * wait for the app's activity to settle instead of cutting it off.
   */
  relaunchPending: boolean;
};

export const INITIAL_UPDATER_STATE: UpdaterState = {
  dialogOpen: false,
  status: "idle",
  currentVersion: null,
  availableVersion: null,
  releaseDate: null,
  releaseNotes: null,
  manualInstallerUrl: null,
  manualInstallerSignatureUrl: null,
  requiresManualInstall: false,
  downloadedBytes: null,
  totalBytes: null,
  downloadProgress: null,
  bytesRid: null,
  errorMessage: null,
  dismissedUntil: null,
  lastCheckedAt: null,
  offeredChannel: null,
  upToDateConfirmed: false,
  lastOperationId: 0,
  activeOperationId: null,
  cancelRequested: false,
  relaunchPending: false,
};

/**
 * True while the updater owns a transfer or an accepted offer.
 *
 * A check, a channel change, or a second install must not run here: the first
 * would release the native handle or the verified package, and the second would
 * restart work the user already authorised.
 */
export const isUpdateOperationActive = (status: UpdaterStatus): boolean =>
  status === "downloading" ||
  status === "awaitingInstall" ||
  status === "installing";

/**
 * True while the app holds an update the user can act on.
 *
 * A failed check is excluded: it leaves no version to install, and a network
 * hiccup during a background poll must not put an error mark in the rail. A
 * failure after an offer was made keeps the mark, because that is the retry
 * entry point.
 */
export const hasPendingUpdate = (updater: UpdaterState): boolean =>
  updater.status === "available" ||
  updater.status === "cancelled" ||
  updater.status === "downloading" ||
  updater.status === "awaitingInstall" ||
  updater.status === "installing" ||
  (updater.status === "error" && updater.availableVersion !== null);
