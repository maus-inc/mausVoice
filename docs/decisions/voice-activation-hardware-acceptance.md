# Voice activation hardware acceptance

Purpose: prove once, on a real machine, that "Hey Maus" starts a take and "Stop
listening" ends it, and that the transcript keeps the sentence and drops both
phrases.

Time: about ten minutes.

Owner: the human. The agent sandbox has no microphone, no model on disk and no
sidecar, so this run cannot happen there.

## Prerequisites

1. A Linux x86-64 desktop session with a working microphone. `arecord -l` lists
   a capture device, or the sound settings show the input meter moving when you
   speak.
2. The branch at the head named in the PR. Record the SHA you ran.
3. Node 24 (`node --version`), pnpm 10.34.5 (`pnpm --version`), Rust 1.88.0
   (`rustc --version`).
4. Disk space and a network connection for the `sense-voice` model. Switching
   the feature on downloads it. While it downloads the toggle row reads
   "Preparing the local speech model. The first run downloads about 226 MB."
   There is no percentage, so allow a few minutes on a slow connection.
5. A quiet room with speakers muted, so the microphone does not pick up the
   machine reading a phrase back.

## Build and run

```
pnpm install --frozen-lockfile
pnpm --filter desktop dev:linux
```

`dev:linux` sets `TAURI_PLATFORM=linux` and runs the Tauri dev build, which is
the command this repository uses for a local desktop run. The transcription
sidecar starts the first time the feature needs it, not when the window opens,
so the first enable takes longer than the ones after it.

Every line prints to the terminal at `info`, the default level, and lands in the
app log directory at `~/.local/share/com.mausinc.desktop/logs/`, in a file named
`mausvoice_<date>_<time>`. That path follows `XDG_DATA_HOME` on Linux.
`MAUSVOICE_LOG=debug` raises the level; `info` is enough for the lines below.

## Steps

1. Open Settings, then Dictation, then Voice activation. The status chip reads
   "Off".
2. Switch on "Hands-free voice activation" and wait for the model download to
   finish. The chip then reads "Listening", which is the `Armed` state.
3. Check the terminal for the line
   `voice activation event: kind=status state=Armed cue=none accepted=false sample=0`.
4. Say "Hey Maus", pause for about a second, then say a short sentence such as
   "this is the acceptance run".
5. The recording indicator appears, provided "Show a visual cue" is on, which
   it is by default. The chip reads "Dictating", and the terminal prints
   `voice activation event: kind=start state=WakeDetected cue=start accepted=true sample=<n>`
   followed by
   `voice activation event: kind=status state=Dictating cue=none accepted=false sample=0`.
6. Say "Stop listening".
7. The recording indicator closes, the transcript appears, and the terminal
   prints
   `voice activation event: kind=stop state=StopDetected cue=stop accepted=true sample=<m>`
   with `m` greater than `n` when both events share one capture origin (see the
   cold-reopen rule under Pass criteria), followed by
   `voice activation event: kind=status state=Armed cue=none accepted=false sample=0`.
8. Read the transcript.

## Pass criteria

- Both event lines are present and both say `accepted=true`. The stop sample is
  larger than the start sample only when the two events share one capture
  origin, which holds while the warm stream stayed open. A cold reopen rebases
  the sample to the new stream, so compare it with a take recorded after the
  reopen rather than with the earlier start.
- The transcript contains the spoken sentence.
- The transcript does not contain "Hey Maus" or "Stop listening".
- The chip returns to "Listening".

## Fail signatures

| What the log shows | What it means |
| --- | --- |
| `kind=start ... accepted=false` | A take was already running, so the wake was declined. Stop the other recording and repeat. |
| No `kind=start` line | The start phrase was not detected. Check the phrase text in Settings, the sensitivity setting, and that the chip read "Listening". |
| `kind=stop ... cue=none accepted=false` | A safety halt, not the stop phrase. A `warn` line above it names the microphone or sidecar fault when there is one. With no warn, the recorder did not confirm the stop within `STOP_CONFIRM_TIMEOUT`, so the take was halted and its words kept. |
| `kind=start` then nothing, chip stays "Dictating" | The stop phrase was not detected inside the take. Say it closer to the microphone and check the stop phrase text. |
| `voice activation received no audio` warn | The capture stream is idle or gone. The line ends with `idle rather than stopped` when the device is still open, and `reporting the microphone as unavailable` when it faulted. Check the device in the OS sound settings. |
| Chip reads "Unavailable" | The microphone is denied, busy or disconnected. The card names the fix. |

## Evidence to attach

Attach these to PR #422 with the GitHub attachment upload, in a comment on the
PR. They are evidence, not repository content, so nothing is added to the tree.
The log file is the newest `mausvoice_*` file in
`~/.local/share/com.mausinc.desktop/logs/`, copied out of the app data directory
before you attach it.

1. `voice-activation-<head>-stdout.log`, the terminal output from switching the
   feature on to the chip returning to Listening.
2. `voice-activation-<head>.mp4`, a screen recording of about twenty seconds
   that shows the indicator, the speech and the transcript.
3. `voice-activation-<head>-settings.png`, a screenshot of the chip in the
   Listening state, taken before step 4.

## Result to report

One line in the PR body: the head SHA, the date, pass or fail, and the attached
file names. On failure, paste the last thirty log lines.
