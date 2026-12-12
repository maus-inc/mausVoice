package com.mausvoice.mobile.data

import android.content.Context
import com.mausvoice.mobile.core.OfflineQueueStore
import com.mausvoice.mobile.core.SyncRecord
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

class SharedPreferencesOfflineQueueStore(context: Context) : OfflineQueueStore {
    private val prefs = context.getSharedPreferences("mausvoice_offline_queue", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    @Synchronized
    override fun load(): List<SyncRecord> {
        val raw = prefs.getString(KEY_RECORDS, null) ?: return emptyList()
        return runCatching {
            json.decodeFromString(ListSerializer(SyncRecord.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    @Synchronized
    override fun save(records: List<SyncRecord>) {
        val encoded = json.encodeToString(ListSerializer(SyncRecord.serializer()), records)
        prefs.edit().putString(KEY_RECORDS, encoded).commit()
    }

    private companion object {
        const val KEY_RECORDS = "records"
    }
}
