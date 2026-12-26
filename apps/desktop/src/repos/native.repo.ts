import {
  CaptureStartupStage,
  commands,
  NativeSetupResult,
  PillSurfaceStatus,
} from "@maus-inc/desktop-native-apis";
import { invoke } from "@tauri-apps/api/core";
import { BaseRepo } from "./base.repo";

abstract class BaseNativeRepo extends BaseRepo {
  abstract requestAdminRelaunch(): Promise<NativeSetupResult>;
  abstract prepareMicrophone(preferred: string | null): Promise<string>;
  abstract quitApp(): Promise<void>;
  /** Replays the pill's locate outline. */
  abstract locatePill(): Promise<void>;
  /** Which surface draws the pill this session, and why the composer was chosen. */
  abstract pillSurfaceStatus(): Promise<PillSurfaceStatus>;
  /** Asks the native pill to publish its geometry on `pill-position-changed`. */
  abstract requestPillPosition(): Promise<void>;
  /** One line describing the capture path, for a diagnostics export. */
  abstract microphoneReadinessReport(): Promise<string>;
  /** The stage timing of the most recent capture start, oldest first. */
  abstract captureStartupTiming(): Promise<CaptureStartupStage[]>;
  /** Whether the native pill deforms against the window edges it meets. */
  abstract setPillBoundaryDeformation(enabled: boolean): Promise<void>;
}

export class LocalNativeRepo extends BaseNativeRepo {
  async requestAdminRelaunch(): Promise<NativeSetupResult> {
    return commands.requestAdminRelaunch();
  }

  async prepareMicrophone(preferred: string | null): Promise<string> {
    const result = await commands.prepareMicrophone(preferred);
    if (result.status === "error") throw new Error(result.error);
    return result.data;
  }

  async quitApp(): Promise<void> {
    await commands.quitApp();
  }

  async locatePill(): Promise<void> {
    await invoke("sync_native_pill_assistant", {
      payload: JSON.stringify({ type: "locate" }),
    });
  }

  async pillSurfaceStatus(): Promise<PillSurfaceStatus> {
    return commands.getPillSurfaceStatus();
  }

  async requestPillPosition(): Promise<void> {
    const result = await commands.requestPillPosition();
    if (result.status === "error") throw new Error(result.error);
  }

  async microphoneReadinessReport(): Promise<string> {
    return commands.microphoneReadinessReport();
  }

  async captureStartupTiming(): Promise<CaptureStartupStage[]> {
    return commands.captureStartupTiming();
  }

  async setPillBoundaryDeformation(enabled: boolean): Promise<void> {
    const result = await commands.setPillBoundaryDeformation(enabled);
    if (result.status === "error") throw new Error(result.error);
  }
}

export const getNativeRepo = (): BaseNativeRepo => new LocalNativeRepo();
