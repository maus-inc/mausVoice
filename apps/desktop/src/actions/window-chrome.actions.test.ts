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
      // A gate left closed would block the queue this module shares. The queue
      // opens the next gate only after the previous command settles, so a
      // single pass releases the first and leaves the second closed, which is
      // the hang this loop exists to avoid.
      const settled = Promise.allSettled([first, second]);
      let done = false;
      void settled.then(() => {
        done = true;
      });
      for (let round = 0; round < 10 && !done; round += 1) {
        for (const open of gates.splice(0)) open();
        await flush();
      }
      await settled;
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
