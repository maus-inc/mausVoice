# A take's style is the one it captured, not the one its id names now

Date: 2026-12-29
Status: accepted

## Context

A dictation is captured when the recording stops and styled seconds later. In
that gap the person can delete a style, create another one, or rebind a style to
a different local profile. The take recorded only `toneId` and whether that id
named a local style, so finalization resolved everything else from the live
registry.

Three failures came out of that. A cloud style deleted mid-take under a `local:`
id was read as a local profile and ran on device. A cloud style that kept its id
but had its prompt rewritten was sent the new prompt. A local style rebound to
another profile ran the profile the id points at now, not the one the speaker
picked.

## Decision

`ToneSnapshot` in `apps/desktop/src/utils/dictation-style.utils.ts` carries the
whole selection: the id, the kind, the local profile id, the cloud style's
`ToneConfig`, and its display name. `toneSnapshot` reads all of it at one
instant, `DictationSideEffects` threads it to `postProcessTranscript` as
`localProfileId`, `cloudConfig` and `toneName`, and the post-processing routes
read the capture before they read the registry.

`ToneConfig` moved to the same module so the snapshot can own the capture shape
without a type cycle, and `tone.utils` re-exports it.

A retranscription passes no capture, because it is a new styling pass with the
current selection rather than a continuation of the original take.

## Consequences

A capture cannot drift, so a route, a prompt and a profile are decided once. The
cost is that every constructor of a `ToneSnapshot` states all five fields, which
is what makes an incomplete capture a type error rather than a silent fallback
to the registry.

The fields are required rather than optional on purpose. An optional field would
let a caller forget the capture and fall back to live resolution without a
compiler complaint, which is the defect this record exists to prevent.
