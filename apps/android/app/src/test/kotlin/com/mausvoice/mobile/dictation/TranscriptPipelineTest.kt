package com.mausvoice.mobile.dictation

import com.mausvoice.mobile.data.DictationPreferences
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TranscriptPipelineTest {
    @Test
    fun blankRewriteKeepsTheRawTranscript() = runBlocking {
        val preferences = DictationPreferences(
            postProcessingEnabled = true,
            stylePrompt = "Rewrite clearly.",
            spokenCommandsEnabled = false,
        )
        val processor = object : PostProcessor {
            override suspend fun process(
                transcript: String,
                stylePrompt: String,
                model: String,
                baseUrl: String,
                apiKey: String,
            ): TranscriptionResult = TranscriptionResult.Success("   ")
        }

        val result = TranscriptPipeline.process(
            transcript = "Keep this transcript.",
            preferences = preferences,
            apiKey = "",
            processor = processor,
            applyReplacements = { it },
        )

        assertEquals("Keep this transcript.", result.text)
        assertTrue(result.notice.orEmpty().contains("Inserted the raw transcript"))
    }
}
