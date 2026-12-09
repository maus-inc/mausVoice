-- Per-style overrides for the on-device writing engine, stored as a JSON object
-- keyed by tone id. NULL means every built-in style uses its built-in profile.
ALTER TABLE user_preferences ADD COLUMN local_style_profiles TEXT;
