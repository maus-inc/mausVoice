package com.mausvoice.mobile.core

enum class SyncPolicy { LWW, APPEND_ONLY }

/**
 * Deterministic record resolution shared with the TypeScript implementation.
 *
 * Freshness is the stored `(updatedAt, originDeviceId)` pair, never the local
 * clock, so a device with a wrong clock cannot win an edit. A deletion wins an
 * exact tie, which means resurrecting a record requires a strictly newer edit.
 */
object SyncMerge {
    fun resolve(existing: SyncRecord?, incoming: SyncRecord, policy: SyncPolicy): SyncRecord {
        if (existing == null) return incoming
        if (existing.id != incoming.id) return incoming
        if (policy == SyncPolicy.APPEND_ONLY) {
            if (incoming.deleted && !existing.deleted) return incoming
            if (existing.deleted && !incoming.deleted) return existing
            if (existing.deleted && incoming.deleted) {
                return if ((incoming.deletionSeq ?: 0) > (existing.deletionSeq ?: 0)) {
                    incoming
                } else {
                    existing
                }
            }
            return existing
        }
        val freshness = compareFreshness(existing, incoming)
        if (freshness < 0) return incoming
        if (freshness > 0) return existing
        if (existing.deleted != incoming.deleted) {
            return if (existing.deleted) existing else incoming
        }
        if ((incoming.originSeq) != (existing.originSeq)) {
            return if (incoming.originSeq > existing.originSeq) incoming else existing
        }
        return existing
    }

    private fun compareFreshness(left: SyncRecord, right: SyncRecord): Int {
        if (left.updatedAt != right.updatedAt) {
            return if (left.updatedAt < right.updatedAt) -1 else 1
        }
        if (left.originDeviceId != right.originDeviceId) {
            return if (left.originDeviceId < right.originDeviceId) -1 else 1
        }
        return 0
    }
}
