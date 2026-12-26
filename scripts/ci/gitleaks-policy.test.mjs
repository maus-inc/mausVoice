import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  GITLEAKS_ENV_VAR,
  GITLEAKS_VENDORED_SHA256,
  GitleaksResolutionError,
  resolveGitleaks,
} from "./gitleaks-resolver.mjs";

// Guards the secret-scan policy itself, not the secrets it finds.
//
// The policy shipped with `paths` entries that exempted every workflow file and
// every docs page from scanning. Those are the two places a CI credential or a
// signing key is most likely to be pasted, so the scanner was blind at exactly
// the boundary it exists to watch -- and no test noticed, because a scanner that
// sees nothing and a repository with nothing to see both exit 0. These tests
// read the policy and the workflow that installs the scanner, so a re-broadened
// exemption or an unpinned binary fails here instead of shipping quietly.

const ROOT = new URL("../../", import.meta.url);

const read = (path) =>
  readFileSync(new URL(path, ROOT), "utf8").replaceAll("\r\n", "\n");

const policy = read("gitleaks.toml");

// The allowlist entries are TOML literal strings (`'''...'''`) containing
// regular expressions. Only the ones inside the first `paths = [` array are
// path matchers; the rest belong to `regexes` and are shape matchers.
const pathPatterns = () => {
  // The closing bracket is on its own line. Searching for the first `]` would
  // stop inside a regex character class such as `[a-z]` and silently drop every
  // entry after it, so later exemptions would go untested.
  const match = /^paths = \[\n([\s\S]*?)^\]/m.exec(policy);
  assert.ok(match, "gitleaks.toml has no paths allowlist");
  return [...match[1].matchAll(/'''([^']+)'''/g)].map((m) => m[1]);
};

describe("gitleaks policy", () => {
  it("extends the built-in rules", () => {
    // Without this, `-c` loads only this file's rules -- and it declares none --
    // so every built-in detector is off and the scan exits 0 having examined
    // nothing. This is the failure mode that reads as a clean range.
    assert.match(policy, /^\[extend\]\s*$/m);
    assert.match(policy, /^useDefault = true$/m);
  });

  it("does not exempt the workflow or docs trees", () => {
    // Representative paths, one level deep, in both trees. A policy that
    // matches either would never report a credential pasted into a workflow or
    // a docs page.
    const probes = [
      ".github/workflows/release.yml",
      ".github/workflows/secret-scan.yml",
      "docs/decisions/example.md",
      "apps/docs/src/content/docs/example.md",
    ];
    for (const pattern of pathPatterns()) {
      const regex = new RegExp(pattern);
      for (const probe of probes) {
        assert.equal(
          regex.test(probe),
          false,
          `gitleaks.toml path allowlist ${pattern} exempts ${probe}. A workflow or docs tree must stay scannable.`,
        );
      }
    }
  });

  it("anchors every path allowlist to the repository root", () => {
    // An unanchored entry matches a nested or suffixed path: `gitleaks\.toml`
    // also matches `vendor/gitleaks.toml`, and `reports/` also matches
    // `src/reports/`. A real key in either place would be silently exempt.
    for (const pattern of pathPatterns()) {
      assert.match(
        pattern,
        /^\^/,
        `gitleaks.toml path allowlist ${pattern} must start with ^`,
      );
      if (!pattern.endsWith("/")) {
        assert.match(
          pattern,
          /\$$/,
          `gitleaks.toml path allowlist ${pattern} must end with $`,
        );
      }
    }
  });

  it("does not exempt whole test directories by glob", () => {
    // The old policy had `apps/desktop/test/.*\.test\.ts` and package-wide
    // `.*\.test\.ts` globs. A real key committed into any test file in those
    // trees was invisible. Known fixtures are named as exact files instead.
    for (const pattern of pathPatterns()) {
      if (!/\.test\\?\.ts/.test(pattern)) continue;
      assert.doesNotMatch(
        pattern,
        /\*/,
        `gitleaks.toml path allowlist ${pattern} matches a test-file glob. Name the exact fixture file instead.`,
      );
    }
  });

  it("keeps the updater-key rule matching plaintext and base64", () => {
    // The plaintext arm is what catches `tauri signer generate` output; the
    // base64 arm covers a key wrapped whole in a CI artifact. A rule with only
    // the base64 arm matched every fixture and no real key.
    // Build both arms from fragments. The literal pattern is what the rule
    // detects, so a test file that contained it would itself be reported.
    const plaintextArm = ["untrusted comment", "rsign"].join(": ");
    const base64Arm = "dW50cnVzdGVkIGNvbW1lbnQ6" + "IHJzaWdu";
    assert.ok(
      policy.includes(plaintextArm),
      "the updater-key rule lost its plaintext arm",
    );
    assert.ok(
      policy.includes(base64Arm),
      "the updater-key rule lost its base64 arm",
    );
  });
});

describe("secret-scan workflow pins the scanner", () => {
  const workflow = read(".github/workflows/secret-scan.yml");

  it("pins a version and the archive checksum", () => {
    const version = /GITLEAKS_VERSION=(\d+\.\d+\.\d+)/.exec(workflow);
    assert.ok(version, "secret-scan.yml does not pin GITLEAKS_VERSION");
    const sha = /GITLEAKS_SHA256=([0-9a-f]{64})/.exec(workflow);
    assert.ok(sha, "secret-scan.yml does not pin a 64-hex GITLEAKS_SHA256");
    // The archive checksum must be checked, not merely declared.
    assert.match(
      workflow,
      /sha256sum -c \/tmp\/gitleaks\.pinned\.sha256/,
      "the pinned checksum is never verified",
    );
  });

  it("fails when the installed binary is not the pinned version", () => {
    // A checksum proves the archive; a version guard proves the binary on PATH
    // is the one that archive contained. Both are cheap.
    assert.match(workflow, /installed_version=\$\(gitleaks version\)/);
    assert.match(
      workflow,
      /\[ "\$installed_version" != "\$GITLEAKS_VERSION" \]/,
      "secret-scan.yml does not compare the installed gitleaks version to the pin",
    );
  });

  it("proves a credential in a workflow and in a docs file is detected", () => {
    // The live proof that the broad exemptions are gone. The structural test
    // above reads the policy; this one reads the step that exercises it against
    // a fixture written into both trees.
    assert.match(
      workflow,
      /name: Prove a credential in a workflow or docs file is detected/,
    );
    assert.match(workflow, /\.github\/workflows\/probe\.yml/);
    assert.match(workflow, /docs\/probe\.md/);
  });
});

describe("gitleaks baseline", () => {
  it("contains fingerprints, not path globs", () => {
    const lines = read(".gitleaksignore")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    for (const line of lines) {
      assert.match(
        line,
        /^[0-9a-f]{40}:/,
        `baseline entry ${line} is not a commit-scoped fingerprint. A glob here suppresses findings by path, which is what the policy allowlist is for.`,
      );
      assert.doesNotMatch(
        line,
        /[*?]/,
        `baseline entry ${line} contains a glob`,
      );
    }
  });
});

const scratch = mkdtempSync(join(tmpdir(), "gitleaks-resolver-"));
const fileWith = (name, contents) => {
  const path = join(scratch, name);
  writeFileSync(path, contents);
  return path;
};

describe("gitleaks resolver", () => {
  it("returns null when no trusted path and no variable is set", () => {
    assert.equal(resolveGitleaks({ candidates: [], env: {} }), null);
  });

  it("prefers a trusted path over the variable", () => {
    // The variable must not be able to displace an installed scanner, or a
    // stale /tmp copy would silently replace the one CI pins.
    const runs = [];
    const resolved = resolveGitleaks({
      candidates: ["/usr/local/bin/gitleaks"],
      env: { [GITLEAKS_ENV_VAR]: "/tmp/attacker/gitleaks" },
      run: (path) => {
        runs.push(path);
      },
    });
    assert.equal(resolved, "/usr/local/bin/gitleaks");
    assert.deepEqual(runs, ["/usr/local/bin/gitleaks"]);
  });

  it("rejects a relative path", () => {
    assert.throws(
      () =>
        resolveGitleaks({
          candidates: [],
          env: { [GITLEAKS_ENV_VAR]: "gitleaks" },
          run: () => {},
        }),
      (err) =>
        err instanceof GitleaksResolutionError &&
        /must be an absolute path/.test(err.message),
    );
  });

  it("rejects a path it cannot read", () => {
    assert.throws(
      () =>
        resolveGitleaks({
          candidates: [],
          env: { [GITLEAKS_ENV_VAR]: join(scratch, "absent") },
          run: () => {},
        }),
      (err) =>
        err instanceof GitleaksResolutionError &&
        /is not readable/.test(err.message),
    );
  });

  it("rejects a binary whose digest does not match the pin", () => {
    const impostor = fileWith("impostor", "#!/bin/sh\nexit 0\n");
    assert.throws(
      () =>
        resolveGitleaks({
          candidates: [],
          env: { [GITLEAKS_ENV_VAR]: impostor },
          run: () => {},
        }),
      (err) => {
        assert.ok(err instanceof GitleaksResolutionError);
        assert.match(err.message, /does not match the pinned digest/);
        assert.ok(err.message.includes(GITLEAKS_VENDORED_SHA256));
        return true;
      },
    );
  });

  it("pins a 64-hex digest", () => {
    assert.match(GITLEAKS_VENDORED_SHA256, /^[0-9a-f]{64}$/);
  });
});
