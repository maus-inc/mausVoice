# Every AI task mode is switched exhaustively, not compared against one value

Date: 2026-12-21
Status: accepted

## Context

`PostProcessingMode` gained `local` in the local-styling work, after
`resolveAiProviderSummary` was written for `api | none`. The resolver compared
`mode === "none"` and otherwise fell through to the credential checks, so a
Local task reported the API provider the switch had moved away from (issue
#512). The unit-test fixture typed the mode as `"api" | "none"`, so the compiler
never saw the missing case, and the Settings Overview card carried the same
two-branch shape in its own resolver.

## Decision

Both surfaces that answer which provider runs a task switch over the whole mode
union and end in a `never` arm, so a new mode is a compile error rather than a
silently wrong row. Test fixtures take the real `PostProcessingMode` type
instead of a hand-narrowed union.

## Consequences

Adding a fourth mode now fails to compile in the resolver and in the overview
card, which is where the wrong answer was produced. The card keeps its own
two-line presentation, so the two surfaces can still differ in wording; the
resolver's doc comment names the card instead of claiming the card reads the
resolver. `AgentMode` still reaches the card through a boolean
(`agentMode === "none"`), so a future agent mode would take the provider branch
there until that row is switched the same way.
