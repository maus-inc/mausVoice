// Parses pnpm-lock.yaml package versions, checks the simple semver ranges the
// overrides use, and holds the two scan helpers the checks share so the logic
// lives in one place. No dependency: the ranges are `>=X <Y`, `<X`, `=X` forms.
import { readFileSync } from "node:fs";

export function parseLockfile(text) {
  const versions = new Map();
  const re = /^\s{2,}'?(@?[^@\s']+)@(\d[^:'\s(]*)'?:/gm;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1];
    if (!versions.has(name)) versions.set(name, new Set());
    versions.get(name).add(m[2]);
  }
  return versions;
}

const OPS = {
  ">=": (c) => c >= 0,
  "<=": (c) => c <= 0,
  ">": (c) => c > 0,
  "<": (c) => c < 0,
  "=": (c) => c === 0,
};

function parseVer(v) {
  const p = v.split(".").map((n) => Number.parseInt(n, 10));
  return [p[0] || 0, p[1] || 0, p[2] || 0];
}

function cmp(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function matchesComparator(version, part) {
  const m = part.match(/^(>=|<=|>|<|=)?(\d+(?:\.\d+){0,2})$/);
  if (!m) return true;
  return OPS[m[1] || "="](cmp(version, parseVer(m[2])));
}

// Expands a `^` or `~` token into its `>=x <y` comparators and passes a plain
// comparator through. An unsupported token throws, so a range the guard cannot
// read fails loudly instead of silently matching every version.
function expandToken(token) {
  const caret = token.match(/^\^(\d+(?:\.\d+){0,2})$/);
  if (caret) {
    const parts = caret[1].split(".").length;
    const [major, minor, patch] = parseVer(caret[1]);
    const upper =
      major > 0 || parts === 1
        ? [major + 1, 0, 0]
        : minor > 0 || parts === 2
          ? [0, minor + 1, 0]
          : [0, 0, patch + 1];
    return [`>=${caret[1]}`, `<${upper.join(".")}`];
  }
  const tilde = token.match(/^~(\d+(?:\.\d+){0,2})$/);
  if (tilde) {
    const [major, minor] = parseVer(tilde[1]);
    const upper = tilde[1].includes(".")
      ? [major, minor + 1, 0]
      : [major + 1, 0, 0];
    return [`>=${tilde[1]}`, `<${upper.join(".")}`];
  }
  if (/^(>=|<=|>|<|=)?\d+(?:\.\d+){0,2}$/.test(token)) return [token];
  throw new Error(`unsupported range token: ${token}`);
}

// True when `version` satisfies any `||` alternative and every comparator in
// it. `^`, `~` and `||` are supported; anything else throws rather than
// silently matching.
export function satisfies(version, range) {
  if (!range || range === "*") return true;
  const v = parseVer(version);
  return range
    .trim()
    .split(/\s*\|\|\s*/)
    .some((alt) =>
      alt
        .trim()
        .split(/\s+/)
        .every((part) =>
          expandToken(part).every((c) => matchesComparator(v, c)),
        ),
    );
}

export function packageOf(key) {
  if (key.startsWith("@")) {
    const i = key.indexOf("@", 1);
    return i === -1 ? key : key.slice(0, i);
  }
  const i = key.indexOf("@");
  return i === -1 ? key : key.slice(0, i);
}

export function selectorOf(key) {
  const name = packageOf(key);
  return key.length > name.length ? key.slice(name.length + 1) : "*";
}

function splitVersion(v) {
  const noBuild = v.split("+")[0];
  const i = noBuild.indexOf("-");
  return i === -1 ? [noBuild, ""] : [noBuild.slice(0, i), noBuild.slice(i + 1)];
}

function compareNumeric(x, y) {
  const xs = x.replace(/^0+(?=\d)/, "");
  const ys = y.replace(/^0+(?=\d)/, "");
  if (xs.length !== ys.length) return xs.length - ys.length;
  if (xs === ys) return 0;
  return xs < ys ? -1 : 1;
}

function compareIdentifier(x, y) {
  const xn = /^\d+$/.test(x);
  const yn = /^\d+$/.test(y);
  if (xn && yn) return compareNumeric(x, y);
  if (xn !== yn) return xn ? -1 : 1;
  if (x === y) return 0;
  return x < y ? -1 : 1;
}

function comparePrerelease(aPre, bPre) {
  if (aPre === bPre) return 0;
  if (aPre === "") return 1;
  if (bPre === "") return -1;
  const ai = aPre.split(".");
  const bi = bPre.split(".");
  for (let k = 0; k < Math.max(ai.length, bi.length); k += 1) {
    if (k >= ai.length) return -1;
    if (k >= bi.length) return 1;
    const d = compareIdentifier(ai[k], bi[k]);
    if (d !== 0) return d;
  }
  return 0;
}

function compareSemver(a, b) {
  const [aCore, aPre] = splitVersion(a);
  const [bCore, bPre] = splitVersion(b);
  const core = cmp(parseVer(aCore), parseVer(bCore));
  return core !== 0 ? core : comparePrerelease(aPre, bPre);
}

function maxVersion(versions) {
  return [...versions].sort(compareSemver).at(-1);
}

function inertReason(key, target, lock) {
  const name = packageOf(key);
  const resolved = lock.get(name);
  if (!resolved) return null;
  const selector = selectorOf(key);
  if ([...resolved].some((v) => satisfies(v, selector))) {
    return `${key}: resolved ${name} version still matches the selector`;
  }
  if (![...resolved].some((v) => satisfies(v, target))) {
    return `${key}: no resolved ${name} version matches the target ${target}`;
  }
  return null;
}

// Returns one message per override that no longer guards anything.
export function findInertOverrides(overrides, lock, exempt) {
  return Object.entries(overrides)
    .filter(([key]) => !exempt.has(packageOf(key)))
    .map(([key, target]) => inertReason(key, target, lock))
    .filter(Boolean);
}

function carriesAdvisory(name, version, advisories) {
  return advisories.some(
    (a) => a.module_name === name && satisfies(version, a.vulnerable_versions),
  );
}

function isDowngrade(baseMax, headMax) {
  return (
    Boolean(baseMax) && Boolean(headMax) && compareSemver(headMax, baseMax) < 0
  );
}

// One message when `name` moved to a lower version an advisory still covers.
export function downgradeReason(name, baseVersions, headVersions, advisories) {
  const baseMax = maxVersion(baseVersions);
  const headMax = maxVersion(headVersions);
  if (!isDowngrade(baseMax, headMax)) return null;
  if (!carriesAdvisory(name, baseMax, advisories)) return null;
  return `${name}: ${baseMax} -> ${headMax}`;
}

// Returns one message per advisory-carrying downgrade between two lockfiles.
export function findDowngrades(base, head, advisories) {
  const found = [];
  for (const [name, baseVersions] of base) {
    const headVersions = head.get(name);
    if (!headVersions) continue;
    const reason = downgradeReason(
      name,
      baseVersions,
      headVersions,
      advisories,
    );
    if (reason) found.push(reason);
  }
  return found;
}

export function readFileOrExit(path, label) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    console.error(`${label}: cannot read ${path}`);
    process.exit(2);
  }
}

export function reportViolations(label, violations) {
  if (violations.length === 0) return;
  console.error(`${label}: ${violations.length} finding(s):`);
  for (const line of violations) console.error(`  ${line}`);
  process.exit(1);
}
