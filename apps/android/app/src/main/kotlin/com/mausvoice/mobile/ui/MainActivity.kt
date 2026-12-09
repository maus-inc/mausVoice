package com.mausvoice.mobile.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.Modifier
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import com.mausvoice.mobile.container
import com.mausvoice.mobile.service.DictationService
import com.mausvoice.mobile.ui.theme.MausVoiceTheme

class MainActivity : ComponentActivity() {
    private var finishAfterStart = false

    private val microphonePermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            DictationService.start(this)
            if (finishAfterStart) {
                finishAfterStart = false
                finish()
            }
        }
    }

    private val notificationPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        container().linkManager.start()
        requestNotificationPermissionIfNeeded()
        setContent {
            val dark = isSystemInDarkTheme()
            SideEffect {
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
            MausVoiceTheme(darkTheme = dark) {
                Surface(modifier = Modifier.fillMaxSize()) {
                    MausVoiceApp(
                        onStartDictation = ::startDictation,
                        onStopDictation = { DictationService.stop(this) },
                    )
                }
            }
        }
        handleDictationIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleDictationIntent(intent)
    }

    private fun handleDictationIntent(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_START_DICTATION, false) == true) {
            intent.removeExtra(EXTRA_START_DICTATION)
            finishAfterStart = true
            startDictation()
        }
    }

    private fun startDictation() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            DictationService.start(this)
            if (finishAfterStart) {
                finishAfterStart = false
                finish()
            }
        } else {
            microphonePermission.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    companion object {
        const val EXTRA_START_DICTATION = "com.mausvoice.mobile.extra.START_DICTATION"
    }
}
