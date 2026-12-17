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
    private val _entries = MutableStateFlow(all())
    val entries: StateFlow<List<DictionaryEntry>> = _entries.asStateFlow()

    @Synchronized
    fun all(): List<DictionaryEntry> {
        val raw = prefs.getString(KEY_ENTRIES, null) ?: return emptyList()
        return runCatching {
            json.decodeFromString(ListSerializer(DictionaryEntry.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    fun promptTerms(limit: Int = 50): String =
        all()
            .flatMap { entry -> listOf(entry.term, entry.replacement) }
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
            .take(limit)
            .joinToString(", ")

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
        _entries.value = emptyList()
    }

    @Synchronized
    fun upsertFromSync(entry: DictionaryEntry) {
        persist(all().filterNot { it.id == entry.id } + entry)
    }

    @Synchronized
    fun removeFromSync(id: String) {
        persist(all().filterNot { it.id == id })
    }

    private fun persist(entries: List<DictionaryEntry>) {
        prefs.edit().putString(
            KEY_ENTRIES,
            json.encodeToString(ListSerializer(DictionaryEntry.serializer()), entries),
        ).apply()
        _entries.value = entries
    }

    private companion object {
        const val KEY_ENTRIES = "entries"
    }
}
