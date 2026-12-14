// Parses pnpm-lock.yaml package versions and checks the simple semver ranges
// the overrides use. No dependency: the ranges are `>=X <Y`, `<X`, `=X` forms.
export function parseLockfile(text) {
  const versions = new Map();
  const re = /^\s{2,}'?(@?[^@\s']+)@(\d[^:'\s(]*)'?:/gm;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1];
    const ver = m[2];
    if (!versions.has(name)) versions.set(name, new Set());
    versions.get(name).add(ver);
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

// Returns true when `version` satisfies every supported comparator in `range`.
// Tokens it does not understand (^, ~, ||, x) are ignored rather than guessed.
export function satisfies(version, range) {
  if (!range || range === "*") return true;
  const v = parseVer(version);
  for (const part of range.trim().split(/\s+/)) {
    const m = part.match(/^(>=|<=|>|<|=)?(\d+(?:\.\d+){0,2})$/);
    if (!m) continue;
    const op = m[1] || "=";
    if (!OPS[op](cmp(v, parseVer(m[2])))) return false;
  }
  return true;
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
