package com.mausvoice.mobile.dictation

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.ByteString
import org.junit.After
import org.junit.Before
import org.junit.Test
import java.io.File
import java.util.Collections
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

class GladiaProviderTest {
    private lateinit var server: MockWebServer
    private lateinit var audio: File

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        audio = File.createTempFile("mausvoice-gladia", ".wav").apply {
            writeBytes(ByteArray(2048) { it.toByte() })
        }
    }

    @After
    fun tearDown() {
        server.shutdown()
        audio.delete()
    }

    private fun baseUrl() = server.url("/").toString().trimEnd('/')

    private fun request() = TranscriptionRequest(
        audioFile = audio,
        model = "solaria-1",
        language = "en",
        prompt = "",
    )

    @Test
    fun batchUploadsCreatesAndPollsTheJob() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"audio_url":"http://upload.invalid/audio"}"""))
        server.enqueue(MockResponse().setBody("""{"id":"job-1"}"""))
        server.enqueue(
            MockResponse().setBody(
                """{"status":"done","result":{"transcription":{"full_transcript":" hello "}}}""",
            ),
        )
        val result = GladiaProvider(OkHttpClient(), batchPollMs = 5, batchTimeoutMs = 1_000)
            .transcribe(request(), baseUrl(), "secret")
        assertIs<TranscriptionResult.Success>(result)
        assertEquals("hello", result.text)
        assertEquals("/v2/upload", server.takeRequest().path)
        val init = server.takeRequest()
        assertEquals("/v2/pre-recorded", init.path)
        assertEquals("secret", init.getHeader("x-gladia-key"))
        assertEquals("/v2/pre-recorded/job-1", server.takeRequest().path)
    }

    @Test
    fun batchRejectsAnInvalidJobId() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"audio_url":"http://upload.invalid/audio"}"""))
        server.enqueue(MockResponse().setBody("""{"id":"../../admin"}"""))
        val result = GladiaProvider(OkHttpClient(), batchPollMs = 5, batchTimeoutMs = 1_000)
            .transcribe(request(), baseUrl(), "secret")
        assertIs<TranscriptionResult.Failure>(result)
        assertEquals("invalid_response", result.code)
        assertEquals(2, server.requestCount)
    }

    @Test
    fun liveSessionSendsPcmAndReturnsTheFinalTranscript() = runBlocking {
        val received = Collections.synchronizedList(mutableListOf<ByteString>())
        val serverListener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(
                    """{"type":"transcript","data":{"id":"1","is_final":false,"utterance":{"text":"hello"}}}""",
                )
                webSocket.send(
                    """{"type":"transcript","data":{"id":"1","is_final":true,"utterance":{"text":"hello world"}}}""",
                )
                webSocket.send(
                    """{"type":"post_final_transcript","data":{"transcription":{"full_transcript":"hello world"}}}""",
                )
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                received.add(bytes)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (text.contains("stop_recording")) {
                    webSocket.send("""{"type":"end_session"}""")
                    webSocket.close(1000, "done")
                }
            }
        }
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """{"id":"live-1","url":"ws://${server.hostName}:${server.port}/v2/live?token=test"}""",
            ),
        )
        server.enqueue(MockResponse().withWebSocketUpgrade(serverListener))
        server.enqueue(MockResponse().setResponseCode(204))

        val partials = Collections.synchronizedList(mutableListOf<String>())
        val started = GladiaProvider(OkHttpClient())
            .start(request(), baseUrl(), "secret") { partials.add(it) }
        assertIs<StreamingSessionResult.Ready>(started)
        started.session.sendAudio(ByteArray(3200) { 1 })
        val result = started.session.finish()
        assertIs<TranscriptionResult.Success>(result)
        assertEquals("hello world", result.text)
        assertTrue(partials.contains("hello"))
        assertTrue(received.isNotEmpty())
    }

    @Test
    fun liveUrlAcceptsTheDefaultSecurePortAndRejectsIdentityTricks() {
        assertTrue(isAllowedLiveUrl("wss://api.gladia.io/v2/live", "https://api.gladia.io"))
        assertTrue(isAllowedLiveUrl("wss://api.gladia.io:443/v2/live", "https://api.gladia.io"))
        assertTrue(isAllowedLiveUrl("WSS://API.GLADIA.IO/v2/live", "https://api.gladia.io"))
        assertTrue(!isAllowedLiveUrl("wss://api.gladia.io@evil.example/v2/live", "https://api.gladia.io"))
        assertTrue(!isAllowedLiveUrl("ws://api.gladia.io/v2/live", "https://api.gladia.io"))
        assertTrue(!isAllowedLiveUrl("wss://api.gladia.io:8443/v2/live", "https://api.gladia.io"))
    }

    @Test
    fun liveSessionRejectsAnEndpointOnADifferentPort() = runBlocking {
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """{"id":"live-1","url":"ws://${server.hostName}/v2/live?token=test"}""",
            ),
        )
        val result = GladiaProvider(OkHttpClient())
            .start(request(), baseUrl(), "secret") { }
        assertIs<StreamingSessionResult.Failure>(result)
        assertEquals("invalid_response", result.failure.code)
    }

    @Test
    fun liveSessionRejectsAnUntrustedEndpoint() = runBlocking {
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """{"id":"live-1","url":"wss://evil.example/v2/live?token=test"}""",
            ),
        )
        val result = GladiaProvider(OkHttpClient())
            .start(request(), baseUrl(), "secret") { }
        assertIs<StreamingSessionResult.Failure>(result)
        assertEquals("invalid_response", result.failure.code)
        assertEquals(1, server.requestCount)
    }
}
