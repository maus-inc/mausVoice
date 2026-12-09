import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  renderCask,
  validateCaskTemplate,
  validateRenderedCask,
} from "./render-cask.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const scriptPath = resolve(here, "render-cask.mjs");
const templatePath = resolve(
  here,
  "../../homebrew-mausvoice/Casks/mausvoice-desktop.rb",
);
const template = readFileSync(templatePath, "utf8");
const sha256 = "a".repeat(64);

const render = (overrides = {}) =>
  renderCask({
    template,
    version: "0.1.6",
    sha256,
    tag: "mausVoice-v0.1.6",
    ...overrides,
  });

describe("Homebrew cask renderer", () => {
  it("stamps the version, digest and tag into the real template", () => {
    const cask = render();
    assert.match(cask, /^  version "0\.1\.6"$/m);
    assert.match(cask, new RegExp(`^  sha256 "${sha256}"$`, "m"));
    assert.match(
      cask,
      /^  url "https:\/\/github\.com\/maus-inc\/mausVoice\/releases\/download\/mausVoice-v0\.1\.6\/mausVoice_#\{version\}_universal\.dmg",$/m,
    );
    assert.doesNotMatch(cask, /\{\{/);
    assert.doesNotMatch(cask, /:no_check/);
    assert.match(cask, /strategy :github_latest/);
    assert.doesNotMatch(cask, /releases\.atom/);
  });

  it("is deterministic for the same inputs", () => {
    assert.equal(render(), render());
  });

  it("orders zap before caveats for brew style", () => {
    const cask = render();
    assert.ok(
      cask.indexOf("  zap trash:") < cask.indexOf("  caveats"),
      "Homebrew Cask/StanzaOrder requires zap before caveats",
    );
  });

  it("renders a stable version with build metadata", () => {
    const cask = render({
      version: "1.2.3+build.7",
      tag: "mausVoice-v1.2.3+build.7",
    });
    assert.match(cask, /^  version "1\.2\.3\+build\.7"$/m);
    assert.match(cask, /mausVoice-v1\.2\.3\+build\.7/);
  });

  it("rejects a missing, malformed or prerelease version", () => {
    for (const version of ["", "0.1", "v0.1.6", "0.1.6-rc.1"]) {
      assert.throws(
        () => render({ version, tag: `mausVoice-v${version}` }),
        /VERSION|prerelease/,
        version,
      );
    }
  });

  it("rejects a missing, malformed or mismatched tag", () => {
    assert.throws(() => render({ tag: "mausVoice-v0.1.7" }), /Invalid tag/);
    assert.throws(() => render({ tag: "mausVoice-v0.1.6\n" }), /Invalid tag/);
    assert.throws(() => render({ tag: 'mausVoice-v0.1.6"\n' }), /Invalid tag/);
  });

  it("rejects a missing or malformed checksum", () => {
    for (const value of ["", "abc", "g".repeat(64), `${sha256}00`]) {
      assert.throws(() => render({ sha256: value }), /SHA256/, value);
    }
  });

  it("normalizes an uppercase checksum to lowercase", () => {
    const cask = render({ sha256: "A".repeat(64) });
    assert.match(cask, new RegExp(`^  sha256 "${sha256}"$`, "m"));
  });

  it("rejects a template with missing or duplicate version and sha lines", () => {
    for (const broken of [
      template.replace(/^  version ".*"$/m, ""),
      template.replace(
        /^  version ".*"$/m,
        '  version "0.1.5"\n  version "0.1.6"',
      ),
      template.replace(/^  sha256 .*$/m, ""),
      template.replace(
        /^  sha256 .*$/m,
        "  sha256 :no_check\n  sha256 :no_check",
      ),
    ]) {
      assert.throws(() => validateCaskTemplate(broken), /exactly one/);
    }
  });

  it("rejects a template with a missing, duplicated or unknown placeholder", () => {
    assert.throws(
      () =>
        validateCaskTemplate(template.replace("{{tag}}", "mausVoice-v0.1.6")),
      /exactly one \{\{tag\}\}/,
    );
    assert.throws(
      () =>
        validateCaskTemplate(template.replace("{{tag}}", "{{tag}} {{tag}}")),
      /exactly one \{\{tag\}\}/,
    );
    assert.throws(
      () => validateCaskTemplate(`${template}\n# {{other}}\n`),
      /exactly one \{\{tag\}\}/,
    );
  });

  it("rejects a template that has lost its checksum placeholder", () => {
    assert.throws(
      () =>
        validateCaskTemplate(
          template.replace("sha256 :no_check", `sha256 "${sha256}"`),
        ),
      /sha256 :no_check/,
    );
  });

  it("rejects a template whose URL, app, homepage or token drifted", () => {
    for (const [broken, pattern] of [
      [
        template.replace(
          "https://github.com/maus-inc/mausVoice/releases/download/{{tag}}/mausVoice_#{version}_universal.dmg",
          "https://example.com/{{tag}}/mausVoice_#{version}_universal.dmg",
        ),
        /Cask url/,
      ],
      [template.replace('app "mausVoice.app"', 'app "Other.app"'), /Cask app/],
      [
        template.replace(
          'homepage "https://maus-inc.github.io/mausVoice/"',
          'homepage "https://example.com"',
        ),
        /Cask homepage/,
      ],
      [
        template.replace('cask "mausvoice-desktop" do', 'cask "other" do'),
        /Cask token/,
      ],
    ]) {
      assert.throws(() => validateCaskTemplate(broken), pattern);
    }
  });

  it("rejects a livecheck that can see prereleases", () => {
    assert.throws(
      () =>
        validateCaskTemplate(
          template.replace(
            /  livecheck do[\s\S]*?^  end$/m,
            '  livecheck do\n    url "https://github.com/maus-inc/mausVoice/releases.atom"\n    regex(%r{releases/tag/mausVoice-v(\\d+(?:\\.\\d+)+)}i)\n  end',
          ),
        ),
      /github_latest|Atom/,
    );
    assert.throws(
      () =>
        validateCaskTemplate(
          template.replace("strategy :github_latest", "strategy :page_match"),
        ),
      /github_latest/,
    );
  });

  it("rejects zap paths that are broad or outside the app identifier", () => {
    for (const path of [
      "~/Library/Application Support",
      "~/Library/Caches",
      "~/Documents/mausVoice",
      "~/Library/Application Support/../Other",
      "~/Library/Caches/com.mausinc.desktop*",
      "~/Library/Caches/com.mausinc.desktop?",
      "~/Library/Caches/com.mausinc.desktop[0]",
      "~/Library/Caches/com.mausinc.desktop]",
      "~/Library/Caches/com.mausinc.desktop{",
      "~/Library/Caches/com.mausinc.desktop}",
      "~/Library/Application Support/{com.mausinc.desktop,OtherApp}",
      "~/Library/Caches/com.mausinc.desktop#{system('id')}",
      "~/Library/Caches/com.mausinc.desktop#@interpolation",
      "~/Library/Caches/com.mausinc.desktop\\",
    ]) {
      assert.throws(
        () =>
          validateCaskTemplate(
            template.replace("~/Library/Caches/com.mausinc.desktop", path),
          ),
        /zap path|unrelated/,
        path,
      );
    }
  });

  it("rejects duplicate and malformed zap entries", () => {
    assert.throws(
      () =>
        validateCaskTemplate(
          template.replace(
            "~/Library/Logs/com.mausinc.desktop",
            "~/Library/Caches/com.mausinc.desktop",
          ),
        ),
      /duplicated/,
    );
    assert.throws(
      () =>
        validateCaskTemplate(
          template.replace(
            '    "~/Library/Logs/com.mausinc.desktop",',
            '    system "rm -rf /"',
          ),
        ),
      /unexpected line/,
    );
  });

  it("rejects a rendered cask that still contains a placeholder or :no_check", () => {
    assert.throws(
      () =>
        validateRenderedCask({
          cask: `${render()}\n# {{other}}\n`,
          version: "0.1.6",
          sha256,
          tag: "mausVoice-v0.1.6",
        }),
      /unresolved template placeholder/,
    );
    assert.throws(
      () =>
        validateRenderedCask({
          cask: render().replace(sha256, ":no_check"),
          version: "0.1.6",
          sha256,
          tag: "mausVoice-v0.1.6",
        }),
      /no_check|sha256/,
    );
  });

  it("rejects a rendered cask whose version, digest or tag disagrees", () => {
    const cask = render();
    assert.throws(
      () =>
        validateRenderedCask({
          cask,
          version: "0.1.7",
          sha256,
          tag: "mausVoice-v0.1.6",
        }),
      /does not match/,
    );
    assert.throws(
      () =>
        validateRenderedCask({
          cask,
          version: "0.1.6",
          sha256: "b".repeat(64),
          tag: "mausVoice-v0.1.6",
        }),
      /does not match/,
    );
    assert.throws(
      () =>
        validateRenderedCask({
          cask,
          version: "0.1.6",
          sha256,
          tag: "mausVoice-v0.1.7",
        }),
      /Rendered cask url/,
    );
  });

  it("normalizes CRLF line endings", () => {
    const cask = renderCask({
      template: template.replace(/\n/g, "\r\n"),
      version: "0.1.6",
      sha256,
      tag: "mausVoice-v0.1.6",
    });
    assert.doesNotMatch(cask, /\r/);
  });

  it("fails the CLI with a clear message and no stack trace", () => {
    const directory = mkdtempSync(join(tmpdir(), "render-cask-"));
    try {
      const result = spawnSync(process.execPath, [scriptPath], {
        encoding: "utf8",
        env: {
          ...process.env,
          VERSION: "0.1.6",
          SHA256: sha256,
          TAG: "mausVoice-v0.1.7",
          CASK_TEMPLATE: templatePath,
        },
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Invalid tag/);
      assert.doesNotMatch(result.stderr, /\n\s+at /);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reads an alternate template path from CASK_TEMPLATE", () => {
    const directory = mkdtempSync(join(tmpdir(), "render-cask-"));
    const alternate = join(directory, "cask.rb");
    try {
      writeFileSync(
        alternate,
        template.replace(
          "Voice typing for your own machine, anywhere you can type",
          "A different but valid description",
        ),
        "utf8",
      );
      const result = spawnSync(process.execPath, [scriptPath], {
        encoding: "utf8",
        env: {
          ...process.env,
          VERSION: "0.1.6",
          SHA256: sha256,
          TAG: "mausVoice-v0.1.6",
          CASK_TEMPLATE: alternate,
        },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /A different but valid description/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
