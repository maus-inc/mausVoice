# A refusal needs a code, and a duplicate guard must claim before it awaits

Date: 2027-01-01
Status: accepted

## Context

Two defects in the #437 overlay review shared one shape. Each guard read as
correct because each half was correct on its own.

The first is a write that can refuse after the change was already accepted. The
style screen treats a save failure as uncertain, because a native write that
rejects may still have committed, so it warns that the change may apply later
and keeps a sticky unconfirmed flag. The local-profile write re-reads the stored
payload, and a payload that turned unreadable threw a plain `Error`. The screen
had no way to tell that refusal from an uncertain write, so a change that never
started was reported as one that might. The preflight check already carried a
code for exactly this. The write did not.

The second is a duplicate guard that cannot exclude. The dictionary hotkey
checked `pendingSelections` before `isAlreadyInDictionary` awaited, and added
the key after it. Two presses in that window both passed the check, so the same
term was written twice.

## Decision

A refusal that means "this never started" carries a code the caller can read,
and the preflight check and the write share one constructor for it, in
`apps/desktop/src/actions/user-ai-preferences.actions.ts`. A guard that must
exclude concurrent callers claims its key before the first `await` and releases
it in `finally`, in `apps/desktop/src/actions/selection-dictionary.actions.ts`.

Both fixes carry a test that fails on the old code. The refusal test asserts the
error is classified as not saved. The guard test resolves two reads before
either write starts and asserts one write.

## Consequences

A new write path that can refuse before starting needs a code, or every caller
falls back to the uncertain-write branch. A new check-then-act guard needs the
claim and the check to sit on the same side of the first `await`, or the window
it exists to close stays open under load.
