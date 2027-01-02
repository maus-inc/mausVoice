# Transcription retention source experiment

This isolated harness exercises the **actual** `enforce_transcription_retention`
function from `apps/desktop/src-tauri/src/db/transcription_queries.rs`. Its
build script extracts that function and the checked retention limits at build
time; it does not copy a second implementation into the repository. The harness
constructs minimal `transcriptions` (including the nullable `recovery_pending`
field used by the current retention query) and `pending_audio_deletions` tables
in an in-memory SQLite database. There are no real audio files or application
records.

The tests cover oldest-first eviction and audio queueing, transaction rollback
on caller request and after an injected queue error, protected IDs and tie
ordering, preservation of an existing queue attempt count, exceeding the window
when all rows are protected, and the effect of a protection list captured before
a later delete was scheduled. The last test demonstrates only what the native
function does with a stale argument. The separate renderer-state test in
`transcription-retention.test.ts` models undo before a delayed report. Together
they identify a possible ordering, **not evidence that packaged IPC permits it**.

Run with a normally provisioned Cargo toolchain and crates:

```sh
cargo test --manifest-path docs/prototypes/transcription-retention-integration/Cargo.toml
cargo clippy --manifest-path docs/prototypes/transcription-retention-integration/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path docs/prototypes/transcription-retention-integration/Cargo.toml --check
```

The harness does **not** exercise the native caller's full insert transaction,
production migrations, SQLCipher, database reopen, crash/power-loss durability,
audio deletion/sweeping, Tauri IPC, other windows/processes, undo UI, or a
packaged app. It cannot establish settlement of an ambiguous IPC result. Its
minimal schema and explicitly chosen rollback behavior are not substitutes for
the production schema or caller. No actual History or audio deletion is done.

## Reservation sketch, not a production fix

The test module also contains a **separate model**, not present in the app: a
native-owned reservation table, with reservation and retention ordered by
`BEGIN IMMEDIATE`, and an undo that checks the row and reservation atomically.
Its deterministic tests cover reservation-before-retention and the reverse;
a file-backed SQLite test races two connections in 20 pairs and requires either
valid serial outcome. The test creates and removes its own temporary database.
The model passes the reservations it reads in the transaction to the extracted
production retention function. This is not the production caller or protocol.

Two counterexamples show why adopting the sketch as-is would be unsafe:
repeating a successful reservation returns the same result as a missing row, and
an abandoned reservation remains protected without cleanup. It has no operation
identity, idempotent replay, expiry/clock policy, restart recovery, deletion
queue integration, clear/restore fencing, cross-window UI protocol, response
reconciliation, or safe treatment of late eviction reports. Its successful undo
only proves the row existed when the modeled transaction committed; it does not
promise survival against later retention. No product behavior is changed by the
sketch. A production design must cover these issues and be verified in the
packaged app before it can replace the current unresolved protocol.
A further model test closes and reopens its own file-backed database normally:
the abandoned reservation survives and protects the old row. This is not a
crash or power-loss test.

## Operation-identity model

`src/reservation_v2.rs` is a second, test-only sketch. It stores an operation ID,
row ID, epoch and terminal status, serializes its modeled commands with
`BEGIN IMMEDIATE`, and reads pending reservations inside the same transaction as
the extracted retention function. Its tests cover duplicate same-operation
replay, conflicting inputs, concurrent undo versus modeled delete, a generation
change with row-ID reuse, and a missing result followed by row creation. Twenty
raced pairs and five additional sets of 20 pairs exercised either serialized
outcome. A mutation removing the model's epoch check caused its epoch test to
fail. These results describe this model, not product behavior.

The model also explicitly demonstrates two remaining counterexamples: deleting
a terminal operation record permits an old request to start again, and a
successful undo can still be followed by a legitimate later retention eviction.
A separate correlation example shows why comparing only operation IDs is
insufficient across an epoch change. The model does not implement the real
pending-audio queue and cleanup, failure returns, production migrations,
SQLCipher, restart reconciliation, deadlines or clock behavior, all write
entry points, clear/restore of the epoch, operation-record garbage collection,
or renderer feedback. The epoch bump is a synthetic transaction, not the
application's clear/restore implementation. It must not be deployed as-is.
