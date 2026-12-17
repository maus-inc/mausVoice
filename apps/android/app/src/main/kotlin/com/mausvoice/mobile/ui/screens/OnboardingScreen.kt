package com.mausvoice.mobile.ui.screens

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Accessibility
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.DesktopWindows
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Keyboard
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.minimumInteractiveComponentSize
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.mausvoice.mobile.ui.components.MvAccessibilityDisclosureDialog
import com.mausvoice.mobile.ui.components.MvBrandLockup
import com.mausvoice.mobile.ui.components.MvBrandMark
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.components.rememberResumeTick
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

@Composable
fun OnboardingScreen(
    viewModel: AppViewModel,
    onFinished: () -> Unit,
    initialStep: Int = 0,
) {
    val colors = mvColors()
    val context = LocalContext.current
    var step by remember { mutableIntStateOf(initialStep) }
    var showAccessibilityDisclosure by remember { mutableStateOf(false) }
    val resumeTick = rememberResumeTick()
    var permissionTick by remember { mutableIntStateOf(0) }
    val microphoneGranted = remember(resumeTick, permissionTick) {
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
    }
    val accessibilityGranted = remember(resumeTick, permissionTick) {
        viewModel.accessibilityEnabled()
    }
    val microphoneRequest = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { permissionTick += 1 }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.level0),
        contentAlignment = Alignment.TopCenter,
    ) {
        val wide = maxWidth >= 600.dp
        Column(
            modifier = Modifier
                .widthIn(max = if (wide) 960.dp else 680.dp)
                .fillMaxWidth()
                .fillMaxHeight()
                .safeDrawingPadding()
                .padding(horizontal = MvSpacing.xl, vertical = MvSpacing.xl),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                MvBrandLockup(markSize = 28.dp)
                Column(
                    horizontalAlignment = Alignment.End,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    StepProgress(step = step)
                    Text(
                        text = "${step + 1} of 3",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.textSecondary,
                    )
                }
            }
            LazyColumn(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(top = MvSpacing.xl),
                verticalArrangement = Arrangement.Center,
            ) {
                item {
                    Crossfade(
                        targetState = step,
                        animationSpec = tween(durationMillis = 180),
                        label = "onboarding-step",
                    ) { current ->
                        OnboardingStepContent(
                            step = current,
                            wide = wide,
                            microphoneGranted = microphoneGranted,
                            accessibilityGranted = accessibilityGranted,
                            onRequestMicrophone = {
                                microphoneRequest.launch(Manifest.permission.RECORD_AUDIO)
                            },
                            onOpenAccessibility = { showAccessibilityDisclosure = true },
                        )
                    }
                }
            }

            Column(
                modifier = Modifier
                    .widthIn(max = 680.dp)
                    .fillMaxWidth()
                    .align(Alignment.CenterHorizontally)
                    .padding(top = MvSpacing.lg),
                verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
            ) {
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
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (step > 0) {
                        MvTextButton(text = "Back", onClick = { step -= 1 })
                    } else {
                        Spacer(modifier = Modifier.width(1.dp))
                    }
                    if (step < 2) {
                        MvTextButton(
                            text = "Set up later",
                            onClick = {
                                viewModel.completeOnboarding()
                                onFinished()
                            },
                        )
                    }
                }
            }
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
private fun OnboardingStepContent(
    step: Int,
    wide: Boolean,
    microphoneGranted: Boolean,
    accessibilityGranted: Boolean,
    onRequestMicrophone: () -> Unit,
    onOpenAccessibility: () -> Unit,
) {
    val colors = mvColors()
    if (wide) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(MvSpacing.xxl),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier.weight(0.9f),
                verticalArrangement = Arrangement.spacedBy(MvSpacing.lg),
            ) {
                Text(
                    text = titleFor(step),
                    style = MaterialTheme.typography.displayMedium,
                    color = colors.textPrimary,
                )
                Text(
                    text = bodyFor(step),
                    style = MaterialTheme.typography.bodyLarge,
                    color = colors.textSecondary,
                )
            }
            Column(
                modifier = Modifier.weight(1.1f),
                verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
            ) {
                OnboardingVisual(
                    step = step,
                    microphoneGranted = microphoneGranted,
                    accessibilityGranted = accessibilityGranted,
                    onRequestMicrophone = onRequestMicrophone,
                    onOpenAccessibility = onOpenAccessibility,
                )
            }
        }
    } else {
        Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.lg)) {
            Text(
                text = titleFor(step),
                style = MaterialTheme.typography.displayMedium,
                color = colors.textPrimary,
            )
            Text(
                text = bodyFor(step),
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textSecondary,
            )
            OnboardingVisual(
                step = step,
                microphoneGranted = microphoneGranted,
                accessibilityGranted = accessibilityGranted,
                onRequestMicrophone = onRequestMicrophone,
                onOpenAccessibility = onOpenAccessibility,
            )
        }
    }
}

@Composable
private fun OnboardingVisual(
    step: Int,
    microphoneGranted: Boolean,
    accessibilityGranted: Boolean,
    onRequestMicrophone: () -> Unit,
    onOpenAccessibility: () -> Unit,
) {
    when (step) {
        0 -> Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.md)) {
            KeyboardDiagram()
            MvGroup {
                OnboardingFact(
                    icon = Icons.Outlined.Keyboard,
                    title = "Works with your keyboard",
                    body = "Gboard, Samsung Keyboard, SwiftKey and others.",
                )
                OnboardingFact(
                    icon = Icons.Outlined.Lock,
                    title = "No hidden microphone",
                    body = "A take starts only when you tap. Incognito stays out of history and sync.",
                )
            }
        }
        1 -> PermissionsPanel(
            microphoneGranted = microphoneGranted,
            accessibilityGranted = accessibilityGranted,
            onRequestMicrophone = onRequestMicrophone,
            onOpenAccessibility = onOpenAccessibility,
        )
        else -> Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.md)) {
            DesktopDiagram()
            MvGroup {
                OnboardingFact(
                    icon = Icons.Outlined.Mic,
                    title = "Dictate from either device",
                    body = "The desktop can ask this phone to listen, and this phone can start desktop dictation.",
                )
                OnboardingFact(
                    icon = Icons.Outlined.History,
                    title = "One shared history",
                    body = "Transcripts, dictionary and styles stay together on both devices.",
                )
            }
        }
    }
}

@Composable
private fun StepProgress(step: Int) {
    val colors = mvColors()
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        repeat(3) { index ->
            Box(
                modifier = Modifier
                    .width(if (index == step) 22.dp else 8.dp)
                    .height(4.dp)
                    .clip(CircleShape)
                    .background(if (index <= step) colors.textPrimary else colors.level3),
            )
        }
    }
}

@Composable
private fun KeyboardDiagram() {
    val colors = mvColors()
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = colors.level1,
        shape = MaterialTheme.shapes.large,
        border = BorderStroke(1.dp, colors.hairline),
    ) {
        Column(
            modifier = Modifier.padding(MvSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    modifier = Modifier.weight(1f).height(44.dp),
                    color = colors.level2,
                    shape = MaterialTheme.shapes.small,
                ) {
                    Column(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth(0.72f)
                                .height(4.dp)
                                .clip(CircleShape)
                                .background(colors.textDisabled),
                        )
                        Box(
                            modifier = Modifier
                                .fillMaxWidth(0.48f)
                                .height(4.dp)
                                .clip(CircleShape)
                                .background(colors.textDisabled),
                        )
                    }
                }
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    MvBrandMark(size = 40.dp)
                    Text(
                        text = "Control",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.textSecondary,
                    )
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                repeat(2) { row ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        repeat(8) {
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .height(22.dp)
                                    .clip(RoundedCornerShape(5.dp))
                                    .background(colors.level2),
                            )
                        }
                    }
                }
            }
            Text(
                text = "Your installed keyboard",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textSecondary,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun OnboardingFact(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    body: String,
) {
    val colors = mvColors()
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = MvSpacing.lg, vertical = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = colors.textSecondary,
            modifier = Modifier.size(20.dp),
        )
        Column {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textPrimary,
                fontWeight = FontWeight.Medium,
            )
            Text(
                text = body,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
            )
        }
    }
}

@Composable
private fun PermissionsPanel(
    microphoneGranted: Boolean,
    accessibilityGranted: Boolean,
    onRequestMicrophone: () -> Unit,
    onOpenAccessibility: () -> Unit,
) {
    MvGroup {
        PermissionLine(
            title = "Microphone",
            body = "Only while you record",
            granted = microphoneGranted,
            icon = Icons.Outlined.Mic,
            onClick = onRequestMicrophone,
        )
        PermissionLine(
            title = "Accessibility service",
            body = "Only for the floating control and insertion",
            granted = accessibilityGranted,
            icon = Icons.Outlined.Accessibility,
            onClick = onOpenAccessibility,
        )
    }
}

@Composable
private fun DesktopDiagram() {
    val colors = mvColors()
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = colors.level1,
        shape = MaterialTheme.shapes.large,
        border = BorderStroke(1.dp, colors.hairline),
    ) {
        Column(
            modifier = Modifier.padding(MvSpacing.xl),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(MvSpacing.lg),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                DeviceMark(icon = Icons.Outlined.PhoneAndroid, label = "This phone")
                Icon(
                    imageVector = Icons.Outlined.Link,
                    contentDescription = null,
                    tint = colors.textSecondary,
                    modifier = Modifier.size(18.dp),
                )
                DeviceMark(icon = Icons.Outlined.DesktopWindows, label = "Desktop")
            }
            Text(
                text = "Pair now, or later from the Desktop tab.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textPrimary,
                textAlign = TextAlign.Center,
            )
            Text(
                text = "Pinned certificate, per-device credential, local network only.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun DeviceMark(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String) {
    val colors = mvColors()
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(MvSpacing.xs),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = colors.textPrimary,
            modifier = Modifier.size(28.dp),
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = colors.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun PermissionLine(
    title: String,
    granted: Boolean,
    body: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    onClick: () -> Unit,
) {
    val colors = mvColors()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .minimumInteractiveComponentSize()
            .clickable(enabled = !granted, role = Role.Button, onClick = onClick)
            .padding(horizontal = MvSpacing.lg, vertical = MvSpacing.md),
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = colors.textSecondary,
            modifier = Modifier.size(22.dp),
        )
        Column(modifier = Modifier.weight(1f)) {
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
        if (granted) {
            Icon(
                imageVector = Icons.Outlined.CheckCircle,
                contentDescription = "Allowed",
                tint = colors.textPrimary,
                modifier = Modifier.size(20.dp),
            )
        } else {
            Text(
                text = "Required",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textSecondary,
            )
        }
    }
}

private fun titleFor(step: Int): String = when (step) {
    0 -> "Your keyboard stays yours."
    1 -> "Two permissions, one purpose each."
    else -> "Bring your desktop along."
}

private fun bodyFor(step: Int): String = when (step) {
    0 -> "mausVoice adds a floating control beside the field you are editing. It never becomes your keyboard or changes your input method."
    1 -> "The microphone runs only while you record. The accessibility service only finds the focused field and inserts the text you approve."
    else -> "Pair once to sync history, dictionary and styles, and to let the desktop ask this phone to dictate."
}
