# Diagnostics export isolated harness

This harness imports the **production source files**, including their unit
and synthetic ZIP tests, without building Tauri or the rest of the desktop
crate. From the repository root:

```sh
cargo test --locked --manifest-path docs/prototypes/diagnostics-export-harness/Cargo.toml
cargo clippy --locked --manifest-path docs/prototypes/diagnostics-export-harness/Cargo.toml --tests -- -D warnings
```

It is a diagnostic aid, not a packaged-app, OS picker, privacy, or integration
certification. At the time of recording, every resolved registry package and
checksum in the independent lockfile matched an entry in the desktop lock;
the two locks may drift. The local offline test used a recovered `zlib-rs`
source directory rather than a verified original `.crate` archive. Its vendor
manifest claims the desktop lock's package checksum, and 50 source/license
files match upstream Git blobs, but the complete original archive checksum was
not independently verified. Re-run using verified registry artifacts before
relying on this result. Do not use the harness as evidence that the desktop
crate builds. The original application's native test suite, bindings generation
and platform runtime checks remain required.
