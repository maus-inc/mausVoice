import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { walkDirectory, walkFiles } from "./path-walk.mjs";

const dirs = [];

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "mausvoice-walk-"));
  dirs.push(dir);
  return dir;
};

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("walkFiles", () => {
  it("reports a path that does not exist as missing", async () => {
    assert.deepEqual(await walkFiles(["/nonexistent/bundle"]), [
      { missing: "/nonexistent/bundle" },
    ]);
  });

  it("returns every file under a directory", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "app"), Buffer.from([0x01]));
    const found = await walkFiles([dir]);
    assert.deepEqual(found, [{ file: join(dir, "app") }]);
  });

  it("rethrows a stat error that is not a missing path", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "regular-file"), Buffer.from([0x01]));
    await assert.rejects(
      walkFiles([join(dir, "regular-file", "child")]),
      (error) => error.code === "ENOTDIR",
    );
  });
});

describe("walkDirectory", () => {
  it("reads an absent directory as empty", async () => {
    assert.deepEqual(await walkDirectory("/nonexistent/bundle"), []);
  });
});
