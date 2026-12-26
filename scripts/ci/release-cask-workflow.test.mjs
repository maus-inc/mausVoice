import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const release = readFileSync(
  resolve(here, "../../.github/workflows/release.yml"),
  "utf8",
);
const template = readFileSync(
  resolve(here, "../../homebrew-mausvoice/Casks/mausvoice-desktop.rb"),
  "utf8",
);
const readme = readFileSync(
  resolve(here, "../../homebrew-mausvoice/README.md"),
  "utf8",
);

const job = (name) => {
  const start = release.indexOf(`  ${name}:\n`);
  assert.ok(start >= 0, `release.yml must define the ${name} job`);
  const next = release.slice(start + 1).search(/\n  [a-z][a-z-]*:\n/);
  return release.slice(start, next === -1 ? undefined : start + 1 + next);
};

describe("Homebrew release workflow contracts", () => {
  it("validates version, tag and channel once and shares the result", () => {
    const validate = job("validate");
    assert.match(validate, /outputs:\n(?:.*\n)*?      version:/);
    assert.match(validate, /      tag:/);
    assert.match(validate, /      is_prerelease:/);
    assert.match(validate, /      dmg_name:/);
    assert.match(
      validate,
      /node scripts\/ci\/validate-release-inputs\.mjs --github-output/,
    );
    for (const name of ["verify-ts", "verify-rust", "build", "publish"]) {
      assert.match(
        job(name),
        /needs: (?:\[[^\]]*validate[^\]]*\]|validate)/,
        `${name} must depend on the validate job`,
      );
    }
  });

  it("derives the cask job channel and values from the validate job", () => {
    const cask = job("publish-cask");
    assert.match(
      cask,
      /if: needs\.validate\.outputs\.is_prerelease == 'false'/,
    );
    assert.match(cask, /needs: \[validate, publish, validate-cask\]/);
    assert.doesNotMatch(cask, /\$\{\{ inputs\.(?:version|tag|prerelease) \}\}/);
    assert.match(cask, /needs\.validate\.outputs\.version/);
    assert.match(cask, /needs\.validate\.outputs\.tag/);
    assert.match(cask, /needs\.validate\.outputs\.dmg_name/);
    assert.match(cask, /needs\.publish\.outputs\.dmg_sha256/);
  });

  it("verifies the published release, asset and built checksum before touching the tap", () => {
    const cask = job("publish-cask");
    assert.match(cask, /gh release view "\$TAG" --repo maus-inc\/mausVoice/);
    assert.match(cask, /\.isPrerelease/);
    assert.match(cask, /releases\/latest/);
    assert.match(cask, /gh release download "\$TAG"/);
    assert.match(cask, /--pattern "\$DMG_NAME"/);
    assert.match(cask, /EXPECTED_SHA256/);
    assert.match(
      cask,
      /EXPECTED_SHA256: \$\{\{ needs\.publish\.outputs\.dmg_sha256 \}\}/,
    );
    assert.match(cask, /shasum -a 256 "\$RUNNER_TEMP\/dmg\/\$DMG_NAME"/);
    assert.match(cask, /if \[ "\$actual" != "\$EXPECTED_SHA256" \]/);
    assert.match(cask, /does not match the built artifact/);
  });

  it("refuses to replace an existing release asset", () => {
    assert.match(job("publish"), /overwrite_files: false/);
  });

  it("refuses to rebuild a release that already has assets", () => {
    const publish = job("publish");
    assert.match(publish, /gh release view "\$TAG"/);
    assert.match(publish, /release not found/);
    assert.match(publish, /Cannot read release/);
    assert.match(publish, /Refusing to rebuild/);
  });

  it("delegates tap synchronization to the retrying, verifying script", () => {
    const cask = job("publish-cask");
    assert.match(cask, /node scripts\/ci\/publish-cask\.mjs/);
    assert.match(cask, /TAP_REPO: maus-inc\/homebrew-mausvoice/);
    assert.match(cask, /TAP_TOKEN: \$\{\{ secrets\.HOMEBREW_TAP_TOKEN \}\}/);
    // The credential that creates a release must not also be the credential that
    // can push to another repository. Sharing one PAT let a release-token leak
    // rewrite the tap, and let a tap-token leak publish releases.
    assert.doesNotMatch(cask, /secrets\.RELEASE_TOKEN/);
    assert.match(cask, /README_FILE: homebrew-mausvoice\/README\.md/);
    assert.doesNotMatch(cask, /x-access-token:/);
    assert.doesNotMatch(cask, /git fetch[^\n]*2>\/dev\/null/);
    assert.doesNotMatch(cask, /git fetch[^\n]*\|\| true/);
    assert.doesNotMatch(cask, /git commit[^\n]*\|\| echo/);
  });

  it("runs Homebrew validation on macOS before publishing", () => {
    const validation = job("validate-cask");
    assert.match(validation, /runs-on: macos-15/);
    assert.match(validation, /needs: \[validate, publish\]/);
    assert.match(
      validation,
      /if: needs\.validate\.outputs\.is_prerelease == 'false'/,
    );
    assert.match(validation, /brew audit --cask --online/);
    assert.match(validation, /brew fetch --cask/);
    assert.match(validation, /hdiutil verify/);
    assert.match(validation, /brew install --cask --appdir=/);
    assert.match(validation, /brew uninstall --cask/);
    assert.match(validation, /brew livecheck --cask/);
    assert.match(validation, /ruby -c/);
  });

  it("publishes the checksum of the exact DMG artifact the release carries", () => {
    const publish = job("publish");
    assert.match(
      publish,
      /dmg_sha256: \$\{\{ steps\.dmg\.outputs\.sha256 \}\}/,
    );
    assert.match(
      publish,
      /Verify the expected macOS DMG and compute its checksum/,
    );
    assert.match(
      publish,
      /DMG_NAME: \$\{\{ needs\.validate\.outputs\.dmg_name \}\}/,
    );
    assert.match(publish, /find dist -type f -name "\$DMG_NAME"/);
    assert.match(
      publish,
      /echo "sha256=\$\(shasum -a 256 "\$dmg" \| cut -d' ' -f1\)" >> "\$GITHUB_OUTPUT"/,
    );
    assert.match(publish, /Expected exactly one \$DMG_NAME/);
  });

  it("keeps the cask livecheck on stable releases only", () => {
    assert.match(template, /strategy :github_latest/);
    assert.match(template, /url :url/);
    assert.doesNotMatch(template, /releases\.atom/);
    assert.match(template, /com\.mausinc\.desktop/);
    assert.match(template, /sha256 :no_check/);
    assert.match(template, /next if match\.nil\?\n\n\s*match\[1\]/);
    const validation = job("validate-cask");
    assert.match(validation, /sed -n 's\/\.\* ==> /);
    assert.match(validation, /if \[ -z "\$latest" \]/);
    assert.match(validation, /if \[ "\$latest" != "\$VERSION" \]/);
    assert.doesNotMatch(validation, /grep -Fq "\$VERSION"/);
  });

  it("seeds the tap without publishing a prerelease cask", () => {
    assert.match(readme, /Do not publish a cask from a prerelease/);
    assert.match(readme, /touch Casks\/\.gitkeep/);
    assert.match(readme, /git add Casks\/\.gitkeep README\.md/);
    assert.doesNotMatch(readme, /mausvoice-desktop\.rb\.seed/);
  });
});
