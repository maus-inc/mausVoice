package com.mausvoice.mobile.link

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import com.mausvoice.mobile.R
import com.mausvoice.mobile.core.CommandAuthorization
import com.mausvoice.mobile.core.DeviceRevoke
import com.mausvoice.mobile.core.DictationCancel
import com.mausvoice.mobile.core.DictationStart
import com.mausvoice.mobile.core.DictationStateMessage
import com.mausvoice.mobile.core.DictationStateName
import com.mausvoice.mobile.core.LinkCapability
import com.mausvoice.mobile.core.LinkCodec
import com.mausvoice.mobile.core.LinkDevicePlatform
import com.mausvoice.mobile.core.LinkError
import com.mausvoice.mobile.core.LinkErrorCode
import com.mausvoice.mobile.core.LinkMessage
import com.mausvoice.mobile.core.OfflineChangeQueue
import com.mausvoice.mobile.core.PairApprove
import com.mausvoice.mobile.core.PairReject
import com.mausvoice.mobile.core.PairRequest
import com.mausvoice.mobile.core.PairingCrypto
import com.mausvoice.mobile.core.ReconnectBackoff
import com.mausvoice.mobile.core.RemoteControlPolicy
import com.mausvoice.mobile.core.SessionBye
import com.mausvoice.mobile.core.SessionHello
import com.mausvoice.mobile.core.SessionWelcome
import com.mausvoice.mobile.core.SettingsGet
import com.mausvoice.mobile.core.SettingsUpdate
import com.mausvoice.mobile.core.SettingsValue
import com.mausvoice.mobile.core.SyncAck
import com.mausvoice.mobile.core.SyncGroupId
import com.mausvoice.mobile.core.SyncPage
import com.mausvoice.mobile.core.SyncPull
import com.mausvoice.mobile.core.SyncPush
import com.mausvoice.mobile.core.SyncRecord
import com.mausvoice.mobile.core.TextAck
import com.mausvoice.mobile.core.TextDeliver
import com.mausvoice.mobile.data.AppPreferences
import com.mausvoice.mobile.data.CredentialStore
import com.mausvoice.mobile.data.DeviceIdentity
import com.mausvoice.mobile.data.PairedDesktop
import com.mausvoice.mobile.sync.SyncEngine
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

sealed interface LinkConnection {
    data object Disconnected : LinkConnection
    data object Connecting : LinkConnection
    data object Connected : LinkConnection
    data class Failed(val message: String) : LinkConnection
}

data class RemoteCommandStatus(
    val commandId: String? = null,
    val state: DictationStateName = DictationStateName.IDLE,
    val interimText: String? = null,
    val finalText: String? = null,
    val error: String? = null,
)

data class LinkStatus(
    val pairing: PairedDesktop? = null,
    val connection: LinkConnection = LinkConnection.Disconnected,
    val lastError: String? = null,
    val lastSyncAt: String? = null,
    val pendingChanges: Int = 0,
    val remoteDictation: RemoteCommandStatus = RemoteCommandStatus(),
    val remoteSettings: Map<String, String> = emptyMap(),
    val remoteSettingsPending: Boolean = false,
    val remoteSettingsError: String? = null,
    val lastRejected: Int = 0,
)

class PairingRejectedException(
    val reason: LinkErrorCode,
    val retryAfterMs: Long,
) : Exception("The desktop rejected pairing ($reason).")

class LinkManager(
    private val context: Context,
    private val identity: DeviceIdentity,
    private val credentials: CredentialStore,
    private val preferences: AppPreferences,
    private val syncEngine: SyncEngine,
    private val offlineQueue: OfflineChangeQueue,
    private val client: LinkClient = LinkClient(),
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutableStatus = MutableStateFlow(LinkStatus(pairing = credentials.currentPairing()))
    val status: StateFlow<LinkStatus> = mutableStatus.asStateFlow()

    val discovery = LinkDiscovery(context)

    @Volatile
    private var started = false

    private var session: LinkSession? = null
    private var reconnectJob: Job? = null
    private var reconnectAttempt = 0

    @Volatile
    private var suppressReconnect = false
    private val pendingBatches = ConcurrentHashMap<String, List<SyncRecord>>()

    @Volatile
    var remoteTextSink: ((String) -> Boolean)? = null

    @Volatile
    var recordProjector: ((SyncRecord) -> Unit)? = null

    fun start() {
        started = true
        suppressReconnect = false
        refresh()
        if (credentials.currentPairing() != null) connect()
    }

    fun stop() {
        started = false
        suppressReconnect = true
        reconnectJob?.cancel()
        reconnectJob = null
        session?.close("app stopped")
        session = null
        discovery.stop()
        mutableStatus.update { it.copy(connection = LinkConnection.Disconnected) }
    }

    fun refresh() {
        mutableStatus.update {
            it.copy(
                pairing = credentials.currentPairing(),
                pendingChanges = offlineQueue.size(),
            )
        }
    }

    suspend fun pair(
        host: String,
        port: Int,
        secret: String,
        expectedFingerprint: String? = null,
        onFingerprint: (String) -> Unit,
    ): Result<PairedDesktop> = withContext(Dispatchers.IO) {
        val target = host.trim()
        if (!isValidPairHost(target) || port !in 1..65535) {
            return@withContext Result.failure(
                IllegalArgumentException("Enter the desktop address and port from the Link screen."),
            )
        }
        try {
            Result.success(doPair(target, port, secret, expectedFingerprint, onFingerprint))
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            mutableStatus.update { it.copy(lastError = error.message) }
            Result.failure(error)
        }
    }

    suspend fun pairWithQr(
        payload: String,
        onFingerprint: (String) -> Unit,
    ): Result<PairedDesktop> {
        val parsed = parsePairingPayload(payload)
            ?: return Result.failure(IllegalArgumentException("That is not a mausVoice pairing code."))
        return pair(
            host = parsed.host,
            port = parsed.port,
            secret = parsed.token,
            expectedFingerprint = parsed.fingerprint,
            onFingerprint = onFingerprint,
        )
    }

    fun startRemoteDictation(): Result<String> {
        val active = connectedSession()
            ?: return Result.failure(IllegalStateException("Connect to the desktop first."))
        val commandId = UUID.randomUUID().toString()
        active.send(
            DictationStart(
                messageId = UUID.randomUUID().toString(),
                sentAt = Instant.now().toString(),
                commandId = commandId,
                idempotencyKey = UUID.randomUUID().toString(),
            ),
        )
        mutableStatus.update {
            it.copy(remoteDictation = RemoteCommandStatus(commandId = commandId))
        }
        awaitRemoteState(commandId)
        return Result.success(commandId)
    }

    fun cancelRemoteDictation(): Result<Unit> {
        val active = connectedSession()
            ?: return Result.failure(IllegalStateException("Connect to the desktop first."))
        val commandId = mutableStatus.value.remoteDictation.commandId
            ?: return Result.failure(IllegalStateException("No desktop dictation is running."))
        active.send(
            DictationCancel(
                messageId = UUID.randomUUID().toString(),
                sentAt = Instant.now().toString(),
                commandId = commandId,
                idempotencyKey = UUID.randomUUID().toString(),
            ),
        )
        return Result.success(Unit)
    }

    fun requestDesktopSettings(keys: List<String> = DESKTOP_SETTING_KEYS): Result<String> {
        val active = connectedSession()
            ?: return Result.failure(IllegalStateException("Connect to the desktop first."))
        val requestId = UUID.randomUUID().toString()
        active.send(
            SettingsGet(
                messageId = UUID.randomUUID().toString(),
                sentAt = Instant.now().toString(),
                requestId = requestId,
                keys = keys,
            ),
        )
        mutableStatus.update { it.copy(remoteSettingsPending = true, remoteSettingsError = null) }
        awaitRemoteSettings()
        return Result.success(requestId)
    }

    fun updateDesktopSettings(values: Map<String, JsonPrimitive>): Result<String> {
        val active = connectedSession()
            ?: return Result.failure(IllegalStateException("Connect to the desktop first."))
        if (values.isEmpty()) return Result.failure(IllegalArgumentException("Nothing to update."))
        val commandId = UUID.randomUUID().toString()
        active.send(
            SettingsUpdate(
                messageId = UUID.randomUUID().toString(),
                sentAt = Instant.now().toString(),
                commandId = commandId,
                idempotencyKey = UUID.randomUUID().toString(),
                values = values,
            ),
        )
        mutableStatus.update { it.copy(remoteSettingsPending = true, remoteSettingsError = null) }
        awaitRemoteSettings()
        return Result.success(commandId)
    }

    private fun awaitRemoteState(commandId: String) {
        scope.launch {
            delay(REMOTE_COMMAND_TIMEOUT_MS)
            mutableStatus.update { status ->
                val remote = status.remoteDictation
                if (remote.commandId == commandId &&
                    remote.state == DictationStateName.PENDING &&
                    remote.error == null
                ) {
                    status.copy(
                        remoteDictation = remote.copy(
                            state = DictationStateName.ERROR,
                            error = "The desktop did not confirm the command.",
                        ),
                    )
                } else {
                    status
                }
            }
        }
    }

    private fun awaitRemoteSettings() {
        scope.launch {
            delay(REMOTE_COMMAND_TIMEOUT_MS)
            mutableStatus.update {
                if (it.remoteSettingsPending) {
                    it.copy(
                        remoteSettingsPending = false,
                        remoteSettingsError = "The desktop did not answer the settings request.",
                    )
                } else {
                    it
                }
            }
        }
    }

    private fun cursorKey(group: SyncGroupId): String =
        "${credentials.currentPairing()?.deviceId ?: "unpaired"}:${group.name.lowercase()}"

    private fun isGroupEnabled(group: SyncGroupId): Boolean {
        if (!preferences.syncEnabled) return false
        return group.name.lowercase() in preferences.enabledSyncGroups()
    }

    private fun grantedScopes(): Set<LinkCapability> =
        credentials.currentPairing()?.scopes.orEmpty().mapNotNull { scope ->
            LinkCapability.entries.firstOrNull { it.name.equals(scope.replace('.', '_'), ignoreCase = true) }
        }.toSet()

    private fun connectedSession(): LinkSession? =
        session?.takeIf { mutableStatus.value.connection is LinkConnection.Connected }

    fun unpair() {
        suppressReconnect = true
        session?.close("unpaired")
        session = null
        credentials.forget()
        pendingBatches.clear()
        mutableStatus.value = LinkStatus(connection = LinkConnection.Disconnected)
    }

    fun syncNowIfConnected() {
        if (mutableStatus.value.connection is LinkConnection.Connected) syncNow()
    }

    fun syncNow() {
        val current = session ?: return
        if (!preferences.syncEnabled) return
        val groups = preferences.enabledSyncGroups()
        scope.launch {
            SUPPORTED_SYNC_GROUPS.forEach { group ->
                if (group.name.lowercase() !in groups) return@forEach
                val pending = syncEngine.pending(group, 200)
                if (pending.isNotEmpty()) {
                    val batchId = UUID.randomUUID().toString()
                    pendingBatches[batchId] = pending
                    current.send(
                        SyncPush(
                            messageId = UUID.randomUUID().toString(),
                            sentAt = Instant.now().toString(),
                            batchId = batchId,
                            idempotencyKey = batchId,
                            groupId = group,
                            records = pending,
                        ),
                    )
                }
                current.send(
                    SyncPull(
                        messageId = UUID.randomUUID().toString(),
                        sentAt = Instant.now().toString(),
                        requestId = UUID.randomUUID().toString(),
                        groupId = group,
                        cursor = preferences.syncCursor(cursorKey(group)),
                        limit = 200,
                    ),
                )
            }
            mutableStatus.update { it.copy(pendingChanges = offlineQueue.size()) }
        }
    }

    private fun doPair(
        host: String,
        port: Int,
        secret: String,
        expectedFingerprint: String?,
        onFingerprint: (String) -> Unit,
    ): PairedDesktop {
        require(host.isNotBlank()) { "Enter the desktop address." }
        require(port in 1..65535) { "Enter a valid port." }
        require(secret.isNotBlank()) { "Enter the pairing PIN or scan the code." }
        val clientNonce = PairingCrypto.randomHex(16)
        val challengeResult = client.requestChallenge(
            host = host,
            port = port,
            clientDeviceId = identity.deviceId,
            clientDeviceName = identity.deviceName,
            clientNonce = clientNonce,
        )
        val challenge = challengeResult.challenge
        val captured = challengeResult.capturedFingerprint
        if (!PairingCrypto.verifyProof(challenge.tlsFingerprintSha256, captured)) {
            throw SecurityException("The host certificate changed during pairing.")
        }
        if (expectedFingerprint != null &&
            !PairingCrypto.verifyProof(expectedFingerprint, captured)
        ) {
            throw SecurityException("The pairing code fingerprint does not match this host.")
        }
        onFingerprint(LinkTls.shortFingerprint(captured))
        val proofKey = if (secret.matches(Regex("^\\d{6}$"))) {
            derivePinKey(secret, challenge.serverNonce + clientNonce)
        } else {
            secret
        }
        val proof = PairingCrypto.hmacSha256Hex(
            proofKey,
            PairingCrypto.pairingProofMessage(
                serverNonce = challenge.serverNonce,
                clientNonce = clientNonce,
                clientDeviceId = identity.deviceId,
                serverDeviceId = challenge.serverDeviceId,
            ),
        )
        val request = PairRequest(
            messageId = UUID.randomUUID().toString(),
            sentAt = Instant.now().toString(),
            clientDeviceId = identity.deviceId,
            clientDeviceName = identity.deviceName,
            clientPlatform = LinkDevicePlatform.ANDROID,
            clientNonce = clientNonce,
            proof = proof,
            capabilities = LinkCapability.entries,
        )
        val response = client.submitPairRequest(host, port, request, captured)
        when (response) {
            is PairReject -> throw PairingRejectedException(response.reason, response.retryAfterMs)
            is PairApprove -> {
                val expected = PairingCrypto.hmacSha256Hex(
                    proofKey,
                    PairingCrypto.pairingApprovalProofMessage(
                        serverNonce = challenge.serverNonce,
                        clientNonce = clientNonce,
                        clientDeviceId = identity.deviceId,
                        credentialId = response.credentialId,
                    ),
                )
                if (!PairingCrypto.verifyProof(expected, response.proof)) {
                    throw SecurityException("The desktop did not prove possession of the PIN.")
                }
                val pairing = PairedDesktop(
                    deviceId = response.deviceId,
                    deviceName = challenge.serverDeviceName,
                    platform = challenge.serverPlatform.name.lowercase(),
                    host = host,
                    port = port,
                    tlsFingerprintSha256 = captured,
                    credentialId = response.credentialId,
                    scopes = response.scopes.map(::canonicalScope).toSet(),
                    pairedAt = Instant.now().toString(),
                )
                credentials.savePairing(pairing)
                credentials.saveCredentialSecret(response.credentialSecret)
                mutableStatus.update {
                    it.copy(pairing = pairing, lastError = null, connection = LinkConnection.Disconnected)
                }
                connect()
                return pairing
            }
            is LinkError -> throw IllegalStateException(response.message)
            else -> throw IllegalStateException("The desktop returned an unexpected pairing response.")
        }
    }

    private fun connect() {
        if (!started) return
        suppressReconnect = false
        if (session != null) return
        val pairing = credentials.currentPairing() ?: return
        val credentialSecret = credentials.credentialSecret() ?: run {
            mutableStatus.update {
                it.copy(connection = LinkConnection.Failed("Pairing credential is missing. Pair again."))
            }
            return
        }
        mutableStatus.update { it.copy(connection = LinkConnection.Connecting, lastError = null) }
        val sessionId = UUID.randomUUID().toString()
        val clientNonce = PairingCrypto.randomHex(16)
        val hello = SessionHello(
            messageId = UUID.randomUUID().toString(),
            sentAt = Instant.now().toString(),
            sessionId = sessionId,
            deviceId = identity.deviceId,
            credentialId = pairing.credentialId,
            clientNonce = clientNonce,
            proof = PairingCrypto.hmacSha256Hex(
                credentialSecret,
                PairingCrypto.sessionProofMessage(sessionId, identity.deviceId, clientNonce),
            ),
        )
        val listener = object : LinkSession.Listener {
            override fun onReady(welcome: SessionWelcome) {
                reconnectAttempt = 0
                mutableStatus.update {
                    it.copy(connection = LinkConnection.Connected, lastError = null)
                }
                credentials.markSeen(Instant.now().toString())
                syncNow()
            }

            override fun onMessage(message: LinkMessage) = handle(message)

            override fun onClosed(code: Int, reason: String) {
                session = null
                mutableStatus.update {
                    it.copy(connection = LinkConnection.Disconnected, lastError = reason.ifBlank { null })
                }
                scheduleReconnect()
            }

            override fun onFailure(error: Throwable) {
                session = null
                mutableStatus.update {
                    it.copy(
                        connection = LinkConnection.Failed(error.message ?: "Connection lost."),
                        lastError = error.message,
                    )
                }
                scheduleReconnect()
            }
        }
        session = runCatching { client.openSession(pairing, hello, listener) }
            .onFailure { error ->
                mutableStatus.update { it.copy(connection = LinkConnection.Failed(error.message ?: "Could not connect.")) }
                scheduleReconnect()
            }
            .getOrNull()
        session?.connect()
    }

    private fun scheduleReconnect() {
        if (!started || suppressReconnect) return
        if (credentials.currentPairing() == null) return
        val attempt = reconnectAttempt++
        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            delay(ReconnectBackoff.delayMs(attempt))
            if (started && session == null) connect()
        }
    }

    private fun handle(message: LinkMessage) {
        val remote = preferences.remoteControl()
        val consent = com.mausvoice.mobile.core.RemoteControlConsent(
            allowTextDelivery = remote.allowTextDelivery,
            allowSettings = remote.allowSettings,
        )
        if (!RemoteControlPolicy.allows(message, consent, preferences.syncEnabled)) {
            if (message is TextDeliver || message is SettingsGet ||
                message is SettingsUpdate || message is SyncPush || message is SyncPull
            ) {
                session?.send(
                    LinkError(
                        messageId = UUID.randomUUID().toString(),
                        sentAt = Instant.now().toString(),
                        code = LinkErrorCode.FORBIDDEN,
                        message = "This phone has not allowed that desktop action.",
                        retryable = false,
                        requestId = message.messageId,
                    ),
                )
            }
            return
        }
        val required = CommandAuthorization.requiredFor(message)
        if (required.isNotEmpty() && !CommandAuthorization.isAuthorized(message, grantedScopes())) {
            session?.send(
                LinkError(
                    messageId = UUID.randomUUID().toString(),
                    sentAt = Instant.now().toString(),
                    code = LinkErrorCode.FORBIDDEN,
                    message = "The desktop has not granted this phone that capability.",
                    retryable = false,
                    requestId = message.messageId,
                ),
            )
            return
        }
        when (message) {
            is SyncAck -> {
                val batch = pendingBatches.remove(message.batchId) ?: return
                val rejectedIds = message.rejectedIds.toSet()
                syncEngine.acknowledge(batch.filterNot { it.id in rejectedIds })
                mutableStatus.update {
                    it.copy(
                        lastSyncAt = Instant.now().toString(),
                        pendingChanges = offlineQueue.size(),
                        lastRejected = message.rejected,
                    )
                }
            }
            is SyncPage -> {
                if (!isGroupEnabled(message.groupId)) return
                val result = syncEngine.applyIncoming(message.records, message.groupId)
                result.records.forEach { recordProjector?.invoke(it) }
                preferences.setSyncCursor(cursorKey(message.groupId), message.nextCursor)
                mutableStatus.update {
                    it.copy(
                        lastSyncAt = Instant.now().toString(),
                        pendingChanges = offlineQueue.size(),
                    )
                }
                if (message.hasMore && message.nextCursor != null) {
                    session?.send(
                        SyncPull(
                            messageId = UUID.randomUUID().toString(),
                            sentAt = Instant.now().toString(),
                            requestId = UUID.randomUUID().toString(),
                            groupId = message.groupId,
                            cursor = message.nextCursor,
                            limit = 200,
                        ),
                    )
                }
                mutableStatus.update {
                    it.copy(lastRejected = result.rejected)
                }
            }
            is SyncPush -> {
                if (!isGroupEnabled(message.groupId)) return
                val result = syncEngine.applyIncoming(message.records, message.groupId)
                result.records.forEach { recordProjector?.invoke(it) }
                session?.send(
                    SyncAck(
                        messageId = UUID.randomUUID().toString(),
                        sentAt = Instant.now().toString(),
                        batchId = message.batchId,
                        applied = result.applied,
                        rejected = result.rejected,
                        rejectedIds = message.records
                            .filterNot { record ->
                                record.groupId == message.groupId &&
                                    result.records.any { it.id == record.id }
                            }
                            .map { it.id },
                        nextCursor = result.nextCursor,
                    ),
                )
            }
            is TextDeliver -> handleRemoteText(message)
            is DictationStateMessage -> mutableStatus.update {
                it.copy(
                    remoteDictation = RemoteCommandStatus(
                        commandId = message.commandId,
                        state = message.state,
                        interimText = message.interimText,
                        finalText = message.finalText,
                        error = message.errorCode?.let { code -> "Desktop reported $code." },
                    ),
                )
            }
            is SettingsValue -> mutableStatus.update {
                it.copy(
                    remoteSettings = message.values.mapValues { (_, value) -> value.content },
                    remoteSettingsPending = false,
                    remoteSettingsError = null,
                )
            }
            is SettingsGet -> session?.send(settingsValue(message.requestId))
            is SettingsUpdate -> {
                applySettings(message)
                session?.send(settingsValue(message.commandId))
            }
            is DeviceRevoke -> if (message.deviceId == identity.deviceId) unpair()
            is SessionBye -> {
                suppressReconnect = true
                session?.close("desktop ended the session")
                session = null
                mutableStatus.update { it.copy(connection = LinkConnection.Disconnected) }
            }
            is LinkError -> mutableStatus.update {
                val remote = it.remoteDictation
                if (message.requestId == remote.commandId) {
                    it.copy(remoteDictation = remote.copy(error = message.message))
                } else if (it.remoteSettingsPending) {
                    it.copy(remoteSettingsPending = false, remoteSettingsError = message.message)
                } else {
                    it.copy(lastError = message.message)
                }
            }
            else -> Unit
        }
    }

    private fun handleRemoteText(message: TextDeliver) {
        val delivered = remoteTextSink?.invoke(message.text) == true
        if (!delivered) {
            val clipboard = context.getSystemService(ClipboardManager::class.java)
            clipboard?.setPrimaryClip(ClipData.newPlainText("mausVoice", message.text))
        }
        session?.send(
            TextAck(
                messageId = UUID.randomUUID().toString(),
                sentAt = Instant.now().toString(),
                eventId = message.eventId,
                sequence = message.sequence,
                deliveredAt = Instant.now().toString(),
            ),
        )
    }

    private fun settingsValue(requestId: String): SettingsValue {
        val dictation = preferences.dictation()
        val overlay = preferences.overlay()
        return SettingsValue(
            messageId = UUID.randomUUID().toString(),
            sentAt = Instant.now().toString(),
            requestId = requestId,
            values = mapOf(
                "dictation.incognito" to JsonPrimitive(dictation.incognito),
                "dictation.language" to JsonPrimitive(dictation.language),
                "dictation.stylePrompt" to JsonPrimitive(dictation.stylePrompt),
                "overlay.enabled" to JsonPrimitive(overlay.enabled),
            ),
        )
    }

    private fun applySettings(message: SettingsUpdate) {
        val dictation = preferences.dictation()
        val overlay = preferences.overlay()
        var updatedDictation = dictation
        var updatedOverlay = overlay
        message.values.forEach { (key, value) ->
            val text = value.content
            when (key) {
                "dictation.incognito" -> updatedDictation = updatedDictation.copy(incognito = text.toBoolean())
                "dictation.language" -> updatedDictation = updatedDictation.copy(language = text)
                "dictation.stylePrompt" -> updatedDictation = updatedDictation.copy(stylePrompt = text)
                "overlay.enabled" -> updatedOverlay = updatedOverlay.copy(enabled = text.toBoolean())
            }
        }
        preferences.updateDictation(updatedDictation)
        preferences.updateOverlay(updatedOverlay)
    }

    private fun derivePinKey(pin: String, salt: String): String {
        val spec = PBEKeySpec(pin.toCharArray(), salt.toByteArray(Charsets.UTF_8), 200_000, 256)
        val encoded = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
            .generateSecret(spec)
            .encoded
        spec.clearPassword()
        return encoded.joinToString(separator = "") { "%02x".format(it) }
    }

    private fun canonicalScope(capability: LinkCapability): String =
        capability.name.lowercase().replace('_', '.')

    private fun parsePairingPayload(payload: String): PairingPayload? {
        val uri = runCatching { Uri.parse(payload.trim()) }.getOrNull() ?: return null
        if (uri.scheme != "mausvoice" || uri.host != "pair") return null
        val host = uri.getQueryParameter("host") ?: return null
        val port = uri.getQueryParameter("port")?.toIntOrNull() ?: return null
        val fingerprint = uri.getQueryParameter("fp") ?: return null
        val token = uri.getQueryParameter("token") ?: return null
        if (!isValidPairHost(host) || port !in 1..65535) return null
        if (!fingerprint.matches(FINGERPRINT_PATTERN)) return null
        if (token.length < 32) return null
        return PairingPayload(host = host, port = port, fingerprint = fingerprint.lowercase(), token = token)
    }

    private companion object {
        const val REMOTE_COMMAND_TIMEOUT_MS = 15_000L
        val FINGERPRINT_PATTERN = Regex("^[0-9a-fA-F]{64}$")
        val IPV6_PATTERN = Regex("^[0-9a-fA-F:.]+$")
        val SUPPORTED_SYNC_GROUPS = setOf(
            SyncGroupId.PROFILE,
            SyncGroupId.PREFERENCES,
            SyncGroupId.PROVIDERS,
            SyncGroupId.STYLES,
            SyncGroupId.DICTIONARY,
            SyncGroupId.REPLACEMENTS,
            SyncGroupId.HISTORY,
            SyncGroupId.CHAT,
            SyncGroupId.USAGE,
            SyncGroupId.TARGETS,
            SyncGroupId.AGENT,
        )
        val DESKTOP_SETTING_KEYS = listOf(
            "incognito",
            "language",
            "theme",
        )
    }

    private fun isValidPairHost(host: String): Boolean {
        if (host.isBlank() || host.length > 253) return false
        if (host.contains(':')) return host.length <= 45 && IPV6_PATTERN.matches(host) && !host.contains(":::")
        return host.split('.').all { label ->
            label.isNotEmpty() &&
                label.length <= 63 &&
                label.first().isLetterOrDigit() &&
                label.last().isLetterOrDigit() &&
                label.all { it.isLetterOrDigit() || it == '-' }
        }
    }

    private data class PairingPayload(
        val host: String,
        val port: Int,
        val fingerprint: String,
        val token: String,
    )

}
