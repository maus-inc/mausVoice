package com.mausvoice.mobile.data

import android.content.Context
import com.mausvoice.mobile.core.OfflineChangeQueue
import com.mausvoice.mobile.dictation.OpenAiCompatibleProvider
import com.mausvoice.mobile.link.LinkManager
import com.mausvoice.mobile.sync.SyncEngine

class AppContainer(context: Context) {
    private val appContext = context.applicationContext

    val identity = DeviceIdentity(appContext)
    val preferences = AppPreferences(appContext)
    val secrets = AndroidSecretStore(appContext)
    val credentials = CredentialStore(secrets)
    val history = HistoryStore(appContext)
    val syncStore = LocalSyncStore(appContext)
    val offlineQueue = OfflineChangeQueue()
    val syncEngine = SyncEngine(syncStore, offlineQueue, identity.deviceId)
    val dictionary = DictionaryStore(appContext, syncEngine)
    val replacements = ReplacementStore(appContext, syncEngine)
    val chat = ChatStore(appContext, syncEngine)
    val provider = OpenAiCompatibleProvider()
    val linkManager = LinkManager(
        appContext,
        identity,
        credentials,
        preferences,
        syncEngine,
        offlineQueue,
    )
}
