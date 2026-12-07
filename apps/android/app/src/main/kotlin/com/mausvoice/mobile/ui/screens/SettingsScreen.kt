package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Book
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Storage
import androidx.compose.material.icons.outlined.Style
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.ui.components.MvCard
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSectionLabel
import com.mausvoice.mobile.ui.components.MvSettingsRow
import com.mausvoice.mobile.ui.components.MvToggleRow
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel
import kotlin.math.roundToInt

@Composable
fun SettingsScreen(
    viewModel: AppViewModel,
    onNavigate: (String) -> Unit,
) {
    val colors = mvColors()
    var showClearHistory by remember { mutableStateOf(false) }
    val dictation = viewModel.dictationPrefs
    val overlay = viewModel.overlayPrefs

    MvScreen(title = "Settings", subtitle = "Dictation, desktop and privacy") {
        Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
            MvSectionLabel("Dictation")
            MvGroup {
                MvSettingsRow(
                    title = "Provider and model",
                    subtitle = "${dictation.providerId} · ${dictation.transcriptionModel}",
                    icon = Icons.Outlined.Mic,
                    onClick = { onNavigate("provider") },
                )
                MvDivider()
                MvSettingsRow(
                    title = "Writing styles",
                    subtitle = if (dictation.stylePrompt.isBlank()) {
                        "No style prompt yet"
                    } else {
                        "A style prompt is active"
                    },
                    icon = Icons.Outlined.Style,
                    onClick = { onNavigate("styles") },
                )
                MvDivider()
                MvSettingsRow(
                    title = "Personal dictionary",
                    subtitle = "${viewModel.dictionaryCount()} entries",
                    icon = Icons.Outlined.Book,
                    onClick = { onNavigate("dictionary") },
                )
                MvDivider()
                MvSettingsRow(
                    title = "Chat companion",
                    subtitle = "Ask your provider with synced chat history",
                    icon = Icons.AutoMirrored.Outlined.Chat,
                    onClick = { onNavigate("chat") },
                )
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
            MvSectionLabel("Floating control")
            MvGroup {
                MvToggleRow(
                    title = "Show the floating control",
                    subtitle = "Appears only beside an editable field, never over your keyboard",
                    checked = overlay.enabled,
                    onCheckedChange = {
                        viewModel.saveOverlay(overlay.copy(enabled = it))
                    },
                    icon = Icons.Outlined.Tune,
                )
                MvDivider()
                Column(modifier = Modifier.padding(horizontal = MvSpacing.lg, vertical = MvSpacing.sm)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text("Size", style = MaterialTheme.typography.bodyLarge, color = colors.textPrimary)
                        Text(
                            "${overlay.sizeDp} dp",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary,
                        )
                    }
                    Slider(
                        value = overlay.sizeDp.toFloat(),
                        onValueChange = {
                            viewModel.saveOverlay(overlay.copy(sizeDp = it.roundToInt()))
                        },
                        valueRange = 44f..72f,
                        steps = 6,
                        colors = SliderDefaults.colors(
                            thumbColor = colors.textPrimary,
                            activeTrackColor = colors.accent,
                            inactiveTrackColor = colors.level3,
                        ),
                    )
                }
                MvDivider()
                Column(modifier = Modifier.padding(horizontal = MvSpacing.lg, vertical = MvSpacing.sm)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text("Opacity", style = MaterialTheme.typography.bodyLarge, color = colors.textPrimary)
                        Text(
                            "${(overlay.opacity * 100).roundToInt()}%",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary,
                        )
                    }
                    Slider(
                        value = overlay.opacity,
                        onValueChange = {
                            viewModel.saveOverlay(overlay.copy(opacity = it))
                        },
                        valueRange = 0.4f..1f,
                        colors = SliderDefaults.colors(
                            thumbColor = colors.textPrimary,
                            activeTrackColor = colors.accent,
                            inactiveTrackColor = colors.level3,
                        ),
                    )
                }
                MvDivider()
                MvToggleRow(
                    title = "Idle dot",
                    subtitle = "A small mark when the control is resting",
                    checked = overlay.idleDotEnabled,
                    onCheckedChange = {
                        viewModel.saveOverlay(overlay.copy(idleDotEnabled = it))
                    },
                )
                MvToggleRow(
                    title = "Hide when the keyboard closes",
                    subtitle = "Keeps the control out of the way for hardware keyboards",
                    checked = overlay.hideWhenKeyboardClosed,
                    onCheckedChange = {
                        viewModel.saveOverlay(overlay.copy(hideWhenKeyboardClosed = it))
                    },
                )
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
            MvSectionLabel("Desktop")
            MvGroup {
                MvSettingsRow(
                    title = "Desktop link",
                    subtitle = "Pair, inspect the certificate and revoke",
                    icon = Icons.Outlined.Link,
                    onClick = { onNavigate("link") },
                )
                MvDivider()
                MvSettingsRow(
                    title = "Sync",
                    subtitle = "History, dictionary, styles, chat and usage",
                    icon = Icons.Outlined.Sync,
                    onClick = { onNavigate("sync") },
                )
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
            MvSectionLabel("Privacy and data")
            MvGroup {
                MvToggleRow(
                    title = "Incognito",
                    subtitle = "Do not store or sync new transcripts",
                    checked = dictation.incognito,
                    onCheckedChange = {
                        viewModel.saveDictation(dictation.copy(incognito = it))
                    },
                    icon = Icons.Outlined.Lock,
                )
                MvDivider()
                MvToggleRow(
                    title = "Review before insert",
                    subtitle = "Show the transcript first and insert when you confirm",
                    checked = dictation.reviewBeforeInsert,
                    onCheckedChange = {
                        viewModel.saveDictation(dictation.copy(reviewBeforeInsert = it))
                    },
                )
                MvDivider()
                MvSettingsRow(
                    title = "Clear transcript history",
                    subtitle = "${viewModel.historyCount()} entries on this phone",
                    icon = Icons.Outlined.Delete,
                    destructive = true,
                    onClick = { showClearHistory = true },
                )
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
            MvSectionLabel("App")
            MvGroup {
                MvSettingsRow(
                    title = "Permissions",
                    subtitle = "Microphone, accessibility, overlays and battery",
                    icon = Icons.Outlined.Settings,
                    onClick = { onNavigate("permissions") },
                )
                MvDivider()
                MvSettingsRow(
                    title = "Diagnostics and storage",
                    subtitle = "Device identity, local data and connection state",
                    icon = Icons.Outlined.Storage,
                    onClick = { onNavigate("diagnostics") },
                )
            }
        }

        MvCard {
            Row(horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                Text(
                    "mausVoice for Android",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Medium,
                    color = colors.textPrimary,
                )
            }
            Text(
                "Version 0.1.0. Your keyboard stays yours: this app never becomes a system keyboard.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
            )
        }
    }

    if (showClearHistory) {
        AlertDialog(
            onDismissRequest = { showClearHistory = false },
            title = { Text("Clear transcript history?") },
            text = {
                Text("This removes stored transcripts on this phone. Synced history on the desktop is not deleted by this action.")
            },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.clearHistory()
                    showClearHistory = false
                }) {
                    Text("Clear", color = colors.destructive)
                }
            },
            dismissButton = {
                TextButton(onClick = { showClearHistory = false }) { Text("Cancel") }
            },
            containerColor = colors.level1,
            titleContentColor = colors.textPrimary,
            textContentColor = colors.textSecondary,
        )
    }
}
