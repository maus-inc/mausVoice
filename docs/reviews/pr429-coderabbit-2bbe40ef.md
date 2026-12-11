# PR 429: CodeRabbit review of `2bbe40ef`

The full-review retry was requested at 21:56 UTC on 2026-12-11. Review
[`6307377272`](https://github.com/maus-inc/mausVoice/pull/429#pullrequestreview-6307377272)
was submitted at 22:07 UTC against `2bbe40ef7b5c3ce1d54b961c340fbae7cee4bca7`.
It does **not** review the later unpushed branch. The bot also posted overflow
[part 1](https://github.com/maus-inc/mausVoice/pull/429#issuecomment-7636419855)
and [part 2](https://github.com/maus-inc/mausVoice/pull/429#issuecomment-7636421181).
The command's separate “Full review finished” acknowledgement has not been
observed as of this assessment.

This is an **incomplete triage**, not a clean-review claim. The nine new inline
findings are assessed below; the review-body and overflow findings still require
individual assessment. Source inspection and cross-compilation are not native
failure-injection or event-loop verification.

| Inline finding | Current-tree assessment |
|---|---|
| [`4894546518`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546518) | **Open:** macOS applies lost-eligibility refusal in the hold tick; `end_drag` does not apply that refusal when the backstop ends the gesture first. An eligible stationary press can be read as a click after recording starts. Preserve an originally click-only press. |
| [`4894546527`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546527) | Addressed locally after the reviewed head: the macOS poll stamps the centre of the actual measured rectangle, matching the per-frame centre. Native display movement remains unverified. |
| [`4894546558`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546558) | Addressed locally after the reviewed head: Windows stages `PresentedHitMapping` with hit regions and uses it for pointer conversion. This has not been tested with a rejected native upload. |
| [`4894546568`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546568) | **Open:** `ClickAction::SendButton` calls `submit_entry` against the current review ID and entry text; it is not bound to the review/session that painted the button. A rejected replacement frame can leave an old button over new state. Verify replacement and ordinary typed-message behavior in the fix. |
| [`4894546580`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546580) | **Open:** the draw loop gates on `has_target`, not on the absence of a pending resize; a failed resize can still present the old surface size. The pending request and redraw obligation must survive. Native DPI failure injection is unverified. |
| [`4894546590`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546590) | **Open:** `update_edit_overlay` runs independently after the draw/present attempt and derives its state from the live panel. Its visibility, owner, geometry and text can disagree with a still-presented bitmap after a failed/deferred frame. A safe fix needs native editor/focus testing. |
| [`4894546598`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546598) | **Open:** Windows `end_drag` records the current drag flag, clears it, then releases capture; a reentrant capture-change handler can end again and overwrite the latch. Reading the latch before the queued button-up's own end does not protect that earlier reentry. |
| [`4894546607`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546607) | Fixed locally: the scanner moves explicitly linked children of folded roots into the surviving thread. The regression exercises a later rejection after a human answer and failed before the change. |
| [`4894546613`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546613) | Fixed locally: `verdictOf` uses the status classifier's selective analysis-section removal rather than discarding every collapsed block. The regression checks both substantive collapsed pushback and a known analysis block. |

Overflow finding `7636421181-3` is also fixed locally: review-digest entries now
match answers by their finding title, like issue-digest entries. Its regression
failed with all three entries open before the change and passes with only the two
unanswered entries open. Overflow finding `7636421181-4` is already addressed
locally by `formatFinding`, which has both labels, `where` and synthetic IDs.
The remaining review-body and overflow findings still require assessment.
