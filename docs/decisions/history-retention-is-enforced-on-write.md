# History retention is enforced where the row is written, not where it is read

Date: 2026-12-20
Status: accepted

## Context

History loaded at most 20 rows, and that read-side limit hid a write-side
problem. Every finished dictation inserted a row into SQLite, the row kept its
audio snapshot in the managed directory, and nothing ever removed either. A
mounted History list also appended each saved transcription to its own array, so
one long session rendered more rows than the page had ever loaded.

Trimming only at read time would have left the database and the audio directory
growing for the life of the profile. Trimming only in the renderer would have
left them growing whenever the renderer was closed, which is most of the time.

## Decision

The retention window belongs to the crate that owns the table. `transcription_create`
counts the rows inside its transaction and deletes the oldest rows past the
window before it commits, and a startup sweep applies the same rule to a profile
that predates it. Each eviction removes the audio snapshot and settles the
`pending_audio_deletions` queue, so a file that cannot be deleted yet keeps a row
that the next sweep retries.

The native pass returns what it did: `evicted_ids` for rows that no longer exist
and `cleared_audio_ids` for rows that kept their transcript but lost their
snapshot. The renderer applies that report through one function,
`applyTranscriptionRetention`, which drops evicted records, invalidates the audio
cache, and bumps the deletion revision so an in-flight list read retries instead
of putting an id back.

Two failures are deliberately not fatal once the files are gone. A settlement or
marker-repair error is logged and the report is still returned, because the row
has already left the table and the renderer has to hear about it. An unsettled
queue entry and an uncleared marker both keep the state the next sweep retries.

A delete scheduled for undo protects its row from the pass, but the protection
list is captured before the native insert, so a delete scheduled in that window
can still be evicted. The undo is the side that refuses: the retention report
drops any pending entry it evicted, so undo cannot restore a snapshot the
database no longer has.

Rejected alternatives: a read-side `LIMIT` alone (leaves storage growing), a
background vacuum job on a timer (a second owner of the same rule, and it drifts
from the insert path), and letting undo restore optimistically and reconcile on
the next refresh (shows a row that disappears).

## Consequences

The window is one constant in one place, and the preview mock mirrors it because
the preview has no native build. Adding a second writer of transcription rows
means routing it through the same transaction, or it will bypass the window.
The report is part of the command contract, so a consumer that ignores it keeps
rendering rows the database no longer has.
