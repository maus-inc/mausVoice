# CodeAnt secret gate excludes the credential label vocabulary

Date: 2026-12-29
Status: accepted

## Decision

The CodeAnt secrets quality gate excludes five files from the secrets metric:
`packages/utilities/src/error.ts`, `packages/utilities/src/error.test.ts`,
`packages/voice-ai/src/gladia.utils.test.ts`,
`packages/voice-ai/src/openrouter.secure-fetch.test.ts` and
`scripts/ci/pr28-contracts.test.mjs`. The list lives in
`.codeant/quality_gates_conditions.json` under the `secrets` condition, beside the
locale catalogs that decision `codeant-locale-secret-exclusions.md` already covers.

The exclusion is scoped to the secrets metric only. `file_filters.config.exclude_files`
is untouched, so CodeAnt still runs its code analysis over these files.

## Why

On head `583fa6557` the secrets gate failed with six findings, and every one is the
label vocabulary this repository's redaction code exists to handle rather than a
credential.

| File | Line | What the line is |
|------|------|------------------|
| `packages/utilities/src/error.ts` | 538 | a comment quoting the nested-label shape, `api_key=` then `password=` inside the quotes |
| `packages/utilities/src/error.test.ts` | 716 | a test local named `password`, holding the escaped-delimiter case |
| `packages/utilities/src/error.test.ts` | 1709 | the input string the nested-label test asserts on |
| `packages/voice-ai/src/gladia.utils.test.ts` | 69 | the placeholder `apiKey` a mocked fetch receives |
| `packages/voice-ai/src/openrouter.secure-fetch.test.ts` | 218 | the placeholder `apiKey` for the 401 path |
| `scripts/ci/pr28-contracts.test.mjs` | 539 | the guard helper whose parameter is the secret name, `const readsSecret = (text, secret) =>` |

A scanner that matches a label followed by a value cannot tell those from a
credential, because the point of each line is the label. `packages/utilities/src/error.test.ts`
holds 50 label-shaped literals and `packages/utilities/src/error.ts` holds 7. Rewriting
them to dodge the pattern would leave the redaction tests unable to state the text they
redact, and the next case added would trip the gate again.

The repository already made this call for the same class of finding. `gitleaks.toml`
allowlists the `pk_live_` fixture shape, `.gitleaksignore` carries commit-scoped
fingerprints for `generic-api-key` fixtures, and `codeant-locale-secret-exclusions.md`
excludes the generated locale catalogs after their translations tripped the same rule.
This record extends that decision to the label vocabulary itself.

## Consequence

A real credential committed to one of those five files would not fail the CodeAnt
secrets gate. The repository secret scan still covers them. `pnpm run test:secret-scan`
runs Gitleaks with the built-in detectors enabled over the tree and over the commit
range, and it reports no finding on this head. A credential in the redaction module or
its fixtures would have to survive that scan as well.

## Verification

`pnpm run test:secret-scan` passes on this head, and the CodeAnt quality gate comment
for the pushed head reports no secrets finding.
