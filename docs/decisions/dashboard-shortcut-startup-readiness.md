# Dashboard shortcut readiness at startup

Date: 2026-12-06
Status: accepted
Issue: #455

## Root cause

The persisted Zustand slice contains `local`, not `hotkeyById` or
`hotkeysStatus`. On a cold start the shortcut map is empty. Previously,
`AppWithLoading` showed the router when `initialized` and the Windows
elevation preflight were ready. `RootSideEffects`, inside that router, started
`loadHotkeys` only after user data and API keys had been loaded.

The dashboard's `DictationInstruction` asks `getHotkeyCombosForAction` for the
first dictate binding. With an empty map, the selector returns the platform
default: Fn on macOS, left Windows plus left Ctrl on Windows, or left Ctrl plus
left Alt plus Space on Linux. `HotkeyBadge` receives that fallback until
`hotkey_list` returns the configured row. The wrong value is a render-time
default, not an incorrect saved row or a keycap raster result.

## Startup sequence

1. Native setup completes database migration and opens the database before the
   renderer starts. The renderer synchronously hydrates the `local` Zustand
   slice; shortcuts and their status start in memory as empty and idle.
2. `AppWithLoading` displays the existing `LoadingApp` and mounts
   `AppSideEffects`. The hotkey strategy and other platform capabilities are
   probed independently. On Windows, the elevation preflight precedes the
   post-elevation initialization and shortcut read.
3. `AppSideEffects` resolves auth, refreshes the current user and preferences,
   and obtains the initial user/member stream. It sets `initialized` when its
   stream and refresh readiness conditions have completed. The shortcut read
   can finish before or after this work.
4. After elevation, `AppWithLoading` starts `loadHotkeys` outside the router.
   The action sets `hotkeysStatus` to loading, waits for queued shortcut writes,
   and reads the local repository. Request identity, clear generation, write
   revision and map identity checks reject superseded or racing results. The
   complete map, ID list, success status and snapshot marker are published
   together. The marker survives later refreshes so a remounted sync owner can
   distinguish an authoritative empty list from an uninitialized one. An
   optimistic edit alone does not mark the whole list as loaded. The action
   reports whether its own request published without a clear intervening. After
   a failed or superseded style-conflict reload, the editor preserves its draft
   and disables Save until a successful snapshot updates the conflict baseline;
   it then asks the user to review before saving again.
5. The main router and initial dictation owner appear only after elevation,
   initialization and a successful shortcut read. A successful empty list is
   authoritative and still uses the platform defaults. The router remains
   available during later refreshes, and the dictation owner remains mounted
   across later reinitialization. Normal edits update the store immediately.
6. The separate composer window has no dashboard. It keeps its existing
   initialization gate but does not wait for shortcut loading, so its ready
   handshake is not blocked by the database read.
7. `AppSideEffects` owns main-window native synchronization and reacts to
   changes in strategy and grab-relevant state. It does not push an uninitialized
   shortcut map before the first complete snapshot. A successful load requests
   one best-effort native sync when the strategy is known; a later strategy
   change triggers the subscriber and reports an initial activation failure.
   Once a snapshot has loaded, edits still trigger sync during later refreshes.
   Secondary windows do not issue the load-triggered process-global sync. The
   UI does not wait for native IPC.
8. `RootSideEffects` still starts dictionary, tone, app-target and tool loading
   after the router opens. These are not prerequisites for the shortcut badge.
   `keycap3d.prewarm` remains scheduled separately, and `Keycap3d` renders its
   legend independently of its asynchronously generated decorative raster.

A failed shortcut read shows a retry action. A read or write-queue wait that
stalls for 30 seconds is reported as a failure and can be retried; a late result
cannot publish. An initialization stall offers an app reload after 30 seconds.
Neither timeout declares data ready. The interrupted local-data-clear dialog
remains reachable before the router, because the clear can itself block reads.

## Verification and boundary

Deferred-read tests cover both initialization orders, the first dashboard
commit, stale and out-of-order reads, concurrent edits, failure, retry, timeout,
StrictMode and navigation. The persistence regression saves through the existing
editor path, resets the store, and reloads the written value. A published style
replacement also forces a racing read to retry, although that replacement is
not on the write queue: the read cannot detect a database change whose renderer
has not yet published, or serialize a write from another renderer. This diff
also fences native hotkey sync against a local-data clear: renderer requests
carry the captured clear generation, Rust serializes listener/compositor updates
with the native write gate, and the clear path stops the listener and requests
empty listener/compositor bindings before it marks the wipe ready. Native tests
cover stale-generation rejection and clear/sync ordering. They do not prove
physical OS grab release or behavior on a real compositor; a failed clear keeps
its recovery gate closed for retry.
