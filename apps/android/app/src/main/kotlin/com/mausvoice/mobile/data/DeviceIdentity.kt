package com.mausvoice.mobile.data

import android.content.Context
import android.os.Build
import java.util.UUID

class DeviceIdentity(context: Context) {
    private val prefs = context.getSharedPreferences("mausvoice_identity", Context.MODE_PRIVATE)

    val deviceId: String = prefs.getString(KEY_DEVICE_ID, null) ?: run {
        val generated = "android-${UUID.randomUUID().toString().take(8)}"
        prefs.edit().putString(KEY_DEVICE_ID, generated).apply()
        generated
    }

    val deviceName: String =
        prefs.getString(KEY_DEVICE_NAME, null) ?: "${Build.MANUFACTURER} ${Build.MODEL}".trim()

    fun rename(name: String) {
        prefs.edit().putString(KEY_DEVICE_NAME, name.trim().ifEmpty { deviceName }).apply()
    }

    private companion object {
        const val KEY_DEVICE_ID = "device_id"
        const val KEY_DEVICE_NAME = "device_name"
    }
}
