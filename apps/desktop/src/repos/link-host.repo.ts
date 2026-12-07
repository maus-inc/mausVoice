import type { LinkDevice, LinkHostStatus } from "@maus-inc/desktop-native-apis";
import { invoke } from "@tauri-apps/api/core";

export type { LinkDevice, LinkHostStatus };

export interface LinkPairingRequest {
  deviceId: string;
  deviceName: string;
  platform: string;
  scopes: string[];
  expiresAt: string;
}

export abstract class BaseLinkHostRepo {
  abstract start(): Promise<LinkHostStatus>;
  abstract stop(): Promise<void>;
  abstract status(): Promise<LinkHostStatus | null>;
  abstract startPairing(pin?: string): Promise<string>;
  abstract cancelPairing(): Promise<void>;
  abstract approvePairing(
    deviceId: string,
    approved: boolean,
  ): Promise<boolean>;
  abstract listDevices(): Promise<LinkDevice[]>;
  abstract renameDevice(deviceId: string, name: string): Promise<boolean>;
  abstract revokeDevice(deviceId: string): Promise<boolean>;
}

export class LocalLinkHostRepo extends BaseLinkHostRepo {
  start(): Promise<LinkHostStatus> {
    return invoke<LinkHostStatus>("link_host_start");
  }

  stop(): Promise<void> {
    return invoke<void>("link_host_stop");
  }

  status(): Promise<LinkHostStatus | null> {
    return invoke<LinkHostStatus | null>("link_host_status");
  }

  startPairing(pin?: string): Promise<string> {
    return invoke<string>("link_host_start_pairing", { pin: pin ?? null });
  }

  cancelPairing(): Promise<void> {
    return invoke<void>("link_host_cancel_pairing");
  }

  approvePairing(deviceId: string, approved: boolean): Promise<boolean> {
    return invoke<boolean>("link_host_approve_pairing", { deviceId, approved });
  }

  listDevices(): Promise<LinkDevice[]> {
    return invoke<LinkDevice[]>("link_host_list_devices");
  }

  renameDevice(deviceId: string, name: string): Promise<boolean> {
    return invoke<boolean>("link_host_rename_device", { deviceId, name });
  }

  revokeDevice(deviceId: string): Promise<boolean> {
    return invoke<boolean>("link_host_revoke_device", { deviceId });
  }
}

export const linkHostRepo = new LocalLinkHostRepo();
