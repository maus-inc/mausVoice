package com.mausvoice.mobile.dictation

/**
 * A provider that accepts live PCM16 mono audio at 16 kHz and returns a final
 * transcript when the caller stops the session.
 */
interface StreamingTranscriptionProvider {
    suspend fun start(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
        onPartial: (String) -> Unit,
    ): StreamingSessionResult
}

sealed interface StreamingSessionResult {
    data class Ready(val session: StreamingTranscriptionSession) : StreamingSessionResult
    data class Failure(val failure: TranscriptionResult.Failure) : StreamingSessionResult
}

interface StreamingTranscriptionSession {
    fun sendAudio(pcm: ByteArray)
    suspend fun finish(): TranscriptionResult
    fun cancel()
}
