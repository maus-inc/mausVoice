package com.mausvoice.mobile.ui.screens

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Accessibility
import androidx.compose.material.icons.outlined.BatteryChargingFull
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.mausvoice.mobile.ui.components.MvAccessibilityDisclosureDialog
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSectionLabel
import com.mausvoice.mobile.ui.components.MvSettingsRow
import com.mausvoice.mobile.ui.components.MvStatusPill
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

@Composable
fun PermissionsScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var refresh by remember { mutableIntStateOf(0) }
    var showAccessibilityDisclosure by remember { mutableStateOf(false) }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) refresh += 1
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val microphone = remember(refresh) {
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
    }
    val notifications = remember(refresh) {
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.TIRAMISU) {
            true
        } else {
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        }
    }
    val accessibility = remember(refresh) { viewModel.accessibilityEnabled() }
    val overlays = remember(refresh) { viewModel.canDrawOverlays() }
    val battery = remember(refresh) { viewModel.ignoringBatteryOptimizations() }

    val microphoneRequest = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { refresh += 1 }
    val notificationRequest = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { refresh += 1 }

    MvScreen(
        title = "Permissions",
        subtitle = "Each one is used for one visible purpose",
        onBack = onBack,
    ) {
        MvSectionLabel("Required for dictation")
        MvGroup {
            MvSettingsRow(
                title = "Microphone",
                subtitle = "Only while a recording is active",
                icon = Icons.Outlined.Mic,
                trailing = { MvStatusPill(if (microphone) "On" else "Off", microphone) },
                onClick = {
                    if (microphone) {
                        openAppSettings(context)
                    } else {
                        microphoneRequest.launch(Manifest.permission.RECORD_AUDIO)
                    }
                },
            )
            MvSettingsRow(
                title = "Notifications",
                subtitle = "The recording foreground service and desktop requests",
                icon = Icons.Outlined.Notifications,
                trailing = { MvStatusPill(if (notifications) "On" else "Off", notifications) },
                onClick = {
                    if (notifications) {
                        openAppSettings(context)
                    } else if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
                        notificationRequest.launch(Manifest.permission.POST_NOTIFICATIONS)
                    } else {
                        openAppSettings(context)
                    }
                },
            )
        }

        MvSectionLabel("Floating control")
        MvGroup {
            MvSettingsRow(
                title = "Accessibility service",
                subtitle = "Shows the control and inserts text into the focused field",
                icon = Icons.Outlined.Accessibility,
                trailing = { MvStatusPill(if (accessibility) "On" else "Off", accessibility) },
                onClick = {
                    if (accessibility) {
                        context.startActivity(
                            Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                        )
                    } else {
                        showAccessibilityDisclosure = true
                    }
                },
            )
            MvSettingsRow(
                title = "Display over other apps",
                subtitle = "Fallback overlay for diagnostics and manual placement",
                icon = Icons.Outlined.Tune,
                trailing = { MvStatusPill(if (overlays) "On" else "Off", overlays) },
                onClick = {
                    context.startActivity(
                        Intent(
                            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:${context.packageName}"),
                        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                },
            )
        }

        MvSectionLabel("Reliability")
        MvGroup {
            MvSettingsRow(
                title = "Battery optimisation",
                subtitle = "Keep the link alive while the phone is idle",
                icon = Icons.Outlined.BatteryChargingFull,
                trailing = { MvStatusPill(if (battery) "Off" else "On", battery) },
                onClick = {
                    context.startActivity(
                        Intent(
                            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                            Uri.parse("package:${context.packageName}"),
                        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                },
            )
            MvSettingsRow(
                title = "App settings",
                subtitle = "Android settings for mausVoice",
                icon = Icons.Outlined.Settings,
                onClick = { openAppSettings(context) },
            )
        }

        MvInlineNote("mausVoice does not request contacts, location, camera or broad storage access. The accessibility service is limited to focus and selection events, and it reads only the focused field.")
        MvInlineNote("The floating control uses an accessibility overlay, not a replacement keyboard. Your installed keyboard stays the input method.")
        Column(modifier = Modifier.padding(top = MvSpacing.sm)) {
            Text(
                text = "Android may stop background work on some manufacturers' builds. If the link drops, allow mausVoice to run without battery restrictions.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }

    if (showAccessibilityDisclosure) {
        MvAccessibilityDisclosureDialog(
            onDismiss = { showAccessibilityDisclosure = false },
            onContinue = {
                showAccessibilityDisclosure = false
                context.startActivity(
                    Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            },
        )
    }
}

private fun openAppSettings(context: android.content.Context) {
    context.startActivity(
        Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:${context.packageName}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )
}
