# Mobile verification record

Recorded 2026-12-08 on Linux x86-64 at head `4f472f8`, based on `arena/0.1.6-consolidation` at `a091a1d`. Commands ran from the repository root unless a path is shown.

## Passed

| Check | Command | Result |
| --- | --- | --- |
| Frozen install | `CHROMEDRIVER_SKIP_DOWNLOAD=true pnpm install --frozen-lockfile` | Lockfile up to date |
| Root lint | `pnpm run lint` | 4 tasks passed |
| Type check | `pnpm run check-types` | 10 tasks passed, docs 0 errors |
| Build | `pnpm run build` | 12 tasks passed |
| Format | `pnpm run format:check` | All matched files formatted |
| Desktop tests | `pnpm --filter desktop test` | 5541 passed, 54 skipped, one `PreviewApp.test.tsx` timeout under full-suite load. The same test passed alone in under 5 seconds |
| Package tests | `pnpm run test` | mobile-link 17, voice-ai 555, agent 24, preview 26 passed |
| Android unit tests | `cd apps/android && ./gradlew --no-daemon testDebugUnitTest` | 47 tests, 0 failures |
| Android lint | `cd apps/android && ./gradlew --no-daemon :app:lintDebug` | 0 errors, 41 warnings |
| Android APK | `cd apps/android && ./gradlew --no-daemon :app:assembleDebug` | `app-debug.apk`, 20 MB |
| Desktop Rust lib | `cargo test --locked --lib` | 1011 passed, 55 ignored |
| Link host tests | `cargo test --lib system::link::` | 21 passed |
| Rust clippy | `cargo clippy --locked -- -D warnings` | No warnings in this crate |
| Rust format | `cargo fmt --check` | Clean |
| Skills | `pnpm run skills:verify` | 54 locked skills verified |
| Secret scan | `pnpm run test:secret-scan` | Offline and live phases passed |
| CI guards | `node --test scripts/ci/*.test.mjs` | 631 passed |

The debug APK was inspected with `aapt2 dump badging`. It declares `com.mausvoice.mobile.debug`, version `0.1.0-debug`, and no `android.service.inputmethod` component. The SHA-256 of the inspected build was `eb5fee05252c8277c28d205d1a5103034b60089485277fbd0be88b35659a71ab`.

## Not run

| Check | Reason |
| --- | --- |
| Install and launch on a phone | No Android device or emulator in this environment. |
| Accessibility overlay on a phone | Needs a device with TalkBack and a third-party keyboard. |
| Pairing and sync against a running desktop | Needs a desktop build and two devices on one LAN. |
| Release workflow | The workflow only runs on `refs/heads/main` and needs signing secrets. |
| `pnpm gen:bindings` | The generator binary needs `libunistring.so.2`, which the sandbox sysroot does not carry. The committed `bindings.ts` already contains the Link commands. |

The full `pnpm run test` pass reported one timeout in `PreviewApp.test.tsx` under load. It passed alone in under 5 seconds, and CI `Desktop TS Unit Tests` passed on the same head.
