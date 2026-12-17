package com.mausvoice.mobile.data

import android.content.Context
import com.mausvoice.mobile.core.SyncGroupId
import com.mausvoice.mobile.core.SyncRecord
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

interface SyncStore {
    fun list(group: SyncGroupId): List<SyncRecord>
    fun get(group: SyncGroupId, id: String): SyncRecord?
    fun put(record: SyncRecord)
    fun putAll(records: List<SyncRecord>)
    fun putWithOriginSeq(record: SyncRecord, seq: Long)
    fun lastOriginSeq(): Long
    fun setLastOriginSeq(seq: Long)
}

/**
 * Persists sync records as JSON in private preferences. A write is a single
 * document commit, so a partial batch cannot leave a group half applied.
 * Records are never evicted, because dropping an unacknowledged record or a
 * tombstone lets deleted data reappear on a peer.
 */
class LocalSyncStore(context: Context) : SyncStore {
    private val prefs = context.getSharedPreferences("mausvoice_sync", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    @Synchronized
    override fun list(group: SyncGroupId): List<SyncRecord> = load().values.filter { it.groupId == group }

    @Synchronized
    override fun get(group: SyncGroupId, id: String): SyncRecord? = load()[key(group, id)]

    @Synchronized
    override fun put(record: SyncRecord) = putAll(listOf(record))

    @Synchronized
    override fun putAll(records: List<SyncRecord>) {
        val stored = load().toMutableMap()
        records.forEach { stored[key(it.groupId, it.id)] = it }
        persist(stored)
    }

    @Synchronized
    override fun putWithOriginSeq(record: SyncRecord, seq: Long) {
        val stored = load().toMutableMap()
        stored[key(record.groupId, record.id)] = record
        val encoded = json.encodeToString(
            ListSerializer(SyncRecord.serializer()),
            stored.values.toList(),
        )
        prefs.edit()
            .putString(KEY_RECORDS, encoded)
            .putLong(KEY_LAST_SEQ, seq)
            .commit()
    }

    @Synchronized
    override fun lastOriginSeq(): Long = prefs.getLong(KEY_LAST_SEQ, 0L)

    @Synchronized
    override fun setLastOriginSeq(seq: Long) {
        prefs.edit().putLong(KEY_LAST_SEQ, seq).commit()
    }

    private fun load(): Map<Pair<SyncGroupId, String>, SyncRecord> {
        val raw = prefs.getString(KEY_RECORDS, null) ?: return emptyMap()
        val decoded = runCatching {
            json.decodeFromString(ListSerializer(SyncRecord.serializer()), raw)
        }.getOrDefault(emptyList())
        return decoded.associateBy { it.groupId to it.id }
    }

    private fun persist(records: Map<Pair<SyncGroupId, String>, SyncRecord>) {
        val encoded = json.encodeToString(
            ListSerializer(SyncRecord.serializer()),
            records.values.toList(),
        )
        prefs.edit().putString(KEY_RECORDS, encoded).commit()
    }

    private fun key(group: SyncGroupId, id: String): Pair<SyncGroupId, String> = group to id

    private companion object {
        const val KEY_RECORDS = "records"
        const val KEY_LAST_SEQ = "last_origin_seq"
    }
}

class InMemorySyncStore : SyncStore {
    private val records = mutableMapOf<Pair<SyncGroupId, String>, SyncRecord>()
    private var seq = 0L

    @Synchronized
    override fun list(group: SyncGroupId): List<SyncRecord> =
        records.values.filter { it.groupId == group }

    @Synchronized
    override fun get(group: SyncGroupId, id: String): SyncRecord? = records[group to id]

    @Synchronized
    override fun put(record: SyncRecord) {
        records[record.groupId to record.id] = record
    }

    @Synchronized
    override fun putAll(records: List<SyncRecord>) {
        records.forEach { this.records[it.groupId to it.id] = it }
    }

    @Synchronized
    override fun putWithOriginSeq(record: SyncRecord, seq: Long) {
        records[record.groupId to record.id] = record
        this.seq = seq
    }

    @Synchronized
    override fun lastOriginSeq(): Long = seq

    @Synchronized
    override fun setLastOriginSeq(seq: Long) {
        this.seq = seq
    }
}
