import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import {
  buildSbom,
  cargoPurl,
  collectComponents,
  deterministicUuid,
  npmPurl,
} from "./build-sbom.mjs";
import { parseCargoLock } from "./check-rust-advisories.mjs";
import { parseLockfile } from "./lockfile-versions.mjs";

const script = fileURLToPath(new URL("./build-sbom.mjs", import.meta.url));

const PNPM_LOCK = `lockfileVersion: '9.0'

importers:
  .:
    dependencies:
      react:
        specifier: ^19.0.0
        version: 19.2.0

packages:
  react@19.2.0:
    resolution: {integrity: sha512-react}
  '@scope/bar@4.5.6':
    resolution: {integrity: sha512-bar}
`;

const CARGO_LOCK = `version = 4

[[package]]
name = "serde"
version = "1.0.210"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "mausvoice"
version = "0.1.6"
`;

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "sbom-"));
  for (const [rel, contents] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, contents);
  }
  return root;
}

describe("purls", () => {
  it("encodes a scoped npm package", () => {
    assert.equal(npmPurl("@scope/bar", "4.5.6"), "pkg:npm/%40scope/bar@4.5.6");
    assert.equal(npmPurl("react", "19.2.0"), "pkg:npm/react@19.2.0");
  });

  it("builds a cargo purl only for a crates.io crate", () => {
    const registry = "registry+https://github.com/rust-lang/crates.io-index";
    assert.equal(
      cargoPurl("serde", "1.0.210", registry),
      "pkg:cargo/serde@1.0.210",
    );
    assert.equal(
      cargoPurl("serde", "1.0.210", "sparse+https://index.crates.io/"),
      "pkg:cargo/serde@1.0.210",
    );
    assert.equal(cargoPurl("mausvoice", "0.1.6", null), null);
    assert.equal(
      cargoPurl("vendored", "0.1.0", "git+https://example.com/vendored"),
      null,
    );
  });

  it("gives no crates.io purl to a registry that only looks like crates.io", () => {
    assert.equal(
      cargoPurl(
        "internal",
        "2.0.0",
        "registry+https://registry.example/crates.io-index",
      ),
      null,
    );
  });
});

describe("deterministicUuid", () => {
  it("is stable for a seed and shaped as a version 5 UUID", () => {
    const first = deterministicUuid("maus-inc/mausVoice:abc:1.2.3");
    assert.equal(first, deterministicUuid("maus-inc/mausVoice:abc:1.2.3"));
    assert.match(
      first,
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    assert.notEqual(first, deterministicUuid("maus-inc/mausVoice:def:1.2.3"));
  });
});

describe("collectComponents", () => {
  it("merges npm and cargo, deduplicates and sorts by purl", () => {
    const components = collectComponents({
      npm: parseLockfile(PNPM_LOCK),
      cargo: parseCargoLock(CARGO_LOCK),
    });
    assert.deepEqual(
      components.map((component) => component["bom-ref"]),
      [
        "cargo:mausvoice@0.1.6",
        "pkg:cargo/serde@1.0.210",
        "pkg:npm/%40scope/bar@4.5.6",
        "pkg:npm/react@19.2.0",
      ],
    );
    // A workspace crate is in no registry, so it carries a name and a reference
    // but no purl: `pkg:cargo/` would name a crates.io package that is not it.
    assert.deepEqual(
      components.map((component) => component.purl ?? null),
      [
        null,
        "pkg:cargo/serde@1.0.210",
        "pkg:npm/%40scope/bar@4.5.6",
        "pkg:npm/react@19.2.0",
      ],
    );
    for (const component of components) {
      assert.equal(component.type, "library");
    }
  });

  it("keeps one entry when two lockfiles resolve the same crate", () => {
    const cargo = [
      ...parseCargoLock(CARGO_LOCK),
      ...parseCargoLock(CARGO_LOCK),
    ];
    const components = collectComponents({ npm: new Map(), cargo });
    assert.equal(components.length, 2);
  });
});

describe("buildSbom", () => {
  const components = [
    {
      type: "library",
      name: "react",
      version: "19.2.0",
      purl: "pkg:npm/react@19.2.0",
      "bom-ref": "pkg:npm/react@19.2.0",
    },
  ];
  const input = {
    version: "0.1.6",
    commit: "a".repeat(40),
    repository: "maus-inc/mausVoice",
    tag: "mausVoice-v0.1.6",
    components,
  };

  it("writes a CycloneDX 1.5 document naming the source", () => {
    const sbom = buildSbom(input);
    assert.equal(sbom.bomFormat, "CycloneDX");
    assert.equal(sbom.specVersion, "1.5");
    assert.match(sbom.serialNumber, /^urn:uuid:/);
    assert.equal(sbom.metadata.component.name, "mausvoice");
    assert.equal(sbom.metadata.component.version, "0.1.6");
    const properties = Object.fromEntries(
      sbom.metadata.properties.map((entry) => [entry.name, entry.value]),
    );
    assert.equal(properties["mausvoice:source-commit"], "a".repeat(40));
    assert.equal(properties["mausvoice:release-tag"], "mausVoice-v0.1.6");
    assert.deepEqual(sbom.components, components);
  });

  it("carries no timestamp and no run identity, so two dispatches match", () => {
    const sbom = buildSbom(input);
    assert.equal(sbom.metadata.timestamp, undefined);
    assert.equal(
      sbom.metadata.properties.some((entry) =>
        /run-id|workflow/.test(entry.name),
      ),
      false,
    );
    assert.equal(JSON.stringify(sbom), JSON.stringify(buildSbom({ ...input })));
  });
});

describe("collectComponents", () => {
  it("keeps two sources of one crate apart", () => {
    const components = collectComponents({
      npm: new Map(),
      cargo: [
        {
          name: "same",
          version: "1.0.0",
          source: "git+https://one.example/same#aaa",
        },
        {
          name: "same",
          version: "1.0.0",
          source: "git+https://two.example/same#bbb",
        },
        { name: "same", version: "1.0.0", source: null },
      ],
    });
    assert.deepEqual(
      components.map((component) => component["bom-ref"]),
      [
        "cargo:same@1.0.0",
        `cargo:same@1.0.0?source=${encodeURIComponent("git+https://one.example/same#aaa")}`,
        `cargo:same@1.0.0?source=${encodeURIComponent("git+https://two.example/same#bbb")}`,
      ],
    );
    // The `#` and `?` in a source are encoded, so the reference parses to one
    // value rather than running into the query it sits in.
    assert.equal(
      components[1]["bom-ref"],
      "cargo:same@1.0.0?source=git%2Bhttps%3A%2F%2Fone.example%2Fsame%23aaa",
    );
  });
});

describe("command line", () => {
  const run = (args, env) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...env },
    });

  it("writes the SBOM and is byte-identical on a second run", () => {
    const root = fixture({
      "pnpm-lock.yaml": PNPM_LOCK,
      "apps/desktop/src-tauri/Cargo.lock": CARGO_LOCK,
    });
    try {
      const out = join(root, "dist", "sbom.cdx.json");
      const env = {
        RELEASE_VERSION: "0.1.6",
        SOURCE_COMMIT: "b".repeat(40),
        SOURCE_REPOSITORY: "maus-inc/mausVoice",
        RELEASE_TAG: "mausVoice-v0.1.6",
        SBOM_OUT: out,
      };
      const first = run(["--root", root], env);
      assert.equal(first.status, 0, first.stderr);
      const bytes = readFileSync(out, "utf8");
      const second = run(["--root", root], env);
      assert.equal(second.status, 0, second.stderr);
      assert.equal(readFileSync(out, "utf8"), bytes);
      const document = JSON.parse(bytes);
      assert.equal(document.components.length, 4);
      assert.match(first.stdout, /wrote 4 components/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("produces the same bytes for a second dispatch of the same commit", () => {
    const root = fixture({
      "pnpm-lock.yaml": PNPM_LOCK,
      "apps/desktop/src-tauri/Cargo.lock": CARGO_LOCK,
    });
    try {
      const out = join(root, "dist", "sbom.cdx.json");
      const env = {
        RELEASE_VERSION: "0.1.6",
        SOURCE_COMMIT: "b".repeat(40),
        SOURCE_REPOSITORY: "maus-inc/mausVoice",
        RELEASE_TAG: "mausVoice-v0.1.6",
        SBOM_OUT: out,
      };
      const first = run(["--root", root], {
        ...env,
        WORKFLOW_REF:
          "maus-inc/mausVoice/.github/workflows/release.yml@refs/heads/main",
        WORKFLOW_RUN_ID: "9001",
        WORKFLOW_RUN_ATTEMPT: "1",
      });
      assert.equal(first.status, 0, first.stderr);
      const bytes = readFileSync(out, "utf8");
      const second = run(["--root", root], {
        ...env,
        WORKFLOW_REF:
          "maus-inc/mausVoice/.github/workflows/release.yml@refs/heads/main",
        WORKFLOW_RUN_ID: "9002",
        WORKFLOW_RUN_ATTEMPT: "2",
      });
      assert.equal(second.status, 0, second.stderr);
      assert.equal(readFileSync(out, "utf8"), bytes);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exits 2 when the version is missing", () => {
    const root = fixture({ "pnpm-lock.yaml": PNPM_LOCK });
    try {
      const result = run(["--root", root], {
        RELEASE_VERSION: "",
        SOURCE_COMMIT: "b".repeat(40),
        SOURCE_REPOSITORY: "maus-inc/mausVoice",
      });
      assert.equal(result.status, 2);
      assert.match(result.stderr, /RELEASE_VERSION is required/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exits 2 when there is no Cargo.lock to describe", () => {
    const root = fixture({ "pnpm-lock.yaml": PNPM_LOCK });
    try {
      const result = run(["--root", root], {
        RELEASE_VERSION: "0.1.6",
        SOURCE_COMMIT: "b".repeat(40),
        SOURCE_REPOSITORY: "maus-inc/mausVoice",
        SBOM_OUT: join(root, "out.json"),
      });
      assert.equal(result.status, 2);
      assert.match(result.stderr, /no Cargo\.lock/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
