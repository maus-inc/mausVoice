# The local style engine owns every cleanup category, the tone formatter owns structure only

Date: 2026-11-30
Status: accepted

## Context

`applyFastStyle` cleans a raw transcript and then applies a tone transform, so each
tone's transform historically carried both cleanup and structure. The local style
engine (`applyLocalStyle`) runs the profile's corrections first and then asks for the
tone's formatting. When the formatter re-ran cleanup, a profile that switched a
category off got it back: a formal profile with contractions kept still expanded
"we're", a concise profile with concision off still deleted "I think", and a polished
profile with punctuation off still gained a final stop.

## Decision

`applyFastStyleFormatting` is a structure-only path, selected by a `prepared` flag.
In that mode each tone transform skips the steps the profile controls: punctuation
and capitalization, hedging and redundant-phrase removal, contraction expansion and
informal-register rewrites, connective deletion and the appended final stop. The
engine adds the terminal stop itself when the profile's punctuation is on, and
re-runs sentence-start capitalization after a rule removes a sentence opener.
Structural conventions stay in the formatter: bullets, note buckets, email greeting
and closing, prompt framing, and the first-letter capital of a bullet or prompt.

## Consequences

A profile switch now decides the output, and the fast-style path keeps its previous
behaviour because it calls the same transforms with `prepared` false. The formatter
must be reviewed for any new transform: a cleanup step added there silently overrides
a user control. The engine's punctuation pass is the single owner of the final stop.
