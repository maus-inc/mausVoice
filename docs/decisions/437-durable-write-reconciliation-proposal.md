# Proposal: settle dictionary writes before offering a retry

Status: design exploration, **not implemented or approved**. PR #454 remains blocked. This proposal concerns local dictionary creates; transcript edits and the other dictionary producers need their own explicit integration and concurrency review. A successful atomic insert and a read after a rejected invocation do not establish the outcome: the read can run before the original command reaches Rust.

## Property to prove

For a particular immutable operation ID and payload, recovery must return either:

1. **Committed**: that exact operation committed once, with its complete result; or
2. **Sealed without commit**: the operation did not commit and no delayed copy of that operation can commit later.

A status read that reports “not found” is neither answer. A timeout, transport error, database error, in-progress lock, failed clear or missing encryption key is also neither answer: keep the operation unknown, retain the draft, and do not retry as a fresh operation. No timeout should be treated as cancellation of native work.

## Candidate protocol

- Generate a collision-resistant operation ID before dispatch, bind it to one canonical, versioned payload, and persist enough recovery information *before* dispatch. Reject the same ID with any different payload. Hash encoding, collision handling, user/account or database identity, and how the client proves the prepared identity remain design decisions. Plaintext dictionary drafts must not be placed in browser local storage without an explicit privacy decision; storing only an ID there still requires a reliable protected native recovery record.
- Write the terms and a durable `committed` receipt in **one SQLite transaction**. Replays of an ID with a matching committed receipt return its recorded result, rather than inserting duplicate rows. Replays with mismatched payload fail closed. The receipt records the operation's result, not a claim that rows remain unchanged after later edits/deletes.
- A distinct settle command takes the same identity and serializes with the write. If a matching committed receipt exists, return it. Otherwise atomically insert a **sealed** tombstone before returning “not committed.” Any original or replayed write that reaches the database later must see the tombstone and refuse to insert. A plain read or a tombstone written outside the same serialization/transaction boundary is insufficient.
- A lost response to settle is itself ambiguous: retry settle with the same identity, not the write with a new identity. A tombstone must survive restart and must not be garbage-collected while any matching late work could arrive. State machine and cleanup policy require explicit proof, not a fixed timeout.
- Recover outstanding operations on startup before enabling a new save for the same draft. Distinguish a recovery-store failure, a missing receipt, and a successful seal; do not reconstruct outcome by comparing term text because duplicates and subsequent edits/deletions make that ambiguous. Define accessible copy/export and explicit discard behavior for drafts that cannot be recovered.

The existing process-local generation fence is useful for delaying pre-clear dictionary creates, but is not a durable operation ledger. Clear/reset must be designed together with receipt retention: deleting tombstones while an old request can still arrive can re-enable the very write a seal ruled out. The native generation changes at clear but is process-local and frontend markers have their own failure modes. Specify ordering across pending recovery data, encrypted database removal, marker retirement, process death and new database identity before implementing. Other mutation commands must not silently inherit a guarantee they do not enforce.

## Availability and lifecycle constraints

A browser-side `Promise.race` timeout cannot release a write lease safely unless the detached continuation is prevented from publishing into cleared state, and the native side has a proven fence against late delivery. A native transaction that already holds the global gate may itself hang; a settle request waiting behind it cannot provide an immediate answer. Specify cancellation, clear-data availability, restart and lock ordering without fabricating an outcome. Preserve the current conservative warning until recovery resolves; dismissing a dialog must not destroy the sole recovery record.

## Required counterexamples before shipping

Test real sources and, separately, packaged Tauri transport and production SQLCipher configuration:

- write commits then response is dropped; replay and settle return one committed operation without inserting duplicates;
- settle wins before a delayed write arrives; write then refuses, including after reopening the database and across a real process restart;
- writer wins before settle, writer is midway through a transaction, transaction aborts, commit succeeds but its response is lost, settle response is lost, and two identical requests race;
- operation ID reused with different content or database identity, duplicate term values, later update/delete of created rows, and another writer operating concurrently;
- close/unmount/restart at every transition, inaccessible or corrupt recovery storage, migration/rollback of old databases, and cleanup without deleting live tombstones;
- clear wins before dispatch, while waiting for a native lock, during execution, after commit, after settle, and during interrupted marker retirement; no stale work recreates cleared data;
- indefinitely stuck transport, native mutex and database operations: distinguish responsiveness from correctness and verify that no path claims completion while outcome is unknown;
- real screen readers, keyboard/pointer and translated narrow layouts for progress, recovery, copying and errors; no unavailable or misleading retry affordance.

Also validate privacy mode changes, local storage/key loss, downgrade compatibility, SQLCipher key management, disk-full and I/O errors, and crash/power-loss assumptions. A clean reopen test alone is not crash evidence. These are acceptance targets, not results or a commitment to this exact protocol.

## SQLite experiment (not integrated)

An isolated, standalone [test model](../prototypes/dictionary-settlement/) explores the receipt/seal boundary on temporary WAL SQLite databases using `BEGIN IMMEDIATE` before checking either terminal state. It is not part of the desktop application or normal Turbo/hook gates and deliberately uses synthetic plaintext payloads, not a privacy-reviewed recovery store. Fifteen parent tests passed; three child-only tests are intentionally ignored by the parent and explicitly invoked by the parent tests. Tests cover response discarded after commit, seal-before-write, lock order in both directions, rollback, payload mismatch, duplicate IDs, later deletion, busy failure, clean reopen and a separate process reopening a seal. Separate tests killed a child process before and after its SQLite commit and reopened the model database; both passed in ten additional repetitions. Removing the seal insert caused the late-write regression to fail; restoring it passed. Clippy with warnings denied and Rust formatting passed under the sandbox's reconstructed offline toolchain/vendor tree, whose provenance remains unverified. The model does not exercise actual app source, Tauri, an actual app process death, production SQLCipher, clear/reset, recovery drafts, canonical payload identity, lease availability or receipt retention. It therefore supplies a useful counterexample-driven prototype, not evidence that the blocker is solved.

The standalone model now also races write and settle for 32 distinct operations, alternating call order. For every completed pair it checks that both results agree, the database has either both terms or neither, and a later settle returns the same terminal state. The model suite passed 16 parent tests (three child-only tests are run by their parents), and the 32-operation race passed ten further repetitions. Replacing both `BEGIN IMMEDIATE` calls with deferred transactions caused this test to fail with SQLite `database is locked` in this environment; the original was restored. This exposes a lock-upgrade/availability concern, not proof that a deferred error is a false commit or seal. Production must treat database errors as unknown and still needs its own locking, retry, timeout and lifecycle design.

### Clear-ordering counterexamples (test model only)

Additional isolated tests make two failure modes executable: deleting a sealed receipt permits a delayed write to commit, and recreating an epoch with an old value permits an old token to be accepted again. A separate candidate fixture increments an epoch and deletes terms/receipts atomically in one stable SQLite file; a writer checks the epoch under the same `BEGIN IMMEDIATE` reservation before insertion. Both serialized orders, clean reopen, and 32 writer/clear races passed; the race test passed ten additional runs. Removing the epoch comparison caused the ordered stale-write assertion to fail. This is not a design approval or production change. In particular, the original model's settle operation is **not** epoch guarded: a test shows a delayed settle can recreate a tombstone after clear and block a fresh same-ID operation. Filesystem database replacement, old-file restore, marker/metadata retirement, process restart and identity issuance remain unresolved. A durable design must address all participating write **and settle** paths, not only insertion.

The standalone model passed 21 parent tests with three child-only tests ignored in the parent and invoked explicitly by their parents; formatting and Clippy with warnings denied passed under the reconstructed offline toolchain and vendor tree, whose provenance remains unverified. The first repeat command accidentally used an incomplete exact test name and ran zero tests; it was corrected to the fully qualified name and each of ten corrected runs asserted that one test ran and passed. These SQLite fixture results do not demonstrate packaged IPC, production SQLCipher, crash/power-loss safety, recovery privacy, or permission to merge.
