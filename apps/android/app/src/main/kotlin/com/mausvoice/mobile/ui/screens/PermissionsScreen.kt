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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.mausvoice.mobile.ui.components.MvAccessibilityDisclosureDialog
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSection
import com.mausvoice.mobile.ui.components.MvSettingsRow
import com.mausvoice.mobile.ui.components.MvStatusPill
import com.mausvoice.mobile.ui.components.rememberResumeTick
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

@Composable
fun PermissionsScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val context = LocalContext.current
    val resumeTick = rememberResumeTick()
    var permissionTick by remember { mutableIntStateOf(0) }
    var showAccessibilityDisclosure by remember { mutableStateOf(false) }

    val microphone = remember(resumeTick, permissionTick) {
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
    }
    val notifications = remember(resumeTick, permissionTick) {
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.TIRAMISU) {
            true
        } else {
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        }
    }
    val accessibility = remember(resumeTick, permissionTick) { viewModel.accessibilityEnabled() }
    val battery = remember(resumeTick, permissionTick) { viewModel.ignoringBatteryOptimizations() }

    val microphoneRequest = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { permissionTick += 1 }
    val notificationRequest = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { permissionTick += 1 }

    MvScreen(
        title = "Permissions",
        subtitle = "Each one is used for one visible purpose",
        onBack = onBack,
    ) {
        MvSection("Required for dictation") {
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
        }

        MvSection("Floating control") {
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
            }
        }

        MvSection("Reliability") {
            MvGroup {
                MvSettingsRow(
                    title = "Unrestricted background",
                    subtitle = "Optional. Opens Android's battery settings so the link can stay alive.",
                    icon = Icons.Outlined.BatteryChargingFull,
                    trailing = { MvStatusPill(if (battery) "On" else "Off", battery) },
                    onClick = {
                        context.startActivity(
                            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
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
        }

        MvInlineNote("mausVoice does not request contacts, location or broad storage access. Camera access is used only when you scan a pairing code. The accessibility service watches focus, selection and window changes, and it reads the focused field only when you finish a take.")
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
