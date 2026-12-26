import { spawn as spawnChild } from "node:child_process";

// The chromedriver package exposes a path on some versions and the module
// itself on others, and a wrong guess must fail here rather than at spawn.
export const resolveChromeDriverPath = (module) => {
  const candidate = module?.path ?? module;
  if (typeof candidate !== "string" || candidate.length === 0) {
    throw new Error("Could not resolve chromedriver binary path.");
  }
  return candidate;
};

export const chromeDriverArgs = (port) => [
  `--port=${port}`,
  "--url-base=/",
  "--allowed-ips=127.0.0.1",
];

/**
 * Owns the chromedriver child process. Kept out of the wdio config so the
 * start, exit and close paths can be driven with a fake child instead of a
 * real binary.
 *
 * An exit is reported only when the run is neither shutting down nor closing
 * this driver on purpose, which is what keeps a normal teardown quiet.
 */
export const createChromeDriverProcess = ({
  spawn = spawnChild,
  log = console,
  isShuttingDown = () => false,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) => {
  let child;
  let closing = false;

  const handleExit = (code) => {
    child = undefined;
    const wasClosing = closing;
    closing = false;
    if (!isShuttingDown() && !wasClosing) {
      log.error("chromedriver exited unexpectedly with code:", code);
    }
  };

  const start = (module, port) => {
    if (child) return;
    child = spawn(resolveChromeDriverPath(module), chromeDriverArgs(port), {
      stdio: ["ignore", "pipe", stderr],
    });
    child.stdout?.on("data", (data) => stdout.write(data));
    child.on("error", (error) => log.error("chromedriver error:", error));
    child.on("exit", handleExit);
  };

  const close = () => {
    if (!child) {
      closing = false;
      return;
    }
    // A killed child keeps `killed` true until its exit arrives. Clearing the
    // flag here would make that exit read as unexpected and log a failure for
    // a shutdown this module asked for.
    if (child.killed) return;
    closing = true;
    child.kill();
  };

  return { start, close };
};
