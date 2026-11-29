# Issue 398 recording, made with the verification harness

This folder is PR-only evidence. It is pinned in one commit, embedded from that
commit's SHA, and deleted in the next commit, per
`docs/visual-verification/README.md` section 4.

## What this replaces

The earlier frames in `../` were taken with a one-off Puppeteer script: a bare
Chromium launched by hand, a click by index, and no encode or validation stage.
They showed the right surface but nothing proved the clip moved, that the
captions matched the steps, or that the click landed on the control it named.
That is a screenshot of an assertion, not evidence.

## How these were made

Recorded with `scripts/verify/ui-harness.mjs` and the ui-capture skill's
`capture.mjs` -> `encode.mjs` -> `validate.mjs` pipeline, from a copy of
`arena/abfdb4d8-mausvoice` (PR #413) checked out at `/tmp`, because that harness
is not in this branch. Nothing from that branch is committed here; the recording
sees only this branch's app, served by `pnpm --filter desktop dev:preview` on
port 1420.

`storyboard.json` is the exact input. Reproduce with:

```bash
git worktree add /tmp/pr413 arena/abfdb4d8-mausvoice
cd /tmp/pr413
node scripts/verify/ui-harness.mjs setup
PATH=/tmp/bin:$PATH node scripts/verify/ui-harness.mjs record \
  /path/to/storyboard.json --out .qa-artifacts/issue-398 --width 1000
```

The viewport is 1024x640 and the JPEG quality 62 because this host runs two
vCPUs: at 1152x720 the capture managed 4 fps and the smoothness check failed
with min delay 250ms. At this size it records at 28 fps and validates at 25.

## What the artifacts are

| File | What it shows |
| --- | --- |
| `issue-398.gif` | The whole flow, 10.4s, 1000x625, 25fps moving frames: History, a scroll to the older rows, the third row's details dialog, the Warnings section, then the Performance and Transcription Step blocks |
| `history-light.png` | The History list: four transcriptions, one of them incomplete |
| `details-warnings-light.png` | The dialog for the incomplete row: outputs kept, `WARNINGS` in the warning colour, the Deepgram message, `Retranscribe` and `Close` |
| `details-performance-light.png` | The same dialog scrolled: `Transcription Duration 4.20s`, `Mode API`, `Device API • Deepgram (Streaming)`, `Model Size Nova-3` |
| `details-warnings-dark.png` | The Warnings section in dark mode, same message, same colour, readable |

## The vision read

- The subtitle names the state each frame shows, and the frame under it is that
  state. The one exception in the source clip is the promo card that mounts
  over the list at load; the storyboard dismisses it before the first still, and
  `history-light.png` shows the list clean.
- The cursor lands on the row-actions button of the third row, and the ripple
  is on it, before the dialog opens.
- The Warnings block is the only place the app says the transcript may be
  short, and it names the provider that failed to confirm.
- Nothing is clipped at this viewport, and the dialog does not cover the row it
  came from.
- `tesseract` is not installed on this host, so `validate.mjs` could not read
  the captions back. The report says so. The captions were read by eye instead.

## What the checks proved

`validate.mjs` on the light clip: motion 92 percent of frames change, smoothness
25fps moving frames, length 61 frames, captions on 100 percent of frames. Verdict
`PASS_WITH_WARNINGS`, the warning being the missing OCR read.
