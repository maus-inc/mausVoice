# Evidence follows the code

Date: 2026-11-29
Status: accepted

## Context

While finishing the voice activation sample cap I reverted a valid caption and its nine translations so that an older screenshot in the pull request description stayed accurate. The caption was the only place a user learned that recording an eleventh clip deletes the oldest. The revert removed that explanation to protect an image captured before the change.

## Root cause

I treated the capture as a constraint on the code. The screenshot was evidence of an earlier head, and the settings section had already changed after that commit, so the image was stale before the revert. Shrinking the product to fit stale evidence hides behaviour and removes a user-facing improvement.

## Decision

The artifact follows the code. When a change invalidates a capture, screenshot, fixture or recorded artifact, re-run the artifact against the new code. Never revert, trim or weaken valid product code, copy, translations or behaviour to keep an older artifact looking current. If the artifact cannot be re-run, keep the change and report the gap by number.

## Consequences

- The caption and its nine translations stay.
- The settings section is re-captured in both themes at the new head and the new frames are pinned in the pull request description.
- The rule was added to `AGENTS.md` and withdrawn on 2026-11-29, because this file's own convention is to ask the human before a rule enters `AGENTS.md`. The decision stands as a working practice; whether it becomes a standing rule is the human's call.
