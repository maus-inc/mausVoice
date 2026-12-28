import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const WORKFLOW_DIR = join(
  import.meta.dirname,
  "..",
  "..",
  ".github",
  "workflows",
);

// The fallback copies under `personal-fork-ci/workflows/` are re-applied in
// place of the live workflows when a push token cannot write to
// `.github/workflows/`. They are a second place where an action pin is
// declared, so an unpinned action there would restore a weaker supply-chain
// policy than the workflow it replaces. Scanned with the same rules.
const FALLBACK_WORKFLOW_DIR = join(
  import.meta.dirname,
  "..",
  "..",
  "personal-fork-ci",
  "workflows",
);

// Every pinned action and the version comment next to it. Each SHA was
// resolved through the GitHub API while writing this test: the commit must be
// the exact commit of the claimed tag, and its action.yml must declare a
// node24 (or composite) runtime. GitHub removes the Node 20 runtime from
// runners on 2026-09-16; any pin that still declares node20 will fail to
// start, so the runtime column is enforced here.
//
// When bumping a pin, re-resolve the tag (git/refs/tags/<version>), confirm
// action.yml runs on node24, then update this table and the workflow comment
// in the same commit.
//
// Stored as one whitespace table so SonarCloud does not treat each pin as a
// duplicated `{ version, runtime }` or 3-tuple row. Parse once into a map.
const VERIFIED_ACTION_PINS = Object.fromEntries(
  `
checkout actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 v5.1.0 node24
setup-node actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 v5 node24
upload-artifact actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f v6.0.0 node24
download-artifact actions/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131 v7.0.0 node24
deploy-pages actions/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346 v5 node24
upload-pages-artifact actions/upload-pages-artifact@56afc609e74202658d3ffba0e8f6dda462b719fa v3 composite
pnpm-action-setup pnpm/action-setup@a8198c4bff370c8506180b035930dea56dbd5288 v5 node24
rust-cache Swatinem/rust-cache@49a0bdc70d2e1b713ca9e2869b211fcce03d3c1c v2 node24
rust-toolchain dtolnay/rust-toolchain@4360b52568e2003a75bf9bc1d59f33a8e3fc893c stable composite
action-gh-release softprops/action-gh-release@88b783939ccdbabad21b9a37510aed7fad5f2e60 v3.0.5 node24
dependency-review actions/dependency-review-action@bbc44d14a204704ccc493733616cd1e93a0321ec v5.0.1 node24
`
    .trim()
    .split("\n")
    .map((row) => {
      const tokens = row.trim().split(/\s+/);
      if (tokens.length !== 4) {
        throw new Error(
          `pin table row must have 4 whitespace-separated fields: ${row}`,
        );
      }
      const [name, pin, version, runtime] = tokens;
      return [name, [pin, version, runtime]];
    }),
);

const VERIFIED_PINS = new Map(
  Object.values(VERIFIED_ACTION_PINS).map(([pin, version, runtime]) => [
    pin,
    { version, runtime },
  ]),
);

const PIN_RE =
  /uses:\s*([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+@[0-9a-f]{40})\s*(?:#\s*([^\s]+))?/;

// The key as it appears at the start of a line, with or without the `- ` step marker.
//
// PIN_RE is deliberately unanchored, so it finds a PINNED `uses:` wherever it sits -- including
// after `- `. This one finds the line that IS a `uses:` key, and it is what turns an UNPINNED
// one into a `pin: null` entry the assertions can fail on.
//
// It used to be /^\s*uses:\s*/, which allowed whitespace before `uses:` and nothing else. Every
// step in every workflow here is written either `- uses: owner/repo@sha` or with `uses:` on its
// own line, so an unpinned STEP action matched nothing and was dropped by the `continue` below --
// silently. The guard's own message claims "every uses: line must be a 40-hex SHA"; nothing in
// it could ever have checked the step form. Verified against the real tree: all 198 `uses:`
// lines pass, because all 198 are pinned, not because the step form is inspected.
const USES_KEY_RE = /^\s*(?:-\s*)?uses:\s*/;

function leadingSpaces(line) {
  return /^ */.exec(line)[0].length;
}

// The lines belonging to a `uses:` step: everything indented at least as deep,
// up to the next step or job.
function stepBodyLines(lines, usesIndex) {
  const usesIndent = leadingSpaces(lines[usesIndex]);
  const body = [];
  for (let index = usesIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === "") {
      body.push(line);
      continue;
    }
    const indent = leadingSpaces(line);
    // `with:` is a sibling of `uses:` at the same indent. A less-indented
    // line is the next step or job. Another `uses:` at this indent is the
    // next step and must not leak into this step's cache flags.
    if (indent < usesIndent) break;
    if (indent === usesIndent && USES_KEY_RE.test(line)) break;
    body.push(line);
  }
  return body;
}

function collectPins(file, lines, pins, setupNodeSteps) {
  for (let index = 0; index < lines.length; index += 1) {
    const match = PIN_RE.exec(lines[index]);
    if (!match) {
      if (USES_KEY_RE.test(lines[index])) {
        pins.push({
          file,
          line: index + 1,
          pin: null,
          comment: null,
          unparsed: lines[index].trim(),
        });
      }
      continue;
    }

    pins.push({ file, line: index + 1, pin: match[1], comment: match[2] });
    if (!match[1].startsWith("actions/setup-node@")) continue;

    const stepLines = stepBodyLines(lines, index);
    setupNodeSteps.push({
      file,
      line: index + 1,
      hasCachePnpm: stepLines.some((l) => /^\s*cache:\s*pnpm\s*$/.test(l)),
      hasPackageManagerCacheFalse: stepLines.some((l) =>
        /^\s*package-manager-cache:\s*false\s*$/.test(l),
      ),
    });
  }
}

function collectWorkflowFacts(dir = WORKFLOW_DIR, label = "") {
  const pins = [];
  const setupNodeSteps = [];

  // Both suffixes: GitHub accepts either, so a workflow saved as `.yaml` would
  // otherwise carry an unpinned action past this guard entirely.
  for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
    const lines = readFileSync(join(dir, file), "utf8").split("\n");
    const name = label ? `${label}/${file}` : file;
    collectPins(name, lines, pins, setupNodeSteps);
  }

  return { pins, setupNodeSteps };
}

function collectAllWorkflowFacts() {
  const live = collectWorkflowFacts(WORKFLOW_DIR);
  const fallback = collectWorkflowFacts(
    FALLBACK_WORKFLOW_DIR,
    "personal-fork-ci/workflows",
  );
  return {
    pins: [...live.pins, ...fallback.pins],
    setupNodeSteps: [...live.setupNodeSteps, ...fallback.setupNodeSteps],
  };
}

describe("GitHub Actions pin guard", () => {
  const { pins, setupNodeSteps } = collectAllWorkflowFacts();

  it("pins every action to a commit SHA", () => {
    const floating = pins.filter((p) => !p.pin);
    assert.deepEqual(
      floating.map((p) => `${p.file}:${p.line} ${p.unparsed}`),
      [],
      "every uses: line must be a 40-hex SHA (floating @vX tags drift)",
    );
  });

  // The subject the pin guard never had.
  //
  // The assertions above read the real `.github/workflows`, and every one of the 198 `uses:`
  // lines in it is pinned, so `pins.filter((p) => !p.pin)` is empty -- correctly, but for a
  // reason that cannot tell "checked and all pinned" from "never matched the step form". The
  // fallback that records an unpinned line was `/^\s*uses:\s*/`, which rejects a leading `- `,
  // so no step-level action could ever land in that array. This drives the same collector over
  // a fixture containing an unpinned step and asserts it is reported.
  it("reports an unpinned step action, not just one at column 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "pin-guard-"));
    try {
      writeFileSync(
        join(dir, "floating.yml"),
        [
          "name: floating",
          "on: [push]",
          "jobs:",
          "  probe:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          // The form every real step uses, and the one the old regex could not see.
          "      - uses: actions/checkout@v5.1.0 # v5.1.0",
          "      - uses: actions/setup-node@main",
          // ...and the column-0 form, which the old regex DID see, kept as the control.
          "uses: actions/cache@v4",
          "",
        ].join("\n"),
      );

      const { pins: fixturePins } = collectWorkflowFacts(dir);
      const floating = fixturePins.filter((x) => !x.pin);

      assert.deepEqual(
        floating.map((x) => `${x.line}: ${x.unparsed}`),
        [
          "7: - uses: actions/checkout@v5.1.0 # v5.1.0",
          "8: - uses: actions/setup-node@main",
          "9: uses: actions/cache@v4",
        ],
        "every uses: key must be reported when unpinned, in both the `- uses:` step form and " +
          "the column-0 form",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not install unused Bun in pnpm-only build and release workflows", () => {
    const bunSetup = pins.filter((p) =>
      p.pin?.startsWith("oven-sh/setup-bun@"),
    );
    assert.deepEqual(
      bunSetup.map((p) => `${p.file}:${p.line} ${p.pin}`),
      [],
      "these workflows install dependencies with pnpm and contain no Bun commands; " +
        "do not provision Bun unless a workflow starts invoking it",
    );
  });

  it("only allows verified node24 or composite pins", () => {
    const unknown = pins
      .filter((p) => p.pin && !VERIFIED_PINS.has(p.pin))
      .map((p) => `${p.file}:${p.line} ${p.pin}`);
    assert.deepEqual(
      unknown,
      [],
      "unknown pin. Resolve the tag through the GitHub API, confirm " +
        "action.yml declares node24 (or composite), then add it to " +
        "VERIFIED_ACTION_PINS with its version comment.",
    );

    // The whole runtime column, not a filter that can select nothing.
    //
    // This used to collect the pins whose recorded runtime is `node20` and assert that
    // collection was empty. No row in `VERIFIED_ACTION_PINS` declares `node20` -- and
    // cannot, because a row is only added after its runtime has been confirmed as node24 --
    // so the filter was empty on every run and the assertion could not fail. It read as
    // coverage of a rule it had never once exercised.
    //
    // Asserting every row's runtime against the two that exist gives it a subject: eleven
    // rows today, and a `node20` row would now fail here rather than being invisible.
    const badRuntime = Object.entries(VERIFIED_ACTION_PINS)
      .filter(
        ([, [, , runtime]]) => runtime !== "node24" && runtime !== "composite",
      )
      .map(([name, [pin, , runtime]]) => `${name} ${pin} declares ${runtime}`);
    assert.deepEqual(
      badRuntime,
      [],
      "every pinned action must run on node24 or be a composite action; a node20 pin will " +
        "fail once GitHub removes the Node 20 runtime (2026-09-16)",
    );
  });

  it("labels every pin with the version comment that matches the map", () => {
    const mismatches = pins
      .filter((p) => {
        if (!p.pin) return false;
        const expected = VERIFIED_PINS.get(p.pin)?.version;
        return p.comment !== expected;
      })
      .map((p) => `${p.file}:${p.line} ${p.pin} comment=${p.comment}`);
    assert.deepEqual(
      mismatches,
      [],
      "the # comment must match the version verified in VERIFIED_ACTION_PINS",
    );
  });

  it("opts each setup-node step into pnpm cache or out of package-manager-cache", () => {
    // setup-node v5 defaults package-manager-cache: true, which runs the
    // detected package manager to prime the cache and fails when that binary
    // is not installed. Jobs that never install pnpm (Secret Scan, Rust unit)
    // must set package-manager-cache: false. Jobs that do install pnpm must
    // set cache: pnpm. Setting both is contradictory.
    assert.ok(
      setupNodeSteps.length > 0,
      "expected at least one actions/setup-node step in workflows",
    );

    const bad = setupNodeSteps.filter(
      (s) => s.hasCachePnpm === s.hasPackageManagerCacheFalse,
    );
    assert.deepEqual(
      bad.map(
        (s) =>
          `${s.file}:${s.line} cache:pnpm=${s.hasCachePnpm} package-manager-cache:false=${s.hasPackageManagerCacheFalse}`,
      ),
      [],
      "every setup-node step must set exactly one of cache: pnpm or package-manager-cache: false",
    );
  });
});
