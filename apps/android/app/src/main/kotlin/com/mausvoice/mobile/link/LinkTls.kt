package com.mausvoice.mobile.link

import android.annotation.SuppressLint
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient

@SuppressLint("CustomX509TrustManager")
object LinkTls {
    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString(separator = "") { "%02x".format(it) }

    fun shortFingerprint(fingerprintHex: String): String =
        fingerprintHex.uppercase().chunked(4).take(4).joinToString(" ")

    fun pinnedClient(fingerprintHex: String): OkHttpClient {
        val trustManager = PinnedTrustManager(fingerprintHex)
        val context = SSLContext.getInstance("TLS").apply {
            init(null, arrayOf(trustManager), SecureRandom())
        }
        val verifier = HostnameVerifier { _, session ->
            val leaf = session.peerCertificates.firstOrNull() ?: return@HostnameVerifier false
            MessageDigest.isEqual(
                sha256Hex(leaf.encoded).toByteArray(),
                fingerprintHex.lowercase().toByteArray(),
            )
        }
        return OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .sslSocketFactory(context.socketFactory, trustManager)
            .hostnameVerifier(verifier)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .pingInterval(15, TimeUnit.SECONDS)
            .build()
    }

    /**
     * Pairing only. Accepts the host certificate so the flow can read the leaf
     * fingerprint, then compares it to the value advertised in the challenge
     * and the value the user confirmed. No credential is sent over this client.
     */
    fun capturingClient(captured: CapturedFingerprint): OkHttpClient {
        val trustManager = CapturingTrustManager(captured)
        val context = SSLContext.getInstance("TLS").apply {
            init(null, arrayOf(trustManager), SecureRandom())
        }
        return OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .sslSocketFactory(context.socketFactory, trustManager)
            .hostnameVerifier { _, _ -> true }
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .build()
    }

    class CapturedFingerprint {
        @Volatile
        var value: String? = null
    }

    private class CapturingTrustManager(
        private val captured: CapturedFingerprint,
    ) : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit

        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            val leaf = chain?.firstOrNull() ?: throw CertificateException("Host sent no certificate.")
            captured.value = sha256Hex(leaf.encoded)
        }

        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    private class PinnedTrustManager(private val fingerprintHex: String) : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            throw CertificateException("Client certificates are not accepted.")
        }

        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            val leaf = chain?.firstOrNull() ?: throw CertificateException("Host sent no certificate.")
            val actual = sha256Hex(leaf.encoded)
            if (!MessageDigest.isEqual(
                    actual.toByteArray(),
                    fingerprintHex.lowercase().toByteArray(),
                )
            ) {
                throw CertificateException("Host certificate does not match the paired fingerprint.")
            }
        }

        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
}
