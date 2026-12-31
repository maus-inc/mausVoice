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
secrets gate. Gitleaks still covers four of them: `gitleaks.toml` allowlists
`packages/utilities/src/error.test.ts` by path, because that file builds credential-shaped
fixtures on purpose, and it names none of the other four. The scan is the `Gitleaks
updater-key scan` job in `.github/workflows/secret-scan.yml`. It runs `gitleaks detect`
over the pull request range `base.sha..head.sha`, and a `--no-git --source .` pass over the
working tree. A credential in the redaction module, in either voice-ai test, or in the
contract guard would have to survive that job as well.

`pnpm run test:secret-scan` is not that job. It runs
`scripts/ci/test-secret-history-scan.mjs`, which checks the rule regexes against fixture
strings in a throwaway repository, so a passing run says the configuration works and
nothing about this checkout.

## Verification

The `Gitleaks updater-key scan` job for a head is the evidence for that head. This record
does not carry a result, because a run belongs to a commit and this file outlives it. The
pull request body cites the job's run for the head it ships.
