package com.mausvoice.mobile.sync

import com.mausvoice.mobile.core.SyncGroupId
import com.mausvoice.mobile.core.SyncRecord
import com.mausvoice.mobile.data.ChatMessage
import com.mausvoice.mobile.data.ChatStore
import com.mausvoice.mobile.data.DictionaryEntry
import com.mausvoice.mobile.data.DictionaryStore
import com.mausvoice.mobile.data.ReplacementRule
import com.mausvoice.mobile.data.ReplacementStore
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.Instant

class SyncProjector(
    private val dictionary: DictionaryStore,
    private val replacements: ReplacementStore,
    private val chat: ChatStore,
) {
    fun project(record: SyncRecord) {
        when (record.groupId) {
            SyncGroupId.DICTIONARY -> projectDictionary(record)
            SyncGroupId.REPLACEMENTS -> projectReplacement(record)
            SyncGroupId.CHAT -> projectChat(record)
            else -> Unit
        }
    }

    private fun projectDictionary(record: SyncRecord) {
        if (record.deleted) {
            dictionary.removeFromSync(record.id)
            return
        }
        val payload = record.payload?.jsonObject ?: return
        val term = payload.string("term") ?: return
        dictionary.upsertFromSync(
            DictionaryEntry(
                id = record.id,
                term = term,
                replacement = payload.string("replacement").orEmpty(),
                createdAtEpochMs = record.epochMillis(),
            ),
        )
    }

    private fun projectReplacement(record: SyncRecord) {
        if (record.deleted) {
            replacements.removeFromSync(record.id)
            return
        }
        val payload = record.payload?.jsonObject ?: return
        val source = payload.string("source") ?: return
        replacements.upsertFromSync(
            ReplacementRule(
                id = record.id,
                source = source,
                destination = payload.string("destination").orEmpty(),
                enabled = payload.boolean("enabled") ?: true,
                createdAtEpochMs = record.epochMillis(),
            ),
        )
    }

    private fun projectChat(record: SyncRecord) {
        if (record.deleted) {
            chat.removeFromSync(record.id)
            return
        }
        val payload = record.payload?.jsonObject ?: return
        val role = payload.string("role") ?: return
        val text = payload.string("text") ?: return
        chat.upsertFromSync(
            ChatMessage(
                id = record.id,
                role = role,
                text = text,
                createdAtEpochMs = payload.string("createdAtEpochMs")?.toLongOrNull()
                    ?: record.epochMillis(),
            ),
        )
    }

    private fun JsonObject.string(key: String): String? =
        runCatching { this[key]?.jsonPrimitive?.content }.getOrNull()

    private fun JsonObject.boolean(key: String): Boolean? =
        runCatching { this[key]?.jsonPrimitive?.booleanOrNull }.getOrNull()

    private fun SyncRecord.epochMillis(): Long =
        runCatching { Instant.parse(updatedAt).toEpochMilli() }.getOrDefault(0L)
}
