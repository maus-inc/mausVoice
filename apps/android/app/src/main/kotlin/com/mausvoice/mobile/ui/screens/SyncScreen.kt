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
import com.mausvoice.mobile.ui.components.MvSection
import com.mausvoice.mobile.ui.components.MvToggleRow
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private data class SyncGroupInfo(val id: String, val label: String, val detail: String)

private val syncGroups = listOf(
    SyncGroupInfo("profile", "Profile", "Name, bio, company, title and selected style."),
    SyncGroupInfo("preferences", "Preferences", "Language, incognito and review settings."),
    SyncGroupInfo("providers", "Providers", "Read-only names, models and endpoints from the desktop. Keys stay local."),
    SyncGroupInfo("styles", "Styles", "Writing style names and prompt templates."),
    SyncGroupInfo("dictionary", "Dictionary", "Spoken terms and preferred spellings."),
    SyncGroupInfo("replacements", "Replacements", "Text replacements applied after transcription."),
    SyncGroupInfo("history", "History", "Transcript text and timestamps. Incognito takes never sync."),
    SyncGroupInfo("chat", "Chat", "Chat messages grouped by conversation."),
    SyncGroupInfo("usage", "Usage", "Word counts keyed by stable event ids."),
    SyncGroupInfo("targets", "Desktop apps", "Read-only app names from the desktop. The phone cannot target them."),
    SyncGroupInfo("agent", "Agent", "Read-only agent mode and iteration limits from the desktop. Tool permissions stay local."),
)

@Composable
fun SyncScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val status by viewModel.linkStatus.collectAsStateWithLifecycle()
    val connected = status.connection is LinkConnection.Connected

    MvScreen(
        title = "Sync",
        subtitle = "Offline first for the groups below",
        onBack = onBack,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.md)) {
            MvGroup {
                MvToggleRow(
                    title = "Sync with the desktop",
                    subtitle = if (viewModel.syncEnabled) {
                        "Changes queue locally and flush when the link is live."
                    } else {
                        "Data sync is off. The desktop link stays connected for remote control."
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
                val lastSyncAt = status.lastSyncAt
                if (lastSyncAt != null) {
                    Text(
                        text = "Last sync ${syncTime(lastSyncAt)}",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        modifier = Modifier.padding(top = MvSpacing.sm),
                    )
                }
                if (status.lastRejected > 0) {
                    Text(
                        text = "${status.lastRejected} records were rejected. They stay queued on this phone.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.destructive,
                        modifier = Modifier.padding(top = MvSpacing.sm),
                    )
                }
                status.lastError?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.destructive,
                        modifier = Modifier.padding(top = MvSpacing.sm),
                    )
                }
            }
        }

        MvSection("Groups") {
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
        }

        MvPrimaryButton(
            text = if (connected) "Sync now" else "Connect to sync",
            enabled = connected && viewModel.syncEnabled,
            onClick = { viewModel.syncNow() },
        )

        MvInlineNote("Profile, preferences, styles, dictionary, replacements, history, chat and usage sync both ways. Providers, desktop apps and agent settings are read-only on the phone. Provider keys, tool permissions and remote-control consent stay on the device that owns them.")
        MvInlineNote("If the phone and the desktop edit the same record, the newest edit wins and a deletion breaks a tie. Replaying a sync does not duplicate records.")
    }
}

private val syncTimeFormatter = DateTimeFormatter.ofPattern("MMM d, HH:mm")
    .withZone(ZoneId.systemDefault())

private fun syncTime(value: String): String = runCatching {
    syncTimeFormatter.format(Instant.parse(value))
}.getOrDefault(value)
