UPDATE transcriptions
SET recording_duration_ms = audio_duration_ms
WHERE recording_duration_ms IS NULL
  AND typeof(audio_duration_ms) = 'integer'
  AND audio_duration_ms > 0
  AND audio_duration_ms <= 9007199254740991;
