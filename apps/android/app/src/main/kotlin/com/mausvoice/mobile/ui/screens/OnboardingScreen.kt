package com.mausvoice.mobile.ui.screens

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.ui.components.MvAccessibilityDisclosureDialog
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

@Composable
fun OnboardingScreen(
    viewModel: AppViewModel,
    onFinished: () -> Unit,
) {
    val colors = mvColors()
    val context = LocalContext.current
    var step by remember { mutableIntStateOf(0) }
    var showAccessibilityDisclosure by remember { mutableStateOf(false) }

    val title = when (step) {
        0 -> "Your keyboard stays yours"
        1 -> "Two permissions, both explained"
        else -> "Bring your desktop along"
    }
    val body = when (step) {
        0 -> "mausVoice never becomes or replaces your keyboard. When you focus a text field, a small floating control appears beside it. Your keyboard keeps working exactly as it does today."
        1 -> "The microphone is used only while you record, and a visible notification shows when it is on. The accessibility service is used only to show the floating control and to insert text into the field you are editing. It does not read your keystrokes or other screen content."
        else -> "Pair with the mausVoice desktop app to sync history, dictionary, styles and chat, and to let the desktop ask this phone to start dictating. Pairing uses a PIN or QR code and pins the desktop certificate."
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.level0)
            .padding(horizontal = MvSpacing.xl, vertical = MvSpacing.xxl),
        verticalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.xl)) {
            Row(horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                repeat(3) { index ->
                    Box(
                        modifier = Modifier
                            .size(if (index == step) 22.dp else 7.dp)
                            .height(7.dp)
                            .clip(CircleShape)
                            .background(
                                if (index <= step) colors.textPrimary else colors.level3,
                            ),
                    )
                }
            }
            Text(
                text = "mausVoice",
                style = MaterialTheme.typography.labelLarge,
                color = colors.textSecondary,
            )
            Text(
                text = title,
                style = MaterialTheme.typography.displayLarge,
                color = colors.textPrimary,
            )
            Text(
                text = body,
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textSecondary,
            )
            if (step == 1) {
                Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                    PermissionLine(
                        title = "Microphone",
                        granted = viewModel.dictationPrefs.providerId.isNotBlank(),
                        body = "Only while recording",
                    )
                    PermissionLine(
                        title = "Accessibility service",
                        granted = viewModel.accessibilityEnabled(),
                        body = "Only for the floating control and insertion",
                    )
                }
            }
            if (step == 2) {
                Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                    Text(
                        "This step is optional. You can dictate without a desktop and pair later from Settings.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                    )
                    Text(
                        "Device name: ${viewModel.deviceName}",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                    )
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
            if (step == 1) {
                MvTextButton(
                    text = "Open accessibility settings",
                    onClick = { showAccessibilityDisclosure = true },
                )
            }
            MvPrimaryButton(
                text = if (step == 2) "Start using mausVoice" else "Continue",
                onClick = {
                    if (step == 2) {
                        viewModel.completeOnboarding()
                        onFinished()
                    } else {
                        step += 1
                    }
                },
            )
            if (step < 2) {
                MvTextButton(
                    text = "Skip setup",
                    onClick = {
                        viewModel.completeOnboarding()
                        onFinished()
                    },
                )
            }
            Spacer(modifier = Modifier.height(MvSpacing.xs))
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

@Composable
private fun PermissionLine(title: String, granted: Boolean, body: String) {
    val colors = mvColors()
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(7.dp)
                .clip(CircleShape)
                .background(if (granted) colors.textPrimary else colors.textDisabled),
        )
        Column {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = colors.textPrimary,
            )
            Text(
                text = body,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
            )
        }
    }
}
