# A structured format restores sentence boundaries even with capitalization turned off

Date: 2026-11-30
Status: accepted

## Context

The local writing engine restored sentence boundaries inside the
`grammar.punctuation` branch. Every structured format reads sentences: Email
lifts a greeting, a body and a sign-off, Bullets turns each sentence into an
item, and Notes sorts sentences into notes and action items. With the toggle
off, all three received one unpunctuated line, so the format silently produced
the wrong shape rather than less punctuation. A user who turned the toggle off
did not ask for a broken email.

The same branch also carried two English-only assumptions with no gate: the cue
lists, and the address of a greeting. Neither is safe on a dictation in another
language.

## Decision

Sentence boundaries are restored for every structured format whether the toggle
is on or off. The formatter finds a sentence by the capital that follows its
terminator, so a structured format also capitalises the sentence starts it
inserts, and finishes them with the surface passes. Prose follows the toggle
for sentence starts, standalone I, spacing and question marks. With it off,
those stay as dictated. Calendar words and dictionary terms still take their
casing, and category switches such as Remove filler words still apply.

`restorePunctuation` takes a `language` option and returns the text untouched
when that language is not English. `applyLocalStyle` passes it through the
action layer, which already knows the dictation language, and the settings
preview passes the stored language so a sample typed in another script is not
rewritten with English cues.

Rejected: teaching the formatter to split on a lowercase sentence start. The
splitter's capital requirement is what stops "a.m." and "e.g." from becoming
sentence ends, and weakening it would trade a visible bug for a quiet one. The
cost of the chosen route is that "Capitalization and punctuation" is exact for
Prose and partial for the three structured formats, which the settings page and
`apps/docs` now state.

## Consequences

A structured format can no longer be silently produced as one run-on line. A
language gate exists at the engine boundary as well as at the action boundary,
so a direct caller cannot have English cues written into another language.

The dictionary is now the only route to a capitalised proper noun the engine
has never seen: "send it to jane" becomes "Send it to jane" unless the name is
in the dictionary. That limit is documented rather than half-solved by guessing
at capitalised tokens.
