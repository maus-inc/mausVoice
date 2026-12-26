#!/usr/bin/env node
/**
 * Release provenance record.
 *
 * An updater signature says who signed a bundle. A checksum says the bytes match
 * another copy of the same bytes. Neither says which commit, workflow and run
 * produced the artifact a user downloads. This writes that record next to the
 * artifacts and verifies it before publication.
 *
 * `--verify` fails when any recorded identity field names a run other than the
 * one verifying, when an artifact on disk is missing from the record, when the
 * record names a file that is not there, when any digest has changed, or when a
 * digest disagrees with the sign job's `unsigned-sha256.txt`. That last check is
 * the one that binds the published bytes to the artifacts the signing stage saw.
 *
 * This is a signed-in-manifest-grade record, not a cryptographic attestation.
 * A build-provenance attestation signed through OIDC is a separate control; it
 * needs `id-token: write` and the repository's attestation store, and is listed
 * as a follow-up rather than implied here.
 *
 * Usage:
 *   node scripts/ci/build-provenance.mjs [--verify]
 * Reads:  ARTIFACTS_DIR, SOURCE_REPOSITORY, SOURCE_COMMIT, SOURCE_REF,
 *         WORKFLOW_REF, WORKFLOW_RUN_ID, WORKFLOW_RUN_ATTEMPT, EVENT_NAME,
 *         RELEASE_TAG, RELEASE_VERSION, RUNNER_OS, PROVENANCE_OUT
 * Exit:   0 ok, 1 verification failed, 2 missing input or unreadable file.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { runIfDirect } from "./direct-invocation.mjs";
import { walkDirectory } from "./path-walk.mjs";
import { classify } from "./release-artifacts.mjs";

export const SCHEMA = "mausvoice-release-provenance/1";
const DIGEST_LIST = "unsigned-sha256.txt";

const sha256 = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

const toPosix = (value) => value.split(path.sep).join(path.posix.sep);

/**
 * One entry per artifact, in a stable order, so a re-run over the same bytes
 * produces the same record.
 */
export async function collectArtifacts(artifactsDir, { exclude = [] } = {}) {
  const skip = new Set(exclude.map((file) => path.resolve(artifactsDir, file)));
  const files = (await walkDirectory(artifactsDir))
    .filter((file) => !skip.has(path.resolve(file)))
    .sort();
  return files.map((file) => {
    const info = classify(path.basename(file));
    return {
      path: toPosix(path.relative(artifactsDir, file)),
      bytes: readFileSync(file).length,
      sha256: sha256(file),
      platform: info?.platform ?? null,
      arch: info?.arch ?? null,
      kind: info?.kind ?? null,
    };
  });
}

/** The provenance document. Pure, so a test can compare two runs. */
export function buildProvenance({ identity, artifacts }) {
  return {
    schema: SCHEMA,
    repository: identity.repository,
    commit: identity.commit,
    ref: identity.ref,
    workflow: identity.workflow,
    runId: identity.runId,
    runAttempt: identity.runAttempt,
    event: identity.event,
    tag: identity.tag,
    version: identity.version,
    runner: identity.runner,
    artifacts,
  };
}

function parseDigestList(file) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const digests = new Map();
  for (const line of raw.split("\n")) {
    const match = /^([0-9a-f]{64})\s+(.+)$/.exec(line.trim());
    if (!match) continue;
    // The sign job records the staged path (`unsigned/<name>`); the artifact it
    // covers sits at the same relative path in the publish tree.
    digests.set(match[2].replace(/^unsigned\//, ""), match[1]);
  }
  return digests;
}

/**
 * Every way the record disagrees with the artifacts on disk and the identity of
 * the run.
 */
export function verifyProvenance(document, { identity, artifacts, digests }) {
  const recorded = new Map(
    (document.artifacts ?? []).map((entry) => [entry.path, entry]),
  );
  const onDisk = new Map(artifacts.map((entry) => [entry.path, entry]));
  return [
    ...identityProblems(document, identity),
    ...artifactProblems(recorded, onDisk),
    ...digestProblems(digests, onDisk),
  ];
}

/**
 * Every field naming the run that produced the record. Comparing all of them is
 * what makes `--verify` a check on the dispatch rather than on the commit alone.
 */
const IDENTITY_FIELDS = [
  "repository",
  "commit",
  "ref",
  "workflow",
  "runId",
  "runAttempt",
  "event",
  "tag",
  "version",
  "runner",
];

function identityProblems(document, identity) {
  const errors = [];
  for (const field of IDENTITY_FIELDS) {
    if ((document[field] ?? "") !== (identity[field] ?? "")) {
      errors.push(
        `${field} is ${JSON.stringify(document[field])}, expected ${JSON.stringify(identity[field])}`,
      );
    }
  }
  if (document.schema !== SCHEMA) {
    errors.push(
      `schema is ${JSON.stringify(document.schema)}, expected ${SCHEMA}`,
    );
  }
  return errors;
}

function artifactProblems(recorded, onDisk) {
  const errors = [];
  for (const [name, entry] of onDisk) {
    const previous = recorded.get(name);
    if (!previous) {
      errors.push(`${name} has no provenance entry`);
      continue;
    }
    if (previous.sha256 !== entry.sha256) {
      errors.push(`${name} digest changed since the record was written`);
    }
    if (previous.bytes !== entry.bytes) {
      errors.push(`${name} size changed since the record was written`);
    }
  }
  for (const name of recorded.keys()) {
    if (!onDisk.has(name)) errors.push(`${name} is recorded but not on disk`);
  }
  return errors;
}

/** What the signing stage recorded, against the bytes about to be published. */
function digestProblems(digests, onDisk) {
  if (!digests) return [];
  const errors = [];
  for (const [name, digest] of digests) {
    const entry = onDisk.get(name);
    if (!entry) {
      errors.push(
        `${DIGEST_LIST} covers ${name}, which is not in the artifacts`,
      );
      continue;
    }
    if (entry.sha256 !== digest) {
      errors.push(
        `${name} does not match the digest the signing stage recorded`,
      );
    }
  }
  return errors;
}

function identityFromEnv() {
  const required = (name) => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is required`);
    return value;
  };
  return {
    repository: required("SOURCE_REPOSITORY"),
    commit: required("SOURCE_COMMIT"),
    ref: process.env.SOURCE_REF ?? "",
    workflow: process.env.WORKFLOW_REF ?? "",
    runId: process.env.WORKFLOW_RUN_ID ?? "",
    runAttempt: process.env.WORKFLOW_RUN_ATTEMPT ?? "",
    event: process.env.EVENT_NAME ?? "",
    tag: process.env.RELEASE_TAG ?? "",
    version: process.env.RELEASE_VERSION ?? "",
    runner: process.env.RUNNER_OS ?? "",
  };
}

/** Compares the record against the artifacts on disk and the run identity. */
function verifyAgainstRecord({ out, artifactsDir, identity, artifacts }) {
  let document;
  try {
    document = JSON.parse(readFileSync(out, "utf8"));
  } catch {
    console.error(`provenance: cannot read ${out}`);
    process.exit(2);
  }
  const errors = verifyProvenance(document, {
    identity,
    artifacts,
    digests: parseDigestList(path.join(artifactsDir, DIGEST_LIST)),
  });
  if (errors.length === 0) {
    console.log(
      `provenance: ok, ${artifacts.length} artifacts match commit ${identity.commit}`,
    );
    return;
  }
  console.error(`provenance: ${errors.length} problem(s):`);
  for (const line of errors) console.error(`  ${line}`);
  process.exit(1);
}

async function main() {
  const verify = process.argv.includes("--verify");
  const artifactsDir = path.resolve(process.env.ARTIFACTS_DIR ?? "dist");
  const out = path.resolve(
    process.env.PROVENANCE_OUT ?? path.join(artifactsDir, "provenance.json"),
  );
  const relative = toPosix(path.relative(artifactsDir, out));

  let identity;
  try {
    identity = identityFromEnv();
  } catch (error) {
    console.error(`provenance: ${error.message}`);
    process.exit(2);
  }

  const artifacts = await collectArtifacts(artifactsDir, {
    exclude: [relative],
  });
  // Publishing with nothing to describe would read as a complete record of an
  // empty release, so an empty tree is a broken invocation rather than a pass.
  if (artifacts.length === 0) {
    console.error(`provenance: no artifacts under ${artifactsDir}`);
    process.exit(2);
  }

  if (verify) {
    verifyAgainstRecord({ out, artifactsDir, identity, artifacts });
    return;
  }

  writeFileSync(
    out,
    `${JSON.stringify(buildProvenance({ identity, artifacts }), null, 2)}\n`,
  );
  console.log(
    `provenance: wrote ${artifacts.length} artifacts to ${relative || out}`,
  );
}

await runIfDirect(import.meta.url, process.argv[1], main);
