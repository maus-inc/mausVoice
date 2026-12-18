// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const load = () => import("./backup-restart.utils");

describe("backup restart latch", () => {
  beforeEach(() => {
    vi.resetModules();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("keeps the latch across reads", async () => {
    const { latchRestartRequired, readRestartRequired } = await load();

    expect(readRestartRequired()).toBe(false);
    latchRestartRequired();
    expect(readRestartRequired()).toBe(true);
    expect(sessionStorage.getItem("mausvoice.restoreRestartRequired")).toBe(
      "1",
    );
  });

  it("keeps the latch when session storage refuses the write", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { latchRestartRequired, readRestartRequired } = await load();

    latchRestartRequired();

    expect(readRestartRequired()).toBe(true);
  });

  it("keeps the latch when storage stops responding after a write", async () => {
    const { latchRestartRequired, readRestartRequired } = await load();
    latchRestartRequired();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });

    expect(readRestartRequired()).toBe(true);
  });

  it("releases the latch when the stored marker is cleared", async () => {
    const { latchRestartRequired, readRestartRequired } = await load();
    latchRestartRequired();
    sessionStorage.clear();

    expect(readRestartRequired()).toBe(false);
  });
});
