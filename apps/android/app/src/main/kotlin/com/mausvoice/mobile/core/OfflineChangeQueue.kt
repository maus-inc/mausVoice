package com.mausvoice.mobile.core

/**
 * Bounded, in-memory queue of local changes that have not reached a paired
 * host yet. Entries survive a reconnect because the caller persists the same
 * records through [OfflineQueueStore]; this class owns ordering and
 * deduplication by `(groupId, id)`.
 */
class OfflineChangeQueue(private val maxEntries: Int = 5_000) {
    private val entries = LinkedHashMap<Pair<SyncGroupId, String>, SyncRecord>()

    @Synchronized
    fun enqueue(record: SyncRecord): Boolean {
        val key = record.groupId to record.id
        entries.remove(key)
        entries[key] = record
        while (entries.size > maxEntries) {
            val oldest = entries.keys.firstOrNull() ?: break
            entries.remove(oldest)
        }
        return true
    }

    @Synchronized
    fun peek(limit: Int): List<SyncRecord> = entries.values.take(limit)

    @Synchronized
    fun acknowledge(records: List<SyncRecord>) {
        records.forEach { record ->
            val key = record.groupId to record.id
            val current = entries[key]
            if (current != null && current.originSeq <= record.originSeq) {
                entries.remove(key)
            }
        }
    }

    @Synchronized
    fun size(): Int = entries.size

    @Synchronized
    fun clear() = entries.clear()
}

interface OfflineQueueStore {
    fun load(): List<SyncRecord>
    fun save(records: List<SyncRecord>)
}
