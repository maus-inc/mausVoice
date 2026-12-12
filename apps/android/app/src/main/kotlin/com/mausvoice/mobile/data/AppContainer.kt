package com.mausvoice.mobile.data

import android.content.Context
import com.mausvoice.mobile.core.OfflineChangeQueue
import com.mausvoice.mobile.dictation.OpenAiCompatibleProvider
import com.mausvoice.mobile.link.LinkManager
import com.mausvoice.mobile.sync.SyncEngine
import com.mausvoice.mobile.sync.SyncProjector

class AppContainer(
    context: Context,
    secretStore: SecretStore = AndroidSecretStore(context),
) {
    private val appContext = context.applicationContext

    val identity = DeviceIdentity(appContext)
    val preferences = AppPreferences(appContext)
    val credentials = CredentialStore(secretStore)
    val syncStore = LocalSyncStore(appContext)
    val offlineQueue = OfflineChangeQueue(store = SharedPreferencesOfflineQueueStore(appContext))
    val syncEngine = SyncEngine(syncStore, offlineQueue, identity.deviceId)
    val profile = ProfileStore(appContext, syncEngine)
    val styles = StyleStore(appContext, syncEngine).also { it.ensureDefaults() }
    val providers = ProviderProfileStore(appContext)
    val targets = TargetStore(appContext)
    val usage = UsageStore(appContext, syncEngine)
    val history = HistoryStore(appContext, syncEngine, usage)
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
    ).also { manager ->
        val projector = SyncProjector(
            preferences,
            profile,
            styles,
            providers,
            targets,
            usage,
            history,
            dictionary,
            replacements,
            chat,
        )
        manager.recordProjector = projector::project
        syncEngine.onLocalChange = manager::syncNowIfConnected
        preferences.syncRecorder = { group, id, payload, deleted ->
            syncEngine.recordLocal(group, id, payload, deleted)
        }
    }
}
