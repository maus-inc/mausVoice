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
- `run_episode` drives two steps in a fixed order: keyboard, audio.
- Keyboard restarts the listener only when the strategy is `listener` and accessibility
  is authorized, then requires `await_proven_health` to report a proven hook. A spawned
  child is not evidence.
- Audio asks the capture worker whether the held stream still delivers. A fault token,
  an unusable sink, or no audio block within `CAPTURE_RESUME_PROOF` retires the stream
  and reopens it on the user's preferred device. A paused or stopped sink is not probed,
  and a recording owns the device, so a resume leaves it alone.
- `desktop_resume` is still emitted once per episode, because the dashboard refresh and
  the renderer lifecycle bus read it. `desktop_recovery` carries the outcome, which step
  failed, and how long each took.

Rejected. A second power watcher, because the existing one receives every message the
platform sends. A suspend-side lifecycle state machine, because nothing done during
suspend survives that the resume episode does not re-verify. A renderer retry loop,
because the renderer cannot observe the hook or the device. A pill respawn step, because
`native-pill-startup-never-blocks-setup` settles the pill surface once per launch and
rejects retrying it later in the session.

## Consequences

- Each subsystem proves itself instead of trusting a command's exit status.
- One wake costs at most one listener restart and one device reopen.
- The coordinator runs on its own thread, so a slow device open cannot block the Tauri
  main loop or the UI.
- Every episode leaves one line per step, such as
  `lifecycle: audio recovered in 210ms: reopened the held stream after the host declared the device gone`,
  then a summary such as
  `resume episode 3 (apm_resume,display_on) recovered in 690ms: keyboard=ok, audio=ok`,
  and a `desktop_recovery` event carrying the same steps with their details.
- Not verified here. The Windows-only message classification has never run, because this
  work was done on Linux. `rust-windows-gated` compiles them and
  `docs/windows-resume-manual-verification.md` is the procedure a person with the
  hardware runs before the issue is closed.
