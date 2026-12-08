-- Whether mausVoice starts with the dashboard hidden.
--
-- Stored as 1/0 because SQLite has no boolean type. The default keeps every
-- row that predates this step showing the dashboard on launch, which is the
-- behaviour the app had before the preference existed. The native startup
-- path reads this column directly, before the renderer has loaded, so it has
-- to live in the database rather than in transient state.
ALTER TABLE user_preferences
ADD COLUMN start_minimized INTEGER NOT NULL DEFAULT 0;
