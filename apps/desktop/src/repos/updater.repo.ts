import {
  type AvailableUpdateInfo,
  type DesktopPlatform,
  type UpdateChannelName,
  type UpdateDownloadCallbacks,
  cancelUpdateDownload,
  checkForChannelUpdate,
  checkForUpdate,
  closeAvailableUpdate,
  closeDownloadedUpdate,
  downloadAndOpenMacInstaller,
  downloadAvailableUpdate,
  hasAvailableUpdate,
  installDownloadedUpdate,
  isReadOnlyFilesystemInstallError,
  relaunchApp,
} from "@maus-inc/desktop-utils";
import { BaseRepo } from "./base.repo";

/**
 * The updater's native surface.
 *
 * Every command behind it — the offer check, the transfer, its cancellation and
 * the installer handoff — is reached through one object, so an action never
 * names a command and a test can replace the whole surface at once.
 */
abstract class BaseUpdaterRepo extends BaseRepo {
  abstract checkForUpdate(
    platform: DesktopPlatform,
  ): Promise<AvailableUpdateInfo | null>;
  abstract checkForChannelUpdate(
    platform: DesktopPlatform,
    channel: UpdateChannelName,
  ): Promise<AvailableUpdateInfo | null>;
  abstract hasAvailableUpdate(): boolean;
  abstract closeAvailableUpdate(): Promise<void>;
  abstract downloadAvailableUpdate(
    operation: number,
    callbacks?: UpdateDownloadCallbacks,
  ): Promise<
    { status: "completed"; bytesRid: number } | { status: "cancelled" }
  >;
  abstract cancelUpdateDownload(operation: number): Promise<boolean>;
  abstract installDownloadedUpdate(bytesRid: number): Promise<void>;
  abstract closeDownloadedUpdate(bytesRid: number): Promise<void>;
  abstract downloadAndOpenMacInstaller(
    url: string,
    signatureUrl: string,
  ): Promise<void>;
  abstract relaunchApp(): Promise<void>;
  abstract isReadOnlyFilesystemInstallError(
    message: string | null | undefined,
  ): boolean;
}

class LocalUpdaterRepo extends BaseUpdaterRepo {
  checkForUpdate(
    platform: DesktopPlatform,
  ): Promise<AvailableUpdateInfo | null> {
    return checkForUpdate(platform);
  }

  checkForChannelUpdate(
    platform: DesktopPlatform,
    channel: UpdateChannelName,
  ): Promise<AvailableUpdateInfo | null> {
    return checkForChannelUpdate(platform, channel);
  }

  hasAvailableUpdate(): boolean {
    return hasAvailableUpdate();
  }

  closeAvailableUpdate(): Promise<void> {
    return closeAvailableUpdate();
  }

  downloadAvailableUpdate(
    operation: number,
    callbacks?: UpdateDownloadCallbacks,
  ): Promise<
    { status: "completed"; bytesRid: number } | { status: "cancelled" }
  > {
    return downloadAvailableUpdate(operation, callbacks);
  }

  cancelUpdateDownload(operation: number): Promise<boolean> {
    return cancelUpdateDownload(operation);
  }

  installDownloadedUpdate(bytesRid: number): Promise<void> {
    return installDownloadedUpdate(bytesRid);
  }

  closeDownloadedUpdate(bytesRid: number): Promise<void> {
    return closeDownloadedUpdate(bytesRid);
  }

  downloadAndOpenMacInstaller(
    url: string,
    signatureUrl: string,
  ): Promise<void> {
    return downloadAndOpenMacInstaller(url, signatureUrl);
  }

  relaunchApp(): Promise<void> {
    return relaunchApp();
  }

  isReadOnlyFilesystemInstallError(
    message: string | null | undefined,
  ): boolean {
    return isReadOnlyFilesystemInstallError(message);
  }
}

export const getUpdaterRepo = (): BaseUpdaterRepo => new LocalUpdaterRepo();
