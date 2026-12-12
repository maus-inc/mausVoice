package com.mausvoice.mobile.ui

import android.app.Application
import android.content.ComponentName
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.mausvoice.mobile.service.MausVoiceAccessibilityService
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
@Suppress("DEPRECATION")
class ManifestSecurityTest {
    @Test
    fun foregroundDictationActivityIsNotExported() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val info = context.packageManager.getActivityInfo(
            ComponentName(context, DictationLaunchActivity::class.java),
            0,
        )
        assertFalse(info.exported)
    }

    @Test
    fun accessibilityServiceRequiresTheBindPermission() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val info = context.packageManager.getServiceInfo(
            ComponentName(context, MausVoiceAccessibilityService::class.java),
            0,
        )
        assertEquals(
            "android.permission.BIND_ACCESSIBILITY_SERVICE",
            info.permission,
        )
    }
}
