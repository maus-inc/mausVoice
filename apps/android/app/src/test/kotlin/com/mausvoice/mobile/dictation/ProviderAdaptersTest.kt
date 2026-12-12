package com.mausvoice.mobile.dictation

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Before
import org.junit.Test
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ProviderAdaptersTest {
    private lateinit var server: MockWebServer
    private lateinit var audio: File

    private val request = TranscriptionRequest(
        audioFile = File("/tmp/unused"),
        model = "",
        language = "",
        prompt = "",
    )

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        audio = File.createTempFile("mausvoice-test", ".wav").apply {
            writeBytes(ByteArray(2048) { it.toByte() })
        }
    }

    @After
    fun tearDown() {
        server.shutdown()
        audio.delete()
    }

    private fun request(model: String = "", language: String = "") =
        request.copy(audioFile = audio, model = model, language = language)

    private fun baseUrl() = server.url("/").toString().trimEnd('/')

    @Test
    fun catalogMapsEveryListedProviderToAnAdapter() {
        for (spec in ProviderCatalog.specs) {
            assertIs<TranscriptionProvider>(
                ProviderCatalog.transcriptionFor(spec.id),
                "Missing transcription adapter for ${spec.id}",
            )
        }
        assertNull(ProviderCatalog.transcriptionFor("unknown"))
    }

    @Test
    fun deepgramSendsTokenAndParsesTranscript() = runBlocking {
        server.enqueue(
            MockResponse().setBody(
                """{"results":{"channels":[{"alternatives":[{"transcript":" hello "}]}]}}""",
            ),
        )
        val result = DeepgramProvider(OkHttpClient())
            .transcribe(request(model = "nova-3", language = "en"), baseUrl(), "secret")
        assertIs<TranscriptionResult.Success>(result)
        assertEquals("hello", result.text)
        val recorded = server.takeRequest()
        assertEquals("Token secret", recorded.getHeader("Authorization"))
        assertTrue(recorded.path.orEmpty().contains("/v1/listen?model=nova-3"))
        assertTrue(recorded.path.orEmpty().contains("language=en"))
    }

    @Test
    fun assemblyAiUploadsPollsAndReturnsText() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"upload_url":"http://upload.invalid/audio"}"""))
        server.enqueue(MockResponse().setBody("""{"id":"transcript-1"}"""))
        server.enqueue(MockResponse().setBody("""{"status":"completed","text":" hello "}"""))
        val result = AssemblyAiProvider(OkHttpClient())
            .transcribe(request(model = "universal-3-5-pro"), baseUrl(), "secret")
        assertIs<TranscriptionResult.Success>(result)
        assertEquals("hello", result.text)
        assertEquals("/v2/upload", server.takeRequest().path)
        assertEquals("/v2/transcript", server.takeRequest().path)
        val poll = server.takeRequest()
        assertEquals("/v2/transcript/transcript-1", poll.path)
    }

    @Test
    fun assemblyAiRejectsAnUnsafeTranscriptId() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"upload_url":"http://upload.invalid/audio"}"""))
        server.enqueue(MockResponse().setBody("""{"id":"../../admin"}"""))
        val result = AssemblyAiProvider(OkHttpClient())
            .transcribe(request(model = "universal-3-5-pro"), baseUrl(), "secret")
        assertIs<TranscriptionResult.Failure>(result)
        assertEquals("invalid_response", result.code)
        assertEquals(2, server.requestCount)
    }

    @Test
    fun azureUsesTheRecognitionRouteAndDisplayText() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"RecognitionStatus":"Success","DisplayText":" hello "}"""))
        val result = AzureSpeechProvider(OkHttpClient())
            .transcribe(request(model = "en-GB"), baseUrl(), "secret")
        assertIs<TranscriptionResult.Success>(result)
        assertEquals("hello", result.text)
        val recorded = server.takeRequest()
        assertEquals("secret", recorded.getHeader("Ocp-Apim-Subscription-Key"))
        assertTrue(
            recorded.path.orEmpty().contains(
                "/speech/recognition/conversation/cognitiveservices/v1?language=en-GB",
            ),
        )
    }

    @Test
    fun elevenLabsSendsApiKeyAndParsesText() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"text":" hello "}"""))
        val result = ElevenLabsProvider(OkHttpClient())
            .transcribe(request(model = "scribe_v2"), baseUrl(), "secret")
        assertIs<TranscriptionResult.Success>(result)
        assertEquals("hello", result.text)
        val recorded = server.takeRequest()
        assertEquals("/v1/speech-to-text", recorded.path)
        assertEquals("secret", recorded.getHeader("xi-api-key"))
    }

    @Test
    fun geminiSendsInlineAudioAndParsesCandidateText() = runBlocking {
        server.enqueue(
            MockResponse().setBody(
                """{"candidates":[{"content":{"parts":[{"text":"hello"}]}}]}""",
            ),
        )
        val result = GeminiProvider(OkHttpClient())
            .transcribe(request(model = "gemini-2.5-flash"), baseUrl(), "secret")
        assertIs<TranscriptionResult.Success>(result)
        assertEquals("hello", result.text)
        val recorded = server.takeRequest()
        assertTrue(recorded.path.orEmpty().contains("/models/gemini-2.5-flash:generateContent?key=secret"))
        val body = recorded.body.readUtf8()
        assertTrue(body.contains("\"inlineData\""))
        assertTrue(body.contains("\"mimeType\":\"audio/wav\""))
    }

    @Test
    fun azureOpenAiTranscribesThroughTheDeploymentRoute() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"text":" hello "}"""))
        val result = AzureOpenAiProvider(OkHttpClient())
            .transcribe(request(model = "whisper", language = "en"), baseUrl(), "secret")
        assertIs<TranscriptionResult.Success>(result)
        assertEquals("hello", result.text)
        val recorded = server.takeRequest()
        assertEquals("secret", recorded.getHeader("api-key"))
        assertTrue(
            recorded.path.orEmpty().startsWith(
                "/openai/deployments/whisper/audio/transcriptions?api-version=2024-06-01",
            ),
        )
    }

    @Test
    fun azureOpenAiRewritesThroughTheChatDeploymentRoute() = runBlocking {
        server.enqueue(
            MockResponse().setBody(
                """{"choices":[{"message":{"content":" rewritten "}}]}""",
            ),
        )
        val result = AzureOpenAiProvider(OkHttpClient())
            .process("raw text", "Short sentences.", "gpt-4o-mini", baseUrl(), "secret")
        assertIs<TranscriptionResult.Success>(result)
        assertEquals("rewritten", result.text)
        val recorded = server.takeRequest()
        assertEquals("secret", recorded.getHeader("api-key"))
        assertTrue(
            recorded.path.orEmpty().startsWith(
                "/openai/deployments/gpt-4o-mini/chat/completions?api-version=2024-10-21",
            ),
        )
        assertTrue(recorded.body.readUtf8().contains("Short sentences."))
    }

    @Test
    fun azureOpenAiChatsThroughTheDeploymentRoute() = runBlocking {
        server.enqueue(
            MockResponse().setBody(
                """{"choices":[{"message":{"content":" hello "}}]}""",
            ),
        )
        val result = AzureOpenAiProvider(OkHttpClient())
            .chat(listOf(ChatTurn("user", "Say hello")), "gpt-4o-mini", baseUrl(), "secret")
        assertIs<TranscriptionResult.Success>(result)
        assertEquals("hello", result.text)
        val recorded = server.takeRequest()
        assertEquals("secret", recorded.getHeader("api-key"))
        assertTrue(
            recorded.path.orEmpty().startsWith(
                "/openai/deployments/gpt-4o-mini/chat/completions?api-version=2024-10-21",
            ),
        )
        val body = recorded.body.readUtf8()
        assertTrue(body.contains("Say hello"))
        assertFalse(body.contains("Rewrite the dictated text"))
    }

    @Test
    fun providerClientDoesNotFollowARedirectWithCredentials() = runBlocking {
        val target = MockWebServer()
        target.start()
        try {
            server.enqueue(
                MockResponse()
                    .setResponseCode(302)
                    .setHeader("Location", target.url("/steal").toString()),
            )
            val result = DeepgramProvider(OpenAiCompatibleProvider.defaultClient())
                .transcribe(request(model = "nova-3"), baseUrl(), "secret")
            assertIs<TranscriptionResult.Failure>(result)
            assertEquals(0, target.requestCount)
            assertEquals("Token secret", server.takeRequest().getHeader("Authorization"))
        } finally {
            target.shutdown()
        }
    }

    @Test
    fun catalogProvidesChatForAzureOpenAi() {
        assertIs<ChatCompletionProvider>(ProviderCatalog.chatFor("azure-openai"))
    }

    @Test
    fun azureOpenAiRejectsAnUnsafeDeploymentWithoutARequest() = runBlocking {
        val result = AzureOpenAiProvider(OkHttpClient())
            .transcribe(request(model = "../admin"), baseUrl(), "secret")
        assertIs<TranscriptionResult.Failure>(result)
        assertEquals("invalid_configuration", result.code)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun azureOpenAiAcceptsAResourceOrDeploymentsBase() {
        assertEquals(
            "https://example.openai.azure.com/openai/deployments/whisper/audio/transcriptions?api-version=2024-06-01",
            azureOpenAiEndpoint(
                "https://example.openai.azure.com",
                "whisper",
                "audio/transcriptions",
                "2024-06-01",
            ).toString(),
        )
        assertEquals(
            "https://example.openai.azure.com/openai/deployments/whisper/audio/transcriptions?api-version=2024-06-01",
            azureOpenAiEndpoint(
                "https://example.openai.azure.com/openai/deployments",
                "whisper",
                "audio/transcriptions",
                "2024-06-01",
            ).toString(),
        )
        assertNull(
            azureOpenAiEndpoint(
                "https://example.openai.azure.com/openai/deployments/whisper",
                "whisper",
                "audio/transcriptions",
                "2024-06-01",
            ),
        )
    }

    @Test
    fun azureOpenAiRejectsCleartextToAPublicHost() {
        assertNull(
            azureOpenAiEndpoint(
                "http://example.openai.azure.com",
                "whisper",
                "audio/transcriptions",
                "2024-06-01",
            ),
        )
    }

    @Test
    fun providerEndpointTrimsWhitespaceAndTrailingSlashes() {
        val url = providerEndpoint("  ${baseUrl()}/  ", "audio/transcriptions")
        assertEquals("${baseUrl()}/audio/transcriptions", url.toString())
        assertNull(providerEndpoint("ftp://example.com", "audio/transcriptions"))
        assertNull(providerEndpoint("not a url", "audio/transcriptions"))
    }

    @Test
    fun providerEndpointRejectsCleartextToAPublicHost() {
        assertNull(providerEndpoint("http://api.example.com/v1", "audio/transcriptions"))
        assertNull(providerEndpoint("http://192.168.1.20:8000/v1", "audio/transcriptions"))
    }

    @Test
    fun providerEndpointAllowsLoopbackCleartext() {
        assertEquals(
            "http://127.0.0.1:8000/v1/audio/transcriptions",
            providerEndpoint("http://127.0.0.1:8000/v1", "audio/transcriptions").toString(),
        )
    }

    @Test
    fun providerEndpointOmitsBlankQueryValues() {
        val url = providerEndpoint(
            baseUrl(),
            "v1/listen",
            listOf("model" to "nova-3", "language" to " "),
        )
        assertEquals("${baseUrl()}/v1/listen?model=nova-3", url.toString())
    }

    @Test
    fun httpFailuresCarryAStableCode() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(429).setBody("""{"error":"slow down"}"""))
        val result = DeepgramProvider(OkHttpClient())
            .transcribe(request(model = "nova-3"), baseUrl(), "secret")
        assertIs<TranscriptionResult.Failure>(result)
        assertEquals("rate_limited", result.code)
        assertTrue(result.retryable)
    }

    @Test
    fun invalidBaseUrlsFailClosedWithoutARequest() = runBlocking {
        val result = DeepgramProvider(OkHttpClient())
            .transcribe(request(model = "nova-3"), "not a url", "secret")
        assertIs<TranscriptionResult.Failure>(result)
        assertEquals("invalid_configuration", result.code)
        assertFalse(result.retryable)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun openAiCompatibleInvalidBaseFailsClosed() = runBlocking {
        val result = OpenAiCompatibleProvider(OkHttpClient())
            .transcribe(request(model = "whisper-1"), "not a url", "secret")
        assertIs<TranscriptionResult.Failure>(result)
        assertEquals("invalid_configuration", result.code)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun blankKeysAreRejectedBeforeTheRequest() = runBlocking {
        val result = ElevenLabsProvider(OkHttpClient())
            .transcribe(request(model = "scribe_v2"), baseUrl(), " ")
        assertIs<TranscriptionResult.Failure>(result)
        assertEquals("missing_credential", result.code)
        assertEquals(0, server.requestCount)
    }
}
