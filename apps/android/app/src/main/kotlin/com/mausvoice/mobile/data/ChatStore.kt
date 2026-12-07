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
data class ChatMessage(
    val id: String,
    val role: String,
    val text: String,
    val createdAtEpochMs: Long,
)

class ChatStore(
    context: Context,
    private val syncEngine: SyncEngine? = null,
) {
    private val prefs = context.getSharedPreferences("mausvoice_chat", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    @Synchronized
    fun all(): List<ChatMessage> {
        val raw = prefs.getString(KEY_MESSAGES, null) ?: return emptyList()
        return runCatching {
            json.decodeFromString(ListSerializer(ChatMessage.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    @Synchronized
    fun add(role: String, text: String): ChatMessage {
        val message = ChatMessage(
            id = UUID.randomUUID().toString(),
            role = role,
            text = text,
            createdAtEpochMs = System.currentTimeMillis(),
        )
        val messages = (all() + message).takeLast(MAX_MESSAGES)
        prefs.edit().putString(
            KEY_MESSAGES,
            json.encodeToString(ListSerializer(ChatMessage.serializer()), messages),
        ).apply()
        syncEngine?.recordLocal(
            group = SyncGroupId.CHAT,
            id = message.id,
            payload = JsonObject(
                mapOf(
                    "role" to JsonPrimitive(message.role),
                    "text" to JsonPrimitive(message.text),
                    "createdAtEpochMs" to JsonPrimitive(message.createdAtEpochMs),
                ),
            ),
        )
        return message
    }

    @Synchronized
    fun clear() {
        prefs.edit().remove(KEY_MESSAGES).apply()
    }

    private companion object {
        const val KEY_MESSAGES = "messages"
        const val MAX_MESSAGES = 500
    }
}
