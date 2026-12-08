package com.mausvoice.mobile.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Keyboard
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.RadioButtonUnchecked
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mausvoice.mobile.core.DictationState
import com.mausvoice.mobile.dictation.DictationBus
import com.mausvoice.mobile.dictation.DictationSnapshot
import com.mausvoice.mobile.service.DictationService
import com.mausvoice.mobile.link.LinkConnection
import com.mausvoice.mobile.ui.components.MvCard
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvScaffold
import com.mausvoice.mobile.ui.components.MvSectionLabel
import com.mausvoice.mobile.ui.components.MvSettingsRow
import com.mausvoice.mobile.ui.components.MvStatusPill
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

@Composable
fun HomeScreen(
    viewModel: AppViewModel,
    onStartDictation: () -> Unit,
    onStopDictation: () -> Unit,
    onOpenHistory: () -> Unit,
    onOpenLink: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenPermissions: () -> Unit,
) {
    val colors = mvColors()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val snapshot by viewModel.dictation.collectAsStateWithLifecycle()
    val link by viewModel.linkStatus.collectAsStateWithLifecycle()
    val recording = snapshot.state is DictationState.Recording
    val busy = snapshot.state is DictationState.Transcribing ||
        snapshot.state is DictationState.PostProcessing ||
        snapshot.state is DictationState.Inserting

    val microphoneGranted = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.RECORD_AUDIO,
    ) == PackageManager.PERMISSION_GRANTED
    val accessibilityGranted = viewModel.accessibilityEnabled()
    val providerReady = viewModel.apiKey(viewModel.dictationPrefs.providerId).isNotBlank()

    MvScaffold(
        title = "mausVoice",
        subtitle = "Your desktop voice, on your phone.",
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = MvSpacing.lg)
                .padding(bottom = MvSpacing.xl),
            verticalArrangement = Arrangement.spacedBy(MvSpacing.lg),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                MvStatusPill(
                    text = when (val connection = link.connection) {
                        is LinkConnection.Connected -> "Desktop linked"
                        is LinkConnection.Connecting -> "Connecting"
                        is LinkConnection.Failed -> "Desktop offline"
                        is LinkConnection.Disconnected -> "Desktop not linked"
                    },
                    active = link.connection is LinkConnection.Connected,
                )
                Text(
                    text = viewModel.deviceName,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                    modifier = Modifier.weight(1f).padding(start = MvSpacing.sm),
                    textAlign = TextAlign.End,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(MaterialTheme.shapes.medium)
                    .background(colors.level1)
                    .padding(vertical = MvSpacing.xl, horizontal = MvSpacing.lg),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
            ) {
                Text(
                    text = statusTitle(snapshot.state),
                    style = MaterialTheme.typography.headlineMedium,
                    color = colors.textPrimary,
                    textAlign = TextAlign.Center,
                )
                Text(
                    text = statusBody(snapshot.state),
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary,
                    textAlign = TextAlign.Center,
                )
                Spacer(modifier = Modifier.height(MvSpacing.sm))
                Box(
                    modifier = Modifier
                        .size(104.dp)
                        .clip(CircleShape)
                        .background(MaterialTheme.colorScheme.primary)
                        .clickable(
                            role = Role.Button,
                            enabled = !busy,
                            onClick = {
                                if (recording) onStopDictation() else onStartDictation()
                            },
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = if (recording) Icons.Outlined.Stop else Icons.Outlined.Mic,
                        contentDescription = if (recording) {
                            "Stop dictation"
                        } else {
                            "Start dictation"
                        },
                        tint = MaterialTheme.colorScheme.onPrimary,
                        modifier = Modifier.size(40.dp),
                    )
                }
                Text(
                    text = if (recording) "Tap to stop" else "Tap to dictate",
                    style = MaterialTheme.typography.labelLarge,
                    color = colors.textSecondary,
                )
                if (snapshot.errorMessage != null) {
                    MvInlineNote(snapshot.errorMessage ?: "")
                } else if (snapshot.notice != null) {
                    MvInlineNote(snapshot.notice ?: "")
                }
            }

            val transcript = snapshot.finalText
                ?: viewModel.history.firstOrNull()?.text
            if (snapshot.awaitingReview && snapshot.finalText != null) {
                val pending = snapshot.finalText ?: ""
                MvCard {
                    Text(
                        text = "Review before insert",
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.textPrimary,
                    )
                    Text(
                        text = pending,
                        style = MaterialTheme.typography.bodyLarge,
                        color = colors.textPrimary,
                    )
                    Spacer(modifier = Modifier.height(MvSpacing.sm))
                    MvPrimaryButton(
                        text = "Insert into the field",
                        onClick = {
                            val delivered = DictationBus.deliverTranscript?.invoke(pending) == true
                            if (!delivered) {
                                clipboard.setText(AnnotatedString(pending))
                            }
                            DictationService.clearReviewNotification(context)
                            DictationBus.publish(
                                snapshot.copy(
                                    awaitingReview = false,
                                    notice = if (delivered) {
                                        "Inserted into the focused field."
                                    } else {
                                        "Copied to the clipboard. Paste it where you need it."
                                    },
                                ),
                            )
                        },
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        MvTextButton(
                            text = "Copy",
                            onClick = {
                                clipboard.setText(AnnotatedString(pending))
                                DictationService.clearReviewNotification(context)
                                DictationBus.publish(
                                    snapshot.copy(
                                        awaitingReview = false,
                                        notice = "Copied to the clipboard.",
                                    ),
                                )
                            },
                        )
                        MvTextButton(
                            text = "Discard",
                            onClick = {
                                DictationService.clearReviewNotification(context)
                                DictationBus.publish(DictationSnapshot())
                            },
                        )
                    }
                }
            }
            if (transcript != null) {
                Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        MvSectionLabel("Last transcript")
                        Row(
                            modifier = Modifier
                                .clip(MaterialTheme.shapes.small)
                                .clickable(role = Role.Button) {
                                    clipboard.setText(AnnotatedString(transcript))
                                }
                                .padding(horizontal = MvSpacing.sm, vertical = MvSpacing.xs),
                            horizontalArrangement = Arrangement.spacedBy(MvSpacing.xs),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.ContentCopy,
                                contentDescription = null,
                                tint = colors.textSecondary,
                                modifier = Modifier.size(16.dp),
                            )
                            Text(
                                "Copy",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.textSecondary,
                            )
                        }
                    }
                    MvCard {
                        Text(
                            text = transcript,
                            style = MaterialTheme.typography.bodyLarge,
                            color = colors.textPrimary,
                        )
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                MvSectionLabel("Setup")
                Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                    SetupRow(
                        title = "Microphone",
                        body = if (microphoneGranted) {
                            "Ready. Recording runs in a visible foreground service."
                        } else {
                            "mausVoice needs the microphone only while you record."
                        },
                        ready = microphoneGranted,
                        action = if (microphoneGranted) null else "Open permissions",
                        onAction = onOpenPermissions,
                    )
                    SetupRow(
                        title = "Floating control",
                        body = if (accessibilityGranted) {
                            "Active above supported text fields. Your keyboard is untouched."
                        } else {
                            "Turn on the mausVoice field helper so the control can appear."
                        },
                        ready = accessibilityGranted,
                        action = if (accessibilityGranted) null else "Open permissions",
                        onAction = onOpenPermissions,
                    )
                    SetupRow(
                        title = "Provider",
                        body = if (providerReady) {
                            "${viewModel.dictationPrefs.providerId} is configured."
                        } else {
                            "Add an API key so dictation can transcribe."
                        },
                        ready = providerReady,
                        action = if (providerReady) null else "Open settings",
                        onAction = onOpenSettings,
                    )
                }
            }

            MvCard {
                Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.xs)) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Keyboard,
                            contentDescription = null,
                            tint = colors.textSecondary,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            "Your keyboard stays yours",
                            style = MaterialTheme.typography.titleMedium,
                            color = colors.textPrimary,
                        )
                    }
                    Text(
                        "mausVoice never becomes or replaces your keyboard. The floating control sits beside the field you are editing, and you can drag it anywhere.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                    )
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                MvSectionLabel("Go to")
                Column {
                    MvSettingsRow(
                        title = "History",
                        subtitle = "${viewModel.historyCount()} transcripts stored on this phone",
                        icon = Icons.Outlined.History,
                        onClick = onOpenHistory,
                    )
                    MvSettingsRow(
                        title = "Desktop link",
                        subtitle = "Pair, sync and remote control",
                        icon = Icons.Outlined.Link,
                        onClick = onOpenLink,
                    )
                    MvSettingsRow(
                        title = "Settings",
                        subtitle = "Providers, styles and privacy",
                        icon = Icons.Outlined.Settings,
                        onClick = onOpenSettings,
                    )
                }
            }

            if (!microphoneGranted || !accessibilityGranted) {
                MvPrimaryButton(
                    text = "Finish setup",
                    onClick = onOpenPermissions,
                )
            }
        }
    }
}

@Composable
private fun SetupRow(
    title: String,
    body: String,
    ready: Boolean,
    action: String?,
    onAction: () -> Unit,
) {
    val colors = mvColors()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(colors.level1)
            .padding(MvSpacing.lg),
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(
            imageVector = if (ready) Icons.Outlined.CheckCircle else Icons.Outlined.RadioButtonUnchecked,
            contentDescription = null,
            tint = if (ready) colors.textPrimary else colors.textDisabled,
            modifier = Modifier.size(20.dp).padding(top = 2.dp),
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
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
            if (action != null) {
                Text(
                    text = action,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.textPrimary,
                    modifier = Modifier
                        .padding(top = MvSpacing.xs)
                        .clip(MaterialTheme.shapes.extraSmall)
                        .clickable(role = Role.Button, onClick = onAction)
                        .padding(vertical = 2.dp),
                )
            }
        }
    }
}

private fun statusTitle(state: DictationState): String = when (state) {
    is DictationState.Idle -> "Ready when you are"
    is DictationState.Recording -> "Listening"
    is DictationState.Transcribing -> "Transcribing"
    is DictationState.PostProcessing -> "Applying your style"
    is DictationState.Inserting -> "Inserting"
    is DictationState.Done -> "Done"
    is DictationState.Cancelled -> "Cancelled"
    is DictationState.Error -> "Something needs attention"
}

private fun statusBody(state: DictationState): String = when (state) {
    is DictationState.Idle -> "Tap the microphone, speak, then tap to stop."
    is DictationState.Recording -> "Speak naturally. Tap the stop button when you are finished."
    is DictationState.Transcribing -> "Sending the take to your configured provider."
    is DictationState.PostProcessing -> "Rewriting the transcript with your style prompt."
    is DictationState.Inserting -> "Placing the text in the field you were editing."
    is DictationState.Done -> "The transcript is in your history and, when a field was active, inserted."
    is DictationState.Cancelled -> "Nothing was inserted. Your recording was discarded."
    is DictationState.Error -> "The last take did not complete. Check the provider and permissions."
}
