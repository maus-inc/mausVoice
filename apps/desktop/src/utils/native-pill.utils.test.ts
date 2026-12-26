import { beforeEach, describe, expect, it, vi } from "vitest";

const getPillSurfaceStatus = vi.fn();

vi.mock("../repos/native.repo", () => ({
  getNativeRepo: () => ({
    pillSurfaceStatus: getPillSurfaceStatus,
    requestPillPosition: vi.fn(),
  }),
}));

// A native answer is cached for the session, so each case imports a fresh copy
// of the module rather than sharing one resolution across tests.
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

  it("asks again after a resume reports the pill failed to restart", async () => {
    getPillSurfaceStatus.mockResolvedValueOnce({
      surface: "native",
      reason: null,
    });
    getPillSurfaceStatus.mockResolvedValueOnce({
      surface: "composer",
      reason:
        "the pill startup is Unavailable(BinaryMissing), so it was left alone",
    });
    const { isNativePillAvailable, forgetNativePillAvailability } =
      await loadModule();
    expect(await isNativePillAvailable()).toBe(true);

    // The cached native answer described a window the resume could not replace,
    // so the next review has to ask again and open on the composer.
    forgetNativePillAvailability();
    expect(await isNativePillAvailable()).toBe(false);
    expect(getPillSurfaceStatus).toHaveBeenCalledTimes(2);
  });

  it("asks once and reuses the answer", async () => {
    getPillSurfaceStatus.mockResolvedValue({ surface: "native", reason: null });
    const { isNativePillAvailable } = await loadModule();
    expect(await isNativePillAvailable()).toBe(true);
    expect(await isNativePillAvailable()).toBe(true);
    expect(getPillSurfaceStatus).toHaveBeenCalledTimes(1);
  });

  it("asks again after a composer answer, because a starting pill can still become ready", async () => {
    getPillSurfaceStatus
      .mockResolvedValueOnce({
        surface: "composer",
        reason: "the native pill is still starting",
      })
      .mockResolvedValueOnce({ surface: "native", reason: null });
    const { isNativePillAvailable } = await loadModule();
    expect(await isNativePillAvailable()).toBe(false);
    expect(await isNativePillAvailable()).toBe(true);
    expect(getPillSurfaceStatus).toHaveBeenCalledTimes(2);
  });

  it("asks again after a rejected command", async () => {
    getPillSurfaceStatus
      .mockRejectedValueOnce(new Error("no ipc"))
      .mockResolvedValueOnce({ surface: "native", reason: null });
    const { isNativePillAvailable } = await loadModule();
    expect(await isNativePillAvailable()).toBe(false);
    expect(await isNativePillAvailable()).toBe(true);
    expect(getPillSurfaceStatus).toHaveBeenCalledTimes(2);
  });
});
