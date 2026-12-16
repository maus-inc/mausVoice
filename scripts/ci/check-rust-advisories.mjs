#!/usr/bin/env node
/**
 * OSV advisory scan over every committed Cargo.lock.
 *
 * The dependency review action compares a pull request's dependency-graph diff
 * and fails on a newly introduced high or critical advisory. It cannot tell you
 * that a crate already in the tree is now covered by an advisory published
 * after the lockfile landed, and it never runs on a schedule.
 *
 * The tree this gate landed in already carried advisories, so a strict scan
 * would block every pull request on debt none of them introduced. On a pull
 * request the gate therefore compares the resolved crates against the base
 * commit and fails only on an advisory the base does not already carry, which is
 * the same shape `check-zero-downgrade.mjs` uses for the npm lockfile. The
 * scheduled run prints the full inventory instead, so a newly published advisory
 * surfaces without turning every branch red, and `--report` writes it to the job
 * summary.
 *
 * OSV is queried by exact `name@version`, so the answer is about the resolved
 * crate, not the manifest range. Git and path dependencies are not in OSV and
 * are listed rather than silently dropped, and a tree made only of them is a
 * completed scan with nothing to query rather than a broken one.
 *
 * A suppression is a reviewed exception, not a mute. Every entry names the
 * advisory, the package, why it does not apply, and a date after which the entry
 * is expired and fails the scan. An entry that matches nothing fails too, so the
 * file cannot accumulate dead exemptions.
 *
 * Usage:
 *   node scripts/ci/check-rust-advisories.mjs [--root <dir>] [--base <dir>]
 *     [--suppressions <file>] [--report]
 * Exit: 0 clean, 1 findings or a bad suppression, 2 unreadable input,
 *       3 OSV unreachable (fail closed, the scan did not run).
 *
 * OSV_ENDPOINT overrides the batch URL. The tests point it at a local server so
 * the request, the response mapping and the exit codes are exercised together
 * without reaching the network.
 */
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { runIfDirect } from "./direct-invocation.mjs";

const ECOSYSTEM = "crates.io";
const OSV_BATCH_ENDPOINT = "https://api.osv.dev/v1/querybatch";
const BATCH_SIZE = 500;
// A page limit keeps a repeated token from looping forever.
const MAX_PAGES = 50;
const SUPPRESSION_FILE = "scripts/ci/rust-advisory-suppressions.json";

// Only the crates.io registry is in OSV, and only a crates.io crate has a
// crates.io purl. A git dependency has a source too and a path dependency has
// none; both are reported as unscanned rather than queried with a name that
// would return another package's advisories.
//
// The identities are listed in full rather than matched by substring, because a
// third-party registry can name itself anything, including a URL that contains
// `crates.io`, and its packages are not the crates.io packages OSV indexes.
export const CRATES_IO_SOURCES = new Set([
  "registry+https://github.com/rust-lang/crates.io-index",
  "sparse+https://index.crates.io/",
]);
export const isCratesIoSource = (source) => CRATES_IO_SOURCES.has(source ?? "");

// Directory names that never hold a lockfile this repository builds.
const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", "vendor"]);

const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
const keyOf = (finding) => `${finding.id}\0${finding.name}`;
// A suppression names one resolved crate, not every version of its package: two
// versions of the same crate can both be in a lockfile and only one be affected.
const suppressionKey = (finding) =>
  `${finding.id}\0${finding.package ?? finding.name}\0${finding.version}`;

/** Every package one Cargo.lock resolves, with its source when it has one. */
export function parseCargoLock(text) {
  const packages = [];
  for (const block of text.split(/^\[\[package\]\]$/m).slice(1)) {
    // A package block ends at the next table header. `[metadata]` follows the
    // last package in every lockfile, and reading into it would attach its keys
    // to the package above.
    const body = block.split(/^\[/m)[0];
    const name = /^name = "([^"]+)"/m.exec(body)?.[1];
    const version = /^version = "([^"]+)"/m.exec(body)?.[1];
    if (!name || !version) continue;
    packages.push({
      name,
      version,
      source: /^source = "([^"]+)"/m.exec(body)?.[1] ?? null,
    });
  }
  return packages;
}

/** The lockfiles and the directories worth walking inside `dir`. */
function listDirectory(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    // A directory removed between listing and reading holds nothing to find.
    // Any other error would hide the lockfiles under it, and a scan that cannot
    // read a directory is not a clean scan.
    if (error.code === "ENOENT") return { locks: [], dirs: [] };
    throw error;
  }
  const locks = [];
  const dirs = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) dirs.push(full);
    } else if (entry.name === "Cargo.lock") {
      locks.push(full);
    }
  }
  return { locks, dirs };
}

/** Every Cargo.lock under `root`, in a stable order. */
export function discoverLockfiles(root) {
  const found = [];
  const queue = [root];
  while (queue.length > 0) {
    const { locks, dirs } = listDirectory(queue.pop());
    found.push(...locks);
    queue.push(...dirs);
  }
  return found.sort();
}

/**
 * Whether a package is queried, listed, or refused.
 *
 * A source that names a registry but is not crates.io cannot be classified, so
 * it stops the scan. Checking here, before deduplication, is what stops a git
 * entry with the same name and version from hiding the registry entry and
 * leaving it out of both the query and the unscanned list.
 */
function classifySource(pkg) {
  if (isCratesIoSource(pkg.source)) return "crates";
  if (/^(registry|sparse)\+/.test(pkg.source ?? "")) {
    throw new Error(
      `unrecognized registry source on ${pkg.name}@${pkg.version} (${pkg.source})`,
    );
  }
  return "unscanned";
}

/**
 * The crates.io packages to query, deduplicated across lockfiles, plus the
 * packages that cannot be queried.
 */
export function collectCrates(lockfiles) {
  const crates = new Map();
  const unscanned = new Map();
  for (const { file, packages } of lockfiles) {
    for (const pkg of packages) {
      const key = `${pkg.name}@${pkg.version}`;
      if (classifySource(pkg) === "unscanned") {
        if (!unscanned.has(key)) {
          unscanned.set(key, { key, source: pkg.source ?? null, file });
        }
        continue;
      }
      if (!crates.has(key)) {
        crates.set(key, {
          key,
          name: pkg.name,
          version: pkg.version,
          files: [],
        });
      }
      crates.get(key).files.push(file);
    }
  }
  return {
    crates: [...crates.values()].sort(byKey),
    unscanned: [...unscanned.values()].sort(byKey),
  };
}

/** Raised when OSV cannot answer, so the caller fails closed instead of clean. */
export class OsvUnreachable extends Error {}

/**
 * Posts one page of queries, and returns the parsed body.
 *
 * @param {typeof fetch} fetchImpl
 * @param {string} endpoint
 * @param {Array<Record<string, unknown>>} queries
 */
async function postBatch(fetchImpl, endpoint, queries) {
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ queries }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new OsvUnreachable(`OSV query failed: ${error.message}`);
  }
  if (!response.ok) {
    throw new OsvUnreachable(`OSV returned HTTP ${response.status}`);
  }
  // A 200 with a truncated or non-JSON body is OSV failing to answer, not an
  // answer. Reading it as a finding would report a vulnerability that is not
  // there and bury the real cause, so it fails as unreachable instead.
  try {
    return await response.json();
  } catch (error) {
    throw new OsvUnreachable(`OSV answered unreadable JSON: ${error.message}`);
  }
}

const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPageToken = (value) =>
  value === undefined || (typeof value === "string" && value !== "");

/**
 * The validated results for one page, one per query, in query order.
 *
 * Every shape OSV documents is checked, because a result read as empty is a
 * vulnerability reported as absent. A short array would leave the queries past
 * its end unchecked, a non-object result has no `vulns` at all, and an advisory
 * with no id cannot be reported or suppressed.
 *
 * @param {unknown} json
 * @param {Array<Record<string, unknown>>} queries
 */
function readResults(json, queries) {
  const results =
    isRecord(json) && Array.isArray(json.results) ? json.results : [];
  if (results.length !== queries.length) {
    throw new OsvUnreachable(
      `OSV answered ${results.length} of ${queries.length} queries`,
    );
  }
  results.forEach((result, index) => {
    const label = `${queries[index].package.name}@${queries[index].version}`;
    if (!isRecord(result)) {
      throw new OsvUnreachable(`OSV answered a non-object result for ${label}`);
    }
    if (result.vulns !== undefined && !Array.isArray(result.vulns)) {
      throw new OsvUnreachable(`OSV answered a non-list vulns for ${label}`);
    }
    for (const vuln of result.vulns ?? []) {
      if (!isRecord(vuln) || typeof vuln.id !== "string" || vuln.id === "") {
        throw new OsvUnreachable(
          `OSV answered an advisory without an id for ${label}`,
        );
      }
    }
    // A token that is present but unreadable would end the scan at this page.
    if (!isPageToken(result.next_page_token)) {
      throw new OsvUnreachable(
        `OSV answered a non-string next_page_token for ${label}`,
      );
    }
  });
  return results;
}

/**
 * Every advisory OSV carries for the resolved crates.
 *
 * A batch answer is paginated when one query returns more than a thousand
 * advisories or the batch returns more than three thousand. The documented
 * continuation is a new batch holding only the queries that returned a
 * `next_page_token`, each carrying its token, so a single request per batch
 * would report a page as the whole answer.
 *
 * @param {Array<{name: string, version: string}>} crates
 * @param {{fetchImpl?: typeof fetch, endpoint?: string}} [options]
 * @returns {Promise<Array<{name: string, version: string, id: string, summary: string}>>}
 */
export async function queryOsv(
  crates,
  { fetchImpl = fetch, endpoint = OSV_BATCH_ENDPOINT } = {},
) {
  const findings = [];
  for (let start = 0; start < crates.length; start += BATCH_SIZE) {
    const batch = crates.slice(start, start + BATCH_SIZE);
    let queries = batch.map((crate) => ({
      package: { name: crate.name, ecosystem: ECOSYSTEM },
      version: crate.version,
    }));
    let page = 0;
    while (queries.length > 0) {
      page += 1;
      if (page > MAX_PAGES) {
        throw new OsvUnreachable(
          `OSV paginated past ${MAX_PAGES} pages without finishing`,
        );
      }
      const results = readResults(
        await postBatch(fetchImpl, endpoint, queries),
        queries,
      );
      const next = [];
      results.forEach((result, index) => {
        const name = queries[index].package.name;
        const version = queries[index].version;
        for (const vuln of result.vulns ?? []) {
          findings.push({
            name,
            version,
            id: vuln.id,
            summary: vuln.summary ?? "",
          });
        }
        if (result.next_page_token) {
          next.push({ ...queries[index], page_token: result.next_page_token });
        }
      });
      queries = next;
    }
  }
  return findings;
}

/**
 * Splits head findings into the advisories the base already carried, the ones it
 * did not, and the ones it no longer carries.
 */
export function compareFindings(head, base) {
  const baseKeys = new Set(base.map(keyOf));
  const headKeys = new Set(head.map(keyOf));
  return {
    introduced: head.filter((finding) => !baseKeys.has(keyOf(finding))),
    inherited: head.filter((finding) => baseKeys.has(keyOf(finding))),
    fixed: base.filter((finding) => !headKeys.has(keyOf(finding))),
  };
}

const isoDate = (date) => date.toISOString().slice(0, 10);

/**
 * Splits the findings into open and suppressed, and reports every suppression
 * that is malformed, expired, or matches nothing.
 *
 * @param {Array<{name: string, version: string, id: string}>} findings
 * @param {Array<object>} suppressions
 * @param {Date} [today]
 */
/**
 * A `YYYY-MM-DD` string naming a date that exists. A shape check alone accepts
 * `2099-99-99`, which then compares as later than any real expiry and keeps a
 * suppression alive forever.
 */
function isRealDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

/** Why an entry cannot be honoured, or null when it is usable. */
function suppressionProblem(entry, todayIso) {
  const label = `${entry.id ?? "<no id>"} ${entry.package ?? "<no package>"}`;
  if (!entry.id || !entry.package) {
    return `${label}: every suppression needs an id and a package`;
  }
  if (typeof entry.reason !== "string" || entry.reason.trim() === "") {
    return `${label}: every suppression needs a reason`;
  }
  if (typeof entry.version !== "string" || entry.version.trim() === "") {
    return `${label}: every suppression needs the exact version it covers, so an upgrade reopens the advisory`;
  }
  if (!isRealDate(entry.expires)) {
    return `${label}: expires must be a real YYYY-MM-DD date, got ${JSON.stringify(entry.expires)}`;
  }
  if (entry.expires < todayIso) {
    return `${label}: suppression expired on ${entry.expires}`;
  }
  return null;
}

export function applySuppressions(findings, suppressions, today = new Date()) {
  const errors = [];
  const active = new Map();
  const todayIso = isoDate(today);
  for (const entry of suppressions) {
    const problem = suppressionProblem(entry, todayIso);
    if (problem) errors.push(problem);
    else active.set(suppressionKey(entry), entry);
  }

  const open = [];
  const suppressed = [];
  const used = new Set();
  for (const finding of findings) {
    const key = suppressionKey(finding);
    if (active.has(key)) {
      used.add(key);
      suppressed.push(finding);
      continue;
    }
    open.push(finding);
  }
  for (const [key, entry] of active) {
    if (!used.has(key)) {
      errors.push(
        `${entry.id} ${entry.package}@${entry.version}: suppression matches no finding; delete it`,
      );
    }
  }
  return { open, suppressed, errors };
}

function readSuppressions(file) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${file} is not valid JSON`);
  }
  const suppressions = parsed?.suppressions;
  if (!Array.isArray(suppressions)) {
    throw new Error(`${file} must carry a "suppressions" array`);
  }
  return suppressions;
}

// One line per advisory, deduplicated: two lockfiles can resolve the same crate
// twice at different versions and the reader needs the package, not a repeat.
const dedupe = (findings) => {
  const unique = new Map();
  for (const finding of findings) {
    const key = suppressionKey(finding);
    if (!unique.has(key)) unique.set(key, finding);
  }
  return [...unique.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
};

const describe = (finding) =>
  `${finding.name}@${finding.version} ${finding.id}${
    finding.summary ? ` (${finding.summary})` : ""
  }`;

function readLockfileSet(root) {
  const lockfiles = discoverLockfiles(root);
  if (lockfiles.length === 0) {
    throw new Error(`no Cargo.lock under ${root}`);
  }
  const parsed = lockfiles.map((file) => ({
    file: path.relative(root, file).split(path.sep).join(path.posix.sep),
    packages: parseCargoLock(readFileSync(file, "utf8")),
  }));
  const unparsed = parsed.filter((entry) => entry.packages.length === 0);
  if (unparsed.length > 0) {
    throw new Error(
      `no packages read from ${unparsed.map((entry) => entry.file).join(", ")}`,
    );
  }
  const { crates, unscanned } = collectCrates(parsed);
  return { lockfiles, crates, unscanned };
}

function writeSummary(lines) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  try {
    appendFileSync(file, `${lines.join("\n")}\n`);
  } catch {
    // A summary is a convenience; the log already carries the finding.
  }
}

/** Parses the flags. A flag with no value is a broken invocation, not a default. */
function parseArgs(argv) {
  const flag = (name) => {
    const index = argv.indexOf(name);
    if (index === -1) return null;
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      console.error(`rust-advisories: ${name} needs a path`);
      process.exit(2);
    }
    return path.resolve(value);
  };
  const root =
    flag("--root") ?? path.resolve(process.env.REPO_ROOT ?? process.cwd());
  return {
    root,
    baseRoot: flag("--base"),
    suppressionFile:
      flag("--suppressions") ?? path.join(root, SUPPRESSION_FILE),
    report: argv.includes("--report"),
  };
}

/** Runs a reader that exits 2 with its message rather than a stack trace. */
function readOrExit(read) {
  try {
    return read();
  } catch (error) {
    console.error(`rust-advisories: ${error.message}`);
    process.exit(2);
  }
}

/** Queries OSV, exiting 3 when the scan could not run at all. */
async function queryOrExit(crates, endpoint) {
  try {
    return await queryOsv(crates, { endpoint });
  } catch (error) {
    if (!(error instanceof OsvUnreachable)) throw error;
    console.error(`rust-advisories: ${error.message}; the scan did not run`);
    process.exit(3);
  }
}

function describeCounts(head, findings, compared) {
  const counts = [
    head.crates.length === 0
      ? `no crates.io package across ${head.lockfiles.length} lockfiles`
      : `${head.crates.length} crates across ${head.lockfiles.length} lockfiles`,
    `${dedupe(findings).length} advisory-covered package(s)`,
  ];
  if (compared) {
    counts.push(`${dedupe(compared.introduced).length} introduced`);
    counts.push(`${dedupe(compared.fixed).length} fixed by this change`);
  }
  if (head.unscanned.length > 0) {
    counts.push(`${head.unscanned.length} non-registry package(s) not in OSV`);
  }
  return counts;
}

function printSuppressed(suppressed) {
  if (suppressed.length === 0) return;
  console.log(
    `rust-advisories: ${dedupe(suppressed).length} finding(s) suppressed by a reviewed exception:`,
  );
  for (const finding of dedupe(suppressed))
    console.log(`  ${describe(finding)}`);
}

function printUnscanned(unscanned) {
  if (unscanned.length === 0) return;
  console.log(
    `rust-advisories: ${unscanned.length} non-registry package(s) not in OSV: ${unscanned
      .map((entry) => entry.key)
      .join(", ")}`,
  );
}

/** The scheduled run's full inventory, in the log and the job summary. */
function printInventory(open, counts) {
  const inventory = dedupe(open);
  console.log(`rust-advisories: full inventory, ${counts.join(", ")}`);
  for (const finding of inventory) {
    console.log(`  ::warning title=Rust advisory::${describe(finding)}`);
  }
  if (inventory.length === 0) return;
  writeSummary([
    "### Rust advisory inventory",
    "",
    `${inventory.length} package(s) are covered by an OSV advisory at their resolved version.`,
    "This run reports them; the pull-request check blocks a new one.",
    "",
    "| Package | Advisory |",
    "| --- | --- |",
    ...inventory.map(
      (finding) => `| \`${finding.name}@${finding.version}\` | ${finding.id} |`,
    ),
  ]);
}

function fail(gate, compared, errors) {
  if (gate.length > 0) {
    const unique = dedupe(gate);
    console.error(
      compared
        ? `rust-advisories: ${unique.length} advisory finding(s) this change introduces:`
        : `rust-advisories: ${unique.length} advisory finding(s):`,
    );
    for (const finding of unique) console.error(`  ${describe(finding)}`);
    if (compared) {
      console.error(
        "  Fix the dependency, or record a reviewed exception in scripts/ci/rust-advisory-suppressions.json.",
      );
    }
  }
  if (errors.length > 0) {
    console.error(`rust-advisories: ${errors.length} suppression problem(s):`);
    for (const line of errors) console.error(`  ${line}`);
  }
  process.exit(1);
}

async function main() {
  const options = parseArgs(process.argv);
  const head = readOrExit(() => readLockfileSet(options.root));
  const base = options.baseRoot
    ? readOrExit(() => readLockfileSet(options.baseRoot))
    : null;
  const suppressions = readOrExit(() =>
    readSuppressions(options.suppressionFile),
  );

  const endpoint = process.env.OSV_ENDPOINT || OSV_BATCH_ENDPOINT;
  const headFindings = await queryOrExit(head.crates, endpoint);
  const baseFindings = base ? await queryOrExit(base.crates, endpoint) : [];

  const { open, suppressed, errors } = applySuppressions(
    headFindings,
    suppressions,
  );
  const compared = base ? compareFindings(headFindings, baseFindings) : null;
  // Version-scoped, so suppressing one resolved version cannot hide an advisory
  // on another version of the same crate.
  const suppressedKeys = new Set(suppressed.map(suppressionKey));
  const gate = (compared ? compared.introduced : headFindings).filter(
    (finding) => !suppressedKeys.has(suppressionKey(finding)),
  );
  const counts = describeCounts(head, headFindings, compared);

  printSuppressed(suppressed);
  printUnscanned(head.unscanned);
  if (options.report) printInventory(open, counts);

  // A report run is monitoring: it lists the inventory and only fails when the
  // scanner itself is wrong. The pull-request run is the blocking gate.
  if (errors.length > 0 || (!options.report && gate.length > 0)) {
    fail(options.report ? [] : gate, compared, errors);
  }
  if (options.report) process.exit(0);
  console.log(`rust-advisories: ok, ${counts.join(", ")}`);
}

await runIfDirect(import.meta.url, process.argv[1], main);
