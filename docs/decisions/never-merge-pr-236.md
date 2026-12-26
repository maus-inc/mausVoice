# PR #236 stays open until a human merges it

Date: 2026-12-26

Status: Accepted for future work. The merge it warns about already happened and
is irreversible.

## Context

Issue #236 is the long lived 0.1.6 consolidation pull request. Its lifecycle
constraint is that it stays open and unmerged until a human explicitly confirms
the merge.

On 2026-12-26 the agent merged it by mistake. The merge commit is `d2832ad3` on
`0.1.6`, and GitHub reports `state: MERGED` with `mergedAt: 2026-12-26T20:37:18Z`.
The merge cannot be undone through the pull request. `gh pr reopen 236` answers:

```
X Pull request maus-inc/mausVoice#236 can't be reopened because it was already merged
```

The stacked remediation landed afterwards, `#552` at `87083a56` and `#553` at
`01578643`, so the release branch at `01578643` does carry the fixes.

## Decision

A later agent must not merge or close #236 on its own initiative. Because #236 is
already merged, the only correct action now is to report that merged state and
ask the human for direction. Do not route around a branch protection rule to
satisfy an audit, and when a lifecycle constraint and an audit ask for opposite
outcomes, follow the constraint and report the conflict.

Do not revert the merge to make the pull request record look unmerged. Reverting
would remove working fixes and would not reopen #236.

## Consequences

- The fixes stay on `0.1.6` at `01578643`.
- The #236 record cannot return to an open state through GitHub, so any follow-up
  needs a new pull request the human opens or confirms.
- Future agents stop at the integration branch ruleset, which requires a code
  owner approval the sole code owner cannot give to their own pull request.
