package com.mausvoice.mobile.dictation

import com.mausvoice.mobile.data.DictationPreferences
import java.io.File

sealed interface RetranscriptionOutcome {
    data class Success(val text: String, val notice: String? = null) : RetranscriptionOutcome
    data class Failure(val message: String) : RetranscriptionOutcome
}

object Retranscription {
    suspend fun run(
        audioFile: File,
        preferences: DictationPreferences,
        apiKey: String,
        dictionaryPrompt: String,
        provider: TranscriptionProvider?,
        processor: PostProcessor?,
        applyReplacements: (String) -> String,
    ): RetranscriptionOutcome {
        if (provider == null) {
            return RetranscriptionOutcome.Failure("This provider is not available on Android.")
        }
        val request = TranscriptionRequest(
            audioFile = audioFile,
            model = preferences.transcriptionModel,
            language = preferences.language,
            prompt = dictionaryPrompt,
        )
        val transcription = provider.transcribe(request, preferences.baseUrl, apiKey)
        if (transcription is TranscriptionResult.Failure) {
            return RetranscriptionOutcome.Failure(transcription.message)
        }
        val processed = TranscriptPipeline.process(
            transcript = (transcription as TranscriptionResult.Success).text,
            preferences = preferences,
            apiKey = apiKey,
            processor = processor,
            applyReplacements = applyReplacements,
        )
        if (processed.text.isBlank()) {
            return RetranscriptionOutcome.Failure("The provider returned an empty transcript.")
        }
        return RetranscriptionOutcome.Success(processed.text, processed.notice)
    }
}
