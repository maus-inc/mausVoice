package com.mausvoice.mobile.ui

import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import com.mausvoice.mobile.service.DictationService

/**
 * Foreground hop for the accessibility control. Starting a microphone
 * foreground service from the background is restricted, so the control opens
 * this non-exported, transparent activity and the service starts while the
 * activity is visible. No external app can reach it.
 */
class DictationLaunchActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (runCatching { DictationService.start(this) }.isFailure) {
            Toast.makeText(this, "Could not start dictation.", Toast.LENGTH_SHORT).show()
        }
        finish()
    }
}
