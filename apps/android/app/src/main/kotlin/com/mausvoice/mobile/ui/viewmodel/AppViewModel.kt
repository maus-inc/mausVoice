package com.mausvoice.mobile.ui.viewmodel

import android.app.Application
import android.content.Context
import android.os.PowerManager
import android.view.accessibility.AccessibilityManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.mausvoice.mobile.container
import com.mausvoice.mobile.data.ChatMessage
import com.mausvoice.mobile.data.DictationPreferences
import com.mausvoice.mobile.data.DictionaryEntry
import com.mausvoice.mobile.data.OverlayPreferences
import com.mausvoice.mobile.data.PhoneProfile
import com.mausvoice.mobile.data.RemoteControlPreferences
import com.mausvoice.mobile.data.ToneEntry
import com.mausvoice.mobile.data.TranscriptEntry
import com.mausvoice.mobile.dictation.ChatTurn
import com.mausvoice.mobile.dictation.DictationBus
import com.mausvoice.mobile.dictation.ProviderCatalog
import com.mausvoice.mobile.dictation.Retranscription
import com.mausvoice.mobile.dictation.RetranscriptionOutcome
import com.mausvoice.mobile.dictation.TranscriptAudio
import com.mausvoice.mobile.dictation.TranscriptionResult
import com.mausvoice.mobile.link.LinkStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val container = application.container()

    val linkStatus: StateFlow<LinkStatus> = container.linkManager.status
    val dictation = DictationBus.state
    val discoveryHosts = container.linkManager.discovery.hosts

    var dictationPrefs by mutableStateOf(container.preferences.dictation())
        private set
    var overlayPrefs by mutableStateOf(container.preferences.overlay())
        private set
    var history by mutableStateOf(container.history.all())
        private set
    var dictionary by mutableStateOf(container.dictionary.all())
        private set
    var replacements by mutableStateOf(container.replacements.all())
        private set
    var chatMessages by mutableStateOf(container.chat.all())
        private set
    var profile by mutableStateOf(container.profile.current())
        private set
    var styles by mutableStateOf(container.styles.all())
        private set
    var providerProfiles by mutableStateOf(container.providers.all())
        private set
    var desktopTargets by mutableStateOf(container.targets.all())
        private set
    var usageWords by mutableLongStateOf(container.usage.totalWords())
        private set
    var syncEnabled by mutableStateOf(container.preferences.syncEnabled)
        private set
    var remoteControlPrefs by mutableStateOf(container.preferences.remoteControl())
        private set
    var syncGroups by mutableStateOf(container.preferences.enabledSyncGroups())
        private set
    var onboardingDone by mutableStateOf(container.preferences.onboardingComplete)
        private set
    var pairingBusy by mutableStateOf(false)
        private set
    var pairingFingerprint by mutableStateOf<String?>(null)
        private set
    var pairingError by mutableStateOf<String?>(null)
        private set
    var pairingSucceeded by mutableStateOf(false)
        private set
    var chatBusy by mutableStateOf(false)
        private set
    var chatError by mutableStateOf<String?>(null)
        private set
    var retranscribingId by mutableStateOf<String?>(null)
        private set

    init {
        viewModelScope.launch {
            container.history.entries.collect { history = it }
        }
        viewModelScope.launch {
            container.dictionary.entries.collect { dictionary = it }
        }
        viewModelScope.launch {
            container.replacements.rules.collect { replacements = it }
        }
        viewModelScope.launch {
            container.chat.messages.collect { chatMessages = it }
        }
        viewModelScope.launch {
            container.profile.profile.collect { profile = it }
        }
        viewModelScope.launch {
            container.styles.tones.collect { styles = it }
        }
        viewModelScope.launch {
            container.providers.profiles.collect { providerProfiles = it }
        }
        viewModelScope.launch {
            container.targets.targets.collect { desktopTargets = it }
        }
        viewModelScope.launch {
            container.usage.days.collect { usageWords = it.values.sum() }
        }
    }

    val deviceName: String get() = container.identity.deviceName
    val deviceId: String get() = container.identity.deviceId
    val pairedDesktop get() = container.credentials.currentPairing()

    fun completeOnboarding() {
        container.preferences.onboardingComplete = true
        onboardingDone = true
    }

    fun saveDictation(prefs: DictationPreferences) {
        container.preferences.updateDictation(prefs)
        dictationPrefs = prefs
    }

    fun saveOverlay(prefs: OverlayPreferences) {
        container.preferences.updateOverlay(prefs)
        overlayPrefs = prefs
    }

    fun saveProfile(profile: PhoneProfile) {
        container.profile.update(profile)
        this.profile = container.profile.current()
    }

    fun saveStyle(name: String, prompt: String): ToneEntry {
        val tone = ToneEntry(
            id = "android-custom",
            name = name.ifBlank { "Custom" },
            promptTemplate = prompt,
            sortOrder = 100,
        )
        container.styles.upsert(tone)
        styles = container.styles.all()
        return tone
    }

    fun selectStyle(tone: ToneEntry) {
        val prefs = container.preferences.dictation().copy(
            stylePrompt = tone.promptTemplate,
            postProcessingEnabled = true,
        )
        container.preferences.updateDictation(prefs)
        dictationPrefs = prefs
        val current = container.profile.current()
        container.profile.update(
            current.copy(
                selectedToneId = tone.id,
                stylingMode = "tone",
                activeToneIds = tone.id,
            ),
        )
        profile = container.profile.current()
    }

    fun apiKey(providerId: String): String =
        container.credentials.providerApiKey(providerId).orEmpty()

    fun saveApiKey(providerId: String, key: String) {
        if (key.isBlank()) {
            container.credentials.removeProviderApiKey(providerId)
        } else {
            container.credentials.saveProviderApiKey(providerId, key.trim())
        }
    }

    fun addDictionaryEntry(term: String, replacement: String) {
        container.dictionary.add(term, replacement)
        dictionary = container.dictionary.all()
    }

    fun removeDictionaryEntry(id: String) {
        container.dictionary.remove(id)
        dictionary = container.dictionary.all()
    }

    fun addReplacement(source: String, destination: String) {
        container.replacements.add(source, destination)
        replacements = container.replacements.all()
    }

    fun removeReplacement(id: String) {
        container.replacements.remove(id)
        replacements = container.replacements.all()
    }

    fun deleteHistoryEntry(id: String) {
        container.history.delete(id, keepAudio = true)
        history = container.history.all()
    }

    fun discardHistoryAudio(path: String?) {
        container.history.discardAudio(path)
    }

    fun restoreHistoryEntry(entry: TranscriptEntry) {
        val audio = TranscriptAudio.resolve(
            entry.audioPath,
            File(getApplication<Application>().filesDir, "transcript-audio"),
        )
        container.history.add(entry.copy(audioPath = audio?.absolutePath))
        history = container.history.all()
    }

    fun clearHistory() {
        container.history.clear()
        history = container.history.all()
    }

    fun retranscribe(entry: TranscriptEntry, onResult: (String) -> Unit) {
        if (retranscribingId != null) {
            onResult("Another transcript is still being transcribed.")
            return
        }
        val audio = TranscriptAudio.resolve(
            entry.audioPath,
            File(getApplication<Application>().filesDir, "transcript-audio"),
        )
        if (audio == null) {
            onResult("The audio for this transcript is no longer available.")
            return
        }
        val preferences = container.preferences.dictation()
        val apiKey = container.credentials.providerApiKey(preferences.providerId).orEmpty()
        val provider = ProviderCatalog.transcriptionFor(preferences.providerId)
        val processor = ProviderCatalog.postProcessorFor(preferences.providerId)
        retranscribingId = entry.id
        viewModelScope.launch {
            try {
                val outcome = withContext(Dispatchers.IO) {
                    Retranscription.run(
                        audioFile = audio,
                        preferences = preferences,
                        apiKey = apiKey,
                        dictionaryPrompt = container.dictionary.promptTerms(),
                        provider = provider,
                        processor = processor,
                        applyReplacements = container.replacements::apply,
                    )
                }
                when (outcome) {
                    is RetranscriptionOutcome.Success -> {
                        val updated = container.history.updateText(entry.id, outcome.text)
                        history = container.history.all()
                        onResult(
                            if (updated == null) {
                                "This transcript was deleted."
                            } else {
                                listOfNotNull("Transcript updated.", outcome.notice)
                                    .joinToString(" ")
                            },
                        )
                    }
                    is RetranscriptionOutcome.Failure -> onResult(outcome.message)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                onResult(error.message ?: "Could not transcribe this recording.")
            } finally {
                retranscribingId = null
            }
        }
    }

    fun updateSyncEnabled(enabled: Boolean) {
        container.preferences.syncEnabled = enabled
        syncEnabled = enabled
        if (enabled) container.linkManager.start() else container.linkManager.refresh()
    }

    fun saveRemoteControl(prefs: RemoteControlPreferences) {
        container.preferences.updateRemoteControl(prefs)
        remoteControlPrefs = prefs
    }

    fun startDesktopDictation(): Result<String> = container.linkManager.startRemoteDictation()

    fun cancelDesktopDictation(): Result<Unit> = container.linkManager.cancelRemoteDictation()

    fun requestDesktopSettings(): Result<String> = container.linkManager.requestDesktopSettings()

    fun updateDesktopSettings(values: Map<String, kotlinx.serialization.json.JsonPrimitive>): Result<String> =
        container.linkManager.updateDesktopSettings(values)

    fun setSyncGroup(group: String, enabled: Boolean) {
        container.preferences.setSyncGroup(group, enabled)
        syncGroups = container.preferences.enabledSyncGroups()
    }

    fun syncNow() = container.linkManager.syncNow()

    fun unpair() {
        container.linkManager.unpair()
        pairingSucceeded = false
        pairingFingerprint = null
    }

    fun pair(host: String, port: Int, pin: String) {
        if (pairingBusy) return
        pairingBusy = true
        pairingError = null
        pairingFingerprint = null
        pairingSucceeded = false
        viewModelScope.launch {
            val result = container.linkManager.pair(
                host = host,
                port = port,
                secret = pin,
                onFingerprint = { fingerprint ->
                    viewModelScope.launch(Dispatchers.Main) {
                        pairingFingerprint = fingerprint
                    }
                },
            )
            pairingBusy = false
            result.onSuccess {
                pairingSucceeded = true
                pairingError = null
            }.onFailure {
                pairingError = it.message ?: "Pairing failed."
            }
        }
    }

    fun pairWithQr(code: String) {
        if (pairingBusy) return
        pairingBusy = true
        pairingError = null
        pairingSucceeded = false
        viewModelScope.launch {
            val result = container.linkManager.pairWithQr(code) { fingerprint ->
                viewModelScope.launch(Dispatchers.Main) {
                    pairingFingerprint = fingerprint
                }
            }
            pairingBusy = false
            result.onSuccess {
                pairingSucceeded = true
                pairingError = null
            }.onFailure {
                pairingError = it.message ?: "Pairing failed."
            }
        }
    }

    fun startDiscovery() = container.linkManager.discovery.start()
    fun stopDiscovery() = container.linkManager.discovery.stop()

    fun sendChat(text: String) {
        val clean = text.trim()
        if (clean.isEmpty() || chatBusy) return
        chatBusy = true
        chatError = null
        viewModelScope.launch {
            container.chat.add("user", clean)
            chatMessages = container.chat.all()
            val prefs = container.preferences.dictation()
            val key = container.credentials.providerApiKey(prefs.providerId).orEmpty()
            val turns = chatMessages.takeLast(20).map { ChatTurn(it.role, it.text) }
            val chatProvider = ProviderCatalog.chatFor(prefs.providerId)
            val result = if (chatProvider == null) {
                TranscriptionResult.Failure(
                    code = "invalid_request",
                    message = "Chat is not available for this provider.",
                    retryable = false,
                )
            } else {
                withContext(Dispatchers.IO) {
                    chatProvider.chat(turns, prefs.postProcessingModel, prefs.baseUrl, key)
                }
            }
            when (result) {
                is TranscriptionResult.Success -> {
                    container.chat.add("assistant", result.text)
                    chatMessages = container.chat.all()
                }
                is TranscriptionResult.Failure -> chatError = result.message
            }
            chatBusy = false
        }
    }

    fun clearChat() {
        container.chat.clear()
        chatMessages = container.chat.all()
    }

    fun accessibilityEnabled(): Boolean {
        val manager = getApplication<Application>()
            .getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager
        val expected = "${getApplication<Application>().packageName}/" +
            "com.mausvoice.mobile.service.MausVoiceAccessibilityService"
        return manager.getEnabledAccessibilityServiceList(
            android.accessibilityservice.AccessibilityServiceInfo.FEEDBACK_ALL_MASK,
        ).any { it.id == expected || it.id.contains("MausVoiceAccessibilityService") }
    }

    fun ignoringBatteryOptimizations(): Boolean {
        val power = getApplication<Application>().getSystemService(Context.POWER_SERVICE) as PowerManager
        return power.isIgnoringBatteryOptimizations(getApplication<Application>().packageName)
    }

    fun historyCount(): Int = history.size
    fun dictionaryCount(): Int = dictionary.size
    fun replacementCount(): Int = replacements.size
    fun chatCount(): Int = chatMessages.size
    fun syncRecordCount(): Int =
        com.mausvoice.mobile.core.SyncGroupId.entries.sumOf { container.syncStore.list(it).size }

    fun styleCount(): Int = styles.size
    fun providerProfileCount(): Int = providerProfiles.size
    fun targetCount(): Int = desktopTargets.size
    fun usageWordCount(): Long = usageWords
}
