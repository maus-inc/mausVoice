import { beforeEach, describe, expect, it, vi } from "vitest";

const setMaximizeHitRect = vi.fn<(rect: unknown) => Promise<void>>();

vi.mock("../repos", () => ({
  getWindowChromeRepo: () => ({ setMaximizeHitRect }),
}));

const { setMaximizeHitRect: report } = await import("./window-chrome.actions");

const RECT = { x: 960, y: 0, width: 46, height: 40 };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("window chrome actions", () => {
  beforeEach(() => {
    setMaximizeHitRect.mockReset();
    setMaximizeHitRect.mockResolvedValue(undefined);
  });

  it("sends rectangles in the order they were asked for", async () => {
    const gates: Array<() => void> = [];
    setMaximizeHitRect.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          gates.push(resolve);
        }),
    );

    const first = report(RECT);
    const second = report(null);
    try {
      await flush();
      // Nothing else goes out while the first command is unsettled.
      expect(setMaximizeHitRect.mock.calls).toEqual([[RECT]]);

      gates[0]();
      await first;
      await flush();
      expect(setMaximizeHitRect.mock.calls).toEqual([[RECT], [null]]);
    } finally {
      // A gate left closed would block the queue this module shares.
      for (const open of gates.splice(0)) open();
      await Promise.allSettled([first, second]);
    }
  });

  it("sends the next rectangle after one is rejected", async () => {
    setMaximizeHitRect
      .mockRejectedValueOnce(new Error("the window closed"))
      .mockResolvedValueOnce(undefined);

    await expect(report(RECT)).rejects.toThrow("the window closed");
    await expect(report(null)).resolves.toBeUndefined();
    expect(setMaximizeHitRect).toHaveBeenCalledTimes(2);
  });
});
