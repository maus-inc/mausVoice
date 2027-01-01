import { invoke, Resource } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { GITHUB_RELEASE_DOWNLOAD_BASE } from "./github-releases";
import type { DesktopPlatform } from "./platform";

// Minimal re-implementation of the bits of `@tauri-apps/plugin-updater` and
// `@tauri-apps/plugin-process` we need. Those plugins are thin JS wrappers
// over the same `invoke` commands, so we inline their surface here rather
// than taking a direct dependency on the plugin packages.
//
// Download and install are separate operations because the app has to show
// progress from the sidebar after the dialog closes, and because the plugin's
// combined `download_and_install` gives no point at which the package is
// verified but not yet installed. The plugin's own two commands cannot be
// cancelled, so the app drives `updater_download`, `updater_cancel_download`
// and `updater_install` (see `apps/desktop/src-tauri/src/commands.rs`), which
// call the same `Update::download` and `Update::install` methods. Signature
// verification and the platform installer handoff therefore stay on the
// plugin's path; only the ability to abandon a transfer is new.

type UpdateMetadata = {
  rid: number;
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  rawJson: Record<string, unknown>;
};

class Update extends Resource {
  readonly currentVersion: string;
  readonly version: string;
  readonly date?: string;
  readonly body?: string;
  readonly rawJson: Record<string, unknown>;

  constructor(metadata: UpdateMetadata) {
    super(metadata.rid);
    this.currentVersion = metadata.currentVersion;
    this.version = metadata.version;
    this.date = metadata.date;
    this.body = metadata.body;
    this.rawJson = metadata.rawJson;
  }
}

const check = async (): Promise<Update | null> => {
  const metadata = await invoke<UpdateMetadata | null>("plugin:updater|check");
  return metadata ? new Update(metadata) : null;
};

const relaunch = async (): Promise<void> => {
  await invoke("plugin:process|restart");
};

const RELEASE_TAG_REGEX = /\/releases\/download\/([^/]+)\//;

export type AvailableUpdateInfo = {
  currentVersion: string;
  version: string;
  releaseDate: string | null;
  releaseNotes: string | null;
  manualInstallerUrl: string | null;
  manualInstallerSignatureUrl: string | null;
  requiresManualInstall: boolean;
};

export type UpdateDownloadCallbacks = {
  onProgress?: (downloadedBytes: number, totalBytes: number | null) => void;
};

/** Event the download command emits progress on. Matches `EVT_UPDATER_DOWNLOAD`. */
export const UPDATER_DOWNLOAD_EVENT = "updater_download";

type UpdaterDownloadProgressWire = {
  operation: number;
  downloadedBytes: number;
  totalBytes: number | null;
};

type UpdaterDownloadOutcomeWire = {
  /** The verified package's resource id, or null when the transfer was cancelled. */
  bytesRid: number | null;
};

let availableUpdate: Update | null = null;

export const isReadOnlyFilesystemInstallError = (
  message: string | null | undefined,
): boolean => {
  if (!message) {
    return false;
  }

  const normalized = message.toLowerCase();
  return (
    normalized.includes("read-only file system") ||
    normalized.includes("os error 30") ||
    normalized.includes("cross-device link") ||
    normalized.includes("os error 18")
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const extractReleaseTagFromRawJson = (
  rawJson: Record<string, unknown>,
): string | null => {
  const platforms = rawJson.platforms;
  if (!isRecord(platforms)) {
    return null;
  }

  for (const platform of Object.values(platforms)) {
    if (!isRecord(platform)) {
      continue;
    }
    const url = platform.url;
    if (typeof url !== "string") {
      continue;
    }

    const match = RELEASE_TAG_REGEX.exec(url);
    if (match?.[1]) {
      return match[1];
    }
  }

  return null;
};

export const buildManualMacInstallerUrl = (
  version: string,
  rawJson: Record<string, unknown>,
): string | null => {
  const releaseTag = extractReleaseTagFromRawJson(rawJson);
  if (!releaseTag) {
    return null;
  }

  // Tauri v2 direct-sign produces a `.dmg` (and `.app.tar.gz`) for macOS, never
  // a `.pkg`. Point the manual-install fallback at the universal `.dmg`.
  const fileName = `mausVoice_${version}_universal.dmg`;
  return `${GITHUB_RELEASE_DOWNLOAD_BASE}/${encodeURIComponent(releaseTag)}/${encodeURIComponent(fileName)}`;
};

/**
 * Resolves the detached-signature URL for the macOS manual installer. The
 * Rust command verifies the downloaded `.dmg` against this `.sig` (minisign /
 * ed25519, the same scheme the in-place updater uses) before opening it.
 *
 * Preferred source is a `dmgSignatureUrl` published alongside the installer in
 * the updater manifest; otherwise we fall back to the natural artifact name
 * (the `.dmg.sig` sitting next to the `.dmg` in the same release directory).
 * Returns `null` when no signature can be located — the Rust command then
 * refuses to open an unverified installer.
 */
export const buildManualMacInstallerSignatureUrl = (
  rawJson: Record<string, unknown>,
  dmgUrl: string | null,
): string | null => {
  if (!dmgUrl) {
    return null;
  }
  // The detached signature must sit next to the installer under the same release
  // directory. We only accept a URL that is exactly `${dmgUrl}.sig`, so a
  // signature published for a different platform or asset cannot be used to
  // verify this DMG. A `dmgSignatureUrl` published in the manifest is honored
  // only when it names the expected artifact; otherwise we derive it from the
  // DMG URL. The Rust command independently validates the URL against the
  // trusted release host before downloading.
  const expected = `${dmgUrl}.sig`;
  const platforms = rawJson.platforms;
  if (isRecord(platforms)) {
    for (const platform of Object.values(platforms)) {
      if (!isRecord(platform)) {
        continue;
      }
      const sigUrl = platform.dmgSignatureUrl;
      if (
        typeof sigUrl === "string" &&
        sigUrl.length > 0 &&
        sigUrl === expected
      ) {
        return sigUrl;
      }
    }
  }
  return expected;
};

/**
 * Probes the app install directory for writability via the
 * `check_app_location_writable` Tauri command. Non-macOS always returns
 * `true`. Probe failures are swallowed and default to `true` so a flaky
 * probe doesn't block the update flow.
 */
export const checkAppLocationWritable = async (
  platform: DesktopPlatform,
): Promise<boolean> => {
  if (platform !== "darwin") {
    return true;
  }
  try {
    return await invoke<boolean>("check_app_location_writable");
  } catch (error) {
    console.error("Failed to check app location writability", error);
    return true;
  }
};

/**
 * Retains an `Update` handle from any channel and resolves the install
 * metadata the actions layer consumes. Shared by the bundled and channel
 * check paths so both behave identically past this point.
 */
const retainUpdate = async (
  update: Update,
  platform: DesktopPlatform,
): Promise<AvailableUpdateInfo> => {
  if (availableUpdate && availableUpdate !== update) {
    try {
      await availableUpdate.close();
    } catch (error) {
      console.error("Failed to close previous update resource", error);
    }
  }
  availableUpdate = update;

  const requiresManualInstall =
    platform === "darwin" ? !(await checkAppLocationWritable(platform)) : false;

  const manualInstallerUrl =
    platform === "darwin"
      ? buildManualMacInstallerUrl(update.version, update.rawJson)
      : null;
  const manualInstallerSignatureUrl =
    platform === "darwin"
      ? buildManualMacInstallerSignatureUrl(update.rawJson, manualInstallerUrl)
      : null;

  return {
    currentVersion: update.currentVersion,
    version: update.version,
    releaseDate: update.date ?? null,
    releaseNotes: update.body ?? null,
    manualInstallerUrl,
    manualInstallerSignatureUrl,
    requiresManualInstall,
  };
};

/** Releases the stored `Update` handle, if any. */
export const closeAvailableUpdate = async (): Promise<void> => {
  const previous = availableUpdate;
  if (!previous) return;
  // Detach synchronously: neither an install nor a later close may reuse this
  // retiring resource, and finishing its close must not erase a newer offer.
  availableUpdate = null;
  try {
    await previous.close();
  } catch (error) {
    console.error("Failed to close update resource", error);
  }
};

/**
 * Checks for an update. On success the underlying `Update` handle is
 * retained internally so a follow-up `downloadAvailableUpdate()` call can
 * drive the download; returns `null` when the app is already current. Throws
 * on network / plugin failures — callers should catch to surface.
 */
export const checkForUpdate = async (
  platform: DesktopPlatform,
): Promise<AvailableUpdateInfo | null> => {
  const update = await check();

  if (!update) {
    await closeAvailableUpdate();
    return null;
  }

  return retainUpdate(update, platform);
};

export type UpdateChannelName = "stable" | "beta";

type ChannelUpdateMetadataWire = {
  rid: number;
  currentVersion: string;
  version: string;
  dateUnix: number | null;
  body: string | null;
  rawJson: string;
};

/**
 * Checks a non-default update channel. Stable reuses the bundled plugin
 * endpoint untouched; beta goes through the `check_for_channel_update`
 * command, which builds an identical updater aimed at the beta manifest and
 * registers the handle in the same resource table, so install, relaunch,
 * and signature verification all run the stock path.
 */
export const checkForChannelUpdate = async (
  platform: DesktopPlatform,
  channel: UpdateChannelName,
): Promise<AvailableUpdateInfo | null> => {
  if (channel !== "beta") {
    return checkForUpdate(platform);
  }

  const metadata = await invoke<ChannelUpdateMetadataWire | null>(
    "check_for_channel_update",
    { channel },
  );

  if (!metadata) {
    await closeAvailableUpdate();
    return null;
  }

  const update = new Update({
    rid: metadata.rid,
    currentVersion: metadata.currentVersion,
    version: metadata.version,
    date:
      metadata.dateUnix == null
        ? undefined
        : new Date(metadata.dateUnix * 1000).toISOString(),
    body: metadata.body ?? undefined,
    rawJson: JSON.parse(metadata.rawJson) as Record<string, unknown>,
  });
  return retainUpdate(update, platform);
};

/** True when `checkForUpdate` found and retained an update. */
export const hasAvailableUpdate = (): boolean => availableUpdate !== null;

/**
 * Downloads the retained update package and verifies its signature.
 *
 * Progress arrives on `UPDATER_DOWNLOAD_EVENT` while this runs. The listener is
 * attached before the command is invoked so no early chunk is lost, and
 * detached afterwards so a late event cannot move a retry's progress bar.
 *
 * Resolves to the verified package's resource id, or `cancelled` when the
 * transfer was stopped. A cancelled transfer leaves no bytes behind and never
 * reaches signature verification or installation. Throws when no update is
 * retained or the transfer failed for a reason other than cancellation.
 */
export const downloadAvailableUpdate = async (
  operation: number,
  callbacks?: UpdateDownloadCallbacks,
): Promise<
  { status: "completed"; bytesRid: number } | { status: "cancelled" }
> => {
  const update = availableUpdate;
  if (!update) {
    throw new Error("No available update to download");
  }

  const unlisten = await listen<UpdaterDownloadProgressWire>(
    UPDATER_DOWNLOAD_EVENT,
    (event) => {
      if (event.payload.operation !== operation) {
        return;
      }
      callbacks?.onProgress?.(
        event.payload.downloadedBytes,
        event.payload.totalBytes,
      );
    },
  );

  try {
    const outcome = await invoke<UpdaterDownloadOutcomeWire>(
      "updater_download",
      { rid: update.rid, operation },
    );
    return outcome.bytesRid === null
      ? { status: "cancelled" }
      : { status: "completed", bytesRid: outcome.bytesRid };
  } finally {
    unlisten();
  }
};

/**
 * Stops the transfer registered under `operation`.
 *
 * Resolves to whether a live transfer was signalled. The download call rejects
 * or resolves to `cancelled` on its own; this only asks the native side to
 * abandon it.
 */
export const cancelUpdateDownload = async (
  operation: number,
): Promise<boolean> =>
  invoke<boolean>("updater_cancel_download", { operation });

/**
 * Hands the downloaded, verified package to the platform installer.
 *
 * On Windows and macOS this replaces the running bundle, so the caller must
 * have decided the app may quit. The bytes resource is released by the native
 * side once the handoff succeeds.
 */
export const installDownloadedUpdate = async (
  bytesRid: number,
): Promise<void> => {
  const update = availableUpdate;
  if (!update) {
    throw new Error("No available update to install");
  }
  await invoke("updater_install", { updateRid: update.rid, bytesRid });
};

/**
 * Releases a verified package the app has decided not to install, for example
 * when a cancel lands after the transfer already completed.
 */
export const closeDownloadedUpdate = async (
  bytesRid: number,
): Promise<void> => {
  try {
    await invoke("plugin:resources|close", { rid: bytesRid });
  } catch (error) {
    console.error("Failed to close the downloaded update package", error);
  }
};

/**
 * Downloads a `.dmg` installer to a temp directory and opens it via macOS
 * Installer.app. Used as a fallback when the in-place updater cannot write
 * to the app's install location. The Rust command verifies the downloaded
 * DMG against `signatureUrl` (minisign/ed25519) before opening it and refuses
 * to open an unverified or missing-signature installer.
 */
export const downloadAndOpenMacInstaller = async (
  url: string,
  signatureUrl: string,
): Promise<void> => {
  await invoke("download_and_open_mac_installer", { url, signatureUrl });
};

/** Relaunches the app via Tauri's process plugin. */
export const relaunchApp = async (): Promise<void> => {
  await relaunch();
};
