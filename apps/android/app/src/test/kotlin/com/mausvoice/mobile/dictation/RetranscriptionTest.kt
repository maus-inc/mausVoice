package com.mausvoice.mobile.dictation

import com.mausvoice.mobile.data.DictationPreferences
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Before
import org.junit.Test
import java.io.File
import java.nio.file.Files
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class RetranscriptionTest {
    private lateinit var server: MockWebServer
    private lateinit var audio: File

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        audio = File.createTempFile("mausvoice-retranscribe", ".wav").apply {
            writeBytes(ByteArray(2048) { it.toByte() })
        }
    }

    @After
    fun tearDown() {
        server.shutdown()
        audio.delete()
    }

    private fun preferences(
        postProcessing: Boolean = false,
        stylePrompt: String = "",
        spokenCommands: Boolean = true,
    ) = DictationPreferences(
        providerId = "openai",
        baseUrl = server.url("/").toString().trimEnd('/'),
        transcriptionModel = "whisper-1",
        postProcessingEnabled = postProcessing,
        postProcessingModel = "gpt-4o-mini",
        stylePrompt = stylePrompt,
        spokenCommandsEnabled = spokenCommands,
    )

    @Test
    fun transcribesTheRetainedAudioAndAppliesReplacements() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"text":"hello MausVoice"}"""))
        val outcome = Retranscription.run(
            audioFile = audio,
            preferences = preferences(),
            apiKey = "secret",
            dictionaryPrompt = "MausVoice",
            provider = OpenAiCompatibleProvider(OkHttpClient()),
            processor = null,
            applyReplacements = { it.replace("MausVoice", "mausVoice") },
        )
        assertIs<RetranscriptionOutcome.Success>(outcome)
        assertEquals("hello mausVoice", outcome.text)
        assertEquals("/audio/transcriptions", server.takeRequest().path)
    }

    @Test
    fun appliesTheStyleRewriteWhenEnabled() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"text":"raw words"}"""))
        server.enqueue(
            MockResponse().setBody(
                """{"choices":[{"message":{"content":"short words"}}]}""",
            ),
        )
        val outcome = Retranscription.run(
            audioFile = audio,
            preferences = preferences(postProcessing = true, stylePrompt = "Short sentences."),
            apiKey = "secret",
            dictionaryPrompt = "",
            provider = OpenAiCompatibleProvider(OkHttpClient()),
            processor = OpenAiCompatibleProvider(OkHttpClient()),
            applyReplacements = { it },
        )
        assertIs<RetranscriptionOutcome.Success>(outcome)
        assertEquals("short words", outcome.text)
        assertEquals("/audio/transcriptions", server.takeRequest().path)
        assertEquals("/chat/completions", server.takeRequest().path)
    }

    @Test
    fun keepsTheProviderFailure() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"bad key"}"""))
        val outcome = Retranscription.run(
            audioFile = audio,
            preferences = preferences(),
            apiKey = "secret",
            dictionaryPrompt = "",
            provider = OpenAiCompatibleProvider(OkHttpClient()),
            processor = null,
            applyReplacements = { it },
        )
        assertIs<RetranscriptionOutcome.Failure>(outcome)
        assertTrue(outcome.message.contains("401"))
    }

    @Test
    fun refusesAnEmptyTranscript() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"text":"   "}"""))
        val outcome = Retranscription.run(
            audioFile = audio,
            preferences = preferences(),
            apiKey = "secret",
            dictionaryPrompt = "",
            provider = OpenAiCompatibleProvider(OkHttpClient()),
            processor = null,
            applyReplacements = { it },
        )
        assertIs<RetranscriptionOutcome.Failure>(outcome)
        assertEquals("The provider returned an empty transcript.", outcome.message)
    }

    @Test
    fun retainedAudioIsCopiedAndDeletedOnlyInsideItsRoot() {
        val root = Files.createTempDirectory("mausvoice-audio").toFile()
        val outside = File.createTempFile("mausvoice-outside", ".wav").apply {
            writeBytes(byteArrayOf(1, 2, 3))
        }
        try {
            val retained = TranscriptAudio.retain(audio, root, "entry-1")
            assertNotNull(retained)
            assertTrue(retained.isFile)
            assertEquals(audio.readBytes().toList(), retained.readBytes().toList())

            TranscriptAudio.delete(outside.absolutePath, root)
            assertTrue(outside.isFile, "A path outside the root must not be deleted")

            TranscriptAudio.delete(retained.absolutePath, root)
            assertFalse(retained.exists())
        } finally {
            outside.delete()
            root.deleteRecursively()
        }
    }
}
