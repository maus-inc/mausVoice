# Local-clear gate counterexamples and protocol sketch

This is a **test-only investigation**, not a production implementation or a
Tauri integration test. It imports the actual desktop `local_data_write_gate.rs`
by relative path; it does not run `clear_local_data`, touch user databases,
remove real markers, or exercise IPC. The `counterexamples` tests intentionally
assert behavior that must **not** be accepted as a safety guarantee. If the
production gate is repaired, update or retire those tests rather than preserving
the demonstrated behavior.

On the current source, one test models a delayed completion for clear A, then a
second clear B reaching its native-ready state. The actual gate's unparameterized
completion accepts A, calls a synthetic marker-retirement closure, and reopens
the write gate while B's hypothetical frontend cleanup is not acknowledged. The
other models a delayed clear arriving after a later clear has completed: the
actual `begin_local_data_clear` accepts it because its API has no original
operation identity. Neither test establishes that real Tauri IPC detaches or
reorders commands; that transport and lifecycle question remains unverified.
A third test calls the actual restore gate directly and models a delayed duplicate
completion for restore A consuming restore B's pending flag, reopening writes
before B's hypothetical frontend acknowledgement. The surrounding backup command
has additional serialization and durable-marker behavior that this test does
not exercise; reachability through that command remains unverified.
The tests show what the actual gate allows **if** those call orders occur.

`candidate.rs` is a separate, deliberately in-memory state-machine sketch. It
binds prepare, start, settlement and completion to synthetic operation IDs,
seals a prepared operation before reporting it did not start, reports a running
operation as unknown, and keeps failed operations blocked. It preserves terminal
IDs, prevents an old completion from releasing a new native owner, and treats a
replayed completed response as a no-op. A 64-pair threaded race exercises the
start-versus-seal orders. It is not integrated with the actual gate. Its IDs,
state, receipts and ownership are not durable, canonical or cross-process.

The sketch also demonstrates a **remaining counterexample**: native operation
identity alone does not protect the browser's shared recovery marker. A delayed
acknowledgement for an earlier completion can still cause an unscoped frontend
marker removal while a later clear owns the gate. The mock marker in that test
is a boolean, not real localStorage. Production must coordinate marker identity,
native marker retirement, all clear and restore producers, process ownership,
crash/restart and IPC settlement as one protocol. An unversioned read, a timer,
a WebView reload, or merely adding a generation argument is not that protocol.
No conclusion here establishes safe retry or privacy erasure.

With a trusted Rust toolchain and the locked dependencies available, from the
repository root:

```sh
cargo test --locked --manifest-path docs/prototypes/clear-gate-counterexample/Cargo.toml -- --test-threads=1
cargo clippy --locked --manifest-path docs/prototypes/clear-gate-counterexample/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path docs/prototypes/clear-gate-counterexample/Cargo.toml -- --check
```

The imported production module includes its own unit tests, which share global
state; run serially. Normal Turbo tasks and the desktop hook do not run this
crate. In the sandbox's reconstructed offline toolchain and vendor environment
(whose provenance is not fully verified), 22 tests passed: 13 imported gate
tests, three actual-source counterexamples and six model tests. Clippy with
warnings denied and formatting passed. The 64-race test also passed ten extra
runs; changing the model to accept another operation's ready flag caused the
old-completion test to fail, and the original was restored. These results do
not cover SQLCipher, native marker I/O, dropped or delayed IPC, simultaneous app
processes, shutdown, power loss, the frontend recovery UI, or actual deletion.
