# CodeAnt locale secret exclusions

Date: 2026-12-16
Status: accepted

## Decision

CodeAnt excludes `apps/desktop/src/i18n/locales/**` from the secrets quality gate and from code analysis. The exclusion lives in `.codeant/configuration.json` and `.codeant/quality_gates_conditions.json`.

## Why

The locale catalogs are generated from `defaultMessage` values by `pnpm --filter desktop i18n`. The secrets scanner's generic-password and secret-keyword rules match ordinary translations such as `hide_password`, `backup_password` and `stored_api_keys`. On PR 473 these produced 10 then 43 findings, all false positives.

The earlier `.codeant/configuration.json` used a root-level `config.exclude_files` key. The documented schema is `file_filters.config.exclude_files`, so the exclusion never applied. The corrected schema excludes the catalogs from code analysis. The quality gate condition scopes the secrets metric to the same path because the secrets scanner does not read `file_filters`.

## Consequence

A real secret added to a locale catalog would not fail the CodeAnt secrets gate. That path holds translated UI strings only and is generated, so a secret there is a generator or translation defect, not a credential location. The repository secret scan and Gitleaks still cover the tree.
