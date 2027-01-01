# One native recovery episode per wake, not one renderer command per notification

Date: 2026-12-26
Status: accepted

## Context

Issue #456 reports that mausVoice keeps its process and its windows across a Windows
sleep or hibernation but loses the dictation hotkey, produces no audio, and sometimes
ignores tray clicks. Five mechanisms combined to cause that.

1. Recovery was renderer-driven. `platform/windows/lifecycle.rs` emitted
   `desktop_resume`, and `AppSideEffects.tsx` answered it with
   `invoke("restart_key_listener")`. A wake that lands while the WebView is torn down,
   remounting, or busy has no listener, and nothing re-sends the event.
2. One wake produced two or three emissions (APM resume, console display setting,
   session unlock). The renderer restarted the keyboard child once per emission, so a
   single resume could tear down a working hook several times in a row.
3. The console display setting counted as a wake whenever it reported `On`. A monitor
   leaving DPMS, a KVM switching inputs and a manual display toggle all do that, and
   none of them is a resume.
4. `restart_key_listener` returning `Ok` proved that a child process had been spawned,
   not that `rdev::grab` installed. rdev can fail inside the child while the command
   still reports success.
5. Audio had no resume path at all. A WASAPI endpoint invalidated across a suspend
   reports `AUDCLNT_E_DEVICE_INVALIDATED` on the stream the app already holds, and
   nothing asked about it, so a keep-ready stream stayed dead while the UI still called
   the microphone ready. Microsoft documents the release and reopen this needs in
   <https://learn.microsoft.com/en-us/windows/win32/coreaudio/recovering-from-an-invalid-device-error>.

## Decision

`platform/resume.rs` owns one recovery episode per wake, in Rust.

- Every watcher signal goes through `note_signal`, which is a channel send. A signal
  therefore cannot arrive before the coordinator exists, and the renderer does not have
  to be mounted for recovery to run.
- `EpisodeTracker` coalesces signals that arrive within `COALESCE_WINDOW` and signals
  that arrive while an episode is in flight, so one wake is one episode.
- `run_episode` drives three steps in a fixed order: keyboard, audio, pill.
- Keyboard restarts the listener only when the strategy is `listener` and accessibility
  is authorized, then requires `await_proven_health` to report a proven hook. A spawned
  child is not evidence.
- Audio asks the capture worker whether the held stream still delivers. A fault token,
  an unusable sink, or no audio block within `CAPTURE_RESUME_PROOF` retires the stream
  and reopens it on the user's preferred device. A paused or stopped sink is not probed,
  and a recording owns the device, so a resume leaves it alone.
- Pill replaces a process that exited after it reported ready. It keeps the managed
  handle, so no second `manage` and no second startup state are needed: the handle's
  child, pipe and reader are swapped under their own locks, a generation counter stops
  the previous reader from clearing the new child's liveness, and the phase returns to
  `Starting` while the replacement runs so a surface probe waits instead of answering
  `composer`. The new child must report ready before the step reports `ok`, which is the
  same rule the keyboard step follows. A launch whose pill settled `Unavailable` is
  skipped, and a failed replacement clears the renderer's cached `native` answer so the
  next review opens in the composer.
- `desktop_resume` is still emitted once per episode, because the dashboard refresh and
  the renderer lifecycle bus read it. `desktop_recovery` carries the outcome, which step
  failed, and how long each took.

Why the pill is a step, in the code as it stands. Nothing repaired a pill whose child
exited. The managed `PillProcess` outlives its child, so `app.manage` would reject a
second publish and `PillFailure::ReaderEnded` is only reachable during startup. The child
quits on stdin end of stream, which `pump_messages` turns into `InMessage::Quit`, and the
desktop closes the pipe itself in `PillProcess::send` when a write fails, so an ordinary
transient pipe error removed the pill for the rest of the session. The renderer then kept
the `native` answer it cached at startup (`isNativePillAvailable` treats a native answer
as final), so `pill-review.actions.ts` opened reviews on a window that no longer existed.
A hard suspend, an undock, or the pill being killed are further ways in. The resume
episode is the only place in the launch that re-verifies native state, so it is where the
repair belongs.

Rejected. A second power watcher, because the existing one receives every message the
platform sends. A suspend-side lifecycle state machine, because nothing done during
suspend survives that the resume episode does not re-verify. A renderer retry loop,
because the renderer cannot observe the hook, the device or the pill process. A pill
respawn for a launch whose pill never became ready, because that is the retry
`native-pill-startup-never-blocks-setup` rejected; the skipped arm keeps that decision.

## Consequences

- Each subsystem proves itself instead of trusting a command's exit status.
- One wake costs at most one listener restart and one device reopen.
- The coordinator runs on its own thread, so a slow device open cannot block the Tauri
  main loop or the UI.
- Every episode leaves one line per step, such as
  `lifecycle: audio recovered in 210ms: reopened the held stream after the host declared the device gone`,
  then a summary such as
  `resume episode 3 (apm_resume,display_on) recovered in 690ms: keyboard=ok, audio=ok, pill=skipped`,
  and a `desktop_recovery` event carrying the same steps with their details.
- `pill=skipped` with `the pill process is still running` is the normal line. A
  replacement logs `Native pill overlay restarted after its process exited`, so a
  support answer can tell a repair from a healthy wake.
- The decision reads `PillProcess::reader_stopped()` directly. Its first version passed
  that flag into a parameter named `running` and tested it as the opposite, so a healthy
  pill answered `Stopped` and every wake would have replaced a live child. Arm tests
  built from hand-picked booleans cannot see a call site that inverts the meaning, so
  `a_resume_against_a_live_pill_leaves_it_running` drives `pill_state_after_resume`
  against managed state. Flipping the predicate back fails it and the arm test with
  `left: Stopped, right: Running`.
- Windows coverage, and what it cannot reach. The Windows-only message classification
  now runs on `windows-2022` in the `rust-windows-gated` job, which executes the
  `platform::windows::` tests on the target OS. `a_wake_from_the_pump_becomes_one_episode`
  sends the resume, display and unlock messages one wake produces through the real window
  handler and feeds what it reported to the real tracker and episode runner, so the seam
  between the pump and the coordinator is proven on Windows rather than only compiled.
  A hosted runner cannot suspend, hibernate or lock itself, so a real sleep, hibernate and
  lock still need `docs/windows-resume-manual-verification.md` on hardware before the
  issue is closed. The pill replacement is tested on Linux with real child processes for
  the handle swap, and its decision table runs everywhere; no test here spawns a real pill
  binary.

## Refinements after review (2026-12-27)

Review of the first version found five ways the episode could still be wrong, and each
one changed the code here.

- A reopened stream now has to deliver. `reopen_warm_after_retire` probes the new stream
  with `warm_delivers_within(WARM_READY_GRACE)` and closes a stream that opened but stayed
  silent, because "the slot has a stream" is the same class of false proof as "the spawn
  returned Ok".
- The strict device policy belongs to resume recovery and not to a device change. The
  same helper serves `refresh_warm_device`, where the chosen microphone is the device that
  just vanished, so `reopen_warm_after_retire` takes the flag from its caller: resume
  passes `true`, a device change passes `false` and keeps the ranked fallback.
- A lock that lands while an episode runs now re-checks the hook. A `SessionUnlock` that
  arrived during the episode used to be dropped as a duplicate of an episode that had
  already reported `keyboard=ok`, which is exactly the state a lock creates. The worker
  drains the queue after the steps and `run_episode_draining` asks the keyboard health
  machine again when the late signal is an unlock.
- A replaced child's unanswered clears are retired at installation. The reader for the
  old generation returns before its own withdrawal once the generation has moved, so
  `install_child` withdraws the pending declarations under the child lock. Without it the
  latch drops every later position save for the rest of the launch.
- A release that fails while this path retires the stream now has an owner.
  `rearm_blocked_release` schedules the one second retry for the current generation, so
  the microphone does not stay reserved past the hold when the reopen is the thing that
  failed.

A second review pass found two of those still incomplete, and both fixes moved a
boundary rather than adding a check.

- The unlock re-check only covered an unlock that arrived before the episode's last
  queue read. An unlock arriving after it was still folded into the window and dropped,
  so the episode reported a hook the lock had killed. Admission is now signal-aware: the
  tracker records the instant the hook was proven and the queue last read, and a session
  unlock that arrives after that instant starts its own episode. The drain loop reads the
  queue once more after a re-check, so `checked_at` is the instant after the last read and
  nothing between the two is lost.
- Recovery and voice-activation health both went through the capture worker's single
  latest-wins query mailbox. When the worker was busy, a health query replaced the parked
  recovery, the caller got `Unavailable`, and the microphone was never repaired. Recovery
  now has its own `repair_intent` mailbox, which the worker drains before any query, so a
  health query can only park beside it. `a_health_query_does_not_replace_a_parked_recovery`
  proves the order.

## What runs on Windows, and what needs hardware (2026-12-26)

The `rust-windows-gated` job on `windows-2022` runs `cargo test --lib` with the
`platform::windows::` filter, so the pump's own tests execute on Windows. Added there:

- `the_window_arms_the_display_subscription` creates the watcher's window class and a
  window, registers `GUID_CONSOLE_DISPLAY_STATE` with `DEVICE_NOTIFY_WINDOW_HANDLE`, and
  releases the handle. A rejected GUID or a wrong flag only logged an error at startup,
  and nothing ever arrived to reveal it.
- `the_payload_is_read_from_unaligned_bytes` and
  `a_message_that_declares_no_data_is_not_read_past_its_header` build the message from
  bytes at an odd address. The previous tests built an aligned `POWERBROADCAST_SETTING`,
  which is the shape the message does not promise.
- `the_pump_reports_each_power_event_it_receives`,
  `a_display_that_comes_back_after_an_off_is_a_wake_signal` and
  `a_display_that_blinks_is_not_a_wake_signal` send real messages to a real window and
  assert the reported `ResumeSignal`. `report` records into a `cfg(test)` thread-local so
  the assertion is on the signal the coordinator would receive.

The boundary that stays: Windows suspending, hibernating or locking the machine, and the
power manager emitting these messages because of it. No test can synthesize that, so
`docs/windows-resume-manual-verification.md` keeps the hardware procedure, and the PR
states that the hardware run has not happened rather than implying it has.

## Making the hardware run a verdict (2026-12-26)

The hardware run is the last acceptance criterion and it needs a Windows machine, so the
only thing the agent can improve is what the human produces with it. Two additions:

- `docs/windows-resume-manual-verification.md` names the exact artifact under test, its
  workflow run, its head and its SHA-256, so "a build from CI" is one file with one digest
  rather than a run URL.
- `scripts/verify/check-resume-log.mjs` reads the saved log and decides the outcome, and
  `scripts/ci/check-resume-log.test.mjs` gives every rule a log that must fail it, because
  a checker that always passes would be worse than none. Its rules restate the reading
  rules the procedure already had, so the procedure and the tool cannot drift without a
  test noticing.

The CodeRabbit base-branch list this work also needed is a separate decision, recorded
in `docs/decisions/coderabbit-reviews-every-stacking-base.md`.


## Second review round (2026-12-26)

A CodeRabbit review of the merged version found five defects that the first two passes
missed. Four of them are the same class as the earlier ones: a proof that does not prove
what its name claims.

- A restarted listener could never prove itself. `run_listener_thread` armed the grace
  timer with the value `fetch_add` returned, which is the generation before the
  increment, so `should_promote` never matched and the health machine stayed `Connected`
  instead of reaching `HealthyGrab`. `await_proven_health` therefore reported a working
  hook as failed on every resume. `claim_generation` returns the id it stores, and
  `a_connection_claims_the_generation_it_stores` pins the contract on a local counter so
  the test does not race the process-wide one.
- An unlock that arrived while the re-check ran was still folded into the report as
  `keyboard=ok`. The drain re-asks the hook up to `MAX_KEYBOARD_RECHECKS` times, and when
  a lock still lands after the last check the step reports `failed` with "the session kept
  locking". The bound keeps a machine that keeps locking from holding the episode open,
  and the failed step makes the episode `degraded` rather than `recovered`.
- A recovery proof that arrived while a take was recording was consumed and dropped. The
  worker is `Unavailable(Microphone)` during the take, `capture_recovery_rearms` refuses
  to act then, and consuming the generation left the proof unreachable once the take
  ended, so voice activation stayed unavailable for the rest of the launch.
  `capture_recovery_waits` leaves the count pending in exactly that case and every other
  state still consumes it as it happens, which is what stops an older proof from clearing
  a failure recorded after it.
- A replacement pill started on its default placement. The placement effect ran on mount
  and on a placement change, and a replaced child is neither. `usePillPlacementSync` adds
  `pillResyncRevision` to the effect, which the recovery listener bumps when it sees a
  replaced process, and its test covers mount, change, replacement and both skips.
- The audio test that proves a faulted callback is not delivery ordered its writer with a
  ten millisecond sleep, which a loaded runner can invert. It now delivers repeatedly
  until the helper has seen a block, and raises the fault before the counter moves, so the
  assertion no longer depends on the order of two writes inside one callback.

One suggestion was refused. The review asked the keyboard step to skip a listener that
health still reports healthy and restart it only when the evidence says it is dead. The
step restarts on purpose. A session lock can stop the hook delivering while the child
lives and the health machine still reports `HealthyGrab`, so the health answer is not
evidence that the hook works, and one restart per episode is the cost this design
accepts to avoid trusting it. The churn the earlier version had was several restarts per
wake, which the coordinator already reduced to one.

## Refinements after review (2026-12-30)

A full review of the merged head found five ways the recovery could still report the
wrong thing. Each one changed the code.

- A check is not a proof. The tracker recorded only a successful hook check, so an
  episode whose keyboard step failed left no instant to compare against, and an unlock
  that arrived after it folded into the window and never asked the hook again. The
  tracker now records the instant of the check whether or not it passed
  (`note_keyboard_checked`), and no recorded check at all, a panic for example, admits
  the next unlock as its own episode. Only a finished episode can be invalidated: while
  one runs the unlock folds in and the step's own re-check handles it, which is what
  keeps one wake at one episode. The first version of this rule left that term out, and
  `a_wake_from_the_pump_becomes_one_episode` on `windows-2022` reported two episodes for
  one wake.
- The arrival clock belongs to the reader. `note_signal` used to stamp the instant
  before queueing, so a reporter preempted between the two handed over a stamp older
  than a read that had already finished, and the episode coalesced an unlock it never
  saw. The channel now carries the signal alone and the worker reads the clock when it
  dequeues, which is the point where "the episode did not see it" and "it arrived after
  the read" become the same fact. CodeRabbit and CodeAnt both raised this on
  `d323e59c`, and it is the invariant `run_episode_draining` already states in prose.
- A silent replacement is a failure, not a release. `reopen_warm_after_retire` returned a
  boolean, so "a stream opened and then stayed silent" and "the hold policy asked for no
  replacement" were both `false`. It now returns `WarmReopen::Reopened`, `Silent` or
  `Released`, `AudioRecovery::Silent` maps to a failed audio step, and `Released` maps to
  skipped rather than ok.
- An early disconnect cannot publish `healthy_grab`. The grace timer promoted from
  `Connected` 750 ms after the control message, so a connection that died first left the
  timer armed for a listener that was gone. The loop now retires the generation of a
  connection that did not prove itself, and leaves a proven connection's id alone.
- A replaced pill cannot deliver events. The stdout reader dispatched every parsed line,
  and only the end-of-stream path compared generations. Admission was first added under the
  child lock that `install_child` takes before it advances the generation, which stopped a
  stale reader's click reaching the main window while that lock was held. The boundary below
  closes the window it left open.
- Admission and dispatch are one boundary. Checking the generation under the child lock
  and dispatching after releasing it leaves a window where a line already admitted lands
  on the window after the replacement installed. The reader now runs the check and the
  emit inside `with_admitted_event`, which holds a gate that `install_child` takes before
  it advances the generation. A replacement waits for an admitted event to finish, and the
  gate is separate from the child lock because the emit must not hold it.
- A replacement that stopped during the handoff fails the step. The child can report ready
  and exit before `settle_ready` runs, and settling `Ready` on it leaves the renderer on a
  native pill that is gone until the next resume. The restart now asks
  `replacement_survived_handoff` first and settles `StoppedAfterReady` when the answer is
  no. `child_exited` remembers the generation it observed, because `try_wait` reaps once
  and a second call on a reaped child would report it as running.
- The resume-log checker rejected a valid episode. It allowed two keyboard attempts where
  the coordinator allows one attempt plus `MAX_KEYBOARD_RECHECKS` re-checks, which is
  three. The guard now allows three, and its message names the real limit.
