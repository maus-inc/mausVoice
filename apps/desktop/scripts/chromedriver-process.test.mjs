import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  chromeDriverArgs,
  createChromeDriverProcess,
  resolveChromeDriverPath,
} from "../webdriver/chromedriver-process.js";
import { isReachableStatus, shouldRetry } from "../webdriver/server-wait.js";

const fakeChild = () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.killed = false;
  child.kill = vi.fn(() => {
    child.killed = true;
  });
  return child;
};

const quietLog = { error: vi.fn() };

describe("chromedriver path resolution", () => {
  it("accepts the package's path property", () => {
    expect(resolveChromeDriverPath({ path: "/opt/chromedriver" })).toBe(
      "/opt/chromedriver",
    );
  });

  it("accepts a bare string export", () => {
    expect(resolveChromeDriverPath("/opt/chromedriver")).toBe(
      "/opt/chromedriver",
    );
  });

  it("refuses an empty resolution", () => {
    expect(() => resolveChromeDriverPath({})).toThrow(
      "Could not resolve chromedriver binary path.",
    );
  });
});

describe("chromedriver process", () => {
  it("spawns once with the loopback-only argument set", () => {
    const child = fakeChild();
    const spawn = vi.fn(() => child);
    const process = createChromeDriverProcess({ spawn, log: quietLog });

    process.start({ path: "/opt/chromedriver" }, 9515);
    process.start({ path: "/opt/chromedriver" }, 9515);

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0].slice(0, 2)).toEqual([
      "/opt/chromedriver",
      ["--port=9515", "--url-base=/", "--allowed-ips=127.0.0.1"],
    ]);
    expect(chromeDriverArgs(9515)).toEqual([
      "--port=9515",
      "--url-base=/",
      "--allowed-ips=127.0.0.1",
    ]);
  });

  it("reports an exit nobody asked for", () => {
    const child = fakeChild();
    const log = { error: vi.fn() };
    const process = createChromeDriverProcess({
      spawn: () => child,
      log,
      isShuttingDown: () => false,
    });

    process.start({ path: "/opt/chromedriver" }, 9515);
    child.emit("exit", 1);

    expect(log.error).toHaveBeenCalledWith(
      "chromedriver exited unexpectedly with code:",
      1,
    );
  });

  it("stays quiet when the run is shutting down", () => {
    const child = fakeChild();
    const log = { error: vi.fn() };
    const process = createChromeDriverProcess({
      spawn: () => child,
      log,
      isShuttingDown: () => true,
    });

    process.start({ path: "/opt/chromedriver" }, 9515);
    child.emit("exit", 0);

    expect(log.error).not.toHaveBeenCalled();
  });

  it("stays quiet when it closed the driver itself", () => {
    const child = fakeChild();
    const log = { error: vi.fn() };
    const process = createChromeDriverProcess({ spawn: () => child, log });

    process.start({ path: "/opt/chromedriver" }, 9515);
    process.close();
    child.emit("exit", 0);

    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("keeps quiet when close runs twice before the exit arrives", () => {
    const child = fakeChild();
    const log = { error: vi.fn() };
    const process = createChromeDriverProcess({
      spawn: () => child,
      log,
      isShuttingDown: () => false,
    });

    process.start({ path: "/opt/chromedriver" }, 9515);
    process.close();
    process.close();
    child.emit("exit", 0);

    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("can start again after an exit", () => {
    const first = fakeChild();
    const second = fakeChild();
    const spawn = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);
    const process = createChromeDriverProcess({ spawn, log: quietLog });

    process.start({ path: "/opt/chromedriver" }, 9515);
    first.emit("exit", 0);
    process.start({ path: "/opt/chromedriver" }, 9515);

    expect(spawn).toHaveBeenCalledTimes(2);
  });
});

describe("server wait decisions", () => {
  it("treats 2xx and 3xx and 4xx as reachable", () => {
    expect(isReachableStatus(200)).toBe(true);
    expect(isReachableStatus(404)).toBe(true);
    expect(isReachableStatus(500)).toBe(false);
    expect(isReachableStatus(undefined)).toBe(false);
  });

  it("retries until the deadline, then stops", () => {
    expect(shouldRetry(0, 1000, 999)).toBe(true);
    expect(shouldRetry(0, 1000, 1000)).toBe(false);
    expect(shouldRetry(0, 1000, 5000)).toBe(false);
  });
});
