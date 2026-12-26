#!/usr/bin/env node
/**
 * CycloneDX SBOM for the release.
 *
 * A checksum proves the bytes match, and an updater signature proves who signed
 * them. Neither says what is inside the shipped binaries. This writes a
 * CycloneDX 1.5 document listing every package resolved in `pnpm-lock.yaml` and
 * in each committed `Cargo.lock`, so a consumer can answer "is this release
 * affected by advisory X" without a build.
 *
 * The output is byte-for-byte deterministic for a given commit and version. No
 * timestamp is written, the serial number is derived from the commit, and no run
 * identity is recorded, so two dispatches of the same source publish the same
 * bytes. The run that produced them is the provenance record's job.
 *
 * Usage:
 *   node scripts/ci/build-sbom.mjs [--root <dir>]
 * Reads:  RELEASE_VERSION, SOURCE_COMMIT, SOURCE_REPOSITORY, RELEASE_TAG,
 *         SBOM_OUT
 * Exit:   0 written, 2 missing input or unreadable lockfile.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  discoverLockfiles,
  isCratesIoSource,
  parseCargoLock,
} from "./check-rust-advisories.mjs";
import { runIfDirect } from "./direct-invocation.mjs";
import { parseLockfile } from "./lockfile-versions.mjs";

const SPEC_VERSION = "1.5";

/** RFC 4122 version 5 shape, derived from a seed so the same source is stable. */
export function deterministicUuid(seed) {
  const hex = createHash("sha256").update(seed).digest("hex");
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

/** purl for an npm package, percent-encoding the scope separator. */
export function npmPurl(name, version) {
  const encoded = name.startsWith("@") ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${encoded}@${version}`;
}

/**
 * purl for a crates.io package, and null for a git or path crate.
 *
 * `pkg:cargo/` names a package published on crates.io. A workspace crate or a
 * `[patch]` checkout is in no registry, so giving it that purl would claim a
 * public package that does not exist, and a consumer matching on it would get
 * another project's advisory list.
 */
export function cargoPurl(name, version, source) {
  return isCratesIoSource(source) ? `pkg:cargo/${name}@${version}` : null;
}

/**
 * A reference for a crate that has no purl. Cargo allows the same name and
 * version from two different sources, so a git crate carries its source in the
 * reference; without it two such crates would collapse into one component and
 * the document would under-report what the build consumed. A path crate has no
 * source, so its reference is the name and version alone.
 */
function cargoRef(pkg) {
  const base = `cargo:${pkg.name}@${pkg.version}`;
  // Encoded, because a git source carries `#` and can carry `?` or `&`, which
  // would run into the query the reference already uses.
  return pkg.source ? `${base}?source=${encodeURIComponent(pkg.source)}` : base;
}

/**
 * Every component, deduplicated by reference and sorted, so two runs over the
 * same lockfiles produce the same list.
 */
export function collectComponents({ npm, cargo }) {
  const byRef = new Map();
  const add = (name, version, bomRef, purl) => {
    if (byRef.has(bomRef)) return;
    const component = { type: "library", name, version, "bom-ref": bomRef };
    if (purl) component.purl = purl;
    byRef.set(bomRef, component);
  };
  for (const [name, versions] of npm) {
    for (const version of versions) {
      const purl = npmPurl(name, version);
      add(name, version, purl, purl);
    }
  }
  for (const pkg of cargo) {
    const purl = cargoPurl(pkg.name, pkg.version, pkg.source);
    add(pkg.name, pkg.version, purl ?? cargoRef(pkg), purl);
  }
  return [...byRef.values()].sort((a, b) =>
    a["bom-ref"] < b["bom-ref"] ? -1 : a["bom-ref"] > b["bom-ref"] ? 1 : 0,
  );
}

/** Builds the CycloneDX document. Pure, so the tests can compare two runs. */
export function buildSbom({
  version,
  commit,
  repository,
  tag = "",
  components,
}) {
  return {
    $schema: `http://cyclonedx.org/schema/bom-${SPEC_VERSION}.schema.json`,
    bomFormat: "CycloneDX",
    specVersion: SPEC_VERSION,
    serialNumber: `urn:uuid:${deterministicUuid(
      `${repository}:${commit}:${version}`,
    )}`,
    version: 1,
    metadata: {
      // No timestamp: it is the one field that would make a re-run of the same
      // commit produce different bytes.
      tools: {
        components: [
          {
            type: "application",
            name: "build-sbom",
            version: "1",
          },
        ],
      },
      component: {
        type: "application",
        name: "mausvoice",
        version,
        "bom-ref": `pkg:generic/mausvoice@${version}`,
      },
      properties: [
        { name: "mausvoice:source-repository", value: repository },
        { name: "mausvoice:source-commit", value: commit },
        { name: "mausvoice:release-tag", value: tag },
        {
          name: "mausvoice:sbom-scope",
          value:
            "Every package resolved in pnpm-lock.yaml and each committed Cargo.lock, including development dependencies. Rust crates outside the crates.io registry carry no purl.",
        },
      ],
    },
    components,
  };
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/** Where the tree is. A flag with no value is a broken invocation. */
function resolveRoot(argv) {
  const index = argv.indexOf("--root");
  if (index === -1) return path.resolve(process.env.REPO_ROOT ?? process.cwd());
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    console.error("sbom: --root needs a path");
    process.exit(2);
  }
  return path.resolve(value);
}

function readIdentity() {
  try {
    return {
      version: requireEnv("RELEASE_VERSION"),
      commit: requireEnv("SOURCE_COMMIT"),
      repository: requireEnv("SOURCE_REPOSITORY"),
    };
  } catch (error) {
    console.error(`sbom: ${error.message}`);
    process.exit(2);
  }
}

/** Every component resolved in the lockfiles, or a reason the run cannot go on. */
function readComponents(root) {
  const lockfile = path.join(root, "pnpm-lock.yaml");
  let npm;
  try {
    npm = parseLockfile(readFileSync(lockfile, "utf8"));
  } catch {
    console.error(`sbom: cannot read ${lockfile}`);
    process.exit(2);
  }

  const cargoLockfiles = discoverLockfiles(root);
  if (cargoLockfiles.length === 0) {
    console.error(`sbom: no Cargo.lock under ${root}`);
    process.exit(2);
  }
  const cargo = cargoLockfiles.flatMap((file) =>
    parseCargoLock(readFileSync(file, "utf8")),
  );

  const components = collectComponents({ npm, cargo });
  if (components.length === 0) {
    console.error("sbom: no components resolved from the lockfiles");
    process.exit(2);
  }
  return components;
}

function main() {
  const root = resolveRoot(process.argv);
  const { version, commit, repository } = readIdentity();
  const components = readComponents(root);
  const out = path.resolve(
    process.env.SBOM_OUT ?? path.join(root, "dist", "sbom.cdx.json"),
  );
  const document = buildSbom({
    version,
    commit,
    repository,
    tag: process.env.RELEASE_TAG ?? "",
    components,
  });
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(document, null, 2)}\n`);
  console.log(
    `sbom: wrote ${components.length} components to ${path.relative(root, out) || out}`,
  );
}

await runIfDirect(import.meta.url, process.argv[1], main);
