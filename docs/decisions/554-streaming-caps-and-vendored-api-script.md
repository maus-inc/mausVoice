# Streaming caps live in a dependency-free module

Two simplifications on branch `lean/simplify-custom-streaming-bytes` were reverted
after the CI guards caught them. Both are recorded so the next agent does not
repeat them.

## Folding a constants module into a session module closes a cycle

`apps/desktop/src/sessions/streaming-limits.ts` was folded into
`streaming-session.utils.ts` to drop a file. `repos/transcribe-audio.repo.ts`
reads `MAX_TRANSCRIPT_CHARACTERS`, and the session module imports the session
classes, so the fold created

```
repos -> sessions/streaming-session.utils -> sessions/base-api-transcription-session
      -> actions/transcribe.actions -> repos/index -> repos/transcribe-audio.repo
```

`node --test scripts/ci/*.test.mjs` reported 12 new cycles. The caps now live in
`sessions/streaming-limits.ts` again, which imports nothing, and the repository
imports that module directly. The session module re-exports the four names so
its twelve consumers did not change.

Rule. A module that a repository or action reads must not import a session,
because the session layer imports actions. Check the import-cycle guard before
merging any fold that crosses those layers.

## A vendored plugin's declared asset is source, not build output

`patches/tauri-plugin-websocket/build.rs` calls
`.global_api_script_path("./api-iife.js")`, and `tauri-utils` canonicalizes that
path while building. Deleting the file as unused build tooling failed
`clippy` with `failed to canonicalize global API script path` and took the Rust
build with it. The file is restored and the rollup and TypeScript configs that
generate it stay out of the tree, because nothing runs them here.

Rule. Before deleting a file under `patches/`, grep the crate's `build.rs` for
`./(file)` paths and confirm each one still resolves.
