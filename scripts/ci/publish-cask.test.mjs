import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { renderCask } from "./render-cask.mjs";
import {
  assertRemoteCaskSafe,
  isRetryablePushError,
  parseCaskSha256,
  parseCaskTag,
  parseCaskVersion,
  syncTap,
} from "./publish-cask.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const template = readFileSync(
  resolve(here, "../../homebrew-mausvoice/Casks/mausvoice-desktop.rb"),
  "utf8",
);
const digest = "a".repeat(64);
const nextDigest = "b".repeat(64);

const gitEnv = (home) => ({
  ...process.env,
  HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_TERMINAL_PROMPT: "0",
});

const git = (cwd, args, home = cwd) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: gitEnv(home),
    stdio: ["ignore", "pipe", "pipe"],
  });

const caskFor = ({ version, sha256, tag }) =>
  sha256 === ":no_check"
    ? template
        .replace(/^  version ".*"$/m, `  version "${version}"`)
        .replace("{{tag}}", tag)
    : renderCask({ template, version, sha256, tag });

const createTap = ({
  version = "0.1.5",
  sha256 = ":no_check",
  tag = `mausVoice-v${version}`,
  readme = "# mausVoice tap\n",
  caskText,
} = {}) => {
  const root = mkdtempSync(join(tmpdir(), "mausvoice-tap-test-"));
  const remote = join(root, "tap.git");
  const seed = join(root, "seed");
  mkdirSync(join(seed, "Casks"), { recursive: true });
  git(root, ["init", "--bare", "-b", "main", "tap.git"]);
  git(seed, ["init", "-b", "main"]);
  writeFileSync(join(seed, "README.md"), readme, "utf8");
  writeFileSync(
    join(seed, "Casks", "mausvoice-desktop.rb"),
    caskText ?? caskFor({ version, sha256, tag }),
    "utf8",
  );
  git(seed, ["add", "."]);
  git(seed, ["commit", "-m", "seed"]);
  git(seed, ["remote", "add", "origin", remote]);
  git(seed, ["push", "origin", "main"]);
  return { root, remote, seed, readme };
};

const remoteFile = (tap, path) => {
  git(tap.seed, ["fetch", "origin", "main"]);
  return git(tap.seed, ["show", `FETCH_HEAD:${path}`]);
};

const publish = (tap, overrides = {}) =>
  syncTap({
    tapUrl: `file://${tap.remote}`,
    token: "test-token",
    caskContent: caskFor({
      version: "0.1.6",
      sha256: digest,
      tag: "mausVoice-v0.1.6",
    }),
    readmeContent: "# mausVoice tap\n",
    version: "0.1.6",
    sha256: digest,
    tag: "mausVoice-v0.1.6",
    ...overrides,
  });

describe("Homebrew tap publishing", () => {
  it("parses the fields of a rendered cask", () => {
    const cask = caskFor({
      version: "0.1.6",
      sha256: digest,
      tag: "mausVoice-v0.1.6",
    });
    assert.equal(parseCaskVersion(cask), "0.1.6");
    assert.equal(parseCaskSha256(cask), digest);
    assert.equal(parseCaskTag(cask, "0.1.6"), "mausVoice-v0.1.6");
    assert.equal(
      parseCaskSha256("cask do\n  sha256 :no_check\nend\n"),
      ":no_check",
    );
  });

  it("parses a seeded cask after the documented tag substitution", () => {
    const seeded = template.replace("{{tag}}", "mausVoice-v0.1.5");
    assert.equal(parseCaskTag(seeded, "0.1.5"), "mausVoice-v0.1.5");
    assert.equal(
      assertRemoteCaskSafe({
        remoteCask: seeded,
        version: "0.1.5",
        sha256: digest,
        tag: "mausVoice-v0.1.5",
      }),
      "publish",
    );
    assert.throws(
      () => parseCaskTag(template, "0.1.5"),
      /unresolved template placeholder/,
    );
  });

  it("publishes a newer cask and verifies the remote tip", () => {
    const tap = createTap();
    try {
      const result = publish(tap);
      assert.deepEqual(result, { status: "published", attempts: 1 });
      const cask = remoteFile(tap, "Casks/mausvoice-desktop.rb");
      assert.equal(parseCaskVersion(cask), "0.1.6");
      assert.equal(parseCaskSha256(cask), digest);
      assert.equal(parseCaskTag(cask, "0.1.6"), "mausVoice-v0.1.6");
      assert.equal(remoteFile(tap, "README.md"), "# mausVoice tap\n");
    } finally {
      rmSync(tap.root, { recursive: true, force: true });
    }
  });

  it("is idempotent for the same version and digest", () => {
    const tap = createTap();
    try {
      assert.equal(publish(tap).status, "published");
      assert.deepEqual(publish(tap), { status: "unchanged", attempts: 1 });
    } finally {
      rmSync(tap.root, { recursive: true, force: true });
    }
  });

  it("republishes a same-version cask whose URL points at another tag", () => {
    const caskText = caskFor({
      version: "0.1.6",
      sha256: digest,
      tag: "mausVoice-v0.1.6",
    }).replace("mausVoice-v0.1.6", "mausVoice-v0.1.7");
    const tap = createTap({
      version: "0.1.6",
      sha256: digest,
      tag: "mausVoice-v0.1.6",
      caskText,
    });
    try {
      assert.deepEqual(publish(tap), { status: "published", attempts: 1 });
      assert.equal(
        parseCaskTag(remoteFile(tap, "Casks/mausvoice-desktop.rb"), "0.1.6"),
        "mausVoice-v0.1.6",
      );
    } finally {
      rmSync(tap.root, { recursive: true, force: true });
    }
  });

  it("refreshes a stale README at the same version and digest", () => {
    const tap = createTap({
      version: "0.1.6",
      sha256: digest,
      tag: "mausVoice-v0.1.6",
      readme: "# old tap\n",
    });
    try {
      assert.deepEqual(publish(tap), { status: "published", attempts: 1 });
      assert.equal(remoteFile(tap, "README.md"), "# mausVoice tap\n");
    } finally {
      rmSync(tap.root, { recursive: true, force: true });
    }
  });

  it("pins a :no_check cask at the same version", () => {
    const tap = createTap({
      version: "0.1.6",
      sha256: ":no_check",
      tag: "mausVoice-v0.1.6",
    });
    try {
      assert.equal(publish(tap).status, "published");
      assert.equal(
        parseCaskSha256(remoteFile(tap, "Casks/mausvoice-desktop.rb")),
        digest,
      );
    } finally {
      rmSync(tap.root, { recursive: true, force: true });
    }
  });

  it("refuses to downgrade the tap", () => {
    const tap = createTap({
      version: "0.1.7",
      sha256: digest,
      tag: "mausVoice-v0.1.7",
    });
    try {
      assert.throws(() => publish(tap), /downgrade/);
    } finally {
      rmSync(tap.root, { recursive: true, force: true });
    }
  });

  it("refuses to rewrite the same version with a different digest", () => {
    const tap = createTap({
      version: "0.1.6",
      sha256: nextDigest,
      tag: "mausVoice-v0.1.6",
    });
    try {
      assert.throws(() => publish(tap), /immutable release/);
    } finally {
      rmSync(tap.root, { recursive: true, force: true });
    }
  });

  it("refuses an unseeded tap", () => {
    const root = mkdtempSync(join(tmpdir(), "mausvoice-tap-empty-"));
    const remote = join(root, "tap.git");
    const seed = join(root, "seed");
    try {
      mkdirSync(seed);
      git(root, ["init", "--bare", "-b", "main", "tap.git"]);
      git(seed, ["init", "-b", "main"]);
      writeFileSync(join(seed, "README.md"), "# tap\n", "utf8");
      git(seed, ["add", "."]);
      git(seed, ["commit", "-m", "seed"]);
      git(seed, ["remote", "add", "origin", remote]);
      git(seed, ["push", "origin", "main"]);
      assert.throws(() => publish({ root, remote, seed }), /not seeded/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a malformed remote cask", () => {
    const root = mkdtempSync(join(tmpdir(), "mausvoice-tap-bad-"));
    const remote = join(root, "tap.git");
    const seed = join(root, "seed");
    try {
      mkdirSync(join(seed, "Casks"), { recursive: true });
      git(root, ["init", "--bare", "-b", "main", "tap.git"]);
      git(seed, ["init", "-b", "main"]);
      writeFileSync(join(seed, "README.md"), "# tap\n", "utf8");
      writeFileSync(
        join(seed, "Casks", "mausvoice-desktop.rb"),
        'cask "mausvoice-desktop" do\nend\n',
        "utf8",
      );
      git(seed, ["add", "."]);
      git(seed, ["commit", "-m", "seed"]);
      git(seed, ["remote", "add", "origin", remote]);
      git(seed, ["push", "origin", "main"]);
      assert.throws(() => publish({ root, remote, seed }), /version field/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("retries a non-fast-forward push", () => {
    const tap = createTap();
    const marker = join(tap.root, "hook-fired");
    try {
      const hook = join(tap.remote, "hooks", "pre-receive");
      writeFileSync(
        hook,
        `#!/bin/sh\nif [ ! -f "${marker}" ]; then\n  touch "${marker}"\n  echo "non-fast-forward: simulated" >&2\n  exit 1\nfi\nexit 0\n`,
        "utf8",
      );
      chmodSync(hook, 0o755);
      assert.deepEqual(publish(tap), { status: "published", attempts: 2 });
      assert.equal(
        parseCaskVersion(remoteFile(tap, "Casks/mausvoice-desktop.rb")),
        "0.1.6",
      );
    } finally {
      rmSync(tap.root, { recursive: true, force: true });
    }
  });

  it("does not retry an authentication failure", () => {
    assert.equal(
      isRetryablePushError(
        "fatal: Authentication failed for 'https://github.com/x/y'",
      ),
      false,
    );
    assert.equal(isRetryablePushError("remote: Permission denied"), false);
    assert.equal(
      isRetryablePushError("non-fast-forward: update rejected"),
      true,
    );
    assert.equal(
      isRetryablePushError("! [rejected] main -> main (fetch first)"),
      true,
    );
    assert.equal(
      isRetryablePushError(
        "! [rejected] main -> main (protected branch hook declined)",
      ),
      false,
    );
    assert.equal(
      isRetryablePushError(
        "remote: error: GH013: Repository rule violations found",
      ),
      false,
    );
  });

  it("republishes a remote tag that disagrees with the version", () => {
    assert.equal(
      assertRemoteCaskSafe({
        remoteCask: caskFor({
          version: "0.1.6",
          sha256: digest,
          tag: "mausVoice-v0.1.6",
        }).replace("mausVoice-v0.1.6", "mausVoice-v0.1.7"),
        version: "0.1.6",
        sha256: digest,
        tag: "mausVoice-v0.1.6",
      }),
      "publish",
    );
  });

  it("rejects a remote checksum that disagrees with the version", () => {
    assert.throws(
      () =>
        assertRemoteCaskSafe({
          remoteCask: caskFor({
            version: "0.1.6",
            sha256: digest,
            tag: "mausVoice-v0.1.6",
          }),
          version: "0.1.6",
          sha256: nextDigest,
          tag: "mausVoice-v0.1.6",
        }),
      /immutable release/,
    );
  });

  it("does not leak the token in a failed clone error", () => {
    const root = mkdtempSync(join(tmpdir(), "mausvoice-tap-missing-"));
    try {
      assert.throws(
        () =>
          syncTap({
            tapUrl: `file://${join(root, "missing.git")}`,
            token: "super-secret-token",
            caskContent: caskFor({
              version: "0.1.6",
              sha256: digest,
              tag: "mausVoice-v0.1.6",
            }),
            version: "0.1.6",
            sha256: digest,
            tag: "mausVoice-v0.1.6",
          }),
        (error) => {
          assert.doesNotMatch(error.message, /super-secret-token/);
          return true;
        },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("redacts a token that git prints in its own error", () => {
    const root = mkdtempSync(join(tmpdir(), "mausvoice-tap-token-"));
    const bin = join(root, "bin");
    const token = "super-secret-token";
    mkdirSync(bin);
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\necho "fatal: https://x-access-token:${token}@github.com/maus-inc/homebrew-mausvoice.git" >&2\nexit 1\n`,
      "utf8",
    );
    chmodSync(join(bin, "git"), 0o755);
    const originalPath = process.env.PATH;
    process.env.PATH = `${bin}:${originalPath}`;
    try {
      assert.throws(
        () =>
          syncTap({
            tapUrl: "https://github.com/maus-inc/homebrew-mausvoice.git",
            token,
            caskContent: caskFor({
              version: "0.1.6",
              sha256: digest,
              tag: "mausVoice-v0.1.6",
            }),
            version: "0.1.6",
            sha256: digest,
            tag: "mausVoice-v0.1.6",
          }),
        (error) => {
          assert.equal(error.message.includes(token), false);
          assert.match(error.message, /\*\*\*/);
          return true;
        },
      );
    } finally {
      process.env.PATH = originalPath;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
