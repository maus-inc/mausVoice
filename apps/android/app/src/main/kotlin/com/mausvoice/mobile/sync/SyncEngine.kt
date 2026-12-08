package com.mausvoice.mobile.sync

import com.mausvoice.mobile.core.CanonicalJson
import com.mausvoice.mobile.core.OfflineChangeQueue
import com.mausvoice.mobile.core.SyncGroupId
import com.mausvoice.mobile.core.SyncMerge
import com.mausvoice.mobile.core.SyncPolicy
import com.mausvoice.mobile.core.SyncRecord
import com.mausvoice.mobile.data.SyncStore
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import java.time.Instant

object SyncGroupPolicies {
    fun policyFor(group: SyncGroupId): SyncPolicy = when (group) {
        SyncGroupId.HISTORY, SyncGroupId.CHAT, SyncGroupId.USAGE -> SyncPolicy.APPEND_ONLY
        else -> SyncPolicy.LWW
    }
}

data class ApplyResult(
    val applied: Int,
    val rejected: Int,
    val nextCursor: String?,
    val records: List<SyncRecord> = emptyList(),
)

/**
 * Offline-first change application. Local edits get a monotonic per-origin
 * sequence and are queued for the host; incoming records are validated and
 * merged with the deterministic policy for their group. Applying the same
 * batch twice is a no-op, and a tombstone is never undone by a stale update.
 */
class SyncEngine(
    private val store: SyncStore,
    private val queue: OfflineChangeQueue,
    private val deviceId: String,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    var onLocalChange: (() -> Unit)? = null

    @Synchronized
    fun recordLocal(
        group: SyncGroupId,
        id: String,
        payload: JsonElement,
        deleted: Boolean = false,
    ): SyncRecord {
        val seq = store.lastOriginSeq() + 1
        store.setLastOriginSeq(seq)
        val record = SyncRecord(
            groupId = group,
            schemaVersion = CURRENT_SCHEMA_VERSION,
            id = id,
            originDeviceId = deviceId,
            originSeq = seq,
            updatedAt = Instant.ofEpochMilli(clock()).toString(),
            deleted = deleted,
            deletionSeq = if (deleted) seq else null,
            payload = if (deleted) null else payload,
        )
        val merged = SyncMerge.resolve(store.get(group, id), record, SyncGroupPolicies.policyFor(group))
        store.put(merged)
        queue.enqueue(merged)
        onLocalChange?.invoke()
        return merged
    }

    fun deleteLocal(group: SyncGroupId, id: String): SyncRecord =
        recordLocal(group, id, JsonNull, deleted = true)

    @Synchronized
    fun applyIncoming(
        records: List<SyncRecord>,
        expectedGroup: SyncGroupId? = null,
    ): ApplyResult {
        var applied = 0
        var rejected = 0
        var cursor: String? = null
        val appliedRecords = mutableListOf<SyncRecord>()
        val pending = mutableMapOf<Pair<SyncGroupId, String>, SyncRecord>()
        records.forEach { record ->
            if (expectedGroup != null && record.groupId != expectedGroup) {
                rejected += 1
                return@forEach
            }
            val validation = validate(record)
            if (validation != null) {
                rejected += 1
                return@forEach
            }
            val key = record.groupId to record.id
            val merged = SyncMerge.resolve(
                pending[key] ?: store.get(record.groupId, record.id),
                record,
                SyncGroupPolicies.policyFor(record.groupId),
            )
            pending[key] = merged
            appliedRecords += merged
            applied += 1
            if (cursor == null || merged.updatedAt > cursor) cursor = merged.updatedAt
        }
        store.putAll(pending.values.toList())
        return ApplyResult(
            applied = applied,
            rejected = rejected,
            nextCursor = cursor,
            records = appliedRecords,
        )
    }

    fun pending(group: SyncGroupId, limit: Int): List<SyncRecord> =
        queue.peekGroup(group, limit)

    fun acknowledge(records: List<SyncRecord>) = queue.acknowledge(records)

    private fun validate(record: SyncRecord): String? {
        if (record.schemaVersion > CURRENT_SCHEMA_VERSION) return "unsupported schema version"
        if (record.id.isBlank() || record.originDeviceId.isBlank()) return "missing identity"
        val payloadSize = record.payload?.let { CanonicalJson.encode(it).length } ?: 0
        if (payloadSize > MAX_RECORD_PAYLOAD_BYTES) return "payload too large"
        return null
    }

    companion object {
        const val CURRENT_SCHEMA_VERSION = 1
        const val MAX_RECORD_PAYLOAD_BYTES = 256 * 1024
    }
}
