package com.mausvoice.mobile.dictation

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient

enum class ProviderKind {
    OPENAI_COMPATIBLE,
    AZURE_SPEECH,
    DEEPGRAM,
    ASSEMBLY_AI,
    ELEVEN_LABS,
    GEMINI,
    AZURE_OPENAI,
    GLADIA,
}

data class ProviderSpec(
    val id: String,
    val label: String,
    val baseUrl: String,
    val transcriptionModel: String,
    val chatModel: String,
    val kind: ProviderKind,
    val supportsRewrite: Boolean,
    val supportsStreaming: Boolean = false,
)

/**
 * The Android provider list. Every entry has a real adapter below. A provider
 * that only offers chat, or that needs a streaming SDK this app does not ship,
 * is not listed as a dictation provider.
 */
object ProviderCatalog {
    private val loopbackHosts = setOf("127.0.0.1", "localhost")

    fun baseUrlError(raw: String): String? {
        val url = raw.trim().toHttpUrlOrNull()
            ?: return "Enter a provider URL that starts with http:// or https://."
        if (url.scheme != "https" && url.host.lowercase() !in loopbackHosts) {
            return "Use HTTPS. Only 127.0.0.1 and localhost may use HTTP."
        }
        if (url.username.isNotEmpty() || url.password.isNotEmpty()) {
            return "Remove the username or password from the provider URL."
        }
        if (url.query != null || url.fragment != null) {
            return "Remove the query or fragment from the provider URL."
        }
        return null
    }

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
            id = "azure-openai",
            label = "Azure OpenAI",
            baseUrl = "https://your-resource.openai.azure.com",
            transcriptionModel = "whisper",
            chatModel = "gpt-4o-mini",
            kind = ProviderKind.AZURE_OPENAI,
            supportsRewrite = true,
        ),
        ProviderSpec(
            id = "gladia",
            label = "Gladia",
            baseUrl = "https://api.gladia.io",
            transcriptionModel = "solaria-1",
            chatModel = "",
            kind = ProviderKind.GLADIA,
            supportsRewrite = false,
            supportsStreaming = true,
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
            ProviderKind.AZURE_OPENAI -> AzureOpenAiProvider(client)
            ProviderKind.GLADIA -> GladiaProvider(client)
            null -> null
        }

    fun chatFor(
        id: String,
        client: OkHttpClient = OpenAiCompatibleProvider.defaultClient(),
    ): ChatCompletionProvider? = when (specFor(id)?.kind) {
        ProviderKind.OPENAI_COMPATIBLE -> OpenAiCompatibleProvider(client)
        ProviderKind.AZURE_OPENAI -> AzureOpenAiProvider(client)
        else -> null
    }

    fun streamingFor(id: String): StreamingTranscriptionProvider? {
        val spec = specFor(id) ?: return null
        if (!spec.supportsStreaming) return null
        return transcriptionFor(id) as? StreamingTranscriptionProvider
    }

    fun postProcessorFor(
        id: String,
        client: OkHttpClient = OpenAiCompatibleProvider.defaultClient(),
    ): PostProcessor? = when (specFor(id)?.kind) {
        ProviderKind.OPENAI_COMPATIBLE -> OpenAiCompatibleProvider(client)
        ProviderKind.AZURE_OPENAI -> AzureOpenAiProvider(client)
        else -> null
    }
}
