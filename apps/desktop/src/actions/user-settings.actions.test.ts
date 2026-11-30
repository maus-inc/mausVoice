import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserPreferences } from "@maus-inc/types";
import { setPillLoadingIndicator } from "./user-settings.actions";

const { updateUserPreferencesMock, pushMock, loggerMock } = vi.hoisted(() => ({
  updateUserPreferencesMock: vi.fn<
    (
      updateCallback: (preferences: Partial<UserPreferences>) => void | false,
      saveErrorMessage?: string,
    ) => Promise<void>
  >(() => Promise.resolve()),
  pushMock: vi.fn<(style: string) => Promise<void>>(() => Promise.resolve()),
  loggerMock: {
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
  },
}));

vi.mock("./user-actions-core", () => ({
  updateUserPreferences: updateUserPreferencesMock,
}));

vi.mock("./windows-sync.actions", () => ({
  pushPillLoadingIndicatorToNative: pushMock,
}));

vi.mock("./updater.actions", () => ({
  refreshUpdatesForChannelChange: vi.fn(),
}));

vi.mock("../utils/log.utils", () => ({
  getLogger: () => loggerMock,
}));

describe("setPillLoadingIndicator", () => {
  beforeEach(() => {
    updateUserPreferencesMock.mockReset();
    updateUserPreferencesMock.mockImplementation(() => Promise.resolve());
    pushMock.mockReset();
    pushMock.mockImplementation(() => Promise.resolve());
    loggerMock.warning.mockReset();
  });

  it("writes the chosen style into the preference and pushes it to native", async () => {
    await setPillLoadingIndicator("circular");

    expect(updateUserPreferencesMock).toHaveBeenCalledTimes(1);
    const [updateCallback] = updateUserPreferencesMock.mock.calls[0];
    const preferences: Partial<UserPreferences> = {};
    updateCallback(preferences);
    expect(preferences.pillLoadingIndicator).toBe("circular");

    expect(pushMock).toHaveBeenCalledWith("circular");
  });

  it("writes and pushes the circular only style", async () => {
    await setPillLoadingIndicator("circular-only");

    const [updateCallback] = updateUserPreferencesMock.mock.calls[0];
    const preferences: Partial<UserPreferences> = {};
    updateCallback(preferences);
    expect(preferences.pillLoadingIndicator).toBe("circular-only");
    expect(pushMock).toHaveBeenCalledWith("circular-only");
  });

  it("writes and pushes the text only and line only styles", async () => {
    for (const style of ["text-only", "line-only"] as const) {
      updateUserPreferencesMock.mockClear();
      pushMock.mockClear();
      await setPillLoadingIndicator(style);

      const [updateCallback] = updateUserPreferencesMock.mock.calls[0];
      const preferences: Partial<UserPreferences> = {};
      updateCallback(preferences);
      expect(preferences.pillLoadingIndicator).toBe(style);
      expect(pushMock).toHaveBeenCalledWith(style);
    }
  });

  it("keeps the saved preference and logs once when the native push fails", async () => {
    pushMock.mockRejectedValueOnce(new Error("native pill unavailable"));

    await expect(setPillLoadingIndicator("verbatim")).resolves.toBeUndefined();

    expect(updateUserPreferencesMock).toHaveBeenCalledTimes(1);
    expect(loggerMock.warning).toHaveBeenCalledTimes(1);
    expect(loggerMock.warning.mock.calls[0][0]).toContain(
      "Failed to push pill loading indicator to native pill",
    );
  });

  it("does not push to native when the preference save rejects", async () => {
    updateUserPreferencesMock.mockRejectedValueOnce(new Error("save failed"));

    await expect(setPillLoadingIndicator("circular")).rejects.toThrow(
      "save failed",
    );
    expect(pushMock).not.toHaveBeenCalled();
  });
});
