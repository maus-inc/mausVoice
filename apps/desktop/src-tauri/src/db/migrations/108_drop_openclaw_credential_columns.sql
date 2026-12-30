-- 108: drop the OpenClaw credential columns that 107 stopped reading.
--
-- SQLite drops the stored values with the columns, so no separate value update
-- is needed here.
ALTER TABLE user_preferences DROP COLUMN openclaw_gateway_url;
ALTER TABLE user_preferences DROP COLUMN openclaw_token;
