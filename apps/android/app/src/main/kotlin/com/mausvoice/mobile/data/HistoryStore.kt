package com.mausvoice.mobile.data

import android.content.Context
import com.mausvoice.mobile.core.SyncGroupId
import com.mausvoice.mobile.sync.SyncEngine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.util.UUID

@Serializable
data class TranscriptEntry(
    val id: String,
    val text: String,
    val createdAtEpochMs: Long,
    val providerId: String,
    val model: String,
    val isIncognito: Boolean = false,
)

/**
 * Bounded local history. Incognito takes are never written, matching the
 * desktop rule that excluded content must not reach persistence or sync.
 */
class HistoryStore(
    context: Context,
    private val syncEngine: SyncEngine? = null,
    private val usage: UsageStore? = null,
) {
    private val prefs = context.getSharedPreferences("mausvoice_history", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val _entries = MutableStateFlow(all())
    val entries: StateFlow<List<TranscriptEntry>> = _entries.asStateFlow()

    @Synchronized
    fun add(entry: TranscriptEntry) {
        if (entry.isIncognito) return
        val entries = (listOf(entry) + all()).take(MAX_ENTRIES)
        prefs.edit().putString(KEY_ENTRIES, json.encodeToString(ListSerializer(TranscriptEntry.serializer()), entries)).apply()
        _entries.value = entries
        syncEngine?.recordLocal(
            group = SyncGroupId.HISTORY,
            id = entry.id,
            payload = JsonObject(
                mapOf(
                    "transcript" to JsonPrimitive(entry.text),
                    "timestamp" to JsonPrimitive(entry.createdAtEpochMs),
                    "modelSize" to JsonPrimitive(entry.model),
                    "transcriptionMode" to JsonPrimitive(entry.providerId),
                ),
            ),
        )
        usage?.addLocal(
            eventId = "${entry.id}:usage",
            date = Instant.ofEpochMilli(entry.createdAtEpochMs)
                .atZone(java.time.ZoneId.systemDefault())
                .toLocalDate()
                .toString(),
            wordCount = entry.text.trim().split(Regex("\\s+")).count { it.isNotEmpty() }.toLong(),
        )
    }

    @Synchronized
    fun all(): List<TranscriptEntry> {
        val raw = prefs.getString(KEY_ENTRIES, null) ?: return emptyList()
        return runCatching { json.decodeFromString<List<TranscriptEntry>>(raw) }.getOrDefault(emptyList())
    }

    @Synchronized
    fun delete(id: String) {
        val remaining = all().filterNot { it.id == id }
        prefs.edit().putString(KEY_ENTRIES, json.encodeToString(ListSerializer(TranscriptEntry.serializer()), remaining)).apply()
        _entries.value = remaining
        syncEngine?.deleteLocal(SyncGroupId.HISTORY, id)
    }

    @Synchronized
    fun upsertFromSync(entry: TranscriptEntry) {
        val entries = (listOf(entry) + all().filterNot { it.id == entry.id }).take(MAX_ENTRIES)
        prefs.edit().putString(KEY_ENTRIES, json.encodeToString(ListSerializer(TranscriptEntry.serializer()), entries)).apply()
        _entries.value = entries
    }

    @Synchronized
    fun removeFromSync(id: String) {
        val remaining = all().filterNot { it.id == id }
        prefs.edit().putString(KEY_ENTRIES, json.encodeToString(ListSerializer(TranscriptEntry.serializer()), remaining)).apply()
        _entries.value = remaining
    }

    @Synchronized
    fun clear() {
        all().forEach { syncEngine?.deleteLocal(SyncGroupId.HISTORY, it.id) }
        prefs.edit().remove(KEY_ENTRIES).apply()
        _entries.value = emptyList()
    }

    fun newEntry(
        text: String,
        providerId: String,
        model: String,
        incognito: Boolean,
    ): TranscriptEntry = TranscriptEntry(
        id = UUID.randomUUID().toString(),
        text = text,
        createdAtEpochMs = Instant.now().toEpochMilli(),
        providerId = providerId,
        model = model,
        isIncognito = incognito,
    )

    private companion object {
        const val KEY_ENTRIES = "entries"
        const val MAX_ENTRIES = 500
    }
}
