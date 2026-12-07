package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mausvoice.mobile.link.LinkConnection
import com.mausvoice.mobile.ui.components.MvCard
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSectionLabel
import com.mausvoice.mobile.ui.components.MvToggleRow
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

private data class SyncGroupInfo(val id: String, val label: String, val detail: String)

private val syncGroups = listOf(
    SyncGroupInfo("profile", "Profile", "Portable profile metadata only, never machine state."),
    SyncGroupInfo("preferences", "Preferences", "Language, style selection and review settings."),
    SyncGroupInfo("providers", "Provider metadata", "Base URL and model names. API keys never sync."),
    SyncGroupInfo("styles", "Styles", "Writing prompts and preset names."),
    SyncGroupInfo("dictionary", "Dictionary", "Spoken terms and preferred spellings."),
    SyncGroupInfo("replacements", "Replacements", "Text replacements applied after transcription."),
    SyncGroupInfo("history", "History", "Durable transcript records, not in-flight audio."),
    SyncGroupInfo("chat", "Chat", "Durable chat messages and agent turns."),
    SyncGroupInfo("usage", "Usage", "Derived counts keyed by record id, so imports cannot double count."),
    SyncGroupInfo("targets", "App targets", "Android package IDs mapped to desktop bundle and process IDs."),
    SyncGroupInfo("agent", "Agent", "Agent settings and durable conversation records."),
)

@Composable
fun SyncScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val status by viewModel.linkStatus.collectAsStateWithLifecycle()
    val connected = status.connection is LinkConnection.Connected

    MvScreen(
        title = "Sync",
        subtitle = "Bidirectional, offline first and idempotent",
        onBack = onBack,
    ) {
        MvGroup {
            MvToggleRow(
                title = "Sync with the desktop",
                subtitle = if (viewModel.syncEnabled) {
                    "Changes queue locally and flush when the link is live."
                } else {
                    "Everything stays on this phone."
                },
                checked = viewModel.syncEnabled,
                onCheckedChange = { viewModel.updateSyncEnabled(it) },
            )
        }

        MvCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text(
                        "Connection",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                    )
                    Text(
                        text = when (val connection = status.connection) {
                            is LinkConnection.Connected -> "Live"
                            is LinkConnection.Connecting -> "Connecting"
                            is LinkConnection.Failed -> "Offline"
                            is LinkConnection.Disconnected -> "Not connected"
                        },
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Medium,
                        color = colors.textPrimary,
                    )
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(
                        "Pending",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                    )
                    Text(
                        "${status.pendingChanges}",
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.textPrimary,
                    )
                }
            }
            if (status.lastSyncAt != null) {
                Text(
                    text = "Last sync ${status.lastSyncAt}",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                    modifier = Modifier.padding(top = MvSpacing.sm),
                )
            }
        }

        MvSectionLabel("Groups")
        MvGroup {
            syncGroups.forEachIndexed { index, group ->
                if (index > 0) MvDivider()
                MvToggleRow(
                    title = group.label,
                    subtitle = group.detail,
                    checked = group.id in viewModel.syncGroups,
                    enabled = viewModel.syncEnabled,
                    onCheckedChange = { viewModel.setSyncGroup(group.id, it) },
                )
            }
        }

        MvPrimaryButton(
            text = if (connected) "Sync now" else "Connect to sync",
            enabled = connected && viewModel.syncEnabled,
            onClick = { viewModel.syncNow() },
        )

        MvInlineNote("Live dictation grants, in-flight audio and machine state never sync. A phone and desktop can both edit the same record; the newer edit wins by stored timestamp and device id, and a deletion wins an exact tie.")
        MvInlineNote("Usage is derived from synced history rather than added twice. Every record carries an origin id and sequence, so replaying a batch is a no-op.")
    }
}
