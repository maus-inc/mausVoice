package com.mausvoice.mobile.data

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

/**
 * Secret storage backed by Android Keystore. Pairing credentials, TLS pins and
 * provider API keys live here and never in ordinary preferences, UI state or
 * logs.
 */
interface SecretStore {
    fun get(key: String): String?
    fun put(key: String, value: String)
    fun remove(key: String)
}

class AndroidSecretStore(context: Context) : SecretStore {
    private val prefs = run {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            "mausvoice_secrets",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    override fun get(key: String): String? = prefs.getString(key, null)
    override fun put(key: String, value: String) = prefs.edit().putString(key, value).apply()
    override fun remove(key: String) = prefs.edit().remove(key).apply()
}

class InMemorySecretStore : SecretStore {
    private val values = mutableMapOf<String, String>()

    @Synchronized
    override fun get(key: String): String? = values[key]

    @Synchronized
    override fun put(key: String, value: String) {
        values[key] = value
    }

    @Synchronized
    override fun remove(key: String) {
        values.remove(key)
    }
}

data class PairedDesktop(
    val deviceId: String,
    val deviceName: String,
    val platform: String,
    val host: String,
    val port: Int,
    val tlsFingerprintSha256: String,
    val credentialId: String,
    val scopes: Set<String>,
    val pairedAt: String,
    val lastSeenAt: String? = null,
)

class CredentialStore(private val secrets: SecretStore) {
    fun savePairing(pairing: PairedDesktop) {
        secrets.put(KEY_DEVICE_ID, pairing.deviceId)
        secrets.put(KEY_DEVICE_NAME, pairing.deviceName)
        secrets.put(KEY_PLATFORM, pairing.platform)
        secrets.put(KEY_HOST, pairing.host)
        secrets.put(KEY_PORT, pairing.port.toString())
        secrets.put(KEY_FINGERPRINT, pairing.tlsFingerprintSha256)
        secrets.put(KEY_CREDENTIAL_ID, pairing.credentialId)
        secrets.put(KEY_SCOPES, pairing.scopes.joinToString(","))
        secrets.put(KEY_PAIRED_AT, pairing.pairedAt)
    }

    fun markSeen(isoTimestamp: String) {
        secrets.put(KEY_LAST_SEEN, isoTimestamp)
    }

    fun saveCredentialSecret(secret: String) {
        secrets.put(KEY_CREDENTIAL_SECRET, secret)
    }

    fun credentialSecret(): String? = secrets.get(KEY_CREDENTIAL_SECRET)

    fun currentPairing(): PairedDesktop? {
        val deviceId = secrets.get(KEY_DEVICE_ID) ?: return null
        val credentialId = secrets.get(KEY_CREDENTIAL_ID) ?: return null
        return PairedDesktop(
            deviceId = deviceId,
            deviceName = secrets.get(KEY_DEVICE_NAME) ?: "desktop",
            platform = secrets.get(KEY_PLATFORM) ?: "macos",
            host = secrets.get(KEY_HOST) ?: return null,
            port = secrets.get(KEY_PORT)?.toIntOrNull() ?: return null,
            tlsFingerprintSha256 = secrets.get(KEY_FINGERPRINT) ?: return null,
            credentialId = credentialId,
            scopes = secrets.get(KEY_SCOPES)?.split(",")?.filter { it.isNotBlank() }?.toSet().orEmpty(),
            pairedAt = secrets.get(KEY_PAIRED_AT) ?: "",
            lastSeenAt = secrets.get(KEY_LAST_SEEN),
        )
    }

    fun forget() {
        listOf(
            KEY_DEVICE_ID, KEY_DEVICE_NAME, KEY_PLATFORM, KEY_HOST, KEY_PORT,
            KEY_FINGERPRINT, KEY_CREDENTIAL_ID, KEY_SCOPES, KEY_PAIRED_AT,
            KEY_CREDENTIAL_SECRET, KEY_LAST_SEEN,
        ).forEach(secrets::remove)
    }

    fun providerApiKey(providerId: String): String? = secrets.get("provider_key_$providerId")

    fun saveProviderApiKey(providerId: String, key: String) {
        secrets.put("provider_key_$providerId", key)
    }

    fun removeProviderApiKey(providerId: String) {
        secrets.remove("provider_key_$providerId")
    }

    private companion object {
        const val KEY_DEVICE_ID = "link_device_id"
        const val KEY_DEVICE_NAME = "link_device_name"
        const val KEY_PLATFORM = "link_platform"
        const val KEY_HOST = "link_host"
        const val KEY_PORT = "link_port"
        const val KEY_FINGERPRINT = "link_tls_fingerprint"
        const val KEY_CREDENTIAL_ID = "link_credential_id"
        const val KEY_CREDENTIAL_SECRET = "link_credential_secret"
        const val KEY_SCOPES = "link_scopes"
        const val KEY_PAIRED_AT = "link_paired_at"
        const val KEY_LAST_SEEN = "link_last_seen"
    }
}
