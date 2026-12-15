#!/usr/bin/env node

import { pathToFileURL } from "node:url";

const SIGNING_KEYS = [
  "ANDROID_KEYSTORE_BASE64",
  "ANDROID_KEYSTORE_PASSWORD",
  "ANDROID_KEY_ALIAS",
  "ANDROID_KEY_PASSWORD",
];

export const resolveAndroidSigning = (env) => {
  const present = SIGNING_KEYS.filter((key) => (env[key] ?? "").trim() !== "");
  if (present.length === 0) return { mode: "unsigned", missing: [] };
  const missing = SIGNING_KEYS.filter((key) => (env[key] ?? "").trim() === "");
  if (missing.length > 0) return { mode: "invalid", missing };
  return { mode: "signed", missing: [] };
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = resolveAndroidSigning(process.env);
  if (result.mode === "invalid") {
    console.error(
      `::error::Android signing is partially configured. Missing ${result.missing.join(", ")}. Set all four signing secrets or none.`,
    );
    process.exit(1);
  }
  console.log(result.mode);
}
