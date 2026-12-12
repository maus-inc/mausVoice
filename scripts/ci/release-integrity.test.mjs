import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

// Release integrity: the artifacts a tag points at must be the artifacts built
// from the commit that tag names, and the credential that creates a release must
// not be the credential that can write another repository.

const release = readFileSync(
  new URL("../../.github/workflows/release.yml", import.meta.url),
  "utf8",
).replaceAll("\r\n", "\n");

const job = (name) => {
  const start = release.indexOf(`\n  ${name}:`);
  assert.notEqual(start, -1, `release.yml has no ${name} job`);
  const rest = release.slice(start + 1);
  const next = rest.slice(1).search(/^ {2}[A-Za-z0-9_-]+:\s*$/m);
  return next === -1 ? rest : rest.slice(0, next + 1);
};

describe("release tags", () => {
  it("publishes only on an explicit dispatch", () => {
    const on = /^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(release);
    assert.ok(on, "release.yml has no on: block");
    const triggers = on[1]
      .split("\n")
      .filter((line) => /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line))
      .map((line) => line.trim().replace(/:$/, ""));
    assert.deepEqual(triggers, ["workflow_dispatch"]);
  });

  it("names the dispatch commit in the tag it creates", () => {
    // Without target_commitish the tag follows the branch tip at the moment the
    // API call runs, which can be a later commit than the one the installers
    // were built from.
    const publish = job("publish");
    assert.match(publish, /target_commitish: \$\{\{ github\.sha \}\}/);
  });

  it("refuses a tag that already points at a different commit", () => {
    const publish = job("publish");
    assert.match(publish, /name: Verify the release tag points at this commit/);
    assert.match(publish, /git\/ref\/tags\/\$TAG/);
    // An annotated tag points at a tag object; the commit is one hop further.
    assert.match(publish, /git\/tags\/\$sha/);
    assert.match(publish, /\[ "\$sha" != "\$GITHUB_SHA" \]/);
    assert.match(publish, /Refusing to publish installers under a tag/);
  });
});

describe("release credentials", () => {
  it("does not persist the checkout token", () => {
    const publish = job("publish");
    assert.match(publish, /persist-credentials: false/);
  });

  it("uses a dedicated tap token, not the release token", () => {
    const cask = job("publish-cask");
    assert.match(cask, /secrets\.HOMEBREW_TAP_TOKEN/);
    assert.doesNotMatch(
      cask,
      /secrets\.RELEASE_TOKEN/,
      "the cask job must not reuse the release credential",
    );
  });

  it("scopes the publish job to the release environment", () => {
    const publish = job("publish");
    assert.match(publish, /^ {4}environment: release$/m);
    const permissions = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(publish);
    assert.ok(permissions, "the publish job has no permissions block");
    const scopes = permissions[1]
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.split(":")[0]);
    assert.deepEqual(
      scopes,
      ["contents"],
      "the publish job should hold only contents: write",
    );
    assert.match(permissions[1], /contents: write/);
  });
});
