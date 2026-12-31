# Derived i18n ids cut the message at 60 characters

Date: 2026-12-30
Status: accepted

## Context

`createMessageId` in `apps/desktop/scripts/formatjs-id.mjs` derives a message id
from the English text, so one sentence shares one translation wherever it is used
and no hand-written id can drift away from its copy. The sanitised slug is cut at
60 characters, and `createMessageId` returns `message` when the slug comes out
empty.

Review raised the cut as a defect repeatedly in the 236 remediation. The argument
is that two long messages which begin the same way share an id, so the second
translation overwrites the first.

## Decision

Keep the 60 character bound. Measured on this head by running `createMessageId`
over every `defaultMessage` in `apps/desktop/src` and `packages`, tests excluded:
2322 messages, 1858 distinct ids, 0 cases where two different messages map to one
id. The bound also keeps ids short enough to read in the JSON catalogues.

Hand-written ids were rejected because an id that outlives its copy is the
failure the derivation exists to prevent.

## Consequences

A future pair of long messages that share a 60 character prefix will collide.
Repeat the measurement above when that is suspected. If it fires, raise the bound
rather than reintroducing hand-written ids.
