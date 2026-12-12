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
data class ChatMessage(
    val id: String,
    val role: String,
    val text: String,
    val createdAtEpochMs: Long,
    val conversationId: String = "phone",
)

class ChatStore(
    context: Context,
    private val syncEngine: SyncEngine? = null,
) {
    private val prefs = context.getSharedPreferences("mausvoice_chat", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val _messages = MutableStateFlow(all())
    val messages: StateFlow<List<ChatMessage>> = _messages.asStateFlow()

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
            conversationId = "phone",
        )
        val messages = (all() + message).takeLast(MAX_MESSAGES)
        persist(messages)
        syncEngine?.recordLocal(
            group = SyncGroupId.CHAT,
            id = message.id,
            payload = JsonObject(
                mapOf(
                    "recordType" to JsonPrimitive("message"),
                    "conversationId" to JsonPrimitive(message.conversationId),
                    "role" to JsonPrimitive(message.role),
                    "text" to JsonPrimitive(message.text),
                    "createdAt" to JsonPrimitive(message.createdAtEpochMs),
                ),
            ),
        )
        return message
    }

    @Synchronized
    fun clear() {
        all().forEach { syncEngine?.deleteLocal(SyncGroupId.CHAT, it.id) }
        prefs.edit().remove(KEY_MESSAGES).apply()
        _messages.value = emptyList()
    }

    @Synchronized
    fun upsertFromSync(message: ChatMessage) {
        persist(
            (all().filterNot { it.id == message.id } + message)
                .sortedBy { it.createdAtEpochMs }
                .takeLast(MAX_MESSAGES),
        )
    }

    @Synchronized
    fun removeFromSync(id: String) {
        persist(all().filterNot { it.id == id })
    }

    private fun persist(messages: List<ChatMessage>) {
        prefs.edit().putString(
            KEY_MESSAGES,
            json.encodeToString(ListSerializer(ChatMessage.serializer()), messages),
        ).apply()
        _messages.value = messages
    }

    private companion object {
        const val KEY_MESSAGES = "messages"
        const val MAX_MESSAGES = 500
    }
}
