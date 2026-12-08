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
data class ReplacementRule(
    val id: String,
    val source: String,
    val destination: String,
    val enabled: Boolean = true,
    val createdAtEpochMs: Long,
)

class ReplacementStore(
    context: Context,
    private val syncEngine: SyncEngine? = null,
) {
    private val prefs = context.getSharedPreferences("mausvoice_replacements", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val _rules = MutableStateFlow(all())
    val rules: StateFlow<List<ReplacementRule>> = _rules.asStateFlow()

    @Synchronized
    fun all(): List<ReplacementRule> {
        val raw = prefs.getString(KEY_RULES, null) ?: return emptyList()
        return runCatching {
            json.decodeFromString(ListSerializer(ReplacementRule.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    @Synchronized
    fun add(source: String, destination: String): ReplacementRule? {
        val clean = source.trim()
        if (clean.isEmpty() || clean.length > MAX_SOURCE_LENGTH) return null
        val rule = ReplacementRule(
            id = UUID.randomUUID().toString(),
            source = clean,
            destination = destination,
            createdAtEpochMs = System.currentTimeMillis(),
        )
        persist(all() + rule)
        syncEngine?.recordLocal(
            group = SyncGroupId.REPLACEMENTS,
            id = rule.id,
            payload = JsonObject(
                mapOf(
                    "source" to JsonPrimitive(rule.source),
                    "destination" to JsonPrimitive(rule.destination),
                    "enabled" to JsonPrimitive(rule.enabled),
                ),
            ),
        )
        return rule
    }

    @Synchronized
    fun remove(id: String) {
        persist(all().filterNot { it.id == id })
        syncEngine?.deleteLocal(SyncGroupId.REPLACEMENTS, id)
    }

    @Synchronized
    fun apply(text: String): String {
        var result = text
        all().filter { it.enabled && it.source.isNotBlank() }.forEach { rule ->
            result = result.replace(rule.source, rule.destination)
        }
        return result
    }

    @Synchronized
    fun upsertFromSync(rule: ReplacementRule) {
        persist(all().filterNot { it.id == rule.id } + rule)
    }

    @Synchronized
    fun removeFromSync(id: String) {
        persist(all().filterNot { it.id == id })
    }

    private fun persist(rules: List<ReplacementRule>) {
        prefs.edit().putString(
            KEY_RULES,
            json.encodeToString(ListSerializer(ReplacementRule.serializer()), rules),
        ).apply()
        _rules.value = rules
    }

    private companion object {
        const val KEY_RULES = "rules"
        const val MAX_SOURCE_LENGTH = 200
    }
}
