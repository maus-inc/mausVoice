import { beforeEach, describe, expect, it, vi } from "vitest";

const getPillSurfaceStatus = vi.fn();

vi.mock("@maus-inc/desktop-native-apis", () => ({
  commands: {
    getPillSurfaceStatus,
    requestPillPosition: vi.fn(),
  },
}));

// The answer is cached for the session, so each case imports a fresh copy of
// the module rather than sharing one resolution across tests.
const loadModule = async () => {
  vi.resetModules();
  return import("./native-pill.utils");
};

describe("isNativePillAvailable", () => {
  beforeEach(() => {
    getPillSurfaceStatus.mockReset();
  });

  it("reports the native surface", async () => {
    getPillSurfaceStatus.mockResolvedValue({ surface: "native", reason: null });
    const { isNativePillAvailable } = await loadModule();
    expect(await isNativePillAvailable()).toBe(true);
  });

  it("reports the composer fallback as unavailable", async () => {
    getPillSurfaceStatus.mockResolvedValue({
      surface: "composer",
      reason: "the pill binary is missing",
    });
    const { isNativePillAvailable } = await loadModule();
    expect(await isNativePillAvailable()).toBe(false);
  });

  it("treats a rejected command as unavailable instead of throwing", async () => {
    // The review path calls this before it opens anything, so a rejected
    // command must still produce an answer.
    getPillSurfaceStatus.mockRejectedValue(new Error("no ipc"));
    const { isNativePillAvailable } = await loadModule();
    expect(await isNativePillAvailable()).toBe(false);
  });

  it("asks once and reuses the answer", async () => {
    getPillSurfaceStatus.mockResolvedValue({ surface: "native", reason: null });
    const { isNativePillAvailable } = await loadModule();
    expect(await isNativePillAvailable()).toBe(true);
    expect(await isNativePillAvailable()).toBe(true);
    expect(getPillSurfaceStatus).toHaveBeenCalledTimes(1);
  });
});
