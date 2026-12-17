import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveAndroidSigning } from "./validate-android-signing.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const all = {
  ANDROID_KEYSTORE_BASE64: "ZmFrZQ==",
  ANDROID_KEYSTORE_PASSWORD: "store-password",
  ANDROID_KEY_ALIAS: "mausvoice",
  ANDROID_KEY_PASSWORD: "key-password",
};

describe("Android signing configuration", () => {
  it("treats no secrets as an unsigned engineering build", () => {
    assert.deepEqual(resolveAndroidSigning({}), {
      mode: "unsigned",
      missing: [],
    });
  });

  it("accepts all four secrets", () => {
    assert.deepEqual(resolveAndroidSigning(all), {
      mode: "signed",
      missing: [],
    });
  });

  it("rejects a partial signing configuration", () => {
    for (const key of Object.keys(all)) {
      const env = { ...all };
      delete env[key];
      assert.deepEqual(resolveAndroidSigning(env), {
        mode: "invalid",
        missing: [key],
      });
    }
  });

  it("treats whitespace as missing", () => {
    assert.deepEqual(
      resolveAndroidSigning({ ...all, ANDROID_KEY_ALIAS: "  " }),
      { mode: "invalid", missing: ["ANDROID_KEY_ALIAS"] },
    );
  });

  it("runs the gate in the release workflow before the keystore is decoded", () => {
    const workflow = readFileSync(
      resolve(repoRoot, ".github/workflows/release.yml"),
      "utf8",
    );
    assert.match(workflow, /node scripts\/ci\/validate-android-signing\.mjs/);
    assert.match(workflow, /ANDROID_KEYSTORE_PASSWORD/);
    assert.match(workflow, /ANDROID_KEY_ALIAS/);
    assert.match(workflow, /ANDROID_KEY_PASSWORD/);
  });
});
