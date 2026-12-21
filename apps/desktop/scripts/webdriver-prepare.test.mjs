import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

let dir;
let targetDir;
let artifact;
let marker;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "webdriver-build-"));
  targetDir = join(dir, "target");
  artifact = join(
    targetDir,
    "debug",
    process.platform === "win32" ? "mausVoice.exe" : "mausVoice",
  );
  marker = join(dir, "build-ran");
  // onPrepare locates its npm project relative to the config, not cwd, and the
  // config imports its helpers as siblings.
  cpSync(new URL("../webdriver", import.meta.url), join(dir, "webdriver"), {
    recursive: true,
  });
  symlinkSync(
    fileURLToPath(new URL("../node_modules", import.meta.url)),
    join(dir, "node_modules"),
    "junction",
  );
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      type: "module",
      scripts: { build: "node build.cjs", tauri: "node build.cjs" },
    }),
  );
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function prepare(buildScript, env = {}) {
  writeFileSync(join(dir, "build.cjs"), buildScript);
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { config } from './webdriver/wdio.conf.js';
    try { await config.onPrepare(); } catch (e) { console.error(e.message); process.exitCode = e.status ?? 1; }`,
    ],
    {
      cwd: dir,
      env: {
        ...process.env,
        TAURI_APPLICATION_PATH: "",
        CARGO_TARGET_DIR: targetDir,
        ...env,
      },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  expect(result.error).toBeUndefined();
  return result;
}

const writeArtifact = (contents) =>
  `const fs = require("node:fs");
   const path = require("node:path");
   fs.mkdirSync(path.dirname(process.env.ARTIFACT), { recursive: true });
   fs.writeFileSync(process.env.ARTIFACT, ${JSON.stringify(contents)});`;

it.skipIf(process.platform === "darwin")(
  "fails the run when the build fails",
  () => {
    const result = prepare("process.exit(17)");
    expect(result.status, result.stderr).toBe(17);
  },
);

it.skipIf(process.platform === "darwin")(
  "accepts the binary the build produced",
  () => {
    const result = prepare(writeArtifact("new"), { ARTIFACT: artifact });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(artifact, "utf8")).toBe("new");
  },
);

it.skipIf(process.platform === "darwin")(
  "reports a build that produced no binary",
  () => {
    const result = prepare("process.exit(0)");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Expected Tauri binary");
  },
);

it.skipIf(process.platform === "darwin")(
  "does not rebuild when the caller supplies the binary",
  () => {
    mkdirSync(join(targetDir, "debug"), { recursive: true });
    writeFileSync(artifact, "prebuilt");
    const result = prepare(
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");
       process.exit(17)`,
      { TAURI_APPLICATION_PATH: artifact },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(marker)).toBe(false);
  },
);

it.skipIf(process.platform === "darwin")(
  "rejects a supplied binary that does not exist",
  () => {
    const result = prepare("process.exit(0)", {
      TAURI_APPLICATION_PATH: join(dir, "missing"),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Expected Tauri binary");
  },
);
