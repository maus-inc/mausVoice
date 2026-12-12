package com.mausvoice.mobile.link

import com.mausvoice.mobile.core.LINK_PROTOCOL_VERSION
import com.mausvoice.mobile.core.LinkCodec
import com.mausvoice.mobile.core.readBoundedText
import com.mausvoice.mobile.core.LinkDevicePlatform
import com.mausvoice.mobile.core.LinkMessage
import com.mausvoice.mobile.core.PairChallenge
import com.mausvoice.mobile.core.PairRequest
import com.mausvoice.mobile.core.SessionHello
import com.mausvoice.mobile.core.SessionWelcome
import com.mausvoice.mobile.data.PairedDesktop
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.ArrayDeque
import java.util.concurrent.TimeUnit

@Serializable
data class ChallengeRequest(
    val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    val clientDeviceId: String,
    val clientDeviceName: String,
    val clientPlatform: LinkDevicePlatform = LinkDevicePlatform.ANDROID,
    val clientNonce: String,
)

data class ChallengeResult(
    val challenge: PairChallenge,
    val capturedFingerprint: String,
)

class LinkTransportException(
    message: String,
    val retryable: Boolean = true,
    cause: Throwable? = null,
) : Exception(message, cause)

class LinkClient {
    private val json = Json {
        encodeDefaults = true
        explicitNulls = true
        ignoreUnknownKeys = false
    }
    private val mediaType = "application/json".toMediaType()

    fun requestChallenge(
        host: String,
        port: Int,
        clientDeviceId: String,
        clientDeviceName: String,
        clientNonce: String,
    ): ChallengeResult {
        val captured = LinkTls.CapturedFingerprint()
        val client = LinkTls.capturingClient(captured)
        val body = ChallengeRequest(
            clientDeviceId = clientDeviceId,
            clientDeviceName = clientDeviceName,
            clientNonce = clientNonce,
        )
        val payload = json.encodeToString(ChallengeRequest.serializer(), body)
        val request = Request.Builder()
            .url("https://${authority(host, port)}/link/v2/pair/challenge")
            .post(payload.toRequestBody(mediaType))
            .build()
        val response = execute(client, request)
        val message = LinkCodec.decode(response)
        val challenge = message as? PairChallenge
            ?: throw LinkTransportException("Host did not return a pairing challenge.", retryable = false)
        val fingerprint = captured.value
            ?: throw LinkTransportException("Host certificate fingerprint was not captured.", retryable = false)
        return ChallengeResult(challenge = challenge, capturedFingerprint = fingerprint)
    }

    fun submitPairRequest(
        host: String,
        port: Int,
        request: PairRequest,
        fingerprintHex: String,
    ): LinkMessage {
        val client = LinkTls.pinnedClient(fingerprintHex)
        val httpRequest = Request.Builder()
            .url("https://${authority(host, port)}/link/v2/pair/request")
            .post(LinkCodec.encode(request).toRequestBody(mediaType))
            .build()
        val response = execute(client, httpRequest)
        return LinkCodec.decode(response)
    }

    fun openSession(
        pairing: PairedDesktop,
        hello: SessionHello,
        listener: LinkSession.Listener,
    ): LinkSession {
        val client = LinkTls.pinnedClient(pairing.tlsFingerprintSha256)
        return LinkSession(client, "wss://${authority(pairing.host, pairing.port)}/link/v2/session", hello, listener)
    }

    private fun execute(client: OkHttpClient, request: Request): String {
        return try {
            client.newCall(request).execute().use { response ->
                val text = response.readBoundedText(maxBytes = 1024 * 1024)
                if (!response.isSuccessful) {
                    throw LinkTransportException(
                        "Host returned HTTP ${response.code}. ${text.take(160)}".trim(),
                        retryable = response.code >= 500 || response.code == 429,
                    )
                }
                text
            }
        } catch (error: LinkTransportException) {
            throw error
        } catch (error: Exception) {
            throw LinkTransportException(error.message ?: "Could not reach the host.", retryable = true, cause = error)
        }
    }

    companion object {
        fun authority(host: String, port: Int): String =
            if (host.contains(':') && !host.startsWith("[")) "[$host]:$port" else "$host:$port"
    }
}

/**
 * One WebSocket session. Messages sent before [SessionWelcome] are queued, so
 * a caller never has to race the handshake. The heartbeat is a protocol
 * message, not only a TCP ping, because the desktop uses it to detect a dead
 * phone even when the socket is still open.
 */
class LinkSession(
    private val client: OkHttpClient,
    private val url: String,
    private val hello: SessionHello,
    private val listener: Listener,
) {
    interface Listener {
        fun onReady(welcome: SessionWelcome)
        fun onMessage(message: LinkMessage)
        fun onClosed(code: Int, reason: String)
        fun onFailure(error: Throwable)
    }

    private val lock = Any()
    private var socket: WebSocket? = null
    private val pending = ArrayDeque<String>()
    private var ready = false
    private var heartbeatSequence = 0L
    private val heartbeat = java.util.Timer("mausvoice-heartbeat", true)

    fun connect() {
        val request = Request.Builder().url(url).build()
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(LinkCodec.encode(hello))
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val message = runCatching { LinkCodec.decode(text) }.getOrElse { error ->
                    listener.onFailure(error)
                    return
                }
                if (!ready && message is SessionWelcome) {
                    synchronized(lock) {
                        ready = true
                        listener.onReady(message)
                        while (pending.isNotEmpty()) {
                            if (!webSocket.send(pending.first())) break
                            pending.removeFirst()
                        }
                    }
                    startHeartbeat()
                } else {
                    listener.onMessage(message)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                heartbeat.cancel()
                listener.onClosed(code, reason)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                heartbeat.cancel()
                listener.onFailure(t)
            }
        })
    }

    fun send(message: LinkMessage) {
        val encoded = LinkCodec.encode(message)
        synchronized(lock) {
            val current = socket
            if (ready && current != null && current.send(encoded)) return
            pending.addLast(encoded)
        }
    }

    fun close(reason: String = "client closed") {
        heartbeat.cancel()
        synchronized(lock) {
            socket?.close(1000, reason)
            socket = null
        }
    }

    private fun startHeartbeat() {
        heartbeat.schedule(
            object : java.util.TimerTask() {
                override fun run() {
                    heartbeatSequence += 1
                    send(
                        com.mausvoice.mobile.core.SessionHeartbeat(
                            messageId = java.util.UUID.randomUUID().toString(),
                            sentAt = java.time.Instant.now().toString(),
                            sessionId = hello.sessionId,
                            sequence = heartbeatSequence,
                        ),
                    )
                }
            },
            15_000,
            15_000,
        )
    }
}
