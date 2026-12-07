package com.mausvoice.mobile.data

import android.content.Context
import com.mausvoice.mobile.core.SyncGroupId
import com.mausvoice.mobile.sync.SyncEngine
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.UUID

@Serializable
data class DictionaryEntry(
    val id: String,
    val term: String,
    val replacement: String,
    val createdAtEpochMs: Long,
)

class DictionaryStore(
    context: Context,
    private val syncEngine: SyncEngine? = null,
) {
    private val prefs = context.getSharedPreferences("mausvoice_dictionary", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    @Synchronized
    fun all(): List<DictionaryEntry> {
        val raw = prefs.getString(KEY_ENTRIES, null) ?: return emptyList()
        return runCatching {
            json.decodeFromString(ListSerializer(DictionaryEntry.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    @Synchronized
    fun add(term: String, replacement: String): DictionaryEntry? {
        val cleanTerm = term.trim()
        if (cleanTerm.isEmpty()) return null
        val entry = DictionaryEntry(
            id = UUID.randomUUID().toString(),
            term = cleanTerm,
            replacement = replacement.trim(),
            createdAtEpochMs = System.currentTimeMillis(),
        )
        persist(all() + entry)
        syncEngine?.recordLocal(
            group = SyncGroupId.DICTIONARY,
            id = entry.id,
            payload = JsonObject(
                mapOf(
                    "term" to JsonPrimitive(entry.term),
                    "replacement" to JsonPrimitive(entry.replacement),
                ),
            ),
        )
        return entry
    }

    @Synchronized
    fun remove(id: String) {
        persist(all().filterNot { it.id == id })
        syncEngine?.deleteLocal(SyncGroupId.DICTIONARY, id)
    }

    @Synchronized
    fun clear() {
        all().forEach { syncEngine?.deleteLocal(SyncGroupId.DICTIONARY, it.id) }
        prefs.edit().remove(KEY_ENTRIES).apply()
    }

    private fun persist(entries: List<DictionaryEntry>) {
        prefs.edit().putString(
            KEY_ENTRIES,
            json.encodeToString(ListSerializer(DictionaryEntry.serializer()), entries),
        ).apply()
    }

    private companion object {
        const val KEY_ENTRIES = "entries"
    }
}
