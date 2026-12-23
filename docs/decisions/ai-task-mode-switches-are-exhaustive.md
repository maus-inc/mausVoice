# A task mode switch covers the whole union, not one value

Date: 2026-12-21
Status: accepted

## Context

`PostProcessingMode` gained `local` in the local-styling work, after
`resolveAiProviderSummary` was written for `api | none`. The resolver compared
`mode === "none"` and otherwise fell through to the credential checks, so a
Local task reported the API provider the switch had moved away from (issue
#512). The unit-test fixture typed the mode as `"api" | "none"`, so the compiler
never saw the missing case, and the Settings Overview card carried the same
two-branch shape in its own resolvers.

## Decision

Every surface that answers which provider runs a task switches over the whole
mode union and ends in a `never` arm. A new mode is then a compile error rather
than a silently wrong row. Test fixtures take the real `PostProcessingMode` and
`TranscriptionMode` types instead of a hand-narrowed union.

Three switches follow the rule today: `resolveAiProviderSummary` for post
processing, and the transcription and post-processing rows of the Settings
Overview card, which keep their own two-line presentation. The agent row does
not yet, and the Consequences below say why.

## Consequences

Adding a fourth post-processing mode or a third transcription mode fails to
compile in the resolver and in the overview card, which is where the wrong
answer was produced. The card keeps its own presentation, so the two surfaces
can still differ in wording; the resolver's doc comment names the card instead
of claiming the card reads the resolver.

`AgentMode` still reaches the card through a boolean (`agentMode === "none"`), so
`openclaw` and any mode added later take the provider branch there and report an
API key the assistant does not use. `getAgentRepo` throws for `openclaw` because
the gateway runs its own processor, so that row needs a word for the gateway
before it can switch exhaustively, and that copy is a product decision. The gap
stays open until someone makes the call.
