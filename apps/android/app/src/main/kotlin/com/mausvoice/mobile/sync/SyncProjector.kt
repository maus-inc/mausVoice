package com.mausvoice.mobile.sync

import com.mausvoice.mobile.core.SyncGroupId
import com.mausvoice.mobile.core.SyncRecord
import com.mausvoice.mobile.data.AppPreferences
import com.mausvoice.mobile.data.ChatMessage
import com.mausvoice.mobile.data.ChatStore
import com.mausvoice.mobile.data.DesktopTarget
import com.mausvoice.mobile.data.DictionaryEntry
import com.mausvoice.mobile.data.DictionaryStore
import com.mausvoice.mobile.data.HistoryStore
import com.mausvoice.mobile.data.ProfileStore
import com.mausvoice.mobile.data.ProviderProfile
import com.mausvoice.mobile.data.ProviderProfileStore
import com.mausvoice.mobile.data.ReplacementRule
import com.mausvoice.mobile.data.ReplacementStore
import com.mausvoice.mobile.data.StyleStore
import com.mausvoice.mobile.data.TargetStore
import com.mausvoice.mobile.data.ToneEntry
import com.mausvoice.mobile.data.TranscriptEntry
import com.mausvoice.mobile.data.UsageStore
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.Instant

class SyncProjector(
    private val preferences: AppPreferences,
    private val profile: ProfileStore,
    private val styles: StyleStore,
    private val providers: ProviderProfileStore,
    private val targets: TargetStore,
    private val usage: UsageStore,
    private val history: HistoryStore,
    private val dictionary: DictionaryStore,
    private val replacements: ReplacementStore,
    private val chat: ChatStore,
) {
    fun project(record: SyncRecord) {
        when (record.groupId) {
            SyncGroupId.PROFILE -> projectProfile(record)
            SyncGroupId.PREFERENCES -> projectPreferences(record)
            SyncGroupId.PROVIDERS -> projectProvider(record)
            SyncGroupId.STYLES -> projectStyle(record)
            SyncGroupId.DICTIONARY -> projectDictionary(record)
            SyncGroupId.REPLACEMENTS -> projectReplacement(record)
            SyncGroupId.HISTORY -> projectHistory(record)
            SyncGroupId.CHAT -> projectChat(record)
            SyncGroupId.USAGE -> projectUsage(record)
            SyncGroupId.TARGETS -> projectTarget(record)
            SyncGroupId.AGENT -> projectAgent(record)
        }
    }

    private fun projectProfile(record: SyncRecord) {
        val payload = record.payload?.jsonObject ?: return
        val current = profile.current()
        val updated = current.copy(
            name = payload.string("name") ?: current.name,
            bio = payload.string("bio") ?: current.bio,
            company = payload.string("company") ?: current.company,
            title = payload.string("title") ?: current.title,
            preferredLanguage = payload.string("preferredLanguage") ?: current.preferredLanguage,
            stylingMode = payload.string("stylingMode") ?: current.stylingMode,
            selectedToneId = payload.string("selectedToneId") ?: current.selectedToneId,
            activeToneIds = payload.string("activeToneIds") ?: current.activeToneIds,
        )
        profile.upsertFromSync(updated)
        applyTonePrompt(updated.selectedToneId)
    }

    private fun projectPreferences(record: SyncRecord) {
        val payload = record.payload?.jsonObject ?: return
        val current = preferences.dictation()
        val hasActiveTone = payload.containsKey("activeToneId")
        val activeToneId = payload.string("activeToneId")
        val tonePrompt = activeToneId
            ?.let { id -> styles.all().firstOrNull { it.id == id }?.promptTemplate }
        if (hasActiveTone) {
            profile.upsertFromSync(profile.current().copy(selectedToneId = activeToneId.orEmpty()))
        }
        preferences.updateDictationFromSync(
            current.copy(
                language = payload.string("activeDictationLanguage") ?: current.language,
                incognito = payload.boolean("incognitoModeEnabled") ?: current.incognito,
                reviewBeforeInsert = payload.boolean("reviewBeforeInsert") ?: current.reviewBeforeInsert,
                stylePrompt = if (hasActiveTone) tonePrompt.orEmpty() else current.stylePrompt,
                postProcessingEnabled = if (hasActiveTone) tonePrompt != null else current.postProcessingEnabled,
                spokenCommandsEnabled = payload.boolean("spokenCommandsEnabled") ?: current.spokenCommandsEnabled,
                autoLearnDictionaryEnabled = payload.boolean("autoLearnDictionaryEnabled")
                    ?: current.autoLearnDictionaryEnabled,
                autoLearnFromEditsEnabled = payload.boolean("autoLearnFromEditsEnabled")
                    ?: current.autoLearnFromEditsEnabled,
            ),
        )
    }

    private fun projectProvider(record: SyncRecord) {
        if (record.deleted) {
            providers.removeFromSync(record.id)
            return
        }
        val payload = record.payload?.jsonObject ?: return
        providers.upsertFromSync(
            ProviderProfile(
                id = record.id,
                name = payload.string("name") ?: return,
                provider = payload.string("provider") ?: return,
                transcriptionModel = payload.string("transcriptionModel").orEmpty(),
                postProcessingModel = payload.string("postProcessingModel").orEmpty(),
                baseUrl = payload.string("baseUrl").orEmpty(),
                azureRegion = payload.string("azureRegion").orEmpty(),
                includeV1Path = payload.boolean("includeV1Path") ?: true,
                transcriptionPath = payload.string("transcriptionPath").orEmpty(),
            ),
        )
    }

    private fun projectStyle(record: SyncRecord) {
        if (record.deleted) {
            styles.removeFromSync(record.id)
            if (profile.current().selectedToneId == record.id) {
                profile.upsertFromSync(profile.current().copy(selectedToneId = ""))
                val current = preferences.dictation()
                preferences.updateDictationFromSync(
                    current.copy(stylePrompt = "", postProcessingEnabled = false),
                )
            }
            return
        }
        val payload = record.payload?.jsonObject ?: return
        styles.upsertFromSync(
            ToneEntry(
                id = record.id,
                name = payload.string("name") ?: return,
                promptTemplate = payload.string("promptTemplate") ?: return,
                category = payload.string("category").orEmpty(),
                outputLength = payload.string("outputLength").orEmpty(),
                sortOrder = payload.long("sortOrder")?.toInt() ?: 0,
                createdAtEpochMs = payload.long("createdAt") ?: record.epochMillis(),
            ),
        )
        if (profile.current().selectedToneId == record.id) {
            applyTonePrompt(record.id)
        }
    }

    private fun applyTonePrompt(toneId: String?) {
        if (toneId.isNullOrBlank()) return
        val prompt = styles.all().firstOrNull { it.id == toneId }?.promptTemplate ?: return
        val current = preferences.dictation()
        if (current.stylePrompt == prompt && current.postProcessingEnabled) return
        preferences.updateDictationFromSync(
            current.copy(stylePrompt = prompt, postProcessingEnabled = true),
        )
    }

    private fun projectHistory(record: SyncRecord) {
        if (record.deleted) {
            history.removeFromSync(record.id)
            return
        }
        val payload = record.payload?.jsonObject ?: return
        history.upsertFromSync(
            TranscriptEntry(
                id = record.id,
                text = payload.string("transcript") ?: return,
                createdAtEpochMs = payload.long("timestamp") ?: record.epochMillis(),
                providerId = payload.string("transcriptionMode").orEmpty(),
                model = payload.string("modelSize").orEmpty(),
            ),
        )
    }

    private fun projectChat(record: SyncRecord) {
        if (record.deleted) {
            chat.removeFromSync(record.id)
            return
        }
        val payload = record.payload?.jsonObject ?: return
        if (payload.string("recordType") == "conversation") return
        val role = payload.string("role") ?: return
        val text = payload.string("text") ?: return
        chat.upsertFromSync(
            ChatMessage(
                id = record.id,
                role = role,
                text = text,
                createdAtEpochMs = payload.long("createdAt")
                    ?: payload.long("createdAtEpochMs")
                    ?: record.epochMillis(),
                conversationId = payload.string("conversationId") ?: "phone",
            ),
        )
    }

    private fun projectUsage(record: SyncRecord) {
        if (record.deleted) return
        val payload = record.payload?.jsonObject ?: return
        val date = payload.string("localDate") ?: return
        val count = payload.long("wordCount") ?: return
        usage.applyFromSync(record.id, date, count)
    }

    private fun projectTarget(record: SyncRecord) {
        if (record.deleted) {
            targets.removeFromSync(record.id)
            return
        }
        val payload = record.payload?.jsonObject ?: return
        targets.upsertFromSync(
            DesktopTarget(
                id = record.id,
                name = payload.string("name") ?: return,
                createdAt = payload.string("createdAt").orEmpty(),
                toneId = payload.string("toneId").orEmpty(),
            ),
        )
    }

    private fun projectAgent(record: SyncRecord) {
        if (record.deleted) return
        val payload = record.payload?.jsonObject ?: return
        preferences.applyAgentFromSync(payload)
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

    private fun JsonObject.string(key: String): String? =
        runCatching { this[key]?.jsonPrimitive?.content }.getOrNull()

    private fun JsonObject.boolean(key: String): Boolean? =
        runCatching { this[key]?.jsonPrimitive?.booleanOrNull }.getOrNull()

    private fun JsonObject.long(key: String): Long? =
        runCatching { this[key]?.jsonPrimitive?.content?.toLong() }.getOrNull()

    private fun SyncRecord.epochMillis(): Long =
        runCatching { Instant.parse(updatedAt).toEpochMilli() }.getOrDefault(0L)
}
