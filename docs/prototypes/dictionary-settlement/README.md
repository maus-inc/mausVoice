# Dictionary settlement SQLite experiment

This is a **standalone, test-only model**, not app code, a migration, a Tauri command, a recovery UI or a safe-to-ship persistence design. It creates its own temporary, unencrypted SQLite databases with synthetic terms. Do not point it at user data or copy its plaintext receipt schema into the product. The proposal and unresolved requirements are in [the decision record](../../decisions/437-durable-write-reconciliation-proposal.md).

From the repository root, with a trusted Rust toolchain and the dependencies in `Cargo.lock` available:

```sh
cargo test --locked --manifest-path docs/prototypes/dictionary-settlement/Cargo.toml
cargo clippy --locked --manifest-path docs/prototypes/dictionary-settlement/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path docs/prototypes/dictionary-settlement/Cargo.toml -- --check
```

Three child-only tests are deliberately `#[ignore]` in the parent run and explicitly invoked by their parent tests. Normal repository Turbo verification and the current pre-commit Rust formatting hook do not run this standalone crate.

The experiment explores a commit receipt and a seal tombstone serialized through SQLite `BEGIN IMMEDIATE`. The tests exercise an intentionally discarded committed result, replay, payload mismatch, a transaction abort, SQLite lock contention, a failed seal, simultaneous writes, competing write/settle calls, later row deletion, clean reopen, and a separate child process reopening a sealed database. A test fails if settle claims a seal without writing its tombstone. Two additional tests kill a separate test process after its uncommitted insert and after its successful commit, then reopen the fixture. These are actual process-termination tests of this model on the tested host, not a killed/restarted app, SQLCipher, power-loss or storage-failure testing.

The model assumes a stable SQLite database and operation identity; it does not implement canonical cross-language payloads, safe receipt retention, draft recovery, database identity, encryption, clear-data fencing, Tauri IPC, unbounded hangs, production error mapping or platform behavior. Its caller-provided ID and plaintext JSON are not reviewed for privacy or abuse. Successful model tests establish only behavior of this fixture under the tested conditions; they do not establish app-level reconciliation, safe retry or merge readiness.

A separate test-only clear experiment demonstrates that deleting a seal permits a delayed write to commit, and that resetting an epoch to an old value reaccepts old work. A candidate fixture increments an epoch and deletes terms/receipts in one SQLite transaction, and checks the epoch inside the same writer reservation as insertion. Ordered, concurrent and clean-reopen tests explore this narrow boundary. A further counterexample deliberately calls the original, unguarded settle function after clear: it recreates a tombstone and can block a fresh operation with the same ID. The candidate therefore **does not implement a complete clear or settlement protocol**. In particular, the epoch only survives because this synthetic single database retains its metadata; deleting/recreating or restoring that database can reset identity. This does not establish product behavior, app restart safety, privacy erasure, cross-producer coverage, or a safe production design.
