import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserPreferences } from "@maus-inc/types";
import { setPillLoadingIndicator } from "./user-settings.actions";

const { updateUserPreferencesMock, pushMock } = vi.hoisted(() => ({
  updateUserPreferencesMock: vi.fn<
    (
      updateCallback: (
        preferences: Partial<UserPreferences>,
      ) => false | undefined,
      saveErrorMessage?: string,
    ) => Promise<void>
  >(() => Promise.resolve()),
  pushMock: vi.fn<(style: string) => Promise<void>>(() => Promise.resolve()),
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
  getLogger: () => ({
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
  }),
}));

/** Runs the update callback the action handed to the preference writer. */
const savedStyleFor = (callIndex: number): unknown => {
  const [updateCallback] = updateUserPreferencesMock.mock.calls[callIndex];
  const preferences: Partial<UserPreferences> = {};
  updateCallback(preferences);
  return preferences.pillLoadingIndicator;
};

describe("setPillLoadingIndicator", () => {
  beforeEach(() => {
    updateUserPreferencesMock.mockReset();
    updateUserPreferencesMock.mockImplementation(() => Promise.resolve());
    pushMock.mockReset();
    pushMock.mockImplementation(() => Promise.resolve());
  });

  it.each([
    "verbatim",
    "circular",
    "circular-only",
    "text-only",
    "line-only",
  ] as const)("writes %s into the preference", async (style) => {
    await setPillLoadingIndicator(style);

    expect(updateUserPreferencesMock).toHaveBeenCalledTimes(1);
    expect(savedStyleFor(0)).toBe(style);
  });

  it("leaves the native push to the preference hook, so a change is pushed once", async () => {
    await setPillLoadingIndicator("text-only");

    expect(pushMock).not.toHaveBeenCalled();
  });

  it("does not push when the preference save rejects", async () => {
    updateUserPreferencesMock.mockRejectedValueOnce(new Error("save failed"));

    await expect(setPillLoadingIndicator("circular")).rejects.toThrow(
      "save failed",
    );
    expect(pushMock).not.toHaveBeenCalled();
  });
});
