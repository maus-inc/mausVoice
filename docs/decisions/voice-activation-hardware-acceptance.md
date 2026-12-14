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
4. Disk space and a network connection for the `sense-voice` model. Settings
   downloads it when you switch the feature on, and shows progress while it
   runs.
5. A quiet room with speakers muted, so the microphone does not pick up the
   machine reading a phrase back.

## Build and run

```
pnpm install --frozen-lockfile
pnpm --filter desktop dev:linux
```

The dev run builds the Tauri shell and starts the transcription sidecar. Logs
print to the terminal that runs it at info level, which is the default. The same
lines land in the app log directory. `MAUSVOICE_LOG=debug` raises the level if
you need more detail.

## Steps

1. Open Settings, then Voice activation. The status chip reads "Off".
2. Switch it on and wait for the model download to finish. The chip then reads
   "Listening", which is the `Armed` state.
3. Check the terminal for the line
   `voice activation event: kind=status state=Armed`.
4. Say "Hey Maus", pause for about a second, then say a short sentence such as
   "this is the acceptance run".
5. The recording indicator appears, and the terminal prints
   `voice activation event: kind=start state=WakeDetected cue=start accepted=true sample=<n>`
   followed by `voice activation event: kind=status state=Dictating`.
6. Say "Stop listening".
7. The recording indicator closes, the transcript appears, and the terminal
   prints
   `voice activation event: kind=stop state=StopDetected cue=stop accepted=true sample=<m>`
   with `m` greater than `n`, followed by
   `voice activation event: kind=status state=Armed`.
8. Read the transcript.

## Pass criteria

- Both event lines are present, both say `accepted=true`, and the stop sample is
  larger than the start sample.
- The transcript contains the spoken sentence.
- The transcript does not contain "Hey Maus" or "Stop listening".
- The chip returns to "Listening".

## Fail signatures

| What the log shows | What it means |
| --- | --- |
| `kind=start ... accepted=false` | A take was already running, so the wake was declined. Stop the other recording and repeat. |
| No `kind=start` line | The start phrase was not detected. Check the phrase text in Settings, the sensitivity setting, and that the chip read "Listening". |
| `kind=stop ... cue=none accepted=false` | A safety halt, not the stop phrase. A `warn` line above it names the microphone or sidecar fault that caused it. |
| `kind=start` then nothing | The stop phrase was not detected inside the take. Say it closer to the microphone and check the stop phrase text. |
| `voice activation received no audio` warn | The capture stream is gone. Check the device in the OS sound settings. |

## Evidence to attach

Attach these to PR #422 as attachments. Do not commit them.

1. `voice-activation-<head>-stdout.log`, the terminal output from switching the
   feature on to the chip returning to Listening.
2. `voice-activation-<head>.mp4`, a screen recording of about twenty seconds
   that shows the indicator, the speech and the transcript.
3. `voice-activation-<head>-settings.png`, a screenshot of the chip in the
   Listening state, taken before step 4.

## Result to report

One line in the PR body: the head SHA, the date, pass or fail, and the attached
file names. On failure, paste the last thirty log lines.
