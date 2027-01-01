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

describe("pill recovery outcomes", () => {
  const step = (subsystem: string, outcome: "ok" | "skipped" | "failed") => ({
    subsystem,
    outcome,
    detail: "detail",
    duration_ms: 1,
  });

  it("treats a replaced process as needing the assistant state again", async () => {
    const { pillRecoveryReplacedProcess, pillRecoveryLostSurface } =
      await loadModule();
    const steps = [step("keyboard", "ok"), step("pill", "ok")];
    expect(pillRecoveryReplacedProcess(steps)).toBe(true);
    expect(pillRecoveryLostSurface(steps)).toBe(false);
  });

  it("treats a skipped pill as neither replaced nor lost", async () => {
    // The macOS pill runs inside this process, so a resume has nothing to
    // replace and the renderer must not resend or drop its cached answer.
    const { pillRecoveryReplacedProcess, pillRecoveryLostSurface } =
      await loadModule();
    const steps = [step("pill", "skipped")];
    expect(pillRecoveryReplacedProcess(steps)).toBe(false);
    expect(pillRecoveryLostSurface(steps)).toBe(false);
  });

  it("treats a failed replacement as a lost surface", async () => {
    const { pillRecoveryLostSurface } = await loadModule();
    expect(
      pillRecoveryLostSurface([step("keyboard", "ok"), step("pill", "failed")]),
    ).toBe(true);
  });
});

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
