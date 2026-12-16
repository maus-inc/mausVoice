import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  downgradeReason,
  packageOf,
  parseLockfile,
  satisfies,
  selectorOf,
} from "./lockfile-versions.mjs";

const script = (name) => fileURLToPath(new URL(name, import.meta.url));

function lock(pkgs) {
  const lines = ["lockfileVersion: '9.0'", "packages:"];
  for (const [name, versions] of Object.entries(pkgs)) {
    for (const v of [].concat(versions))
      lines.push(`  ${name}@${v}:`, `    resolution: {integrity: sha512-x}`);
  }
  return lines.join("\n");
}

function run(scriptName, args) {
  const result = spawnSync(process.execPath, [script(scriptName), ...args], {
    encoding: "utf8",
  });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

describe("lockfile-versions", () => {
  it("parses package versions and scoped names", () => {
    const parsed = parseLockfile(lock({ foo: "1.2.3", "@scope/bar": "4.5.6" }));
    assert.deepEqual([...parsed.get("foo")], ["1.2.3"]);
    assert.deepEqual([...parsed.get("@scope/bar")], ["4.5.6"]);
  });
  it("checks simple ranges", () => {
    assert.equal(satisfies("1.5.0", ">=1.0.0 <2"), true);
    assert.equal(satisfies("2.0.0", ">=1.0.0 <2"), false);
    assert.equal(satisfies("1.0.0", "<1.0.0"), false);
  });
  it("handles caret, tilde and union ranges", () => {
    assert.equal(satisfies("1.5.0", "^1.2.3"), true);
    assert.equal(satisfies("2.0.0", "^1.2.3"), false);
    assert.equal(satisfies("0.0.5", "^0.0"), true);
    assert.equal(satisfies("0.5.0", "^0"), true);
    assert.equal(satisfies("1.0.0", "^0"), false);
    assert.equal(satisfies("0.0.4", "^0.0.3"), false);
    assert.equal(satisfies("1.2.9", "~1.2.3"), true);
    assert.equal(satisfies("1.3.0", "~1.2.3"), false);
    assert.equal(satisfies("1.0.0", "<1.2.3 || >=2.0.0"), true);
    assert.equal(satisfies("1.5.0", "<1.2.3 || >=2.0.0"), false);
  });
  it("throws on a range token it cannot read", () => {
    assert.throws(() => satisfies("1.0.0", "1.x"), /unsupported range token/);
  });
  it("splits a selector from its package", () => {
    assert.equal(packageOf("@grpc/grpc-js@<1.14.5"), "@grpc/grpc-js");
    assert.equal(selectorOf("@grpc/grpc-js@<1.14.5"), "<1.14.5");
    assert.equal(packageOf("ws"), "ws");
    assert.equal(selectorOf("ws"), "*");
  });
});

describe("downgradeReason", () => {
  it("flags a downgrade inside an advisory", () => {
    const advisories = [
      { module_name: "foo", vulnerable_versions: ">=1.0.0 <2.5.0" },
    ];
    assert.equal(
      downgradeReason(
        "foo",
        new Set(["2.0.0"]),
        new Set(["1.0.0"]),
        advisories,
      ),
      "foo: 2.0.0 -> 1.0.0",
    );
  });
  it("passes an upgrade", () => {
    assert.equal(
      downgradeReason("foo", new Set(["1.0.0"]), new Set(["2.0.0"]), []),
      null,
    );
  });
  it("does not treat a multi-digit minor bump as a downgrade", () => {
    const advisories = [
      { module_name: "re2js", vulnerable_versions: ">=2.8.0 <2.8.7" },
    ];
    assert.equal(
      downgradeReason(
        "re2js",
        new Set(["2.8.6"]),
        new Set(["2.11.0"]),
        advisories,
      ),
      null,
    );
  });
  it("flags a prerelease downgrade inside an advisory", () => {
    const advisories = [
      { module_name: "foo", vulnerable_versions: ">=2.8.0 <2.8.8" },
    ];
    assert.equal(
      downgradeReason(
        "foo",
        new Set(["2.8.7-rc.2"]),
        new Set(["2.8.7-beta.1"]),
        advisories,
      ),
      "foo: 2.8.7-rc.2 -> 2.8.7-beta.1",
    );
  });
  it("ignores build metadata in precedence", () => {
    const advisories = [{ module_name: "foo", vulnerable_versions: "*" }];
    assert.equal(
      downgradeReason(
        "foo",
        new Set(["1.0.0"]),
        new Set(["1.0.0+exp-sha"]),
        advisories,
      ),
      null,
    );
  });
  it("orders large numeric prerelease identifiers exactly", () => {
    const advisories = [{ module_name: "foo", vulnerable_versions: "*" }];
    assert.equal(
      downgradeReason(
        "foo",
        new Set(["1.0.0-9007199254740993"]),
        new Set(["1.0.0-9007199254740992"]),
        advisories,
      ),
      "foo: 1.0.0-9007199254740993 -> 1.0.0-9007199254740992",
    );
  });
});

describe("check-override-audit", () => {
  it("passes when the target is resolved and the selector is not", () => {
    const dir = mkdtempSync(join(tmpdir(), "oa-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ pnpm: { overrides: { "foo@<2.0.0": ">=2.0.0 <3" } } }),
    );
    writeFileSync(join(dir, "pnpm-lock.yaml"), lock({ foo: "2.1.0" }));
    assert.equal(run("check-override-audit.mjs", ["--root", dir]).code, 0);
  });
  it("fails when a resolved version still matches the selector", () => {
    const dir = mkdtempSync(join(tmpdir(), "oa-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ pnpm: { overrides: { "foo@<2.0.0": ">=2.0.0 <3" } } }),
    );
    writeFileSync(join(dir, "pnpm-lock.yaml"), lock({ foo: "1.0.0" }));
    assert.equal(run("check-override-audit.mjs", ["--root", dir]).code, 1);
  });
  it("fails when nothing matches the target", () => {
    const dir = mkdtempSync(join(tmpdir(), "oa-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        pnpm: { overrides: { "foo@>=9.0.0 <9.1.0": ">=9.1.0" } },
      }),
    );
    writeFileSync(join(dir, "pnpm-lock.yaml"), lock({ foo: "1.0.0" }));
    assert.equal(run("check-override-audit.mjs", ["--root", dir]).code, 1);
  });
  it("exempts the yaml floor pin", () => {
    const dir = mkdtempSync(join(tmpdir(), "oa-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ pnpm: { overrides: { yaml: ">=2.8.3" } } }),
    );
    writeFileSync(join(dir, "pnpm-lock.yaml"), lock({ yaml: "1.10.3" }));
    assert.equal(run("check-override-audit.mjs", ["--root", dir]).code, 0);
  });
});

describe("check-zero-downgrade", () => {
  it("passes on an upgrade", () => {
    const dir = mkdtempSync(join(tmpdir(), "zd-"));
    const base = join(dir, "base.yaml");
    const head = join(dir, "head.yaml");
    const audit = join(dir, "audit.json");
    writeFileSync(base, lock({ foo: "1.0.0" }));
    writeFileSync(head, lock({ foo: "1.1.0" }));
    writeFileSync(audit, JSON.stringify({ advisories: {} }));
    assert.equal(
      run("check-zero-downgrade.mjs", [
        "--base",
        base,
        "--head",
        head,
        "--base-audit",
        audit,
      ]).code,
      0,
    );
  });
  it("fails closed without a base audit", () => {
    const dir = mkdtempSync(join(tmpdir(), "zd-"));
    const base = join(dir, "base.yaml");
    const head = join(dir, "head.yaml");
    writeFileSync(base, lock({ foo: "1.0.0" }));
    writeFileSync(head, lock({ foo: "1.1.0" }));
    assert.equal(
      run("check-zero-downgrade.mjs", ["--base", base, "--head", head]).code,
      2,
    );
  });
  it("fails closed on a malformed audit", () => {
    const dir = mkdtempSync(join(tmpdir(), "zd-"));
    const base = join(dir, "base.yaml");
    const head = join(dir, "head.yaml");
    const audit = join(dir, "audit.json");
    writeFileSync(base, lock({ foo: "1.0.0" }));
    writeFileSync(head, lock({ foo: "1.1.0" }));
    writeFileSync(audit, "not json");
    assert.equal(
      run("check-zero-downgrade.mjs", [
        "--base",
        base,
        "--head",
        head,
        "--base-audit",
        audit,
      ]).code,
      2,
    );
  });
  it("fails closed on an audit with no advisories object", () => {
    const dir = mkdtempSync(join(tmpdir(), "zd-"));
    const base = join(dir, "base.yaml");
    const head = join(dir, "head.yaml");
    const audit = join(dir, "audit.json");
    writeFileSync(base, lock({ foo: "1.0.0" }));
    writeFileSync(head, lock({ foo: "1.1.0" }));
    writeFileSync(audit, JSON.stringify({ error: "network" }));
    assert.equal(
      run("check-zero-downgrade.mjs", [
        "--base",
        base,
        "--head",
        head,
        "--base-audit",
        audit,
      ]).code,
      2,
    );
  });
  it("fails on an advisory-carrying downgrade", () => {
    const dir = mkdtempSync(join(tmpdir(), "zd-"));
    const base = join(dir, "base.yaml");
    const head = join(dir, "head.yaml");
    const audit = join(dir, "audit.json");
    writeFileSync(base, lock({ foo: "2.0.0" }));
    writeFileSync(head, lock({ foo: "1.0.0" }));
    writeFileSync(
      audit,
      JSON.stringify({
        advisories: {
          a: { module_name: "foo", vulnerable_versions: ">=1.0.0 <2.5.0" },
        },
      }),
    );
    assert.equal(
      run("check-zero-downgrade.mjs", [
        "--base",
        base,
        "--head",
        head,
        "--base-audit",
        audit,
      ]).code,
      1,
    );
  });
  it("passes a downgrade with no advisory", () => {
    const dir = mkdtempSync(join(tmpdir(), "zd-"));
    const base = join(dir, "base.yaml");
    const head = join(dir, "head.yaml");
    const audit = join(dir, "audit.json");
    writeFileSync(base, lock({ foo: "2.0.0" }));
    writeFileSync(head, lock({ foo: "1.0.0" }));
    writeFileSync(audit, JSON.stringify({ advisories: {} }));
    assert.equal(
      run("check-zero-downgrade.mjs", [
        "--base",
        base,
        "--head",
        head,
        "--base-audit",
        audit,
      ]).code,
      0,
    );
  });
});
