-- Voice activation configuration. Disabled by default: an always-listening
-- microphone needs explicit consent, and every column here is inert until the
-- user turns it on.
ALTER TABLE user_preferences ADD COLUMN voice_activation_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_preferences ADD COLUMN voice_activation_start_phrase TEXT;
ALTER TABLE user_preferences ADD COLUMN voice_activation_stop_phrase TEXT;
ALTER TABLE user_preferences ADD COLUMN voice_activation_sensitivity TEXT NOT NULL DEFAULT 'balanced';
ALTER TABLE user_preferences ADD COLUMN voice_activation_visual_feedback INTEGER NOT NULL DEFAULT 1;
ALTER TABLE user_preferences ADD COLUMN voice_activation_audible_feedback INTEGER NOT NULL DEFAULT 1;
ALTER TABLE user_preferences ADD COLUMN voice_activation_retain_samples INTEGER NOT NULL DEFAULT 1;
-- JSON array of retained sample descriptors. Audio itself lives beside the
-- database, never in this row.
ALTER TABLE user_preferences ADD COLUMN voice_activation_samples TEXT NOT NULL DEFAULT '[]';
