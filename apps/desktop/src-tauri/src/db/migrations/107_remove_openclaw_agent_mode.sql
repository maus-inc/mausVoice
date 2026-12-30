-- 107: move a stored OpenClaw agent selection to the supported Off state.
--
-- OpenClaw had no runtime path. getAgentModePrefs resolved "openclaw" to
-- "none", so every `mode === "openclaw"` branch was unreachable. The mode is
-- gone from the AgentMode contract, so a stored selection becomes Off here.
-- The now-unused credential columns are dropped by 108, which keeps the value
-- move and the schema change in separate migrations.
--
-- A forward-only step rather than an edit of 069: a 0.1.6 build that already
-- ran 069 has the column and must be migrated, and editing an applied
-- migration would not touch those databases.
UPDATE user_preferences
SET agent_mode = 'none'
WHERE agent_mode = 'openclaw';
