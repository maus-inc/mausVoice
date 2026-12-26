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
const pathsByEvent = (workflow) => {
  const events = {};
  let event = null;
  let inPaths = false;
  let pathsIndent = -1;
  for (const line of onBlockOf(workflow).split("\n")) {
    const eventHeader = /^ {2}([a-z_]+):\s*$/.exec(line);
    if (eventHeader) {
      event = eventHeader[1];
      inPaths = false;
      continue;
    }
    const pathsHeader = /^(\s+)paths:\s*$/.exec(line);
    if (pathsHeader) {
      inPaths = true;
      pathsIndent = pathsHeader[1].length;
      continue;
    }
    if (inPaths) {
      const item = /^(\s+)- "([^"]*)"\s*$/.exec(line);
      if (item && item[1].length > pathsIndent) {
        if (event) (events[event] ??= []).push(item[2]);
        continue;
      }
      // A sibling key at the list's own indent ends the list, so a later
      // `branches:` entry is not read as a path.
      const sibling = /^(\s+)[a-z_]+:/.exec(line);
      if (sibling && sibling[1].length <= pathsIndent) inPaths = false;
    }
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
});
