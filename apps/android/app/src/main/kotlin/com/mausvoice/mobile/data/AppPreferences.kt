package com.mausvoice.mobile.data

import android.content.Context
import androidx.core.content.edit
import com.mausvoice.mobile.core.SyncGroupId
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

data class OverlayPreferences(
    val enabled: Boolean = true,
    val sizeDp: Int = 56,
    val opacity: Float = 0.86f,
    val idleDotEnabled: Boolean = true,
    val hideWhenKeyboardClosed: Boolean = true,
)

data class RemoteControlPreferences(
    val allowTextDelivery: Boolean = false,
    val allowSettings: Boolean = false,
)

data class DictationPreferences(
    val providerId: String = "openai",
    val baseUrl: String = "https://api.openai.com/v1",
    val transcriptionModel: String = "whisper-1",
    val postProcessingEnabled: Boolean = false,
    val postProcessingModel: String = "gpt-4o-mini",
    val stylePrompt: String = "",
    val language: String = "",
    val incognito: Boolean = false,
    val reviewBeforeInsert: Boolean = false,
    val spokenCommandsEnabled: Boolean = true,
    val autoLearnDictionaryEnabled: Boolean = true,
    val autoLearnFromEditsEnabled: Boolean = false,
    val keepAudio: Boolean = false,
)

class AppPreferences(context: Context) {
    private val prefs = context.getSharedPreferences("mausvoice_preferences", Context.MODE_PRIVATE)
    var syncRecorder: ((SyncGroupId, String, JsonElement, Boolean) -> Unit)? = null

    var onboardingComplete: Boolean
        get() = prefs.getBoolean(KEY_ONBOARDING, false)
        set(value) = prefs.edit { putBoolean(KEY_ONBOARDING, value) }

    fun overlay(): OverlayPreferences = OverlayPreferences(
        enabled = prefs.getBoolean(KEY_OVERLAY_ENABLED, true),
        sizeDp = prefs.getInt(KEY_OVERLAY_SIZE, 56).coerceIn(44, 72),
        opacity = prefs.getFloat(KEY_OVERLAY_OPACITY, 0.86f).coerceIn(0.4f, 1f),
        idleDotEnabled = prefs.getBoolean(KEY_OVERLAY_DOT, true),
        hideWhenKeyboardClosed = prefs.getBoolean(KEY_OVERLAY_HIDE_CLOSED, true),
    )

    fun remoteControl(): RemoteControlPreferences = RemoteControlPreferences(
        allowTextDelivery = prefs.getBoolean(KEY_REMOTE_TEXT, false),
        allowSettings = prefs.getBoolean(KEY_REMOTE_SETTINGS, false),
    )

    fun updateRemoteControl(update: RemoteControlPreferences) {
        prefs.edit {
            putBoolean(KEY_REMOTE_TEXT, update.allowTextDelivery)
            putBoolean(KEY_REMOTE_SETTINGS, update.allowSettings)
        }
    }

    fun updateOverlay(update: OverlayPreferences) {
        prefs.edit {
            putBoolean(KEY_OVERLAY_ENABLED, update.enabled)
            putInt(KEY_OVERLAY_SIZE, update.sizeDp.coerceIn(44, 72))
            putFloat(KEY_OVERLAY_OPACITY, update.opacity.coerceIn(0.4f, 1f))
            putBoolean(KEY_OVERLAY_DOT, update.idleDotEnabled)
            putBoolean(KEY_OVERLAY_HIDE_CLOSED, update.hideWhenKeyboardClosed)
        }
    }

    fun dictation(): DictationPreferences = DictationPreferences(
        providerId = prefs.getString(KEY_PROVIDER_ID, "openai") ?: "openai",
        baseUrl = prefs.getString(KEY_BASE_URL, "https://api.openai.com/v1") ?: "https://api.openai.com/v1",
        transcriptionModel = prefs.getString(KEY_TRANSCRIPTION_MODEL, "whisper-1") ?: "whisper-1",
        postProcessingEnabled = prefs.getBoolean(KEY_POST_PROCESSING, false),
        postProcessingModel = prefs.getString(KEY_POST_MODEL, "gpt-4o-mini") ?: "gpt-4o-mini",
        stylePrompt = prefs.getString(KEY_STYLE_PROMPT, "") ?: "",
        language = prefs.getString(KEY_LANGUAGE, "") ?: "",
        incognito = prefs.getBoolean(KEY_INCOGNITO, false),
        reviewBeforeInsert = prefs.getBoolean(KEY_REVIEW_BEFORE_INSERT, false),
        spokenCommandsEnabled = prefs.getBoolean(KEY_SPOKEN_COMMANDS, true),
        autoLearnDictionaryEnabled = prefs.getBoolean(KEY_AUTO_LEARN, true),
        autoLearnFromEditsEnabled = prefs.getBoolean(KEY_AUTO_LEARN_EDITS, false),
        keepAudio = prefs.getBoolean(KEY_KEEP_AUDIO, false),
    )

    fun updateDictation(update: DictationPreferences) {
        prefs.edit {
            putString(KEY_PROVIDER_ID, update.providerId)
            putString(KEY_BASE_URL, update.baseUrl.trim())
            putString(KEY_TRANSCRIPTION_MODEL, update.transcriptionModel.trim())
            putBoolean(KEY_POST_PROCESSING, update.postProcessingEnabled)
            putString(KEY_POST_MODEL, update.postProcessingModel.trim())
            putString(KEY_STYLE_PROMPT, update.stylePrompt)
            putString(KEY_LANGUAGE, update.language.trim())
            putBoolean(KEY_INCOGNITO, update.incognito)
            putBoolean(KEY_REVIEW_BEFORE_INSERT, update.reviewBeforeInsert)
            putBoolean(KEY_SPOKEN_COMMANDS, update.spokenCommandsEnabled)
            putBoolean(KEY_AUTO_LEARN, update.autoLearnDictionaryEnabled)
            putBoolean(KEY_AUTO_LEARN_EDITS, update.autoLearnFromEditsEnabled)
            putBoolean(KEY_KEEP_AUDIO, update.keepAudio)
        }
        recordPreferences()
    }

    fun updateDictationFromSync(update: DictationPreferences) {
        prefs.edit {
            putString(KEY_LANGUAGE, update.language.trim())
            putBoolean(KEY_INCOGNITO, update.incognito)
            putBoolean(KEY_REVIEW_BEFORE_INSERT, update.reviewBeforeInsert)
            putString(KEY_STYLE_PROMPT, update.stylePrompt)
            putBoolean(KEY_POST_PROCESSING, update.postProcessingEnabled)
            putBoolean(KEY_SPOKEN_COMMANDS, update.spokenCommandsEnabled)
            putBoolean(KEY_AUTO_LEARN, update.autoLearnDictionaryEnabled)
            putBoolean(KEY_AUTO_LEARN_EDITS, update.autoLearnFromEditsEnabled)
            putBoolean(KEY_KEEP_AUDIO, update.keepAudio)
        }
    }

    fun applyAgentFromSync(payload: JsonObject) {
        prefs.edit {
            payload.string("agentMode")?.let { putString(KEY_AGENT_MODE, it) }
            payload.long("agentMaxIterations")?.let { putLong(KEY_AGENT_MAX_ITERATIONS, it) }
            payload.long("agentPermissionTimeoutMs")?.let { putLong(KEY_AGENT_TIMEOUT, it) }
        }
    }

    var agentMode: String
        get() = prefs.getString(KEY_AGENT_MODE, "") ?: ""
        set(value) = prefs.edit { putString(KEY_AGENT_MODE, value) }

    var agentMaxIterations: Long
        get() = prefs.getLong(KEY_AGENT_MAX_ITERATIONS, 20)
        set(value) = prefs.edit { putLong(KEY_AGENT_MAX_ITERATIONS, value.coerceIn(1, 100)) }

    var agentPermissionTimeoutMs: Long
        get() = prefs.getLong(KEY_AGENT_TIMEOUT, 60_000)
        set(value) = prefs.edit { putLong(KEY_AGENT_TIMEOUT, value.coerceIn(1_000, 600_000)) }

    private fun recordPreferences() {
        val dictation = dictation()
        syncRecorder?.invoke(
            SyncGroupId.PREFERENCES,
            RECORD_ID,
            JsonObject(
                mapOf(
                    "languageSwitchEnabled" to JsonPrimitive(dictation.language.isNotBlank()),
                    "activeDictationLanguage" to JsonPrimitive(dictation.language),
                    "incognitoModeEnabled" to JsonPrimitive(dictation.incognito),
                    "reviewBeforeInsert" to JsonPrimitive(dictation.reviewBeforeInsert),
                    "spokenCommandsEnabled" to JsonPrimitive(dictation.spokenCommandsEnabled),
                    "autoLearnDictionaryEnabled" to JsonPrimitive(dictation.autoLearnDictionaryEnabled),
                    "autoLearnFromEditsEnabled" to JsonPrimitive(dictation.autoLearnFromEditsEnabled),
                ),
            ),
            false,
        )
    }

    private fun JsonObject.string(key: String): String? =
        runCatching { this[key]?.let { (it as JsonPrimitive).content } }.getOrNull()

    private fun JsonObject.long(key: String): Long? =
        runCatching { this[key]?.let { (it as JsonPrimitive).content.toLong() } }.getOrNull()

    var linkManualHost: String
        get() = prefs.getString(KEY_LINK_HOST, "") ?: ""
        set(value) = prefs.edit { putString(KEY_LINK_HOST, value.trim()) }

    var syncEnabled: Boolean
        get() = prefs.getBoolean(KEY_SYNC_ENABLED, true)
        set(value) = prefs.edit { putBoolean(KEY_SYNC_ENABLED, value) }

    fun syncCursor(group: String): String? = prefs.getString("sync_cursor_$group", null)

    fun setSyncCursor(group: String, cursor: String?) {
        prefs.edit {
            if (cursor == null) remove("sync_cursor_$group") else putString("sync_cursor_$group", cursor)
        }
    }

    fun enabledSyncGroups(): Set<String> =
        prefs.getStringSet(KEY_SYNC_GROUPS, null) ?: DEFAULT_SYNC_GROUPS

    fun setSyncGroup(groupId: String, enabled: Boolean) {
        val current = enabledSyncGroups().toMutableSet()
        if (enabled) current.add(groupId) else current.remove(groupId)
        prefs.edit { putStringSet(KEY_SYNC_GROUPS, current) }
    }

    private companion object {
        const val KEY_ONBOARDING = "onboarding_complete"
        const val KEY_OVERLAY_ENABLED = "overlay_enabled"
        const val KEY_OVERLAY_SIZE = "overlay_size_dp"
        const val KEY_OVERLAY_OPACITY = "overlay_opacity"
        const val KEY_OVERLAY_DOT = "overlay_idle_dot"
        const val KEY_OVERLAY_HIDE_CLOSED = "overlay_hide_when_keyboard_closed"
        const val KEY_PROVIDER_ID = "provider_id"
        const val KEY_BASE_URL = "base_url"
        const val KEY_TRANSCRIPTION_MODEL = "transcription_model"
        const val KEY_POST_PROCESSING = "post_processing_enabled"
        const val KEY_POST_MODEL = "post_processing_model"
        const val KEY_STYLE_PROMPT = "style_prompt"
        const val KEY_LANGUAGE = "language"
        const val KEY_INCOGNITO = "incognito"
        const val KEY_REVIEW_BEFORE_INSERT = "review_before_insert"
        const val KEY_SPOKEN_COMMANDS = "spoken_commands_enabled"
        const val KEY_AUTO_LEARN = "auto_learn_dictionary_enabled"
        const val KEY_AUTO_LEARN_EDITS = "auto_learn_from_edits_enabled"
        const val KEY_KEEP_AUDIO = "keep_audio"
        const val KEY_AGENT_MODE = "agent_mode"
        const val KEY_AGENT_MAX_ITERATIONS = "agent_max_iterations"
        const val KEY_AGENT_TIMEOUT = "agent_permission_timeout_ms"
        const val RECORD_ID = "preferences"
        const val KEY_LINK_HOST = "link_manual_host"
        const val KEY_SYNC_ENABLED = "sync_enabled"
        const val KEY_SYNC_GROUPS = "sync_groups"
        const val KEY_REMOTE_TEXT = "remote_text_delivery"
        const val KEY_REMOTE_SETTINGS = "remote_settings"

        val DEFAULT_SYNC_GROUPS = setOf(
            "profile", "preferences", "providers", "styles", "dictionary",
            "replacements", "history", "chat", "usage", "targets", "agent",
        )
    }
}
