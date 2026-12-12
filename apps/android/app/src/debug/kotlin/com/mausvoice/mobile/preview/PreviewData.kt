package com.mausvoice.mobile.preview

import com.mausvoice.mobile.data.AppContainer
import com.mausvoice.mobile.data.DictationPreferences
import com.mausvoice.mobile.data.OverlayPreferences
import com.mausvoice.mobile.data.PairedDesktop
import com.mausvoice.mobile.data.RemoteControlPreferences
import com.mausvoice.mobile.data.TranscriptEntry
import java.time.Instant

/**
 * Deterministic content for the debug preview plane. The harness clears app
 * data before a capture run, so every screen starts from the same state.
 */
object PreviewData {
    @Synchronized
    fun seed(container: AppContainer) {
        container.preferences.onboardingComplete = true
        container.preferences.updateDictation(
            DictationPreferences(
                providerId = "openai",
                baseUrl = "https://api.openai.com/v1",
                transcriptionModel = "whisper-1",
                postProcessingEnabled = true,
                postProcessingModel = "gpt-4o-mini",
                stylePrompt = "Rewrite the dictated text in clear, plain prose. Keep the meaning.",
                language = "en",
                incognito = false,
                reviewBeforeInsert = false,
            ),
        )
        container.preferences.updateOverlay(
            OverlayPreferences(
                enabled = true,
                sizeDp = 56,
                opacity = 0.86f,
                idleDotEnabled = true,
                hideWhenKeyboardClosed = true,
            ),
        )
        container.preferences.updateRemoteControl(
            RemoteControlPreferences(
                allowTextDelivery = true,
                allowSettings = false,
            ),
        )
        container.preferences.syncEnabled = true
        container.credentials.saveProviderApiKey("openai", "preview-api-key")
        if (container.credentials.currentPairing() == null) {
            container.credentials.savePairing(
                PairedDesktop(
                    deviceId = "desktop-preview",
                    deviceName = "Studio Mac",
                    platform = "macos",
                    host = "192.168.1.20",
                    port = 47900,
                    tlsFingerprintSha256 = "9f2c1d4e6a8b0c3d5e7f9012a4b6c8d0e2f4a6b8c0d2e4f6a8b0c2d4e6f8a0b2",
                    credentialId = "credential-preview",
                    scopes = setOf("dictation.control", "settings.read", "settings.write"),
                    pairedAt = "2026-12-07T09:30:00Z",
                    lastSeenAt = "2026-12-07T10:02:00Z",
                ),
            )
        }
        container.linkManager.refresh()

        if (container.history.all().isEmpty()) {
            val now = Instant.now().toEpochMilli()
            seedHistory(container, now)
        }
        if (container.dictionary.all().isEmpty()) {
            container.dictionary.add("mausVoice", "mausVoice")
            container.dictionary.add("open ai", "OpenAI")
            container.dictionary.add("whisper one", "whisper-1")
        }
        if (container.replacements.all().isEmpty()) {
            container.replacements.add("gonna", "going to")
            container.replacements.add("kinda", "kind of")
        }
        if (container.chat.all().isEmpty()) {
            container.chat.add("user", "Summarise the release notes in two lines.")
            container.chat.add(
                "assistant",
                "The Android companion pairs over the local network, keeps your existing keyboard, and syncs history, styles and dictionary records.",
            )
            container.chat.add("user", "What happens when the desktop is offline?")
            container.chat.add(
                "assistant",
                "Changes queue on the phone and flush when the link reconnects.",
            )
        }
    }

    private fun seedHistory(container: AppContainer, now: Long) {
        val entries = listOf(
            TranscriptEntry(
                id = "preview-history-1",
                text = "Send the revised launch checklist to the release channel before the standup.",
                createdAtEpochMs = now - 2 * 60 * 60 * 1000,
                providerId = "openai",
                model = "whisper-1",
            ),
            TranscriptEntry(
                id = "preview-history-2",
                text = "The desktop host should confirm the state change before the phone shows recording.",
                createdAtEpochMs = now - 26 * 60 * 60 * 1000,
                providerId = "openai",
                model = "whisper-1",
            ),
            TranscriptEntry(
                id = "preview-history-3",
                text = "Add mausVoice, OpenAI and whisper-1 to the dictionary so the transcript keeps the spelling.",
                createdAtEpochMs = now - 3 * 24 * 60 * 60 * 1000,
                providerId = "openai",
                model = "whisper-1",
            ),
        )
        entries.asReversed().forEach(container.history::add)
    }
}
