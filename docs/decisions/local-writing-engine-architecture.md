# The local writing engine stays a deterministic TypeScript rule pipeline with structured edits

Date: 2026-11-30
Status: accepted

## Context

Issue #373 asked for the fast-style transforms to become a real offline writing
engine and named four candidates to evaluate: Harper, nlprule, the Vale rule
model, and MindType Tagger. Each candidate brings a runtime the desktop app does
not currently ship.

- Harper is a Rust grammar engine with a WebAssembly build. Adopting it means a
  new native or WASM artifact in the Tauri bundle, a new build step for every
  desktop target, and a second grammar model to keep in sync with the
  dictionary and protected spans the app already owns.
- nlprule is a Rust engine whose bundled rule resources carry separate LGPL-2.1
  terms. A licence review and a native dependency would both be required before
  it could ship.
- MindType Tagger is an ONNX model. It would add model download, loading and
  memory cost to a path that currently starts instantly, and its author-reported
  false-positive rate on clean text works against the conservative default the
  issue requires.
- The Vale model is a rule format, not a runtime. It was used as a design
  reference for declarative rules with scopes, messages and optional fixes.

## Decision

Build on the existing pipeline instead of replacing it. The engine is layered:
Unicode normalization, sentence and paragraph segmentation, protected-span
detection, speech cleanup, grammar and spelling rules, profile transformations,
formatting, then conflict resolution over structured edits. Every rule returns
an edit with a rule id, source span, replacement, and confidence, and the
resolver applies accepted edits without shifting unrelated offsets. The rules
live in TypeScript so they run on every desktop target with no GPU, no network
and no extra artifact.

Harper, nlprule, MindType Tagger and a Vale runtime were rejected for this
change. The reasons are bundle and build cost, licence review, model loading
latency, and the need for deterministic, explainable output that the existing
corpus tests can pin.

## Consequences

The engine stays fast to start and easy to test, and a rule can be traced from
its id to the text it changed. The cost is coverage: the rule set is English
only and finite, so a dictation outside those rules is left unchanged rather
than guessed at. Adding a linguistic engine later remains possible, because the
edit resolver and protected-span layer are independent of any single rule
source.
