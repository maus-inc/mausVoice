package com.mausvoice.mobile.dictation

import okhttp3.OkHttpClient

enum class ProviderKind {
    OPENAI_COMPATIBLE,
    AZURE_SPEECH,
    DEEPGRAM,
    ASSEMBLY_AI,
    ELEVEN_LABS,
    GEMINI,
}

data class ProviderSpec(
    val id: String,
    val label: String,
    val baseUrl: String,
    val transcriptionModel: String,
    val chatModel: String,
    val kind: ProviderKind,
    val supportsRewrite: Boolean,
)

/**
 * The Android provider list. Every entry has a real adapter below. A provider
 * that only offers chat, or that needs a streaming SDK this app does not ship,
 * is not listed as a dictation provider.
 */
object ProviderCatalog {
    val specs = listOf(
        ProviderSpec(
            id = "openai",
            label = "OpenAI",
            baseUrl = "https://api.openai.com/v1",
            transcriptionModel = "whisper-1",
            chatModel = "gpt-4o-mini",
            kind = ProviderKind.OPENAI_COMPATIBLE,
            supportsRewrite = true,
        ),
        ProviderSpec(
            id = "groq",
            label = "Groq",
            baseUrl = "https://api.groq.com/openai/v1",
            transcriptionModel = "whisper-large-v3-turbo",
            chatModel = "llama-3.3-70b-versatile",
            kind = ProviderKind.OPENAI_COMPATIBLE,
            supportsRewrite = true,
        ),
        ProviderSpec(
            id = "azure",
            label = "Azure",
            baseUrl = "https://eastus.stt.speech.microsoft.com",
            transcriptionModel = "en-US",
            chatModel = "",
            kind = ProviderKind.AZURE_SPEECH,
            supportsRewrite = false,
        ),
        ProviderSpec(
            id = "deepgram",
            label = "Deepgram",
            baseUrl = "https://api.deepgram.com",
            transcriptionModel = "nova-3",
            chatModel = "",
            kind = ProviderKind.DEEPGRAM,
            supportsRewrite = false,
        ),
        ProviderSpec(
            id = "assemblyai",
            label = "AssemblyAI",
            baseUrl = "https://api.assemblyai.com",
            transcriptionModel = "universal-3-5-pro",
            chatModel = "",
            kind = ProviderKind.ASSEMBLY_AI,
            supportsRewrite = false,
        ),
        ProviderSpec(
            id = "elevenlabs",
            label = "ElevenLabs",
            baseUrl = "https://api.elevenlabs.io",
            transcriptionModel = "scribe_v2",
            chatModel = "",
            kind = ProviderKind.ELEVEN_LABS,
            supportsRewrite = false,
        ),
        ProviderSpec(
            id = "gemini",
            label = "Gemini",
            baseUrl = "https://generativelanguage.googleapis.com/v1beta",
            transcriptionModel = "gemini-2.5-flash",
            chatModel = "",
            kind = ProviderKind.GEMINI,
            supportsRewrite = false,
        ),
        ProviderSpec(
            id = "speaches",
            label = "Speaches",
            baseUrl = "http://127.0.0.1:8000/v1",
            transcriptionModel = "whisper-1",
            chatModel = "",
            kind = ProviderKind.OPENAI_COMPATIBLE,
            supportsRewrite = true,
        ),
        ProviderSpec(
            id = "custom",
            label = "Compatible",
            baseUrl = "",
            transcriptionModel = "",
            chatModel = "",
            kind = ProviderKind.OPENAI_COMPATIBLE,
            supportsRewrite = true,
        ),
    )

    fun specFor(id: String): ProviderSpec? = specs.firstOrNull { it.id == id }

    fun transcriptionFor(id: String, client: OkHttpClient = OpenAiCompatibleProvider.defaultClient()): TranscriptionProvider? =
        when (specFor(id)?.kind) {
            ProviderKind.OPENAI_COMPATIBLE -> OpenAiCompatibleProvider(client)
            ProviderKind.AZURE_SPEECH -> AzureSpeechProvider(client)
            ProviderKind.DEEPGRAM -> DeepgramProvider(client)
            ProviderKind.ASSEMBLY_AI -> AssemblyAiProvider(client)
            ProviderKind.ELEVEN_LABS -> ElevenLabsProvider(client)
            ProviderKind.GEMINI -> GeminiProvider(client)
            null -> null
        }

    fun chatFor(
        id: String,
        client: OkHttpClient = OpenAiCompatibleProvider.defaultClient(),
    ): OpenAiCompatibleProvider? = when (specFor(id)?.kind) {
        ProviderKind.OPENAI_COMPATIBLE -> OpenAiCompatibleProvider(client)
        else -> null
    }

    fun postProcessorFor(
        id: String,
        client: OkHttpClient = OpenAiCompatibleProvider.defaultClient(),
    ): PostProcessor? = when (specFor(id)?.kind) {
        ProviderKind.OPENAI_COMPATIBLE -> OpenAiCompatibleProvider(client)
        else -> null
    }
}
