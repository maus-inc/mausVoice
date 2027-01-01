import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

// A desktop workflow that drops a compile-affecting path from its `paths`
// filter skips exactly the changes it exists to check. Nothing compared the
// trigger lists against the set that affects compilation, so a missing glob
// read as a deliberate narrow trigger. This guard names the required set and
// proves the check discriminates with a negative fixture.

const WORKFLOW = ".github/workflows/lint-desktop.yml";

// Paths that change what the desktop app compiles. A trigger that omits any of
// these runs green on a change it never built.
const REQUIRED_COMPILE_PATHS = [
  "apps/desktop/**",
  "packages/**",
  "patches/**",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "turbo.json",
  ".nvmrc",
];

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  );

const onBlockOf = (workflow) => {
  const on = /^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(workflow);
  assert.ok(on, "workflow has no on: block");
  return on[1];
};

// The quoted path globs under each event's `paths:` list, keyed by event name.
const EVENT_HEADER = /^ {2}([a-z_]+):\s*$/;
const PATHS_HEADER = /^(\s+)paths:\s*$/;
const PATH_ITEM = /^(\s+)- "([^"]*)"\s*$/;
const SIBLING_KEY = /^(\s+)[a-z_]+:/;

// What one line of the `on:` block means to the reader below.
const onLine = (line) => {
  const header = EVENT_HEADER.exec(line);
  if (header) return { kind: "event", event: header[1] };
  const paths = PATHS_HEADER.exec(line);
  if (paths) return { kind: "paths", indent: paths[1].length };
  const item = PATH_ITEM.exec(line);
  if (item) return { kind: "item", indent: item[1].length, value: item[2] };
  const sibling = SIBLING_KEY.exec(line);
  if (sibling) return { kind: "sibling", indent: sibling[1].length };
  return { kind: "other" };
};

/** Whether a parsed line is an item of the list opened at `pathsIndent`. */
const isListItem = (parsed, pathsIndent) =>
  parsed.kind === "item" && parsed.indent > pathsIndent;

/** Whether a parsed line is a sibling key at the list's own indent, ending it. */
const endsList = (parsed, pathsIndent) =>
  parsed.kind === "sibling" && parsed.indent <= pathsIndent;

/** Record one path under its event, ignoring a list that opens before any event. */
const pushPath = (events, event, value) => {
  if (!event) return;
  (events[event] ??= []).push(value);
};

const pathsByEvent = (workflow) => {
  const events = {};
  let event = null;
  // Indent of the `paths:` key being read, or -1 when no list is open.
  let pathsIndent = -1;
  for (const line of onBlockOf(workflow).split("\n")) {
    const parsed = onLine(line);
    if (parsed.kind === "event") {
      event = parsed.event;
      pathsIndent = -1;
      continue;
    }
    if (parsed.kind === "paths") {
      pathsIndent = parsed.indent;
      continue;
    }
    if (pathsIndent < 0) continue;
    if (isListItem(parsed, pathsIndent)) {
      pushPath(events, event, parsed.value);
      continue;
    }
    // A sibling key at the list's own indent ends the list, so a later
    // `branches:` entry is not read as a path.
    if (endsList(parsed, pathsIndent)) pathsIndent = -1;
  }
  return events;
};

// Ordered evaluation, so a later `!pattern` re-excludes an earlier match.
const includesPath = (paths, required) => {
  let included = false;
  for (const pattern of paths) {
    if (pattern === `!${required}`) included = false;
    else if (pattern === required) included = true;
  }
  return included;
};

const missingCompilePaths = (paths) =>
  REQUIRED_COMPILE_PATHS.filter((required) => !includesPath(paths, required));

for (const event of ["push", "pull_request"]) {
  describe(`${WORKFLOW} ${event} trigger`, () => {
    it("covers every compile-affecting path", () => {
      const paths = pathsByEvent(read(WORKFLOW))[event] ?? [];
      assert.deepEqual(
        missingCompilePaths(paths),
        [],
        `${WORKFLOW} ${event} trigger omits a compile-affecting path`,
      );
    });
  });
}

describe("compile-path guard negative fixture", () => {
  it("flags a filter that drops a compile-affecting path", () => {
    // Proves the assertion above fails for a real omission, so a green run
    // means the trigger is covered rather than the guard being toothless.
    const incomplete = REQUIRED_COMPILE_PATHS.filter(
      (path) => path !== "packages/**",
    );
    assert.deepEqual(missingCompilePaths(incomplete), ["packages/**"]);
  });

  it("passes a filter that lists every required path", () => {
    assert.deepEqual(missingCompilePaths(REQUIRED_COMPILE_PATHS), []);
  });

  it("reads a later negation as excluding the path it names", () => {
    // The parser handles a `!pattern` that re-excludes an earlier match, and
    // nothing exercised it. Without that fixture a broken negation would read
    // as "excluded", which is the safe direction, so the guard would pass while
    // the check it performs no longer meant anything.
    const paths = [...REQUIRED_COMPILE_PATHS, "!packages/**"];
    assert.deepEqual(missingCompilePaths(paths), ["packages/**"]);
    assert.equal(
      includesPath(["packages/**", "!packages/**"], "packages/**"),
      false,
    );
  });
});
