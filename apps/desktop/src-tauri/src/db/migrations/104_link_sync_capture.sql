-- 104: Capture desktop edits for every Link sync group.
--
-- The triggers write a canonical record into link_sync_records whenever a
-- portable table changes. Incoming Link projections set link_sync_suppress
-- inside their transaction so a projection cannot echo back to the phone.
-- Local-only columns (audio paths, credentials, hotkeys, device hardware,
-- window state) never appear in a payload.

CREATE TABLE IF NOT EXISTS link_sync_suppress (
    id INTEGER PRIMARY KEY CHECK (id = 1)
);

CREATE TABLE IF NOT EXISTS link_provider_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    transcription_model TEXT,
    post_processing_model TEXT,
    openrouter_config TEXT,
    base_url TEXT,
    azure_region TEXT,
    include_v1_path INTEGER,
    transcription_path TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS link_targets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    tone_id TEXT,
    updated_at TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS link_capture_profile_user_profiles_insert
AFTER INSERT ON user_profiles
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'profile', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('name', NEW.name, 'bio', NEW.bio, 'preferredLanguage', NEW.preferred_language, 'company', NEW.company, 'title', NEW.title, 'stylingMode', NEW.styling_mode, 'selectedToneId', NEW.selected_tone_id, 'activeToneIds', NEW.active_tone_ids)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_profile_user_profiles_update
AFTER UPDATE ON user_profiles
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'profile', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('name', NEW.name, 'bio', NEW.bio, 'preferredLanguage', NEW.preferred_language, 'company', NEW.company, 'title', NEW.title, 'stylingMode', NEW.styling_mode, 'selectedToneId', NEW.selected_tone_id, 'activeToneIds', NEW.active_tone_ids)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_profile_user_profiles_delete
AFTER DELETE ON user_profiles
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'profile', OLD.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), NULL
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_preferences_user_preferences_insert
AFTER INSERT ON user_preferences
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'preferences', NEW.user_id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('transcriptionMode', NEW.transcription_mode, 'transcriptionModelSize', NEW.transcription_model_size, 'postProcessingMode', NEW.post_processing_mode, 'activeToneId', NEW.active_tone_id, 'languageSwitchEnabled', NEW.language_switch_enabled, 'secondaryDictationLanguage', NEW.secondary_dictation_language, 'activeDictationLanguage', NEW.active_dictation_language, 'additionalDictationLanguages', NEW.additional_dictation_languages, 'incognitoModeEnabled', NEW.incognito_mode_enabled, 'incognitoModeIncludeInStats', NEW.incognito_mode_include_in_stats, 'reviewBeforeInsert', NEW.review_before_insert, 'spokenCommandsEnabled', NEW.spoken_commands_enabled, 'autoLearnDictionaryEnabled', NEW.auto_learn_dictionary_enabled, 'autoLearnFromEditsEnabled', NEW.auto_learn_from_edits_enabled, 'expansionFlags', NEW.expansion_flags)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_preferences_user_preferences_update
AFTER UPDATE ON user_preferences
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'preferences', NEW.user_id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('transcriptionMode', NEW.transcription_mode, 'transcriptionModelSize', NEW.transcription_model_size, 'postProcessingMode', NEW.post_processing_mode, 'activeToneId', NEW.active_tone_id, 'languageSwitchEnabled', NEW.language_switch_enabled, 'secondaryDictationLanguage', NEW.secondary_dictation_language, 'activeDictationLanguage', NEW.active_dictation_language, 'additionalDictationLanguages', NEW.additional_dictation_languages, 'incognitoModeEnabled', NEW.incognito_mode_enabled, 'incognitoModeIncludeInStats', NEW.incognito_mode_include_in_stats, 'reviewBeforeInsert', NEW.review_before_insert, 'spokenCommandsEnabled', NEW.spoken_commands_enabled, 'autoLearnDictionaryEnabled', NEW.auto_learn_dictionary_enabled, 'autoLearnFromEditsEnabled', NEW.auto_learn_from_edits_enabled, 'expansionFlags', NEW.expansion_flags)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_preferences_user_preferences_delete
AFTER DELETE ON user_preferences
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'preferences', OLD.user_id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), NULL
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_providers_api_keys_insert
AFTER INSERT ON api_keys
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'providers', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('name', NEW.name, 'provider', NEW.provider, 'transcriptionModel', NEW.transcription_model, 'postProcessingModel', NEW.post_processing_model, 'openrouterConfig', NEW.openrouter_config, 'baseUrl', NEW.base_url, 'azureRegion', NEW.azure_region, 'includeV1Path', NEW.include_v1_path, 'transcriptionPath', NEW.transcription_path)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_providers_api_keys_update
AFTER UPDATE ON api_keys
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'providers', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('name', NEW.name, 'provider', NEW.provider, 'transcriptionModel', NEW.transcription_model, 'postProcessingModel', NEW.post_processing_model, 'openrouterConfig', NEW.openrouter_config, 'baseUrl', NEW.base_url, 'azureRegion', NEW.azure_region, 'includeV1Path', NEW.include_v1_path, 'transcriptionPath', NEW.transcription_path)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_providers_api_keys_delete
AFTER DELETE ON api_keys
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'providers', OLD.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), NULL
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_styles_tones_insert
AFTER INSERT ON tones
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'styles', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('name', NEW.name, 'promptTemplate', NEW.prompt_template, 'category', NEW.category, 'outputLength', NEW.output_length, 'exampleInputOutput', NEW.example_input_output, 'sortOrder', NEW.sort_order, 'createdAt', NEW.created_at)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_styles_tones_update
AFTER UPDATE ON tones
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'styles', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('name', NEW.name, 'promptTemplate', NEW.prompt_template, 'category', NEW.category, 'outputLength', NEW.output_length, 'exampleInputOutput', NEW.example_input_output, 'sortOrder', NEW.sort_order, 'createdAt', NEW.created_at)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_styles_tones_delete
AFTER DELETE ON tones
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'styles', OLD.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), NULL
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_history_transcriptions_insert
AFTER INSERT ON transcriptions
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'history', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('transcript', NEW.transcript, 'timestamp', NEW.timestamp, 'modelSize', NEW.model_size, 'sanitizedTranscript', NEW.sanitized_transcript, 'transcriptionMode', NEW.transcription_mode, 'postProcessMode', NEW.post_process_mode)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_history_transcriptions_update
AFTER UPDATE ON transcriptions
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'history', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('transcript', NEW.transcript, 'timestamp', NEW.timestamp, 'modelSize', NEW.model_size, 'sanitizedTranscript', NEW.sanitized_transcript, 'transcriptionMode', NEW.transcription_mode, 'postProcessMode', NEW.post_process_mode)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_history_transcriptions_delete
AFTER DELETE ON transcriptions
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'history', OLD.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), NULL
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_chat_conversations_insert
AFTER INSERT ON conversations
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'chat', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('recordType', 'conversation', 'title', NEW.title, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_chat_conversations_update
AFTER UPDATE ON conversations
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'chat', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('recordType', 'conversation', 'title', NEW.title, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_chat_conversations_delete
AFTER DELETE ON conversations
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'chat', OLD.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), NULL
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_chat_chat_messages_insert
AFTER INSERT ON chat_messages
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'chat', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('recordType', 'message', 'conversationId', NEW.conversation_id, 'role', NEW.role, 'text', NEW.content, 'createdAt', NEW.created_at, 'metadata', NEW.metadata)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_chat_chat_messages_update
AFTER UPDATE ON chat_messages
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'chat', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('recordType', 'message', 'conversationId', NEW.conversation_id, 'role', NEW.role, 'text', NEW.content, 'createdAt', NEW.created_at, 'metadata', NEW.metadata)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_chat_chat_messages_delete
AFTER DELETE ON chat_messages
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'chat', OLD.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), NULL
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_usage_daily_word_activity_events_insert
AFTER INSERT ON daily_word_activity_events
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'usage', NEW.event_id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('localDate', NEW.local_date, 'wordCount', NEW.word_count, 'source', NEW.source)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_usage_daily_word_activity_events_update
AFTER UPDATE ON daily_word_activity_events
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'usage', NEW.event_id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('localDate', NEW.local_date, 'wordCount', NEW.word_count, 'source', NEW.source)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_usage_daily_word_activity_events_delete
AFTER DELETE ON daily_word_activity_events
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'usage', OLD.event_id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), NULL
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_targets_app_targets_insert
AFTER INSERT ON app_targets
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'targets', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('name', NEW.name, 'createdAt', NEW.created_at, 'toneId', NEW.tone_id)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_targets_app_targets_update
AFTER UPDATE ON app_targets
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'targets', NEW.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('name', NEW.name, 'createdAt', NEW.created_at, 'toneId', NEW.tone_id)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_targets_app_targets_delete
AFTER DELETE ON app_targets
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'targets', OLD.id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), NULL
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_agent_user_preferences_insert
AFTER INSERT ON user_preferences
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'agent', NEW.user_id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('agentMode', NEW.agent_mode, 'agentMaxIterations', NEW.agent_max_iterations, 'agentPermissionTimeoutMs', NEW.agent_permission_timeout_ms)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_agent_user_preferences_update
AFTER UPDATE ON user_preferences
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'agent', NEW.user_id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0, NULL, json_object('agentMode', NEW.agent_mode, 'agentMaxIterations', NEW.agent_max_iterations, 'agentPermissionTimeoutMs', NEW.agent_permission_timeout_ms)
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;

CREATE TRIGGER IF NOT EXISTS link_capture_agent_user_preferences_delete
AFTER DELETE ON user_preferences
WHEN EXISTS (SELECT 1 FROM link_host_identity WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM link_sync_suppress WHERE id = 1)
BEGIN
  INSERT INTO link_sync_records (
    group_id, id, schema_version, origin_device_id, origin_seq,
    updated_at, deleted, deletion_seq, payload
  ) VALUES (
    'agent', OLD.user_id, 1, (SELECT device_id FROM link_host_identity WHERE id = 1), (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, (SELECT COALESCE(MAX(origin_seq), 0) + 1 FROM link_sync_records WHERE origin_device_id = (SELECT device_id FROM link_host_identity WHERE id = 1)), NULL
  )
  ON CONFLICT(group_id, id) DO UPDATE SET
    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
    schema_version = excluded.schema_version,
    origin_device_id = excluded.origin_device_id,
    origin_seq = excluded.origin_seq,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted,
    deletion_seq = excluded.deletion_seq,
    payload = excluded.payload;
END;
