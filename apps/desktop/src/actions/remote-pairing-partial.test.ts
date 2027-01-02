// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, setAppState } from "../store";
import { pairWithRemoteInvite } from "./remote-pairing.actions";
import { invoke } from "@tauri-apps/api/core";
import { setRemoteTargetDeviceId } from "./user.actions";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
vi.mock("./user.actions", () => ({
  setRemoteTargetDeviceId: vi.fn(),
  setRemoteOutputEnabled: vi.fn(),
}));

beforeEach(() => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  vi.clearAllMocks();
});

it("can register a paired receiver before a later target write fails", async () => {
  const device = {
    id: "fixture-receiver",
    name: "Fixture receiver",
    platform: "windows",
    role: "receiver",
    sharedSecret: "synthetic-secret",
    pairedAt: "2026-01-01T00:00:00Z",
    lastSeenAt: null,
    lastKnownAddress: "192.0.2.1:43123",
    trusted: true,
  };
  vi.mocked(invoke).mockResolvedValueOnce(device);
  vi.mocked(setRemoteTargetDeviceId).mockRejectedValueOnce(
    new Error("synthetic preference failure"),
  );
  const payload = {
    version: 1,
    receiverDeviceId: device.id,
    receiverDeviceName: device.name,
    receiverPlatform: device.platform,
    receiverAddress: device.lastKnownAddress,
    pairingCode: "fixture-code",
  };
  const invite = `mausvoice-pair:${btoa(JSON.stringify(payload))}`;

  await expect(pairWithRemoteInvite(invite)).rejects.toThrow(
    "synthetic preference failure",
  );
  expect(invoke).toHaveBeenCalledOnce();
  expect(setRemoteTargetDeviceId).toHaveBeenCalledWith(
    device.id,
    expect.any(Object),
  );
  expect(getAppState().pairedRemoteDeviceById[device.id]).toEqual(device);
});
