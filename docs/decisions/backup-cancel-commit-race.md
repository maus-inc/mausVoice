# Backup cancellation and commit share one phase CAS

Date: 2026-12-07
Status: accepted

## Context

The restore flow checked for cancellation, then moved the operation phase from running to committing. Those were two separate steps. A cancel request that landed between them could set the cancellation flag while the commit transition still succeeded. The frontend then reported cancellation while the native side committed the restored profile.

## Decision

`BackupOperationState` keeps the phase and the cancel decision in one compare-and-swap. `cancel` moves running to cancelling, and only then sets the flag. `begin_commit` moves running to committing, and returns `Cancelled` when it loses to a cancel. `check_cancelled` reads both the flag and the cancelling phase. A commit that wins makes later cancel calls return false, so the dialog disables cancellation at the same boundary.

## Consequences

A cancellation that the UI accepted always reaches the rollback path, and a commit that the UI cannot cancel always reaches the frontend. The operation has one more phase, so any new transition must use the same CAS rather than a load followed by a store.
