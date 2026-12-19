# A failed restore marker cannot be promoted

Date: 2026-12-16
Status: accepted

## Context

The restore marker had two phases, `prepared` and `applied`. When automatic rollback failed, the marker stayed `prepared` and the write gate stayed held. The completion commands accepted `prepared`, so a later call could promote the marker to `applied`, reopen writes, and delete the recovery copy even though the live profile was still partly replaced.

## Decision

A restore whose automatic rollback fails writes the marker as `failed`. `mark_restore_applied` and `complete_restore` reject that phase. Startup recovery and `recover_pending_restore` treat `failed` like `prepared` and retry the rollback from the recovery copy.

## Consequence

A failed restore cannot commit. The recovery copy remains until a rollback succeeds, and the next start retries it. A new marker phase means every phase check must handle `failed` explicitly instead of falling through to the unknown-phase error.
