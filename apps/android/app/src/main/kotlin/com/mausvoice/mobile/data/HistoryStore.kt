package com.mausvoice.mobile.data

import android.content.Context
import com.mausvoice.mobile.core.SyncGroupId
import com.mausvoice.mobile.dictation.TranscriptAudio
import com.mausvoice.mobile.sync.SyncEngine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File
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
    val audioPath: String? = null,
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
    private val audioRoot = File(context.filesDir, "transcript-audio").apply { mkdirs() }
    private val _entries = MutableStateFlow(all())
    val entries: StateFlow<List<TranscriptEntry>> = _entries.asStateFlow()

    init {
        pruneOrphanAudio()
    }

    @Synchronized
    fun add(entry: TranscriptEntry) {
        if (entry.isIncognito) return
        val entries = trim(ordered(all().filterNot { it.id == entry.id } + entry))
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
    fun delete(id: String, keepAudio: Boolean = false) {
        val target = all().firstOrNull { it.id == id }
        val remaining = all().filterNot { it.id == id }
        prefs.edit().putString(KEY_ENTRIES, json.encodeToString(ListSerializer(TranscriptEntry.serializer()), remaining)).apply()
        _entries.value = remaining
        if (!keepAudio) deleteAudio(target?.audioPath)
        syncEngine?.deleteLocal(SyncGroupId.HISTORY, id)
    }

    fun discardAudio(path: String?) {
        deleteAudio(path)
    }

    @Synchronized
    fun updateText(id: String, text: String): TranscriptEntry? {
        val existing = all().firstOrNull { it.id == id } ?: return null
        val updated = existing.copy(text = text)
        val entries = all().map { if (it.id == id) updated else it }
        prefs.edit().putString(KEY_ENTRIES, json.encodeToString(ListSerializer(TranscriptEntry.serializer()), entries)).apply()
        _entries.value = entries
        syncEngine?.recordLocal(
            group = SyncGroupId.HISTORY,
            id = updated.id,
            payload = JsonObject(
                mapOf(
                    "transcript" to JsonPrimitive(updated.text),
                    "timestamp" to JsonPrimitive(updated.createdAtEpochMs),
                    "modelSize" to JsonPrimitive(updated.model),
                    "transcriptionMode" to JsonPrimitive(updated.providerId),
                ),
            ),
        )
        return updated
    }

    @Synchronized
    fun upsertFromSync(entry: TranscriptEntry) {
        val localAudio = all().firstOrNull { it.id == entry.id }?.audioPath
        val merged = entry.copy(audioPath = localAudio)
        val entries = trim(ordered(all().filterNot { it.id == entry.id } + merged))
        prefs.edit().putString(KEY_ENTRIES, json.encodeToString(ListSerializer(TranscriptEntry.serializer()), entries)).apply()
        _entries.value = entries
    }

    @Synchronized
    fun removeFromSync(id: String) {
        val target = all().firstOrNull { it.id == id }
        val remaining = all().filterNot { it.id == id }
        deleteAudio(target?.audioPath)
        prefs.edit().putString(KEY_ENTRIES, json.encodeToString(ListSerializer(TranscriptEntry.serializer()), remaining)).apply()
        _entries.value = remaining
    }

    @Synchronized
    fun clear() {
        all().forEach {
            deleteAudio(it.audioPath)
            syncEngine?.deleteLocal(SyncGroupId.HISTORY, it.id)
        }
        prefs.edit().remove(KEY_ENTRIES).apply()
        _entries.value = emptyList()
    }

    fun newEntry(
        text: String,
        providerId: String,
        model: String,
        incognito: Boolean,
        audioPath: String? = null,
    ): TranscriptEntry = TranscriptEntry(
        id = UUID.randomUUID().toString(),
        text = text,
        createdAtEpochMs = Instant.now().toEpochMilli(),
        providerId = providerId,
        model = model,
        isIncognito = incognito,
        audioPath = audioPath,
    )

    private fun ordered(entries: List<TranscriptEntry>): List<TranscriptEntry> =
        entries.sortedByDescending { it.createdAtEpochMs }

    private fun trim(entries: List<TranscriptEntry>): List<TranscriptEntry> {
        entries.drop(MAX_ENTRIES).forEach { deleteAudio(it.audioPath) }
        return entries.take(MAX_ENTRIES)
    }

    private fun deleteAudio(path: String?) {
        TranscriptAudio.delete(path, audioRoot)
    }

    private fun pruneOrphanAudio() {
        val referenced = all().mapNotNull { it.audioPath }.toSet()
        audioRoot.listFiles()?.forEach { file ->
            if (file.isFile && file.absolutePath !in referenced) {
                runCatching { file.delete() }
            }
        }
    }

    private companion object {
        const val KEY_ENTRIES = "entries"
        const val MAX_ENTRIES = 500
    }
}
