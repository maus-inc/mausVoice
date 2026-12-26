# The vendored toolchain follows the pin instead of repeating it

Date: 2026-12-25
Status: accepted

## Context

`setup-toolchain.sh` installed the payload's Rust channel from three hardcoded
`1.88.0` globs. Nothing compared that channel with `rust-toolchain.toml`. The two
files are independent, so moving the pin moved every `cargo` command onto a
compiler the payload does not carry, and the first symptom arrived hundreds of
lines into a build: either `package X requires rustc 1.NN or newer` from the
payload's older compiler, or rustup trying to download the pinned channel on the
host whose reason for using the payload is that it cannot.

Measured on 2026-12-25, before the guard existed. The base tree at `d81bed5`
lints clean under the payload's 1.88.0 and fails
`cargo clippy --all-targets -- -D warnings` with 15 errors under 1.97.0: 13
`manual_is_multiple_of`, 1 `cloned_ref_to_slice_refs` and 1 `unused_assignments`.
A pin bump therefore cannot land on its own. It has to travel with the lint work
and with a payload rebuilt at the new channel.

## Decision

`setup-toolchain.sh` reads the payload's channel from
`rust/toolchain/rustc-<version>-*.tar.xz`, reads the pin from
`rust-toolchain.toml`, and refuses to install when they differ. The refusal names
both versions and the rebuild instruction. The three hardcoded version globs are
gone, so a payload rebuilt at a new channel needs no script change.

## Consequences

A payload that lags the pin now stops at the first line of setup with an
actionable message instead of at crate 300 of a build. Moving the pin no longer
requires editing the script, which is what makes a payload rebuild a
payload-only change. The guard rebuilds nothing: until `vendor/sandbox-toolchain`
carries the pinned channel, a restricted sandbox reports the mismatch and stops,
and that is the intended behaviour.
