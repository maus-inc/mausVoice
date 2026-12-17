package com.mausvoice.mobile.core

/**
 * Explicit allowlist of remote operations. A paired device is authorized by
 * the scopes the desktop owner granted, never by what the phone asks for.
 * Anything not listed here is rejected, which keeps an arbitrary RPC tunnel
 * from existing by accident.
 */
object CommandAuthorization {
    private val requiredCapabilities: Map<Class<out LinkMessage>, Set<LinkCapability>> = mapOf(
        DictationStart::class.java to setOf(LinkCapability.DICTATION_CONTROL),
        DictationCancel::class.java to setOf(LinkCapability.DICTATION_CONTROL),
        TextDeliver::class.java to setOf(LinkCapability.DICTATION_DELIVER),
        SettingsGet::class.java to setOf(LinkCapability.SETTINGS_READ),
        SettingsUpdate::class.java to setOf(LinkCapability.SETTINGS_WRITE),
        SyncPull::class.java to setOf(LinkCapability.SYNC),
        SyncPush::class.java to setOf(LinkCapability.SYNC),
        DeviceRevoke::class.java to setOf(LinkCapability.DEVICES_MANAGE),
    )

    fun requiredFor(message: LinkMessage): Set<LinkCapability> =
        requiredCapabilities[message::class.java] ?: emptySet()

    fun isAuthorized(message: LinkMessage, granted: Set<LinkCapability>): Boolean {
        if (message is LinkError || message is PairRequest || message is PairChallenge ||
            message is PairApprove || message is PairReject || message is SessionHello ||
            message is SessionWelcome || message is SessionHeartbeat || message is SessionBye ||
            message is TextAck || message is SyncAck
        ) {
            return true
        }
        val required = requiredFor(message)
        if (required.isEmpty()) return false
        if (!granted.containsAll(required)) return false
        if (message is SyncPush) {
            val needsDictionary = message.records.any { it.groupId == SyncGroupId.DICTIONARY }
            if (needsDictionary && !granted.contains(LinkCapability.DICTIONARY_MANAGE)) return false
        }
        return true
    }
}
