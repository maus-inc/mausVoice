package com.mausvoice.mobile.dictation

import com.mausvoice.mobile.core.SpokenCommands
import com.mausvoice.mobile.data.DictationPreferences

data class ProcessedTranscript(val text: String, val notice: String? = null)

/**
 * The post-transcription path shared by live dictation and retranscription, so
 * both apply styles, spoken commands and replacements in the same order.
 */
object TranscriptPipeline {
    suspend fun process(
        transcript: String,
        preferences: DictationPreferences,
        apiKey: String,
        processor: PostProcessor?,
        initialNotice: String? = null,
        applyReplacements: (String) -> String,
    ): ProcessedTranscript {
        var text = transcript
        var notice = initialNotice
        if (preferences.postProcessingEnabled && preferences.stylePrompt.isNotBlank()) {
            if (processor == null) {
                notice = append(notice, "Style rewrite is not available for this provider. Inserted the raw transcript.")
            } else {
                val processed = processor.process(
                    transcript = text,
                    stylePrompt = preferences.stylePrompt,
                    model = preferences.postProcessingModel,
                    baseUrl = preferences.baseUrl,
                    apiKey = apiKey,
                )
                when (processed) {
                    is TranscriptionResult.Success ->
                        if (processed.text.isBlank()) {
                            notice = append(notice, "Style pass returned no text. Inserted the raw transcript.")
                        } else {
                            text = processed.text
                        }
                    is TranscriptionResult.Failure -> notice = append(notice, "Style pass failed. Inserted the raw transcript.")
                }
            }
        }
        if (preferences.spokenCommandsEnabled) {
            text = SpokenCommands.apply(text)
        }
        return ProcessedTranscript(applyReplacements(text), notice)
    }

    private fun append(current: String?, next: String): String =
        listOfNotNull(current, next).joinToString(" ")
}
