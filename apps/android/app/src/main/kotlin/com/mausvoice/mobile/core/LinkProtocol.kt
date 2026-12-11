package com.mausvoice.mobile.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

const val LINK_PROTOCOL_VERSION = 2
const val LINK_SERVICE_TYPE = "_mausvoice._tcp"
const val LINK_MAX_FRAME_BYTES = 1024 * 1024
const val LINK_MAX_SYNC_BATCH_RECORDS = 200
const val LINK_HEARTBEAT_INTERVAL_MS = 15_000
const val LINK_PAIRING_WINDOW_MS = 120_000
const val LINK_MAX_PAIRING_ATTEMPTS_PER_WINDOW = 5

@Serializable
enum class LinkCapability {
    @SerialName("dictation.control") DICTATION_CONTROL,
    @SerialName("dictation.deliver") DICTATION_DELIVER,
    @SerialName("settings.read") SETTINGS_READ,
    @SerialName("settings.write") SETTINGS_WRITE,
    @SerialName("history.read") HISTORY_READ,
    @SerialName("history.write") HISTORY_WRITE,
    @SerialName("chat.manage") CHAT_MANAGE,
    @SerialName("usage.write") USAGE_WRITE,
    @SerialName("dictionary.manage") DICTIONARY_MANAGE,
    @SerialName("styles.manage") STYLES_MANAGE,
    @SerialName("agent.control") AGENT_CONTROL,
    @SerialName("devices.manage") DEVICES_MANAGE,
    @SerialName("sync") SYNC,
}

@Serializable
enum class LinkErrorCode {
    @SerialName("unauthorized") UNAUTHORIZED,
    @SerialName("forbidden") FORBIDDEN,
    @SerialName("not_found") NOT_FOUND,
    @SerialName("invalid_request") INVALID_REQUEST,
    @SerialName("unsupported_version") UNSUPPORTED_VERSION,
    @SerialName("rate_limited") RATE_LIMITED,
    @SerialName("pairing_expired") PAIRING_EXPIRED,
    @SerialName("pairing_rejected") PAIRING_REJECTED,
    @SerialName("certificate_mismatch") CERTIFICATE_MISMATCH,
    @SerialName("replay_detected") REPLAY_DETECTED,
    @SerialName("frame_too_large") FRAME_TOO_LARGE,
    @SerialName("conflict") CONFLICT,
    @SerialName("internal") INTERNAL,
}

@Serializable
enum class LinkDevicePlatform {
    @SerialName("android") ANDROID,
    @SerialName("windows") WINDOWS,
    @SerialName("macos") MACOS,
    @SerialName("linux") LINUX,
}

@Serializable
enum class DictationStateName {
    @SerialName("pending") PENDING,
    @SerialName("idle") IDLE,
    @SerialName("recording") RECORDING,
    @SerialName("transcribing") TRANSCRIBING,
    @SerialName("post_processing") POST_PROCESSING,
    @SerialName("inserting") INSERTING,
    @SerialName("done") DONE,
    @SerialName("cancelled") CANCELLED,
    @SerialName("error") ERROR,
}

@Serializable
enum class TextRoute {
    @SerialName("focused") FOCUSED,
    @SerialName("clipboard") CLIPBOARD,
}

@Serializable
enum class SyncGroupId {
    @SerialName("profile") PROFILE,
    @SerialName("preferences") PREFERENCES,
    @SerialName("providers") PROVIDERS,
    @SerialName("styles") STYLES,
    @SerialName("dictionary") DICTIONARY,
    @SerialName("replacements") REPLACEMENTS,
    @SerialName("history") HISTORY,
    @SerialName("chat") CHAT,
    @SerialName("usage") USAGE,
    @SerialName("targets") TARGETS,
    @SerialName("agent") AGENT,
}

@Serializable
data class SyncRecord(
    val groupId: SyncGroupId,
    val schemaVersion: Int,
    val id: String,
    val originDeviceId: String,
    val originSeq: Long,
    val updatedAt: String,
    val deleted: Boolean,
    val deletionSeq: Long?,
    val payload: JsonElement?,
)

@Serializable
sealed interface LinkMessage {
    val protocolVersion: Int
    val messageId: String
    val sentAt: String
}

@Serializable
@SerialName("pair.request")
data class PairRequest(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val clientDeviceId: String,
    val clientDeviceName: String,
    val clientPlatform: LinkDevicePlatform,
    val clientNonce: String,
    val proof: String,
    val capabilities: List<LinkCapability>,
) : LinkMessage

@Serializable
@SerialName("pair.challenge")
data class PairChallenge(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val serverDeviceId: String,
    val serverDeviceName: String,
    val serverPlatform: LinkDevicePlatform,
    val serverNonce: String,
    val tlsFingerprintSha256: String,
    val expiresAt: String,
) : LinkMessage

@Serializable
@SerialName("pair.approve")
data class PairApprove(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val deviceId: String,
    val credentialId: String,
    val credentialSecret: String,
    val scopes: List<LinkCapability>,
    val serverNonce: String,
    val proof: String,
    val expiresAt: String,
) : LinkMessage

@Serializable
@SerialName("pair.reject")
data class PairReject(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val reason: LinkErrorCode,
    val retryAfterMs: Long,
) : LinkMessage

@Serializable
@SerialName("session.hello")
data class SessionHello(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val sessionId: String,
    val deviceId: String,
    val credentialId: String,
    val clientNonce: String,
    val proof: String,
) : LinkMessage

@Serializable
@SerialName("session.welcome")
data class SessionWelcome(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val sessionId: String,
    val serverId: String,
    val scopes: List<LinkCapability>,
    val heartbeatIntervalMs: Long,
) : LinkMessage

@Serializable
@SerialName("session.heartbeat")
data class SessionHeartbeat(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val sessionId: String,
    val sequence: Long,
) : LinkMessage

@Serializable
@SerialName("session.bye")
data class SessionBye(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val sessionId: String,
    val reason: String,
) : LinkMessage

@Serializable
@SerialName("dictation.start")
data class DictationStart(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val commandId: String,
    val idempotencyKey: String,
) : LinkMessage

@Serializable
@SerialName("dictation.state")
data class DictationStateMessage(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val commandId: String,
    val state: DictationStateName,
    val sequence: Long,
    val interimText: String?,
    val finalText: String?,
    val errorCode: LinkErrorCode?,
) : LinkMessage

@Serializable
@SerialName("dictation.cancel")
data class DictationCancel(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val commandId: String,
    val idempotencyKey: String,
) : LinkMessage

@Serializable
@SerialName("text.deliver")
data class TextDeliver(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val eventId: String,
    val idempotencyKey: String,
    val text: String,
    val route: TextRoute,
    val sequence: Long,
) : LinkMessage

@Serializable
@SerialName("text.ack")
data class TextAck(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val eventId: String,
    val sequence: Long,
    val deliveredAt: String,
) : LinkMessage

@Serializable
@SerialName("settings.get")
data class SettingsGet(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val requestId: String,
    val keys: List<String>,
) : LinkMessage

@Serializable
@SerialName("settings.value")
data class SettingsValue(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val requestId: String,
    val values: Map<String, JsonPrimitive>,
) : LinkMessage

@Serializable
@SerialName("settings.update")
data class SettingsUpdate(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val commandId: String,
    val idempotencyKey: String,
    val values: Map<String, JsonPrimitive>,
) : LinkMessage

@Serializable
@SerialName("sync.pull")
data class SyncPull(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val requestId: String,
    val groupId: SyncGroupId,
    val cursor: String?,
    val limit: Int,
) : LinkMessage

@Serializable
@SerialName("sync.push")
data class SyncPush(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val batchId: String,
    val idempotencyKey: String,
    val groupId: SyncGroupId,
    val records: List<SyncRecord>,
) : LinkMessage

@Serializable
@SerialName("sync.ack")
data class SyncAck(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val batchId: String,
    val applied: Int,
    val rejected: Int,
    val rejectedIds: List<String> = emptyList(),
    val nextCursor: String?,
) : LinkMessage

@Serializable
@SerialName("sync.page")
data class SyncPage(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val requestId: String,
    val groupId: SyncGroupId,
    val records: List<SyncRecord>,
    val nextCursor: String?,
    val hasMore: Boolean,
) : LinkMessage

@Serializable
@SerialName("device.revoke")
data class DeviceRevoke(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val commandId: String,
    val deviceId: String,
) : LinkMessage

@Serializable
@SerialName("error")
data class LinkError(
    override val protocolVersion: Int = LINK_PROTOCOL_VERSION,
    override val messageId: String,
    override val sentAt: String,
    val code: LinkErrorCode,
    val message: String,
    val retryable: Boolean,
    val requestId: String?,
) : LinkMessage

class LinkProtocolException(
    message: String,
    val code: LinkErrorCode = LinkErrorCode.INVALID_REQUEST,
) : Exception(message)

object LinkCodec {
    private val json = Json {
        encodeDefaults = true
        explicitNulls = true
        ignoreUnknownKeys = false
        classDiscriminator = "kind"
    }

    fun encode(message: LinkMessage): String {
        val element = json.encodeToJsonElement(LinkMessage.serializer(), message)
        val canonical = CanonicalJson.encode(element)
        if (canonical.toByteArray(Charsets.UTF_8).size > LINK_MAX_FRAME_BYTES) {
            throw LinkProtocolException("Frame exceeds the protocol limit.", LinkErrorCode.FRAME_TOO_LARGE)
        }
        return canonical
    }

    fun decode(text: String): LinkMessage {
        if (text.toByteArray(Charsets.UTF_8).size > LINK_MAX_FRAME_BYTES) {
            throw LinkProtocolException("Frame exceeds the protocol limit.", LinkErrorCode.FRAME_TOO_LARGE)
        }
        val element = try {
            json.parseToJsonElement(text)
        } catch (error: SerializationException) {
            throw LinkProtocolException("Frame is not valid JSON.", LinkErrorCode.INVALID_REQUEST)
        }
        val obj = element as? JsonObject
            ?: throw LinkProtocolException("A Link message must be a JSON object.")
        val version = obj["protocolVersion"]?.jsonPrimitive?.int
            ?: throw LinkProtocolException("Field 'protocolVersion' is required.")
        if (version != LINK_PROTOCOL_VERSION) {
            throw LinkProtocolException(
                "Unsupported protocol version '$version'.",
                LinkErrorCode.UNSUPPORTED_VERSION,
            )
        }
        val records = (obj["records"] as? kotlinx.serialization.json.JsonArray)?.size ?: 0
        if (records > LINK_MAX_SYNC_BATCH_RECORDS) {
            throw LinkProtocolException(
                "Sync batch exceeds the record limit.",
                LinkErrorCode.FRAME_TOO_LARGE,
            )
        }
        return try {
            json.decodeFromJsonElement(LinkMessage.serializer(), obj)
        } catch (error: SerializationException) {
            throw LinkProtocolException(
                error.message ?: "Frame does not match the protocol schema.",
                LinkErrorCode.INVALID_REQUEST,
            )
        } catch (error: IllegalArgumentException) {
            throw LinkProtocolException(
                error.message ?: "Frame does not match the protocol schema.",
                LinkErrorCode.INVALID_REQUEST,
            )
        }
    }
}
