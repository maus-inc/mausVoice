# A unit the pipeline reads as one thing is a span the chunk cut cannot enter

Date: 2026-12-09
Status: accepted

## Context

The on-device engine corrects a dictation in chunks of about 15,000 characters
and concatenates the result. `splitIntoChunks` takes a list of protected spans
and moves a cut that would land inside one, which is why a cut could never fall
between the backticks of an inline code span.

The rules still read a unit that is not a span. A run of spoken number words is
one number to the cardinal rules: "twenty three" becomes 23. Cut between the two
words, the first chunk holds "twenty" alone and writes 20, the second holds
"three" alone and leaves it a word, and the joined text reads "20 three". The
seam pass that reruns the spoken forms on the join cannot repair it, because the
cardinal rules do not read a number that is already written. The same shape
applies to any rule family that spans words and is cut in half.

`chunkSpans` in `apps/desktop/src/utils/local-style/corrections.utils.ts` now
adds `spokenNumberRuns` from
`apps/desktop/src/utils/inverse-text-normalization.utils.ts` to the protected
spans, drops a run that a real protected span already covers, and returns the
merged list in start order. The order matters: the chunker stops at the first
span that starts past the cut, so an unsorted list lets a later protected span
hide a run.

## Why the cut moves instead of the rule

Deferring the run to the seam pass was the smaller edit and the wrong one. The
per-chunk rules run in an order where the spoken forms feed later rules, so a
deferred run would be read by the other rules as words and rewritten around,
and the formatting path does not run the seam pass at all. Moving the cut costs
a few characters of chunk length and needs no state.

## Verification

`keeps a run out of the cut when a protected span sits past it` and `is not
split by a cut that would land inside a number run` in
`apps/desktop/src/utils/local-style/engine.utils.test.ts` both fail when the run
is dropped from `chunkSpans`, and the second one also fails when the list is
left unsorted. The dictations are built at the measured cut position for a
repeat of a nine-word unit, so they do not depend on a constant copied from the
implementation.
