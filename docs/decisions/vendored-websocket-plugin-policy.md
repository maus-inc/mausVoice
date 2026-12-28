# The WebSocket plugin is vendored to enforce a native egress policy

Date: 2026-12-27

## Decision

Realtime providers that speak over WebSockets use a vendored copy of
`tauri-plugin-websocket` 2.3.1 at `patches/tauri-plugin-websocket`, wired as a
path dependency. It is the fourth path-patched crate in the tree, after
`block-0.1.6`, `rdev` and `sherpa-onnx-sys-1.13.5`.

The vendored copy adds one behaviour the published crate cannot express. Every
connection is checked against a native destination policy before the handshake,
and the check is repeated before the connection is registered:

- `wss://api.openai.com` and `wss://api.x.ai` are trusted because the app ships
  those provider integrations.
- Loopback hosts are permitted, and plaintext `ws` is permitted only for them.
  Every other origin needs an OS dialog approval, kept in memory for the app
  session and never written to saved settings.
- A URL with a username, a password, or a fragment is rejected outright, so a
  saved or pasted endpoint cannot smuggle a different host past the policy
  through userinfo or a fragment.
- Session approvals are cleared by the local-data clear path, which also drains
  active sockets. Connections that complete after a clear are refused
  registration through an epoch check.

The renderer never decides whether a destination is allowed. It asks the plugin
to connect, and the plugin answers. That keeps the API key, which travels in the
handshake headers, inside a boundary the renderer cannot widen.

## Why not depend on the published crate

The published crate connects to any URL the renderer passes. A custom streaming
provider is user configuration, and configuration is untrusted input: a pasted
or imported endpoint must not be able to receive the key or the microphone by
default. Enforcing that in TypeScript would put the guard on the untrusted side
of the boundary. The dialog approval also has to be OS-owned, which is a native
capability.

## Dependency ranges in the vendored manifest

The vendored `Cargo.toml` uses ranges (`tauri = "2.13"`, `tauri-plugin = "2.5"`,
`tauri-plugin-dialog = "2.9"`, `thiserror = "2"`) rather than exact pins. Exact
pins were what broke the graph when the base branch moved from Tauri 2.10 to
2.13 during this branch's life: the vendored crate demanded `=2.10.3` while the
app demanded `=2.13.1`, and `cargo` cannot satisfy both.

Ranges let the vendored crate follow the app's lockfile. Keep it that way. When
the base bumps the Tauri stack, the plugin moves with it and no separate edit is
needed. A future upstream rebase of this crate should re-apply the policy diff
in `src/lib.rs` and `src/policy_tests.rs` on top of the new version, then run
`cargo fmt` and the crate's policy tests.

## Verification

- `cargo metadata --locked` resolves the merged graph with the relaxed ranges.
- `cargo fmt --check` passes for `apps/desktop/src-tauri`.
- The policy has unit tests in `patches/tauri-plugin-websocket/src/policy_tests.rs`
  covering the origin checks and the epoch behaviour.
- `apps/desktop/src/sessions/native-websocket-adapter.test.ts` and
  `native-websocket-plugin-buffer.test.ts` pin the renderer side of the contract.
