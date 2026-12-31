# Manual verification of resume recovery on Windows

Issue #456 requires a person with Windows hardware to run this. The automated coverage
stops at the OS boundary, and this procedure covers the part past it.

The `rust-windows-gated` job on `windows-2022` executes the pump's own tests, so those
run against Windows and not against a Linux reimplementation. They prove:

- the subscription is accepted by the power manager
  (`the_window_arms_the_display_subscription`),
- an unaligned, `DataLength`-bounded `PBT_POWERSETTINGCHANGE` payload decodes correctly
  (`the_payload_is_read_from_unaligned_bytes`,
  `a_message_that_declares_no_data_is_not_read_past_its_header`),
- a real window routes an APM resume, a session unlock and a display wake to the signals
  the coordinator acts on, and a display blink to no signal at all
  (`the_pump_reports_each_power_event_it_receives`,
  `a_display_that_comes_back_after_an_off_is_a_wake_signal`,
  `a_display_that_blinks_is_not_a_wake_signal`).

What no test can produce is Windows suspending the machine, hibernating it, or locking
the session, and the OS delivering those messages as a result. That delivery, the hook
teardown it causes, and the device reacquire it forces are what this procedure checks.

Run this against an installed build from CI, not a local debug binary, so the pill
sidecar and the transcription binaries are the ones a user gets.

## The build under test

The artifacts from the workflow run below, which built `54893b2ed26ab7f3184328c7c1e35c984c4c7515`,
the head of pull request #555. That head carries every log line the reading rules below
quote, the held path included, because no log format changed after it, checked through
`6a88ef35`. Every digest below was measured from two downloads of this run, and the two
downloads agreed. A re-run of the workflow builds different bytes, so hash what you download
from this run and not what another run produced.

Two recovery steps did change after that build, and a build from it reports them the old
way. `11436240` introduced the listener generation the resume step claims before it waits
for the hook proof, so a restarted hook can be reported as failed without it. `c1440a87`
added the check that a replacement pill survived its handoff, so a replacement that had
already stopped can be reported `pill=ok` without it. Test a build from a head that
contains both, and read the table as the record of the digests measured on `54893b2e`
rather than a hash of the head you test:

| | |
| --- | --- |
| Workflow run | `http://github.com/maus-inc/mausVoice/actions/runs/52453781726` |
| Head | `54893b2ed26ab7f3184328c7c1e35c984c4c7515` |
| x64 artifact | `mausvoice-windows-x64` |
| x64 MSI | `mausVoice_0.1.6_x64_en-US.msi`, 39,784,448 bytes, `7b0bb343e62154c8b07b827ba1c87f941fc5cb490f1bac1b555fc2aaf7c4862b` |
| x64 setup | `mausVoice_0.1.6_x64-setup.exe`, 30,393,521 bytes, `cfb84dcddf97460d36df627a39b991ad47e640e122d12f9e4df295132edcbc36` |
| ARM64 artifact | `mausvoice-windows-arm64` |
| ARM64 MSI | `mausVoice_0.1.6_arm64_en-US.msi`, 38,354,944 bytes, `8e0fe8bee869a01327068a91941451f21edecaff3bae07bc28dd1b65a5b5c2bb` |
| ARM64 setup | `mausVoice_0.1.6_arm64-setup.exe`, 28,186,323 bytes, `2921e0a9771edc401219cb2871b25d71b718ba4884f9604db293c2969cc1f0a9` |

```bash
gh run download 52453781726 --repo maus-inc/mausVoice --name mausvoice-windows-x64 --dir resume-build-1
find resume-build-1 -name '*.msi' -exec sha256sum {} +   # equals the x64 MSI digest above
find resume-build-1 -name '*.exe' -exec sha256sum {} +   # equals the x64 setup digest, when you install that one
```

On an ARM64 machine download the other artifact, and hash the installer you will actually
run rather than the one you happened to fetch:

```bash
gh run download 52453781726 --repo maus-inc/mausVoice --name mausvoice-windows-arm64 --dir resume-build-arm
find resume-build-arm -name '*.msi' -exec sha256sum {} +   # equals the ARM64 MSI digest above
find resume-build-arm -name '*.exe' -exec sha256sum {} +   # equals the ARM64 setup digest, if you use it
```

The artifact keeps the installer's own subdirectory, so the MSI lands under
`resume-build-1/msi/` and the NSIS setup under `resume-build-1/nsis/`, which is why the
hash walks the tree. Install either one; the MSI runs the same app.

Change the run id to the head you are testing. A run whose artifact no longer exists is
expired, and the procedure has to be repeated against a current one. The digest in the
table belongs to that one build, and the MSI of another run has a different one. For the
head you test, download once into `resume-build-1`, write down the hash that download
prints, then download the same run again into `resume-build-2` and hash that. Use a fresh
directory each time, because `gh run download` refuses to overwrite files and a failed
download would leave the earlier files for `find` to hash again. Compare only hashes from
downloads that exited 0.

## Configurations to cover

CI builds two Windows installers, `mausvoice-windows-x64` on `windows-latest` and
`mausvoice-windows-arm64` on `windows-11-arm`, so both are supported configurations and
the acceptance criterion is met only when the pass below runs on each of them.

| Configuration | Artifact | Requirement |
| --- | --- | --- |
| Windows 10 or 11, x64 | `mausvoice-windows-x64` | required |
| Windows 11, ARM64 | `mausvoice-windows-arm64` | required on an ARM64 device |

An x64 installer runs on ARM64 Windows through emulation, so the ARM64 pass needs the
ARM64 artifact. Hash the installer you install, whichever of the two it is.

A virtual machine does not satisfy this. The pass depends on the host firmware suspending
and restoring the machine, and a guest reports the resume only when its host does. Use
physical hardware, or a machine whose firmware sleep state is real rather than a guest
power-off.

## What the installer contains

The tester can check, before touching the machine, that the installer carries the recovery
code the scenarios exercise. The main binary sits in the MSI's `Path` stream, and these
strings are what `platform/resume.rs` writes and what the checker reads:

```bash
pip install olefile cabarchive
python3 check-installer.py resume-build-1/msi/mausVoice_0.1.6_x64_en-US.msi
```

`check-installer.py` is this file, saved beside the download:

```python
import cabarchive
import olefile
import sys

msi = sys.argv[1]
if not olefile.isOleFile(msi):
    sys.exit(f"{msi} is not an MSI. The streams live in the MSI, not the setup exe.")
ole = olefile.OleFileIO(msi)
big = max(("/".join(e) for e in ole.listdir()), key=lambda n: ole.get_size(n))
arc = cabarchive.CabArchive(ole.openstream(big).read())

mains = [
    name
    for name in arc
    if arc[name].buf[:2] == b"MZ" and len(arc[name].buf) > 50_000_000
]
if len(mains) != 1:
    sys.exit(f"expected one app binary in {msi}, found {len(mains)}")

binary = arc[mains[0]].buf
missing = [
    needle
    for needle in [
        "lifecycle: resume episode",
        "a session unlock arrived after the keyboard step",
        "no capture stream is held",
        "is not present on host",
        "Native pill overlay restarted after its process exited",
    ]
    if needle.encode() not in binary
]
for needle in missing:
    print("NO ", needle)
sys.exit(1 if missing else 0)
```

It exits 0 when every line is present and 1 with the missing ones named. Run it on the
ARM64 file in `resume-build-arm/msi/` for the ARM64 configuration.

Both installers of run `52453781726` printed `yes` for every line: the x64 `Path` stream is
60,583,424 bytes and the ARM64 one is 51,654,656. A build that printed `NO` would be a
build without the recovery code, and the pass would prove nothing.

## Before you start

1. Install the build under test and launch it.
2. Open the log directory, `%LOCALAPPDATA%\com.mausinc.desktop\logs`. The app writes one
   file per launch named `mausvoice_<date>_<time>.log` and keeps the last ten. Recovery
   lines are logged at info level, which is the default, so nothing has to be turned on.
   Set `MAUSVOICE_LOG=debug` before launching when a step needs more detail.
3. Pick the microphone you want to test with in Settings, Audio. Note its name.
4. Set the hotkey to a combination you can press one-handed.
5. Unplug every second microphone and webcam with a built-in microphone, so a device
   change mid-test is unambiguous. Scenario 10 is the exception: keep exactly one second
   microphone connected for it and unplug only the microphone you picked in step 3.

## What a successful episode looks like

After every wake, watch the log for four lines in this order, once per episode. Each
line below is the message part, and the app prefixes every line with
`[date][time][level][target]`.

```
lifecycle: WM_POWERBROADCAST resume (event=18)
lifecycle: apm_resume reported
lifecycle: keyboard recovered in 640ms: restarted, health healthy_grab
lifecycle: resume episode 1 (apm_resume) recovered in 693ms: keyboard=ok, audio=ok, pill=skipped
```

Search the log file for `lifecycle: resume episode` to find every episode in a session.
Both the start line and the summary line begin with those words, so count only the lines
that end in `recovered` or `degraded`; the sample above is a subset of an episode's
lines, not the complete set.

Read them as follows.

- `episode 1 (...) recovered` and every step `ok` or `skipped` means the resume was
  handled. `degraded` means a step tried and failed, and the step line above it names
  which one.
- `display_on` in the signal list means the console display was one of the signals the
  episode acted on. `apm_resume` and `session_unlock` are direct signals. The list is not
  proof that no other signal arrived: a duplicate that lands inside the three second
  window is folded in without joining the list, so read the surrounding `reported` lines
  for the full set.
- A lock that lands while an episode is running makes the app ask the keyboard health
  machine a second time, logged as `a session unlock arrived after the keyboard step;
  asking the hook again`. Two `keyboard recovered` lines inside one episode are that
  re-check, not a second episode.
- An unlock that arrives after an episode has proven the hook starts its own episode,
  because the lock may have killed the hook the earlier episode reported healthy. A lock
  and unlock close together can therefore log two episodes. Both should report
  `keyboard=ok` when the build uses the listener strategy. A build using the bridge
  strategy reports `keyboard=skipped` in both, which is correct for that strategy.
- `audio=skipped` with `no capture stream is held` is normal when the keep-ready hold is
  off or expired. `audio=ok` with `the held stream is still delivering` means the device
  survived.
- `pill=skipped` with `the pill process is still running` is the normal line, and it means
  the pill survived the suspend. `pill=ok` with `the process had exited and was replaced`
  means the child died and the app brought a new one up; the line above it reads
  `Native pill overlay restarted after its process exited`. `pill=skipped` with
  `this launch has no native pill process` or `the native pill was unavailable at startup`
  is expected on a machine where the pill never started, and the review window is the
  composer there.
- Two episodes for one wake is a defect, unless the second one is the unlock that
  arrived after the first episode had proven the hook. Signals that arrive inside the
  three-second coalescing window have to fold into the one episode that was running.
  A signal that arrives after that window is a separate wake, so a display-on minutes
  later, or a lock and unlock well after the resume, legitimately opens its own episode
  and is not a defect.

## Power-state scenarios

Run every scenario. After each one, run the post-resume checks below before the next
scenario.

1. **Normal sleep, then resume.** Press the power button once, or Start, Power, Sleep.
   Wake with the power button.
2. **Hibernation, then restore.** Start, Power, Hibernate. Power the machine back on.
   Run `powercfg.exe /hibernate on` in an elevated Command Prompt first if the menu entry
   is missing.
3. **Repeated cycles.** Sleep and resume ten times in a row, waiting about five seconds
   between. Then press the hotkey. Ten episodes are expected, and no more than ten.
4. **Sleep while idle.** Leave the app on the dashboard with no dictation for a minute,
   then sleep and resume.
5. **Sleep while minimised.** Minimise to the tray, sleep, resume, then restore from the
   tray icon.
6. **Sleep while the pill is active.** Start a dictation, and while the pill is showing
   hit Sleep from the Start menu. Resume, then finish the dictation.
6b. **Pill killed, then sleep.** Open Task Manager, find the pill process
   (`mausvoice-windows-pill.exe`) under Details, end it, and confirm the pill window disappears.
   Sleep and resume. Expect `pill=ok`, the restart line above it, and a pill on the next
   hotkey press. This is the case a resume alone can repair, so it is the one to run.
6c. **Pill killed with no sleep.** End the pill process and then press the hotkey without
   sleeping. The log has no episode, because a resume is the only trigger. Native
   availability is cached, so if the app had already answered that the pill exists, the
   review can still be routed to the pill and the pill surface stays until a store change
   or the five-minute review expiry. Record which of the two you saw rather than treating
   either as a defect, and confirm the transcript is not lost.
7. **Sleep with the microphone keep-ready hold on.** Enable the keep-ready setting,
   dictate once so a stream is held, sleep, resume. Expect `audio=ok` and either the
   stream still delivering or one reopen.
8. **Lock, then unlock.** Windows key, L. Unlock with your password or PIN.
9. **Resume with the configured microphone still connected.** Sleep and resume, then
   start and stop a dictation. Expect `audio=ok` when a stream was held (enable the
   keep-ready setting and dictate once before sleeping) and `audio=skipped` with
   `no capture stream is held` when none was. Either way the dictation you start after
   the resume logs `started on device '<name>'`, as `started on device '<name>' on the
   held stream` when the keep-ready hold served it, and that name has to match the
   microphone you noted in setup step 3, which is also the name a dictation before the
   sleep logs when a stream was held. The checker fails the scenario with
   `device-not-named-after-episode` when no dictation follows the last episode, because
   a line from before the sleep, or from between two episodes, would not show that the
   microphone survived the last resume.
10. **Resume after the device changed.** Enable the keep-ready setting and dictate once,
    so a stream is held on the microphone you picked. Note its name. Sleep. While
    suspended, unplug that microphone, and leave the second microphone connected.
    Resume. Expect `audio=failed` with the reason `no input device`, an episode status of
    `degraded`, and the warning `the selected input device "<name>" is not present on
    host ...` somewhere earlier in the same episode, since the reopen logs its own host
    failures between that warning and the step line. Capture must not switch to the
    second microphone, because the reopen is restricted to the device the user chose.
    Without a held stream the audio step reports `audio=skipped` instead, and the scenario
    proves nothing.

## Recording a verdict

Save the launch's log file, run the checker, and attach its output to the issue. One
command per scenario, and each names the scenario instead of repeating its flags, because
`scripts/verify/resume-scenarios.json` holds them:

```bash
node scripts/verify/check-resume-log.mjs resume.log --scenario sleep-resume
node scripts/verify/check-resume-log.mjs resume-hibernate.log --scenario hibernation-restore
node scripts/verify/check-resume-log.mjs resume-ten-cycles.log --scenario repeated-cycles
node scripts/verify/check-resume-log.mjs resume-idle.log --scenario sleep-idle
node scripts/verify/check-resume-log.mjs resume-minimized.log --scenario sleep-minimized
node scripts/verify/check-resume-log.mjs resume-pill-active.log --scenario sleep-pill-active
node scripts/verify/check-resume-log.mjs resume-pill-killed.log --scenario pill-killed
node scripts/verify/check-resume-log.mjs resume-no-sleep.log --scenario no-sleep
node scripts/verify/check-resume-log.mjs resume-keep-ready.log --scenario keep-ready-hold
node scripts/verify/check-resume-log.mjs resume-lock.log --scenario lock-unlock
node scripts/verify/check-resume-log.mjs resume-mic.log --scenario mic-connected
node scripts/verify/check-resume-log.mjs resume-device-change.log --scenario device-disconnected
```

`--scenario` and the explicit flags are alternatives. Combining them exits 2 rather than
letting one silently win. An unknown name exits 2 and lists the names the manifest holds.

Scenario 8 can end in a second episode when the unlock arrives after the first episode
finished. Run it with `--scenario lock-unlock` first. When that reports
`episode-count: 2 episodes ran`, rerun with `--expect-episodes 2 --json` and read the
`signals` of the second episode. `session_unlock` there is the late unlock and is
correct, and any other signal is the defect the folding rule describes.

It exits 0 and prints `resume log ok (N episodes)` when the log matches, and otherwise
prints one `FAIL <rule>: ...` line per problem. The rules are the reading rules above:
a log that holds no episode at all when no scenario or count says zero is right, an
episode that started and never reported, episode numbers with a gap, a status the
coordinator never writes, `pill=ok` with no restart line before the step, a missing
device reported without naming it before the step, a second keyboard recovery with no
unlock re-check between the attempts, an episode that did not recover when the scenario
expects it to, and a step status the scenario requires that no episode reports. The
position matters: a restart or warning line after the step it should explain does not
count, because it belongs to whatever ran next. `--json` prints the parsed
episodes when a failure needs a closer look.

A scenario that expects a degraded episode (`device-disconnected`) carries
`--allow-degraded` in the manifest; every other scenario does not. `--allow-degraded`
accepts a fully recovered episode too, so `device-disconnected` also requires
`--expect-step audio=failed`; without that pair the checker would pass a run in which the
device change never happened.

## Post-resume checks

For each scenario, in this order. Check 1 assumes the pill exists and a microphone is
available, so skip it in scenario 6c, where the pill was killed and no wake replaced it,
and in scenario 10, where the chosen microphone is unplugged on purpose. In those two,
record what you saw instead of treating the missing pill or a silent meter as a failure.

1. Press the hotkey once. The pill appears within a second and the level meter moves
   when you speak. If the pill was replaced, the first press after the resume is also
   where a replacement that never reported ready would show up as a composer window
   instead.
2. Press it again to stop. A transcript arrives, or a clear error appears.
3. Play the recording feedback tone. If the tone is silent, the audio step failed even
   when the transcript arrived.
4. Open the dashboard from the tray icon. Switch pages. The window redraws and responds.
5. Right-click the tray icon and use one context-menu action, for example Settings.
6. Click the pill while it is showing and confirm it reacts.
7. Quit from the tray menu, then relaunch. The app starts normally and keeps your
   microphone and hotkey settings.

## Both hotkey strategies

Repeat scenarios 1 and 8 with the bridge strategy if the build supports it. With the
bridge strategy the keyboard step reports `skipped: this platform reads the hotkey
without a keyboard listener`, which is correct, and the hotkey still has to work after
the resume.

## Recording the result

Copy this table into the issue and fill one row per scenario per configuration. A row is
`pass` only when every part of that scenario passed: the checker column, the post-resume
column, and each scenario-specific check its step names, such as the device name in
scenario 9 and the absent-device warning in scenario 10. The checker reads logged step
outcomes and cannot see a silent feedback tone, a tray menu that did nothing, or a pill
that redrew in the wrong place, which is why the other two carry the row.

| Scenario | x64 checker | x64 post-resume | ARM64 checker | ARM64 post-resume |
| --- | --- | --- | --- | --- |
| 1 sleep-resume | | | | |
| 2 hibernation-restore | | | | |
| 3 repeated-cycles | | | | |
| 4 sleep-idle | | | | |
| 5 sleep-minimized | | | | |
| 6 sleep-pill-active | | | | |
| 6b pill-killed | | | | |
| 6c no-sleep | | | | |
| 7 keep-ready-hold | | | | |
| 8 lock-unlock | | | | |
| 9 mic-connected | | | | |
| 10 device-disconnected | | | | |

The checker column is `node scripts/verify/check-resume-log.mjs <log> --scenario <name>`,
which exits 0 or names the rule that failed. The post-resume column is the manual list
above: hotkey, transcript, feedback tone, dashboard, tray menu, pill and relaunch. Write
the checker command beside each row so the log it read can be found again.

Scenario 9 has no `audio=ok` expectation, because the audio step reports `skipped` when no
stream was held, and that is a healthy resume. Run it with the keep-ready hold on and a
dictation before sleeping if you want the step to report `ok`. Either way it requires a
dictation after the resume, because `started on device '<name>'` is the only line that
names the microphone in the `skipped` case, and a held stream adds `on the held stream`
to it. The checker fails with `device-not-named-after-episode` when that line is missing
after the last episode. Scenario 10 needs the audio
step to fail with `no input device` and a warning naming the device before it, so an
audio failure for another reason, such as a busy device, does not pass it.

For each scenario, note the episode line, the signal list, the step outcomes including
`pill`, and whether the post-resume checks passed. A scenario that produced `degraded` is useful
evidence: attach the log lines around it, which name the subsystem and its reason.

Do not attach a log that contains dictated audio, transcripts or device identifiers
beyond the microphone name you chose.
