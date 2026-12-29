-- 107: remove the unfinished OpenClaw agent mode and its stored credentials.
--
-- OpenClaw had no runtime path. getAgentModePrefs resolved "openclaw" to
-- "none", so every `mode === "openclaw"` branch was unreachable while the
-- gateway URL and token were still persisted and never read. The mode is gone
-- from the AgentMode contract, so a stored selection becomes the supported Off
-- state and the now-unused credential columns are dropped.
--
-- A forward-only step rather than an edit of 069: a 0.1.6 build that already
-- ran 069 has the columns and must be migrated, and editing an applied
-- migration would not touch those databases.
UPDATE user_preferences
SET agent_mode = 'none'
WHERE agent_mode = 'openclaw';

UPDATE user_preferences
SET openclaw_gateway_url = NULL,
    openclaw_token = NULL
WHERE openclaw_gateway_url IS NOT NULL
   OR openclaw_token IS NOT NULL;

ALTER TABLE user_preferences DROP COLUMN openclaw_gateway_url;
ALTER TABLE user_preferences DROP COLUMN openclaw_token;
