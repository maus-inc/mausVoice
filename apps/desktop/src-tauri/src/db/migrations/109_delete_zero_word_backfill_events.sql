-- A backfill run before the zero-word guard recorded an event for a transcript
-- that was still empty. The event carries no words, and the backfill skips any
-- transcription that already has an event, so a transcript filled in later never
-- reaches the ledger. Removing the empty events lets the next backfill meter
-- those transcripts; events that carry words are untouched.
DELETE FROM daily_word_activity_events
WHERE source = 'backfill' AND word_count = 0;
