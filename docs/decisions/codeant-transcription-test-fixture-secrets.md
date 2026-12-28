# CodeAnt flags transcription test fixtures as secrets

Date: 2026-12-28
Status: accepted, needs dashboard action

## Context

CodeAnt Quality Gates and SAST report "Secrets: 37 found" on the head of the
realtime transcription branch. The findings sit in the streaming and
custom-WebSocket tests that branch adds. Those tests assert that the credential
gate rejects credential-shaped values, so they need negative fixtures such as
`plaintext-secret`, `secret-api-key` and `signed-url-secret`.

## Evidence

A scan of the added lines found no real token shapes: no `sk-`, no `ghp_`, no
`AKIA`, and no private-key header. It found 26 `plaintext-secret`, 6
`secret-api-key` and 3 `signed-url-secret` occurrences, all inside tests.

## Decision

Do not change the fixtures. They are the negative cases the storage and
WebSocket tests exist to prove. Clear the findings by dismissing the 37 CodeAnt
reports in the dashboard, or by adding an exact-path exclusion for the affected
test files after review. A broad exclusion is rejected.

## Consequences

Until a human dismisses the findings or approves the exact-path exclusion, the
CodeAnt checks stay red. They are not required checks, so they do not block the
merge gate by themselves. Gitleaks still scans the tree, and the live
secret-history test remains the real guard.
