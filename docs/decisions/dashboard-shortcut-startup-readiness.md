# Dashboard shortcut readiness at startup

- Date: 2026-12-06
- Status: accepted
- Issue: #455

## Root cause

The desktop persisted Zustand slice contains `local`, not `hotkeyById` or the
shortcut load status. On a cold start the hotkey map is empty and
`settings.hotkeysStatus` is `idle`. Previously, `AppWithLoading` revealed the
router as soon as initialization and the Windows elevation preflight were ready;
`RootSideEffects`, inside that router, then started the database read.

`HomePage` renders `DictationInstruction`, which calls
`getHotkeyCombosForAction` before passing the first combination to `HotkeyBadge`.
An empty map is indistinguishable to that selector from an unconfigured action,
so it supplies the platform default (Fn on macOS; left Windows plus left Ctrl on
Windows; left Ctrl plus left Alt plus Space on Linux). That value is a render-time
fallback, not a default stored in the map. A saved custom row replaces it when
`hotkey_list` finishes. Thus the flash was a readiness race, not a stale Zustand
snapshot, an outdated preference, or a keycap raster choosing the wrong label.

## Sequence and contract

1. `store/index.ts` synchronously hydrates the persisted `local` slice after the
   guarded legacy-storage migration. The in-memory shortcut map remains empty.
2. `AppWithLoading` mounts `AppSideEffects` and the loading screen. The hotkey
   strategy/capability probe runs independently. Elevation preflight must settle
   before post-elevation auth, user initialization, or the shortcut read start.
   Windows decline and interrupted-local-data-clear dialogs remain available
   outside the router; only the main window can complete the clear.
3. After elevation, auth resolves (with its existing safety fallback). The
   member/user reads and `refreshCurrentUser` run; the latter coordinates user
   and preference reads with their write queues. `AppSideEffects` sets
   `initialized` after its stream and refresh readiness conditions are met.
   Those operations and shortcut loading can finish in either order.
4. Also after elevation, `AppWithLoading` starts `loadHotkeys` without waiting
   for the router. It sets the status to `loading`, waits for queued shortcut
   writes, and reads `hotkey_list` from the local repository. A request ID,
   clear-generation token, write revision, and store-snapshot checks prevent a
   superseded or racing read from publishing. Validation and replacement of the
   full map, ID list, and `success` status are one synchronous store update.
   The action returns whether its own request published, so an explicit conflict
   reload cannot mistake a different request's success for its own. A genuinely
   empty successful list is usable and correctly resolves defaults; an
   unresolved or failed read is not.
5. The main router is first revealed only when elevation, `initialized`, and a
   successful complete shortcut snapshot are all ready. Its first dashboard
   `DictationInstruction` therefore sees the configured row (or the correct
   default after a successful empty result). Once started, the router remains
   mounted during later shortcut refreshes; the instruction shows loading or
   retry instead of claiming the previous snapshot is current. The main-window
   dictation owner also waits for initialization and shortcuts on its first
   mount, then stays mounted during later reinitialization so an active take is
   not torn down. Ordinary edits continue to publish optimistically, with
   queued persistence and rollback.
6. The floating composer does not render the dashboard and must deliver its
   `composer-ready` handshake within 15 seconds. Its separate webview keeps the
   existing initialization gate but does not wait for the shortcut read; that
   read runs in the background and cannot own process-global native grabs. A
   failed background read is logged and recorded as an error, but does not show
   an unrelated shortcut-retry toast over the composer. Other views still notify.
7. Native shortcut synchronization is independent of visual readiness. The
   main-window subscriber waits for both a successful snapshot and a known
   strategy, then resynchronizes when grab-relevant inputs change. The loader's
   own best-effort synchronization is detached and also main-window-only; it is
   scheduled in the same turn as publication, and the subscriber defers to that
   push for the same successful read. If the strategy arrives later, the
   subscriber handles it. Load-triggered and subscriber failures share one
   notification episode, and any complete current native sync ends that episode.
   An older activation failure cannot notify for a newer snapshot. Automatic
   requests and post-save syncs recheck readiness, main-window ownership and the
   clear generation when the native queue runs and between its two commands. If a
   refresh begins after a complete snapshot was captured, a queued or partially
   dispatched push may continue that last complete snapshot while the refresh is
   loading or failed, but only while its map and ID list identities, actual native
   payload, strategy, clear generation and ownership remain unchanged and no
   shortcut write was pending or intervened. It still reports `false` while the
   current read is unready; it does not construct a push from the incomplete map.
   If the refresh fails, the app keeps its retry state visible. It can also
   restore the last complete snapshot with committed or rolled-back in-process
   edits once the shortcut write queue drains. Recovery requires a complete read
   in the same clear generation and rechecks the write revision, snapshot,
   strategy and ownership between commands. A newer read takes precedence. It
   coalesces repeated requests while an IPC is pending and does not use pending
   optimistic edits. If the native strategy or a shortcut edit arrives after the
   failed read, the mounted subscriber requests recovery again. A later edit must
   commit or roll back before its value can reach native code. The subscriber
   leaves the initial error transition to the loader so it does not queue the same
   recovery twice. Database migration pauses native activation. A retry that may
   replace the database invalidates the snapshot, any in-flight read and retained
   recording restore candidates; shortcut reads are held until that retry settles.
   An asset-only retry preserves provenance and resumes activation when it ends.
   A failed first read cannot recover from defaults, including when its strategy
   arrives later. This fallback
   represents the last known in-process state, not
   proof that an external process did not change the database. Binding order is
   part of the subscription fingerprint because the bridge selects the first
   eligible chord for each action. While an optimistic row write is pending,
   complete native pushes wait for the last writer to reconcile the durable or
   rolled-back store. Settings and onboarding share durable per-ID baselines and
   revision guards, and restore both list and map order when a deleted row returns,
   including when a later save
   succeeds. Settings and onboarding capture the shortcut snapshot and the latest
   confirmed activation revision when a native queue entry starts. A failed entry
   cannot report a newer snapshot or a failure superseded by a later success.
   Settings rows observe complete current activations from every sync caller, so a
   successful edit in another row or an automatic recovery clears an old warning.
   A success queued before a newer failure does not hide that failure. A skipped
   retry or a stale, partial success does not clear a warning. Clear invalidates
   warnings from the previous generation, and unmounted rows release their status
   subscriptions. A style or language group save retries an obsolete activation
   once when a complete snapshot is ready. It waits for that attempt before closing
   and reports a current retry failure. If a refresh or optimistic edit makes the
   snapshot unready, the editor keeps the committed draft open for retry instead.
   A native success here means the IPC accepted a complete current payload, not that
   physical key capture was verified. An already dispatched native command cannot
   be cancelled; a later stable snapshot queues a fresh sync.
   If recording stops while a read is pending or failed, a removal-only task
   uses the idle payloads saved with the last native pushes, not the incomplete
   store. Listener and compositor payloads are tracked separately because one
   command may have completed while the other was skipped. Each cleanup is
   attempted even if the other fails, unless recording resumes or ownership
   changes between them. Shared combinations remain when another action owns
   them. If a database-replacing retry invalidates those idle payloads, cleanup
   sends empty sets instead; an in-flight old idle push is followed by empty sets
   on both still-owned targets before any later queued complete snapshot. If a
   native push rejects, its outcome can be partial or unknown, so cleanup for
   that target conservatively removes all its grabs until a successful complete
   refresh restores the normal set.
   If a new take starts while an idle cleanup is already in flight, a queued
   restoration can reapply the last *confirmed* recording payload from the same
   clear generation, database revision and strategy, even if the refresh later
   fails. An older IPC finishing after database replacement cannot make its
   retained payload eligible for restoration. It never constructs a recording
   payload from an incomplete map or revives one across a clear. During an
   optimistic write with a still-successful loaded snapshot,
   it can instead use the recording variant derived from the last successfully
   applied idle snapshot; it never uses the pending row. Without a safe payload,
   restoration cannot guarantee a grab until a complete snapshot is synchronized.
   A native activation failure is reported without discarding loaded bindings.
8. `RootSideEffects` starts dictionary, tones, application targets, tools and
   other background work after the router mounts. These are not added to the
   shortcut gate. Dashboard keycap prewarming schedules worker-only raster work
   independently; `Keycap3d` can show its readable flat fallback while a raster
   is pending. Neither the raster nor native synchronization delays the router.

A failed or 30-second-unresponsive shortcut load shows a retry action, never a
fabricated default. The existing user initialization can also remain pending
indefinitely, so after 30 seconds it offers a renderer reload rather than treating
unknown data as ready. The initialization watchdog also restarts if a later auth
change makes initialization pending again. Composer initialization errors are
not masked by the background shortcut read. Both watchdogs are recovery
boundaries, not delays on the successful path. Late shortcut completions after timeout, clear, reset, or a newer
request cannot publish. Reloading reinitializes queues and is also the fallback
if a stuck write prevents a shortcut retry from completing.

## Shortcut editors

The style replacement publishes its committed `switch-to-style:` group inside
its write-queue entry. The other reachable row editors write different actions:
`ShortcutsDialog` edits `switch-writing-style-forward` and
`switch-writing-style-backward`, not that prefix; the assistant dialogs edit
`agent-dictate`; and onboarding edits `dictate`. The language transaction owns
only dictation and additional-language rows. Its draft reads the same lowest-ID
primary dictate row the transaction will replace, including a cleared row;
other dictate rows remain separate, and only a genuinely missing row gets a
platform default. Per-row optimistic revision markers keep a later edit or
deletion from being republished by an earlier group transaction, without hiding
a queued change to another row. The markers are retained while shortcut writes
are queued and discarded once the queue drains. A primary language not edited in
this dialog follows the current user preference without resetting shortcut edits
or their comparison snapshot, and is not written by Save. An explicit primary
edit joins the separately serialized user-mutation queue even if the current
preference happens to match: that matching value may itself be an uncommitted
write which later rolls back. Tones are refreshed for that explicit edit too.
A second style dialog cannot edit while its save is in flight, and secondary
webviews cannot acquire write leases. The native expected-group comparison still
rejects a conflicting style group
written by another process. A future row editor for `switch-to-style:` would
need the optimistic-publication and rollback rebasing used by the dictation
transaction before it could safely overlap this replacement.

Both editors retain a rejected draft and disable saving until the user explicitly
reloads the current shortcut group. A failed, superseded, or late reload cannot
replace a draft from a different dialog session. Dictation language changes may
already have committed before a shortcut conflict, and the warning says so. If
native activation fails or a readiness guard skips any required native command
after a group transaction commits, retry compares against that committed group;
a later change still produces a conflict. Saving is disabled while shortcuts
are loading, without discarding the draft, and a refresh that starts after Save
is reported without waiting for the refresh inside the write queue. The quick
assistant shortcut editors hide their controls while shortcuts are unready and
keep an activation warning and retry action if their own saved change could not
be activated. An interrupted quick recorder releases its focus guard; an already
committed edit remains available for activation retry. The feature-release
practice page also hides its shortcut while a refresh is unresolved. Preview and
local-clear ownership still suppress native pushes.

Starting a shortcut recorder also preserves its focus and original comparison
baseline through a refresh, even before the first key is pressed. Tone changes
that arrive while recording are applied when recording ends; Save while still
focused completes the rows from the current tone list and the same shortcut
comparison snapshot. When the draft has been edited, newly visible rows also
use that baseline rather than a newer optimistic shortcut that may not persist.

## Local clear and native limitations

The main-window clear gate sets its marker and generation before waiting for
writes. Shortcut-row saves and deletes, dictation-language transactions and
onboarding edits keep their leases until the durable write and any rollback
finish, but release them before awaiting native activation. Their durable-write
queue is also independent of the native queue, so a stalled shortcut activation
cannot hold a completed edit's lease or block a later database write. The
activation retains its original clear generation and cannot regain authority
after a clear. If account deletion fails before the local wipe and the clear gate
reopens, the app reloads the intact shortcuts under the new generation instead
of relying on an invalidated activation.

Once existing write leases have drained, teardown stops the listener and owned
recorder before waiting for the hotkey queue. It then queues empty listener and
compositor payloads behind any already-dispatched native sync. If that queue
does not settle within ten seconds, the waiter reports failure but does not
cancel the IPC or release its queue position. A retry joins the same pending
cleanup; it cannot finish the clear ahead of a late result. The dialogs still
attempt the data wipe, but keep the browser and native recovery markers and
report incomplete cleanup until a retry succeeds. Empty Wayland cleanup does not
require the trigger script that nonempty bindings need.

Compositor IPC runs off the UI thread. A native lock stays with the worker
until its actual OS operation finishes, even if the renderer stops waiting or
reloads. Nonempty work queued before a native clear checks its captured clear
generation again after acquiring that lock; empty recovery work remains allowed
while the native gate is closed. Native listener starts, retries and restarts
also recheck their captured generation inside the same lifecycle lock used by
clear's native listener stop. A start that was already running is stopped after
it releases the lock; a queued old start cannot restart it after the clear.

A helper that never finishes can still require external intervention: retries
remain incomplete rather than claiming it was cancelled. The listener-combo
command is still synchronous, can block on the keyboard child's stdin, and has
only a per-renderer queue, not a native clear-generation barrier. In particular,
a delayed nonempty listener-combo IPC from a destroyed renderer can race another
renderer or a native clear; this change does not establish its cross-renderer
ordering. Other pre-existing limits remain: a stalled durable write or another
operation holding a write lease can prevent teardown from starting; a listener
or recording stop can itself hang; the keyboard child can log stdin failures
without propagating them; and some Wayland compositors can skip configuration or
ignore reload failures. A resolved IPC is therefore not proof that physical
grabs were removed or activated.

## Verification

Deferred-promise tests exercise both initialization orders, delayed and empty
reads, failure/retry, stale requests, timeout and late completion, restart,
navigation after startup, edits racing reads, style-group replacement, elevation,
clear recovery, composer independence, native-sync ownership and strategy order.
Additional tests cover overlapping optimistic saves/deletes, mixed outcomes and
bridge priority, activation-warning retry, explicit/untouched language intent,
and in-flight clear IPC ordering. Activation tests hold real renderer queue
entries with mocked native IPC. They cover stale failure across settings rows and
onboarding, recovery from another row or an automatic read, a newer failure after
an earlier success, stale and skipped successes, local clear, and editor unmount.
Style and language group tests start recording during a held activation, then
check newer success and failure. Separate microtask-order tests observe both
atomic publication before a later edit
and a reread when an edit runs before the
read continuation. Deferred native tests cover a refresh starting after
publication, a queued push, the boundary between the bridge's two IPCs, and
invalidation by ownership, clear, intervening or already-pending writes, and
newer snapshots. Mounted-subscriber tests exercise real queued persistence with
mocked native IPC, including save success and rollback before and after a failed
refresh. They check a late strategy, later committed and rolled-back edits, and a
failed first read with no safe snapshot. They also check the final listener and
compositor payloads, migration invalidation, superseding reads, coalesced retries,
and notification recovery. Migration tests cover interrupted reads, queued and
partial native pushes, asset-only retries, and recording payloads confirmed or
in flight before a database replacement.
The dialog transaction tests cover a cleared primary row and simultaneous edits
to different dictate rows. The clear-ordering tests hold each IPC in turn,
exercise a timed-out cleanup and retry in both destructive dialogs, and check
that listener/recorder stops are not held behind it. Additional save/delete,
language and onboarding tests keep native activation pending while checking that
clear still waits for a separate durable write. A cancelled-clear test reloads
the unchanged database and reactivates its shortcut under a fresh generation. A
native worker test drops an IPC waiter, begins a clear and confirms that queued
stale compositor work is rejected before empty cleanup runs. A separate native
test holds the listener lifecycle lock across a clear and rejects the queued old
start. The keycap raster itself and its existing fallback remain unchanged.
