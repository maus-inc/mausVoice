package com.mausvoice.mobile.core

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Pairing and session proof helpers.
 *
 * The one-time PIN is never transmitted. Both sides derive the same
 * HMAC-SHA256 proof from it, so a captured request cannot be replayed into a
 * different pairing and the PIN never appears in logs, storage or the wire.
 */
object PairingCrypto {
    private val secureRandom = SecureRandom()

    fun hmacSha256Hex(key: String, message: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        return mac.doFinal(message.toByteArray(Charsets.UTF_8)).toHex()
    }

    fun verifyProof(expectedHex: String, presentedHex: String): Boolean {
        val expected = decodeHex(expectedHex) ?: return false
        val presented = decodeHex(presentedHex) ?: return false
        return expected.size == presented.size && MessageDigest.isEqual(expected, presented)
    }

    private fun decodeHex(value: String): ByteArray? {
        if (value.length % 2 != 0) return null
        val decoded = ByteArray(value.length / 2)
        for (index in decoded.indices) {
            val high = Character.digit(value[index * 2], 16)
            val low = Character.digit(value[index * 2 + 1], 16)
            if (high < 0 || low < 0) return null
            decoded[index] = ((high shl 4) or low).toByte()
        }
        return decoded
    }

    fun randomToken(byteCount: Int = 32): String {
        val bytes = ByteArray(byteCount)
        secureRandom.nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    fun randomHex(byteCount: Int = 16): String {
        val bytes = ByteArray(byteCount)
        secureRandom.nextBytes(bytes)
        return bytes.toHex()
    }

    fun pairingProofMessage(
        serverNonce: String,
        clientNonce: String,
        clientDeviceId: String,
        serverDeviceId: String,
    ): String = "mausvoice-link-pair-v2|$serverNonce|$clientNonce|$clientDeviceId|$serverDeviceId"

    fun pairingApprovalProofMessage(
        serverNonce: String,
        clientNonce: String,
        clientDeviceId: String,
        credentialId: String,
    ): String = "mausvoice-link-approve-v2|$serverNonce|$clientNonce|$clientDeviceId|$credentialId"

    fun sessionProofMessage(sessionId: String, deviceId: String, clientNonce: String): String =
        "mausvoice-link-session-v2|$sessionId|$deviceId|$clientNonce"

    private fun ByteArray.toHex(): String =
        joinToString(separator = "") { byte -> "%02x".format(byte) }
}
