# The DeepSource JavaScript analyzer cannot read `.mjs`, so the gate exempts the extension

Date: 2027-01-01
Status: accepted

## Context

DeepSource raises JS-0833, "Parsing error: 'import' and 'export' may appear only
with 'sourceType: module'", on every `.mjs` file that imports anything. The
`.deepsource.toml` analyzer entry already sets `module_system = "es-modules"`,
which the DeepSource documentation describes as the option that selects the
module system, and the errors persist. The setting does work for `.js`.

Four measurements separate the extension from the code. On pull request #595
every `.mjs` file in the diff raised JS-0833, five of five, across two
directories. The ESM `.js` files in those same directories
(`apps/desktop/webdriver/wdio.conf.js`, `driver-paths.js`) parsed without an
error. Listing the scripts in `apps/desktop/webdriver/tsconfig.json` with
`allowJs` changed nothing, so project membership is not the cause. An
`[[overrides]]` entry that disables the JavaScript analyzer for `**/*.mjs`
changed nothing either, which places the failure before path overrides apply.

Renaming to `.js` is not available repo wide. The root `package.json` declares no
`type`, so a root-level script is only ESM with the `.mjs` extension, and the
tree follows that convention everywhere. Renaming the five files in one directory
would leave every other `.mjs` file to raise the same error in the next pull
request that touches one.

## Decision

`.deepsource.toml` lists `**/*.mjs` in `exclude_patterns`, and keeps
`module_system = "es-modules"` for `.js`. Exclusion is the only lever that runs
before parsing. A parse error yields no findings, so the analyzer contributes
nothing for those files today.

The rejected options were a repo-wide rename to `.js`, which the root package
type forbids, and leaving the check red with the finding documented only in the
pull request. Excluding the extension also takes `.mjs` out of the Secrets
analyzer, which is a duplicate of the CI `Secret Scan` job that runs gitleaks
over the whole tree.

## Consequences

`.mjs` files are analysed by oxlint, prettier, vitest, `node --test` and `tsc`
wherever a tsconfig includes them, and by gitleaks in CI, and not by DeepSource. A future DeepSource
release that parses `.mjs` as a module makes the override unnecessary, and
removing it is the whole change. The override matches the extension, not the
code, so it does not exempt any `.js` or `.ts` file from review.
