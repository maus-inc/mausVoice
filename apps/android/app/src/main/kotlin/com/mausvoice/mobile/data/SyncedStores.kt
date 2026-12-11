package com.mausvoice.mobile.data

import android.content.Context
import com.mausvoice.mobile.core.SyncGroupId
import com.mausvoice.mobile.sync.SyncEngine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

@Serializable
data class PhoneProfile(
    val name: String = "You",
    val bio: String = "",
    val company: String = "",
    val title: String = "",
    val preferredLanguage: String = "",
    val stylingMode: String = "",
    val selectedToneId: String = "",
    val activeToneIds: String = "",
)

class ProfileStore(
    context: Context,
    private val syncEngine: SyncEngine? = null,
) {
    private val prefs = context.getSharedPreferences("mausvoice_profile", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val _profile = MutableStateFlow(load())
    val profile: StateFlow<PhoneProfile> = _profile.asStateFlow()

    @Synchronized
    fun current(): PhoneProfile = load()

    @Synchronized
    fun update(profile: PhoneProfile) {
        persist(profile)
        syncEngine?.recordLocal(
            group = SyncGroupId.PROFILE,
            id = RECORD_ID,
            payload = JsonObject(
                mapOf(
                    "name" to JsonPrimitive(profile.name),
                    "bio" to JsonPrimitive(profile.bio),
                    "company" to JsonPrimitive(profile.company),
                    "title" to JsonPrimitive(profile.title),
                    "preferredLanguage" to JsonPrimitive(profile.preferredLanguage),
                    "stylingMode" to JsonPrimitive(profile.stylingMode),
                    "selectedToneId" to JsonPrimitive(profile.selectedToneId),
                    "activeToneIds" to JsonPrimitive(profile.activeToneIds),
                ),
            ),
        )
    }

    @Synchronized
    fun upsertFromSync(profile: PhoneProfile) = persist(profile)

    private fun load(): PhoneProfile {
        val raw = prefs.getString(KEY_PROFILE, null) ?: return PhoneProfile()
        return runCatching { json.decodeFromString(PhoneProfile.serializer(), raw) }
            .getOrDefault(PhoneProfile())
    }

    private fun persist(profile: PhoneProfile) {
        prefs.edit().putString(KEY_PROFILE, json.encodeToString(PhoneProfile.serializer(), profile)).apply()
        _profile.value = profile
    }

    private companion object {
        const val KEY_PROFILE = "profile"
        const val RECORD_ID = "profile"
    }
}

@Serializable
data class ToneEntry(
    val id: String,
    val name: String,
    val promptTemplate: String,
    val category: String = "",
    val outputLength: String = "",
    val sortOrder: Int = 0,
    val createdAtEpochMs: Long = System.currentTimeMillis(),
)

class StyleStore(
    context: Context,
    private val syncEngine: SyncEngine? = null,
) {
    private val prefs = context.getSharedPreferences("mausvoice_styles", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val _tones = MutableStateFlow(all())
    val tones: StateFlow<List<ToneEntry>> = _tones.asStateFlow()

    @Synchronized
    fun ensureDefaults() {
        if (all().isNotEmpty()) return
        persist(defaultTones)
    }

    @Synchronized
    fun all(): List<ToneEntry> {
        val raw = prefs.getString(KEY_TONES, null) ?: return emptyList()
        return runCatching { json.decodeFromString(ListSerializer(ToneEntry.serializer()), raw) }
            .getOrDefault(emptyList())
            .sortedBy { it.sortOrder }
    }

    @Synchronized
    fun upsert(tone: ToneEntry) {
        persist((all().filterNot { it.id == tone.id } + tone).sortedBy { it.sortOrder })
        syncEngine?.recordLocal(
            group = SyncGroupId.STYLES,
            id = tone.id,
            payload = JsonObject(
                mapOf(
                    "name" to JsonPrimitive(tone.name),
                    "promptTemplate" to JsonPrimitive(tone.promptTemplate),
                    "category" to JsonPrimitive(tone.category),
                    "outputLength" to JsonPrimitive(tone.outputLength),
                    "sortOrder" to JsonPrimitive(tone.sortOrder),
                    "createdAt" to JsonPrimitive(tone.createdAtEpochMs),
                ),
            ),
        )
    }

    @Synchronized
    fun upsertFromSync(tone: ToneEntry) {
        val remaining = all().filterNot {
            it.id == tone.id || (it.isSeed() && it.name.equals(tone.name, ignoreCase = true))
        }
        persist((remaining + tone).sortedBy { it.sortOrder })
    }

    @Synchronized
    fun removeFromSync(id: String) {
        persist(all().filterNot { it.id == id })
    }

    private fun persist(tones: List<ToneEntry>) {
        prefs.edit().putString(
            KEY_TONES,
            json.encodeToString(ListSerializer(ToneEntry.serializer()), tones),
        ).apply()
        _tones.value = tones.sortedBy { it.sortOrder }
    }

    private fun ToneEntry.isSeed(): Boolean =
        id.startsWith("seed-") || (id.startsWith("android-") && id != "android-custom")

    private companion object {
        const val KEY_TONES = "tones"

        val defaultTones = listOf(
            ToneEntry(
                id = "seed-neutral",
                name = "Neutral",
                promptTemplate = "Rewrite the dictated text in clear, plain prose. Keep the speaker's meaning and wording where possible. Remove filler words and false starts. Return only the rewritten text.",
                sortOrder = 0,
            ),
            ToneEntry(
                id = "seed-concise",
                name = "Concise",
                promptTemplate = "Rewrite the dictated text concisely. Keep every fact and commitment. Remove filler and repetition. Prefer short sentences. Return only the rewritten text.",
                sortOrder = 1,
            ),
            ToneEntry(
                id = "seed-formal",
                name = "Formal",
                promptTemplate = "Rewrite the dictated text in a professional, formal register. Keep the meaning. Avoid slang and contractions. Return only the rewritten text.",
                sortOrder = 2,
            ),
            ToneEntry(
                id = "seed-casual",
                name = "Casual",
                promptTemplate = "Rewrite the dictated text in a warm, conversational tone. Keep it direct and natural. Return only the rewritten text.",
                sortOrder = 3,
            ),
            ToneEntry(
                id = "seed-email",
                name = "Email",
                promptTemplate = "Rewrite the dictated text as a short email. Add a neutral greeting and a brief sign-off. Keep the facts. Return only the email body.",
                sortOrder = 4,
            ),
        )
    }
}

@Serializable
data class ProviderProfile(
    val id: String,
    val name: String,
    val provider: String,
    val transcriptionModel: String = "",
    val postProcessingModel: String = "",
    val baseUrl: String = "",
    val azureRegion: String = "",
    val includeV1Path: Boolean = true,
    val transcriptionPath: String = "",
)

class ProviderProfileStore(context: Context) {
    private val prefs = context.getSharedPreferences("mausvoice_providers", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val _profiles = MutableStateFlow(all())
    val profiles: StateFlow<List<ProviderProfile>> = _profiles.asStateFlow()

    @Synchronized
    fun all(): List<ProviderProfile> {
        val raw = prefs.getString(KEY_PROFILES, null) ?: return emptyList()
        return runCatching {
            json.decodeFromString(ListSerializer(ProviderProfile.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    @Synchronized
    fun upsertFromSync(profile: ProviderProfile) {
        persist(all().filterNot { it.id == profile.id } + profile)
    }

    @Synchronized
    fun removeFromSync(id: String) {
        persist(all().filterNot { it.id == id })
    }

    private fun persist(profiles: List<ProviderProfile>) {
        prefs.edit().putString(
            KEY_PROFILES,
            json.encodeToString(ListSerializer(ProviderProfile.serializer()), profiles),
        ).apply()
        _profiles.value = profiles
    }

    private companion object {
        const val KEY_PROFILES = "profiles"
    }
}

@Serializable
data class DesktopTarget(
    val id: String,
    val name: String,
    val createdAt: String = "",
    val toneId: String = "",
)

class TargetStore(context: Context) {
    private val prefs = context.getSharedPreferences("mausvoice_targets", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val _targets = MutableStateFlow(all())
    val targets: StateFlow<List<DesktopTarget>> = _targets.asStateFlow()

    @Synchronized
    fun all(): List<DesktopTarget> {
        val raw = prefs.getString(KEY_TARGETS, null) ?: return emptyList()
        return runCatching { json.decodeFromString(ListSerializer(DesktopTarget.serializer()), raw) }
            .getOrDefault(emptyList())
    }

    @Synchronized
    fun upsertFromSync(target: DesktopTarget) {
        persist(all().filterNot { it.id == target.id } + target)
    }

    @Synchronized
    fun removeFromSync(id: String) {
        persist(all().filterNot { it.id == id })
    }

    private fun persist(targets: List<DesktopTarget>) {
        prefs.edit().putString(
            KEY_TARGETS,
            json.encodeToString(ListSerializer(DesktopTarget.serializer()), targets),
        ).apply()
        _targets.value = targets
    }

    private companion object {
        const val KEY_TARGETS = "targets"
    }
}

class UsageStore(
    context: Context,
    private val syncEngine: SyncEngine? = null,
) {
    private val prefs = context.getSharedPreferences("mausvoice_usage", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val _days = MutableStateFlow(load())
    val days: StateFlow<Map<String, Long>> = _days.asStateFlow()

    @Synchronized
    fun addLocal(eventId: String, date: String, wordCount: Long) {
        if (record(eventId, date, wordCount)) {
            syncEngine?.recordLocal(
                group = SyncGroupId.USAGE,
                id = eventId,
                payload = JsonObject(
                    mapOf(
                        "localDate" to JsonPrimitive(date),
                        "wordCount" to JsonPrimitive(wordCount),
                        "source" to JsonPrimitive("live"),
                    ),
                ),
            )
        }
    }

    @Synchronized
    fun applyFromSync(eventId: String, date: String, wordCount: Long): Boolean {
        return record(eventId, date, wordCount)
    }

    @Synchronized
    fun totalWords(): Long = load().values.sum()

    private fun record(eventId: String, date: String, wordCount: Long): Boolean {
        val events = prefs.getStringSet(KEY_EVENTS, emptySet()) ?: emptySet()
        if (eventId in events) return false
        val days = load().toMutableMap()
        days[date] = (days[date] ?: 0L) + wordCount
        prefs.edit()
            .putString(KEY_DAYS, json.encodeToString(days))
            .putStringSet(KEY_EVENTS, events + eventId)
            .apply()
        _days.value = days
        return true
    }

    private fun load(): Map<String, Long> {
        val raw = prefs.getString(KEY_DAYS, null) ?: return emptyMap()
        return runCatching { json.decodeFromString<Map<String, Long>>(raw) }.getOrDefault(emptyMap())
    }

    companion object {
        fun today(): String = Instant.now().atZone(ZoneId.systemDefault()).toLocalDate().toString()

        fun newEventId(): String = "${UUID.randomUUID()}:usage"

        private const val KEY_DAYS = "days"
        private const val KEY_EVENTS = "events"
    }
}
