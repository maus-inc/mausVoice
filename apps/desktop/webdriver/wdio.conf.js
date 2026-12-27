import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import chromedriver from "chromedriver";
import { preview as createPreviewServer } from "vite";
import { createChromeDriverProcess } from "./chromedriver-process.js";
import {
  resolveTauriBinary,
  resolveTauriDriver,
  shouldBuildApp,
  tauriDriverArgs,
} from "./driver-paths.js";
import { isReachableStatus, shouldRetry } from "./server-wait.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

let tauriDriverProcess;
let shuttingDown = false;
let previewServer;

const projectRoot = path.resolve(__dirname, "..");
const isMac = process.platform === "darwin";
const previewPort = Number(process.env.WDIO_PREVIEW_PORT ?? 4173);
const isHeadless = process.env.WDIO_HEADLESS !== "false";
const driverPort = isMac
  ? Number(process.env.WDIO_CHROMEDRIVER_PORT ?? 9515)
  : 4444;

// npm's CLI entrypoint is run through Node directly. Resolving the binary
// from PATH (or via a shell) would depend on whatever the invoking shell's
// PATH holds, and a plain `npm` spawn also fails on Windows without a shell.
const npmCliCandidates = [
  path.join(
    path.dirname(process.execPath),
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  ),
  path.join(
    path.dirname(process.execPath),
    "..",
    "lib",
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  ),
  // Distros that ship npm as a separate system package (Debian, Ubuntu).
  "/usr/share/nodejs/npm/bin/npm-cli.js",
  // Homebrew's Node package (Apple Silicon and Intel): the npm CLI lives
  // under the Cellar's lib/node_modules, not next to the node binary.
  "/opt/homebrew/lib/node_modules/npm/bin/npm-cli.js",
  "/usr/local/lib/node_modules/npm/bin/npm-cli.js",
];
const npmCliPath = npmCliCandidates.find((candidate) =>
  fs.existsSync(candidate),
);
if (!npmCliPath) {
  throw new Error(
    "Could not locate npm-cli.js next to the running Node binary. npm ships " +
      "with Node; reinstall Node or run the E2E suite with a standard Node " +
      "installation.",
  );
}

const runNpm = (args) =>
  execFileSync(process.execPath, [npmCliPath, ...args], {
    cwd: projectRoot,
    stdio: "inherit",
  });

function ensureBinaryExists(binaryPath) {
  if (!fs.existsSync(binaryPath)) {
    throw new Error(
      `Expected Tauri binary at "${binaryPath}" but it was not found. ` +
        'Run "npm run tauri build -- --debug --no-bundle" inside apps/desktop to compile it.',
    );
  }
}

function closeTauriDriver() {
  shuttingDown = true;
  if (tauriDriverProcess && !tauriDriverProcess.killed) {
    tauriDriverProcess.kill();
  }
  tauriDriverProcess = undefined;
}

function waitForHttpServer({
  port,
  requestPath = "/status",
  timeoutMs = 30000,
  intervalMs = 500,
}) {
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const settle = (error) => {
      if (shouldRetry(startedAt, timeoutMs)) {
        setTimeout(attempt, intervalMs);
        return;
      }
      reject(error);
    };

    const attempt = () => {
      const request = http.request(
        {
          host: "127.0.0.1",
          port,
          path: requestPath,
          method: "GET",
          timeout: 2000,
        },
        (response) => {
          response.resume();
          if (isReachableStatus(response.statusCode)) {
            resolve(undefined);
            return;
          }
          settle(
            new Error(
              `Server on port ${port} did not respond with success before timeout.`,
            ),
          );
        },
      );

      request.on("error", (error) =>
        settle(
          new Error(`Could not reach server on port ${port}: ${error.message}`),
        ),
      );

      request.on("timeout", () => {
        request.destroy();
        settle(
          new Error(`Timed out waiting for server on port ${port} to respond.`),
        );
      });

      request.end();
    };

    attempt();
  });
}

const chromeDriver = createChromeDriverProcess({
  isShuttingDown: () => shuttingDown,
});

async function startChromeDriver() {
  chromeDriver.start(chromedriver, driverPort);
  try {
    await waitForHttpServer({ port: driverPort });
  } catch (error) {
    chromeDriver.close();
    throw error;
  }
}

async function startPreviewServer() {
  if (previewServer) {
    return;
  }

  previewServer = await createPreviewServer({
    root: projectRoot,
    configFile: path.resolve(projectRoot, "vite.config.ts"),
    preview: {
      host: "127.0.0.1",
      port: previewPort,
      open: false,
    },
  });

  const httpServer = previewServer.httpServer;
  if (httpServer && !httpServer.listening) {
    await new Promise((resolve, reject) => {
      const handleError = (error) => {
        httpServer.off("listening", handleListening);
        reject(error);
      };

      const handleListening = () => {
        httpServer.off("error", handleError);
        resolve(undefined);
      };

      httpServer.once("error", handleError);
      httpServer.once("listening", handleListening);
    });
  }
}

function closePreviewServer() {
  const server = previewServer;
  previewServer = undefined;

  if (server) {
    server.close().catch((error) => {
      console.error("Failed to close preview server:", error);
    });
  }
}

function registerShutdownHooks() {
  const cleanup = () => {
    try {
      closeTauriDriver();
      closePreviewServer();
      chromeDriver.close();
    } finally {
      process.exit();
    }
  };

  process.on("exit", () => {
    closeTauriDriver();
    closePreviewServer();
    chromeDriver.close();
  });
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
  process.on("SIGHUP", cleanup);
  process.on("SIGBREAK", cleanup);
}

registerShutdownHooks();

const chromeArgs = [
  "--disable-gpu",
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--window-size=1280,800",
];

if (isHeadless) {
  chromeArgs.push("--headless=new");
}

const baseCapabilities = isMac
  ? [
      {
        browserName: "chrome",
        "goog:chromeOptions": {
          args: chromeArgs,
        },
      },
    ]
  : [
      {
        maxInstances: 1,
        "tauri:options": {
          application: resolveTauriBinary({ projectRoot }),
        },
      },
    ];

export const config = {
  host: "127.0.0.1",
  port: driverPort,
  path: "/",
  specs: ["./specs/**/*.spec.ts"],
  logLevel: "info",
  maxInstances: 1,
  automationProtocol: "webdriver",
  services: [],
  baseUrl: isMac ? `http://127.0.0.1:${previewPort}` : undefined,
  capabilities: baseCapabilities,
  autoCompileOpts: {
    tsNodeOpts: {
      project: path.resolve(__dirname, "tsconfig.json"),
      transpileOnly: true,
    },
  },
  reporters: ["spec"],
  framework: "mocha",
  mochaOpts: {
    ui: "bdd",
    timeout: 60000,
  },
  before: isMac
    ? async () => {
        if (typeof browser !== "undefined") {
          await browser.url("/");
        }
      }
    : undefined,
  onPrepare: async () => {
    if (isMac) {
      runNpm(["run", "build"]);

      await startChromeDriver();
      await startPreviewServer();
      return;
    }

    if (shouldBuildApp()) {
      runNpm(["run", "tauri", "build", "--", "--debug", "--no-bundle"]);
    }

    ensureBinaryExists(resolveTauriBinary({ projectRoot }));
  },
  beforeSession: isMac
    ? undefined
    : () => {
        const tauriDriverPath = resolveTauriDriver();

        if (!fs.existsSync(tauriDriverPath)) {
          throw new Error(
            `Could not find tauri-driver at "${tauriDriverPath}". ` +
              'Install it with "cargo install tauri-driver", or point ' +
              "TAURI_DRIVER_BIN at the vendored copy.",
          );
        }

        tauriDriverProcess = spawn(tauriDriverPath, tauriDriverArgs(), {
          stdio: ["ignore", process.stdout, process.stderr],
        });

        tauriDriverProcess.on("error", (error) => {
          console.error("tauri-driver error:", error);
          process.exit(1);
        });

        tauriDriverProcess.on("exit", (code) => {
          if (!shuttingDown) {
            console.error("tauri-driver exited unexpectedly with code:", code);
            process.exit(code ?? 1);
          }
        });
      },
  afterSession: () => {
    if (isMac) {
      closePreviewServer();
      chromeDriver.close();
    } else {
      closeTauriDriver();
    }
  },
};
