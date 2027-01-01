# The DeepSource JavaScript analyzer cannot read `.mjs`, so the gate exempts the extension

Date: 2027-01-01
Status: accepted

## Context

DeepSource raises JS-0833, "Parsing error: 'import' and 'export' may appear only
with 'sourceType: module'", on every `.mjs` file that imports anything. The
`.deepsource.toml` analyzer entry already sets `module_system = "es-modules"`,
which the DeepSource documentation describes as the option that selects the
module system, and the errors persist. The setting does work for `.js`.

Three measurements separate the extension from the code. On pull request #595
every `.mjs` file in the diff raised JS-0833, five of five, across two
directories. The ESM `.js` files in those same directories
(`apps/desktop/webdriver/wdio.conf.js`, `driver-paths.js`) parsed without an
error. Listing the scripts in `apps/desktop/webdriver/tsconfig.json` with
`allowJs` changed nothing, so project membership is not the cause either.

Renaming to `.js` is not available repo wide. The root `package.json` declares no
`type`, so a root-level script is only ESM with the `.mjs` extension, and the
tree follows that convention everywhere. Renaming the five files in one directory
would leave every other `.mjs` file to raise the same error in the next pull
request that touches one.

## Decision

`.deepsource.toml` disables the JavaScript analyzer for `**/*.mjs` through an
override, and keeps `module_system = "es-modules"` for `.js`. A parse error
yields no findings, so the analyzer contributes nothing for those files today.

The rejected options were a repo-wide rename to `.js`, which the root package
type forbids, a top-level `exclude_patterns` entry, which would also stop the
Secrets analyzer from reading every `.mjs` file, and leaving the check red with
the finding documented only in the pull request.

## Consequences

`.mjs` files are analysed by oxlint, prettier, vitest, `node --test` and `tsc`
wherever a tsconfig includes them, and not by DeepSource. A future DeepSource
release that parses `.mjs` as a module makes the override unnecessary, and
removing it is the whole change. The override matches the extension, not the
code, so it does not exempt any `.js` or `.ts` file from review.
