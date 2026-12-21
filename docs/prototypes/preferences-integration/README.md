# Preferences integration experiment

This test-only crate exercises the staged desktop preferences model and query
implementation after the newer-base content integration. It includes the actual
`domain/preferences.rs` and `db/preferences_queries.rs` source files. Its build
script copies the constants and migration-list portion of the actual `db/mod.rs`
and redirects the SQL `include_str!` paths to the repository's real migrations;
a minimal local record stands in for `tauri_plugin_sql::Migration`. It does not
copy or replace the desktop implementation. Because the script assumes the
module declarations precede `RECORDING_DURATION_MIGRATION_SQL`, a future
rearrangement may require updating the harness.

The imported source tests run on a serial, synthetic **in-memory SQLite** pool.
An additional test builds the production migration sequence through version
102, inserts synthetic preferences, applies the actual version 103 SQL, and
checks that an existing microphone value survives while a local-profile JSON
value can be saved and read using the actual queries. It also checks that the
listed migration versions are strictly increasing and end at 103. In the
reconstructed offline toolchain, 17 tests passed, Clippy with warnings denied
passed, and formatting passed. A temporary mutation replacing the
`local_style_profiles` bind with another field made the imported local-profile
round-trip test fail; the actual source was restored and all 17 tests rerun.

```sh
cargo test --locked --manifest-path docs/prototypes/preferences-integration/Cargo.toml -- --test-threads=1
cargo clippy --locked --manifest-path docs/prototypes/preferences-integration/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path docs/prototypes/preferences-integration/Cargo.toml -- --check
```

The reconstructed toolchain and dependency provenance are not fully verified.
This is not SQLCipher, the production migration ledger/retirement and strict
open path, a disk reopen, a real app restore, a frontend IPC call, a crash test,
or a packaged native build. It does not establish durable preference settlement,
concurrency safety or privacy erasure. The desktop hook and Turbo do not run
this crate. No real user data is opened or cleared.
