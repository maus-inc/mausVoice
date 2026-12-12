import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const workflow = readFileSync(
  new URL("../../.github/workflows/release.yml", import.meta.url),
  "utf8",
);

const job = (name) => {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `release.yml is missing the ${name} job`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-zA-Z0-9_-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
};

describe("release signing isolation", () => {
  it("does not give the build job the real updater key", () => {
    const build = job("build");
    assert.doesNotMatch(build, /UPDATER_PRIVATE_KEY/);
    assert.match(
      build,
      /TAURI_SIGNING_PRIVATE_KEY: \$\{\{ steps\.ephemeral\.outputs\.key \}\}/,
    );
    assert.match(build, /Generate an ephemeral signing key for the build/);
  });

  it("signs in a separate job that checks out no source", () => {
    const sign = job("sign");
    assert.match(
      sign,
      /UPDATER_PRIVATE_KEY: \$\{\{ secrets\.UPDATER_PRIVATE_KEY \}\}/,
    );
    assert.match(sign, /environment: release/);
    assert.doesNotMatch(sign, /actions\/checkout/);
    assert.match(sign, /mausvoice-signatures/);
  });

  it("publishes only after verifying the artifacts are unchanged", () => {
    const publish = job("publish");
    assert.match(publish, /needs: \[validate, build, sign\]/);
    assert.match(publish, /Verify artifacts are unchanged since signing/);
    assert.match(publish, /mausvoice-signatures/);
  });
});
