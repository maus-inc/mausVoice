package com.mausvoice.mobile.dictation

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlin.random.Random
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import java.net.URI
import java.util.concurrent.atomic.AtomicBoolean

private val gladiaJson = Json { ignoreUnknownKeys = true }
private val gladiaIdPattern = Regex("[A-Za-z0-9-]{1,64}")

/**
 * Gladia has a batch endpoint and a live WebSocket endpoint. The live session
 * is preferred while recording because it returns partial transcripts; the
 * batch path is the fallback when the socket cannot start.
 */
class GladiaProvider(
    private val client: OkHttpClient,
    private val batchPollMs: Long = BATCH_POLL_MS,
    private val batchTimeoutMs: Long = BATCH_TIMEOUT_MS,
) : TranscriptionProvider, StreamingTranscriptionProvider {
    override suspend fun transcribe(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext missingCredential()
        val uploadUrl = providerEndpoint(baseUrl, "v2/upload") ?: return@withContext invalidBaseUrl()
        val uploadRequest = Request.Builder()
            .url(uploadUrl)
            .header("x-gladia-key", apiKey.trim())
            .post(request.audioFile.asRequestBody("audio/wav".toMediaType()))
            .build()
        val upload = runCatching {
            client.newCall(uploadRequest).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@use providerFailure(response.code, text)
                val audioUrl = gladiaJson.parseToJsonElement(text).jsonObject["audio_url"]
                    ?.jsonPrimitive?.content
                if (audioUrl.isNullOrBlank()) {
                    return@use TranscriptionResult.Failure(
                        code = "invalid_response",
                        message = "Gladia upload returned no audio URL.",
                        retryable = true,
                    )
                }
                audioUrl
            }
        }.getOrElse(::networkFailure)
        if (upload is TranscriptionResult.Failure) return@withContext upload
        val audioUrl = (upload as String)

        val initUrl = providerEndpoint(baseUrl, "v2/pre-recorded") ?: return@withContext invalidBaseUrl()
        val initBody = buildJsonObject {
            put("audio_url", audioUrl)
            put("model", "solaria-1")
            putJsonObject("language_config") {
                put("languages", gladiaLanguages(request.language))
                put("code_switching", false)
            }
        }
        val initRequest = Request.Builder()
            .url(initUrl)
            .header("x-gladia-key", apiKey.trim())
            .post(initBody.toString().toRequestBody("application/json".toMediaType()))
            .build()
        val jobId = runCatching {
            client.newCall(initRequest).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@use providerFailure(response.code, text)
                val id = gladiaJson.parseToJsonElement(text).jsonObject["id"]
                    ?.jsonPrimitive?.content.orEmpty()
                if (!id.matches(gladiaIdPattern)) {
                    return@use TranscriptionResult.Failure(
                        code = "invalid_response",
                        message = "Gladia returned an invalid transcription ID.",
                        retryable = true,
                    )
                }
                id
            }
        }.getOrElse(::networkFailure)
        if (jobId is TranscriptionResult.Failure) return@withContext jobId
        pollBatch(baseUrl, apiKey, jobId as String)
    }

    private suspend fun pollBatch(baseUrl: String, apiKey: String, jobId: String): TranscriptionResult {
        val deadline = System.currentTimeMillis() + batchTimeoutMs
        while (System.currentTimeMillis() < deadline) {
            delay(batchPollMs)
            val endpoint = providerEndpoint(baseUrl, "v2/pre-recorded/$jobId") ?: return invalidBaseUrl()
            val request = Request.Builder()
                .url(endpoint)
                .header("x-gladia-key", apiKey.trim())
                .get()
                .build()
            val result = runCatching {
                client.newCall(request).execute().use { response ->
                    val text = responseText(response)
                    if (!response.isSuccessful) return@use providerFailure(response.code, text)
                    val payload = gladiaJson.parseToJsonElement(text).jsonObject
                    when (payload["status"]?.jsonPrimitive?.content) {
                        "done" -> {
                            val transcript = payload["result"]?.jsonObject
                                ?.get("transcription")?.jsonObject
                                ?.get("full_transcript")?.jsonPrimitive?.content
                                ?.trim()
                                .orEmpty()
                            if (transcript.isBlank()) {
                                TranscriptionResult.Failure(
                                    code = "invalid_response",
                                    message = "Gladia returned no transcript.",
                                    retryable = true,
                                )
                            } else {
                                TranscriptionResult.Success(transcript)
                            }
                        }
                        "error" -> TranscriptionResult.Failure(
                            code = "provider_error",
                            message = "Gladia could not transcribe this audio.",
                            retryable = false,
                        )
                        else -> null
                    }
                }
            }.getOrElse(::networkFailure)
            if (result is TranscriptionResult.Failure) return result
            if (result is TranscriptionResult.Success) return result
        }
        return TranscriptionResult.Failure(
            code = "timeout",
            message = "Gladia did not finish transcribing in time.",
            retryable = true,
        )
    }

    override suspend fun start(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
        onPartial: (String) -> Unit,
    ): StreamingSessionResult = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext StreamingSessionResult.Failure(missingCredential())
        val endpoint = providerEndpoint(baseUrl, "v2/live") ?: return@withContext StreamingSessionResult.Failure(invalidBaseUrl())
        val body = buildJsonObject {
            put("encoding", "wav/pcm")
            put("bit_depth", 16)
            put("sample_rate", WavRecorder.SAMPLE_RATE)
            put("channels", 1)
            put("model", "solaria-1")
            put("endpointing", 0.3)
            put("maximum_duration_without_endpointing", 30)
            putJsonObject("language_config") {
                put("languages", gladiaLanguages(request.language))
                put("code_switching", false)
            }
            putJsonObject("messages_config") {
                put("receive_partial_transcripts", true)
                put("receive_final_transcripts", true)
                put("receive_errors", true)
                put("receive_lifecycle_events", true)
                put("receive_post_processing_events", true)
            }
        }
        val httpRequest = Request.Builder()
            .url(endpoint)
            .header("x-gladia-key", apiKey.trim())
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .build()
        val init = runCatching {
            client.newCall(httpRequest).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@use providerFailure(response.code, text)
                val payload = gladiaJson.parseToJsonElement(text).jsonObject
                val id = payload["id"]?.jsonPrimitive?.content.orEmpty()
                val url = payload["url"]?.jsonPrimitive?.content.orEmpty()
                if (!id.matches(gladiaIdPattern) || !isAllowedLiveUrl(url, baseUrl)) {
                    return@use TranscriptionResult.Failure(
                        code = "invalid_response",
                        message = "Gladia returned an untrusted live endpoint.",
                        retryable = false,
                    )
                }
                id to url
            }
        }.getOrElse(::networkFailure)
        if (init is TranscriptionResult.Failure) {
            return@withContext StreamingSessionResult.Failure(init)
        }
        val (sessionId, websocketUrl) = init as Pair<*, *>
        val session = GladiaLiveSession(
            client = client,
            apiKey = apiKey.trim(),
            baseUrl = baseUrl,
            sessionId = sessionId as String,
            websocketUrl = websocketUrl as String,
            onPartial = onPartial,
        )
        if (!isActive) {
            session.cancel()
            return@withContext StreamingSessionResult.Failure(
                TranscriptionResult.Failure(
                    code = "cancelled",
                    message = "Live transcription was cancelled.",
                    retryable = false,
                ),
            )
        }
        session.awaitOpen()
    }
}

private class GladiaLiveSession(
    private val client: OkHttpClient,
    private val apiKey: String,
    private val baseUrl: String,
    private val sessionId: String,
    websocketUrl: String,
    private val onPartial: (String) -> Unit,
) : StreamingTranscriptionSession {
    private val socketUrl = when {
        websocketUrl.startsWith("wss://") -> websocketUrl.replaceFirst("wss://", "https://")
        websocketUrl.startsWith("ws://") && baseUrl.startsWith("http://") ->
            websocketUrl.replaceFirst("ws://", "http://")
        else -> null
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val connected = CompletableDeferred<Unit>()

    @Volatile
    private var ended = CompletableDeferred<Unit>()

    @Volatile
    private var closed = CompletableDeferred<Unit>()

    private val transcript = GladiaTranscript()
    private val closing = AtomicBoolean(false)
    private val reconnecting = AtomicBoolean(false)
    private val pendingAudio = ArrayDeque<ByteArray>()
    private var pendingBytes = 0

    @Volatile
    private var open = false

    @Volatile
    private var socket: WebSocket? = null

    @Volatile
    private var lastError: String? = null

    private var reconnectAttempts = 0

    suspend fun awaitOpen(): StreamingSessionResult {
        if (socketUrl == null) {
            return StreamingSessionResult.Failure(
                TranscriptionResult.Failure(
                    code = "invalid_response",
                    message = "Gladia returned an insecure live URL.",
                    retryable = false,
                ),
            )
        }
        connect()
        val opened = withTimeoutOrNull(CONNECT_TIMEOUT_MS) {
            runCatching { connected.await() }.isSuccess
        } ?: false
        if (opened) return StreamingSessionResult.Ready(this)
        cancel()
        return StreamingSessionResult.Failure(
            TranscriptionResult.Failure(
                code = "network_error",
                message = lastError ?: "Could not open the Gladia live connection.",
                retryable = true,
            ),
        )
    }

    private fun connect() {
        synchronized(this) {
            closed = CompletableDeferred()
            if (reconnectAttempts > 0) ended = CompletableDeferred()
        }
        val url = socketUrl ?: return
        val request = Request.Builder().url(url).build()
        socket = client.newWebSocket(request, listener)
    }

    private val listener = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: okhttp3.Response) {
            if (webSocket !== socket) return
            reconnectAttempts = 0
            open = true
            connected.complete(Unit)
            synchronized(pendingAudio) {
                while (pendingAudio.isNotEmpty()) {
                    val chunk = pendingAudio.removeFirst()
                    pendingBytes -= chunk.size
                    if (!webSocket.send(chunk.toByteString())) {
                        pendingAudio.addFirst(chunk)
                        pendingBytes += chunk.size
                        break
                    }
                }
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (webSocket !== socket) return
            val message = runCatching {
                gladiaJson.parseToJsonElement(text).jsonObject
            }.getOrNull() ?: return
            (message["error"] as? JsonPrimitive)?.content?.let { lastError = it }
            when (message["type"]?.jsonPrimitive?.content) {
                "transcript" -> {
                    val data = message["data"]?.jsonObject ?: return
                    val id = data["id"]?.jsonPrimitive?.content ?: return
                    val isFinal = data["is_final"]?.jsonPrimitive?.content?.toBoolean() ?: false
                    val words = data["utterance"]?.jsonObject
                        ?.get("text")?.jsonPrimitive?.content.orEmpty()
                    transcript.update(id, words, isFinal)
                    onPartial(transcript.bestEffort())
                }
                "post_transcript" -> {
                    message["data"]?.jsonObject
                        ?.get("full_transcript")?.jsonPrimitive?.content
                        ?.let(transcript::setAuthoritative)
                    onPartial(transcript.bestEffort())
                }
                "post_final_transcript" -> {
                    message["data"]?.jsonObject
                        ?.get("transcription")?.jsonObject
                        ?.get("full_transcript")?.jsonPrimitive?.content
                        ?.let(transcript::setAuthoritative)
                    ended.complete(Unit)
                }
                "end_session" -> ended.complete(Unit)
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: okhttp3.Response?) {
            if (webSocket !== socket) return
            open = false
            closed.complete(Unit)
            lastError = t.message ?: t.javaClass.simpleName
            if (!connected.isCompleted) {
                connected.completeExceptionally(t)
            }
            if (closing.get()) ended.complete(Unit) else scheduleReconnect()
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            if (webSocket !== socket) return
            open = false
            closed.complete(Unit)
            if (code != 1000 && !closing.get()) {
                lastError = "Gladia live session ended unexpectedly ($code)."
                scheduleReconnect()
            } else {
                ended.complete(Unit)
            }
        }
    }

    private fun scheduleReconnect() {
        if (closing.get() || reconnectAttempts >= MAX_RECONNECTS) return
        if (!reconnecting.compareAndSet(false, true)) return
        val attempt = ++reconnectAttempts
        scope.launch {
            val backoff = 500L * (1L shl (attempt - 1))
            delay(backoff + Random.nextLong(0, 500))
            if (!closing.get()) connect()
            reconnecting.set(false)
        }
    }

    override fun sendAudio(pcm: ByteArray) {
        if (closing.get() || pcm.isEmpty()) return
        if (open && socket?.send(pcm.toByteString()) == true) return
        synchronized(pendingAudio) {
            while (pendingAudio.isNotEmpty() && pendingBytes + pcm.size > MAX_PENDING_AUDIO_BYTES) {
                pendingBytes -= pendingAudio.removeFirst().size
            }
            if (pendingBytes + pcm.size <= MAX_PENDING_AUDIO_BYTES) {
                pendingAudio.addLast(pcm)
                pendingBytes += pcm.size
            }
        }
    }

    override suspend fun finish(): TranscriptionResult = withContext(Dispatchers.IO) {
        closing.set(true)
        synchronized(pendingAudio) {
            if (open) {
                while (pendingAudio.isNotEmpty()) {
                    if (socket?.send(pendingAudio.first().toByteString()) != true) break
                    pendingBytes -= pendingAudio.removeFirst().size
                }
            }
            pendingAudio.clear()
            pendingBytes = 0
        }
        val stopSent = socket?.send("""{"type":"stop_recording"}""") == true
        if (!stopSent) ended.complete(Unit)
        withTimeoutOrNull(FINALIZE_TIMEOUT_MS) { ended.await() }
        socket?.close(1000, "done")
        withTimeoutOrNull(CLOSE_TIMEOUT_MS) { closed.await() }
        socket = null
        deleteRemoteSession()
        val finalText = transcript.finalText()
        if (finalText.isNotBlank()) {
            TranscriptionResult.Success(finalText)
        } else {
            TranscriptionResult.Failure(
                code = "invalid_response",
                message = lastError ?: "Gladia returned no transcript.",
                retryable = true,
            )
        }
    }

    override fun cancel() {
        if (!closing.compareAndSet(false, true)) return
        synchronized(pendingAudio) {
            pendingAudio.clear()
            pendingBytes = 0
        }
        socket?.close(1000, "cancelled")
        socket = null
        scope.launch { deleteRemoteSession() }
    }

    private fun deleteRemoteSession() {
        val endpoint = providerEndpoint(baseUrl, "v2/live/$sessionId") ?: return
        val request = Request.Builder()
            .url(endpoint)
            .header("x-gladia-key", apiKey)
            .delete()
            .build()
        runCatching { client.newCall(request).execute().close() }
    }

    private companion object {
        const val CONNECT_TIMEOUT_MS = 15_000L
        const val FINALIZE_TIMEOUT_MS = 20_000L
        const val CLOSE_TIMEOUT_MS = 500L
        const val MAX_RECONNECTS = 2
        const val MAX_PENDING_AUDIO_BYTES = 2 * 1024 * 1024
    }
}

private class GladiaTranscript {
    private val order = mutableListOf<String>()
    private val segments = linkedMapOf<String, Pair<String, Boolean>>()
    private var authoritative: String? = null

    fun update(id: String, text: String, isFinal: Boolean) {
        if (segments[id]?.second == true) return
        if (!segments.containsKey(id)) order.add(id)
        segments[id] = text.trim() to isFinal
    }

    fun setAuthoritative(text: String) {
        authoritative = text.trim()
    }

    fun finalText(): String {
        authoritative?.let { return it }
        return order
            .mapNotNull { id -> segments[id]?.takeIf { it.second }?.first }
            .filter { it.isNotBlank() }
            .joinToString(" ")
            .trim()
    }

    fun bestEffort(): String {
        val final = finalText()
        if (final.isNotBlank()) return final
        if (authoritative != null) return ""
        return order.mapNotNull { segments[it]?.first }.filter { it.isNotBlank() }
            .joinToString(" ").trim()
    }
}

private fun gladiaLanguages(language: String): JsonArray {
    val normalized = language.trim().lowercase()
    if (normalized.isBlank() || normalized == "auto") return buildJsonArray { }
    val base = normalized.substringBefore('-')
    val mapped = if (base == "yue") "zh" else base
    return buildJsonArray { add(JsonPrimitive(mapped)) }
}

internal fun isAllowedLiveUrl(candidate: String, baseUrl: String): Boolean {
    return runCatching {
        val url = URI(candidate)
        val base = URI(baseUrl.trim().trimEnd('/'))
        val expectedScheme = if (base.scheme.equals("https", ignoreCase = true)) "wss" else "ws"
        url.scheme.equals(expectedScheme, ignoreCase = true) &&
            url.userInfo == null &&
            url.host.equals(base.host, ignoreCase = true) &&
            effectivePort(url) == effectivePort(base)
    }.getOrDefault(false)
}

private fun effectivePort(uri: URI): Int = when {
    uri.port != -1 -> uri.port
    uri.scheme.equals("https", ignoreCase = true) || uri.scheme.equals("wss", ignoreCase = true) -> 443
    uri.scheme.equals("http", ignoreCase = true) || uri.scheme.equals("ws", ignoreCase = true) -> 80
    else -> -1
}

private const val BATCH_POLL_MS = 3_000L
private const val BATCH_TIMEOUT_MS = 120_000L
