# A paste failure is classified by what was posted, not by which call failed

Date: 2026-12-29
Status: accepted

## Context

Issue #590's review found that the paste paths reported a failure as "nothing
delivered" whenever any step failed, and that the renderer therefore retries text
that may already be in the field. A retry duplicates the transcript, so the
classification has to describe delivery rather than the call site.

## Decision

`PasteTextError` carries three outcomes and lives in `src-tauri/src/errors.rs`:

- `NothingDelivered` means no keystroke or character reached the field, so the
  caller may send the text again.
- `DeliveryUnknown` means something was posted and its effect was not confirmed.
  The caller must not re-send.
- `PartialTyping { typed }` means simulated typing landed that many characters.

Each platform decides which one applies from what it had already posted:

- Wayland. A keystroke tool that could not start (`ydotool failed:`, `wtype
  not found`) posted nothing. A tool that ran and exited non-zero may have posted
  part of the chord, so it is unconfirmed. A failed paste leaves the text on the
  clipboard either way, and only the clean miss lets the app report success.
- X11. A clipboard-stage failure falls back to typing through `enigo`, which
  reports no per-character result and cannot fail here. An unconfirmed chord does
  not fall back to typing, because typing the same text after a chord that may
  have pasted duplicates it.
- macOS. Both the key-down and the key-up are built before either is posted, so a
  construction failure cannot leave a key pressed or claim a failure after the
  press landed. A trailing space that cannot be sent after the text was pasted is
  unconfirmed, not a miss.
- Windows. The Unicode fallback injects the press and the release separately. A
  press that was inserted counts as a character in the field even when the release
  was not, and the failed release is logged as state to repair rather than as a
  missing character.

`DeliveryUnknown` crosses the Tauri boundary as `PasteErrorKind::PartialTyping`,
because the renderer's only correct response to both is the same: report the text
as delivered and never queue it again. The detail string says which of the two
happened.

## Evidence

- `src-tauri/src/errors.rs` tests: an unconfirmed delivery is never routed as
  retryable, and the typed count survives the boundary.
- `apps/desktop/src/utils/output-routing.utils.ts` maps the partial kind to
  `TypingDeliveryError`, and the dictation strategy stops parking the segment.
- The Linux lib check and the full lib test suite run on this host. The macOS and
  Windows branches compile only in CI: `rust-windows-gated` on `windows-2022` and
  the macOS build job.

## Consequences

- A Wayland paste whose chord ran and failed now surfaces an error instead of
  reporting success, and the text stays on the clipboard for a manual paste.
- An X11 clipboard failure still types the text, as before, but a chord that may
  have landed no longer triggers that fallback.
- If a future platform can confirm delivery synchronously, it should return
  nothing rather than add a fourth kind; the two existing kinds already cover
  retry and do-not-retry.
