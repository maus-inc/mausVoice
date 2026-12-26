# Restore punctuation before the local styles run

Date: 2026-12-01
Status: accepted

## Context

The on-device writing engine appended a final full stop and nothing else. A
dictation arrives without punctuation, so every structured style received one
long sentence. Email produced a greeting glued to the body with no paragraphs,
Bullets produced one bullet per dictation, and Notes filed the whole transcript
as a single action. Users described the result as an early version, and they were
right: the transforms were built to read sentences and never received any.

## Decision

`apps/desktop/src/utils/local-style/punctuation.utils.ts` restores the boundaries
before the correction rules and the tone transforms run. It splits at a curated
set of cues ("then", "so", "let me know", a pronoun that opens a long clause)
only when a clause can open after the cue and enough words precede it, takes the
conjunction with the clause it introduces, gives "but", "yet" and "which" a
comma rather than a break, adds the comma a greeting or a leading adverb needs,
and marks a question only when it is inverted or opens with a wh-word and an
auxiliary. List formats pass `listMode`, which drops the
sequence word and splits on "and" before an imperative.

## Why not a grammar model

The engine has to run in Local mode with no provider request and no download. A
rule set with explicit cues is inspectable, testable and instant. Every rule is
guarded by a protected-span check, so a path, a URL, a code span or a dictionary
term is never rewritten.

## Evidence

The realistic dictation corpus in `engine.corpus.test.ts` covers prose, email,
chat, bullets and notes end to end. `punctuation.utils.test.ts` covers the
greeting comma, the adverbial comma, clause splits, conjunction absorption,
question marks, statements that only look like questions, list mode, protected
spans and idempotence. The settings page shows the result live, so a regression
is visible to a user before it reaches a transcript.

## What future work should reuse

Two lessons. First, a structured style is only as good as the sentence boundaries
it receives, so any new transform needs a corpus case with unpunctuated input.
Second, a heuristic that looks at a sentence's first word alone will misfire
("What I need is a break"), so a question test needs inversion or a wh-word with
an auxiliary.

## Correction, 2026-11-30

The claim above, that every rule is guarded by a protected-span check, was wrong
when it was written. The greeting comma and the adverbial comma read the token
stream directly and never consulted the spans, so dictating `hey acmecorp can you
send the deck` with `AcmeCorp` in the dictionary returned `Hey, acmecorp can you
send the deck`, which changes the user's own term. CodeAnt found it on PR 425.
Both passes now call `overlapsProtectedSpan`, and a sentence boundary whose mark
would land inside a quoted, code, path or dictionary span is held back until the
span ends. The recorded lesson is that a sentence claiming "every rule" needs a
test that walks every rule, not a reading of the code that produced the claim.
