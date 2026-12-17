package com.mausvoice.mobile.core

/**
 * Local consent for commands a paired desktop may send to this phone. The
 * desktop never grants these to itself; the phone owner enables each surface
 * in the Link screen. Sync is separate because it has its own on/off switch.
 */
data class RemoteControlConsent(
    val allowTextDelivery: Boolean = false,
    val allowSettings: Boolean = false,
)

object RemoteControlPolicy {
    fun allows(
        message: LinkMessage,
        consent: RemoteControlConsent,
        syncEnabled: Boolean,
    ): Boolean = when (message) {
        is TextDeliver -> consent.allowTextDelivery
        is SettingsGet, is SettingsUpdate -> consent.allowSettings
        is SyncPull, is SyncPush, is SyncPage, is SyncAck -> syncEnabled
        is DictationStateMessage, is SettingsValue -> true
        is DeviceRevoke, is SessionBye, is LinkError, is TextAck, is SessionHeartbeat -> true
        else -> false
    }
}
