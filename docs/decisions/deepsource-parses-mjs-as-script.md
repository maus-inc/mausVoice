# The DeepSource JavaScript analyzer cannot read `.mjs`, and the repository config does not reach it

Date: 2027-01-01
Status: accepted

## Context

DeepSource raises JS-0833, "Parsing error: 'import' and 'export' may appear only
with 'sourceType: module'", on every `.mjs` file that imports anything, and the
check fails on every pull request that touches one. Five experiments on pull
request #595 established where the failure lives.

1. `.deepsource.toml` sets `module_system = "es-modules"`, the option the
   DeepSource documentation names for this. The errors persisted.
2. The ESM `.js` files in the same directories
   (`apps/desktop/webdriver/wdio.conf.js`, `driver-paths.js`) parsed clean, so
   the extension decides and not the code.
3. Listing the scripts in `apps/desktop/webdriver/tsconfig.json` with `allowJs`
   changed nothing, so project membership is not the cause.
4. An `[[overrides]]` entry that disables the JavaScript analyzer for `**/*.mjs`
   changed nothing, so the parse error is raised before path overrides apply.
5. A top-level `exclude_patterns = ["**/*.mjs"]` changed nothing, so the
   analyzer's parse step runs before any exclusion or override this file can
   express. That bounds the conclusion to the settings tested here. A setting
   that reaches the run configuration could still work.

The run configuration explains the fifth result. The JavaScript run for
`c1c198d6` reported `module_system: commonjs`, `style_guide: airbnb` and the
default `test_patterns`, and the string "es-modules" appeared nowhere in it.
None of those values come from this repository's `.deepsource.toml`. DeepSource
is analysing the repository with its own dashboard configuration, so edits to the
file have no effect on the result.

## Decision

The repository keeps `.deepsource.toml` with the setting it wants,
`module_system = "es-modules"`, and states at the top of the file that DeepSource
does not apply it. The real fix is a dashboard change in Settings > Code Review
for the JavaScript analyzer, which needs an account with access to
app.deepsource.com, or marking the five JS-0833 issues ignored there.

The rejected options were a repo-wide rename of `.mjs` to `.js`, which the root
package type forbids because `package.json` declares no `type`, and further
exclusion and override edits, which the fifth experiment rules out.

## Consequences

`DeepSource: JavaScript` stays red on a pull request that touches a `.mjs` file
until somebody changes the dashboard. The failure is five parse errors and no
code findings, so no finding is hidden behind it.

Nothing else is switched off. The other DeepSource analyzers, Secrets among
them, keep running, and `.deepsource.toml` only disables the JavaScript analyzer
for the vendor bundles and the locked skill trees. The repository's own gates
cover part of the same surface and not all of it: `pnpm run lint` and
`format:check` read the `.mjs` files, `node --test scripts/ci/*.test.mjs` runs the
CI guard tests, and `test:unit` covers the webdriver scripts. No local gate
reports JS-0833 itself.

## Correction, 2027-01-02

The paragraph above originally called this a red required check. It is not one,
and that changes what the red result costs.

The `Protect integration branches` ruleset (29369366) lists five required status
contexts, which reading its `required_status_checks` rule returns as `Gitleaks
updater-key scan`, `Changed-code audit`, `Review dependency changes`, `Full-diff
coding standards review` and `Body and visual evidence`. No DeepSource run is
among them. The red JavaScript result does not block a merge, so the dashboard
change is hygiene rather than a gate, and nobody should treat the pull request as
waiting on it.

Two measurements taken the same day on head `5f75c1c5` explain the count of five
when the repository holds 158 first-party `.mjs` files that use `import` or
`export`. DeepSource reads the commits in the push, and the range
`492a0398..5f75c1c5` touches exactly five `.mjs` files:
`apps/desktop/scripts/overlay-discovery.mjs`,
`apps/desktop/scripts/overlay-discovery.test.mjs`,
`apps/preview/scripts/write-specs.mjs`, `scripts/ci/fallow.test.mjs` and
`scripts/ci/lefthook.test.mjs`. The five errors match the five changed files one
for one, which is the strongest support yet for the conclusion that the extension
decides the parse mode and the analyzer's own module setting is the only lever.

Do not spend a push on `.deepsource.toml` again: measure the run configuration
first and check whether the values in it come from this repository.
