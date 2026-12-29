# Reports

Measured deep dives that took real work to produce. Read the report that owns the
area before changing it, and add a row here when you add a report, so a future
reader can find it without a full-text search.

| Report | What it covers |
| --- | --- |
| [homebrew-distribution-audit.md](homebrew-distribution-audit.md) | The path from a manual release dispatch to an updated `maus-inc/homebrew-mausvoice` tap: cask rendering, checksum provenance, cross-repository publishing, version discovery. Written for issue #461. |
| [sandbox-limitation-audit.md](sandbox-limitation-audit.md) | Every sandbox limitation sentence in PRs #321 to #495, classified and checked against what `vendor/sandbox-toolchain` carries. Measured 2026-12-18. |
| [transcription-latency-deep-dive.md](transcription-latency-deep-dive.md) | The pipeline between a pill stop and the inserted text, stage costs, a ranked opportunity list and a roadmap toward a 10x cut in the visible wait. |
| [review-history-retrospective.md](review-history-retrospective.md) | What the review record across merged pull requests shows about which failures a green test does not catch, with the ledger in [merged-review-coverage.csv](merged-review-coverage.csv). |
| [ui-verify/](ui-verify/) | JSON measurements from `scripts/verify/*`. Screenshots stay untracked; see [engineering/ui-verification/README.md](../engineering/ui-verification/README.md). |
