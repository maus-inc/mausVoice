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
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private data class SyncGroupInfo(val id: String, val label: String, val detail: String)

private val syncGroups = listOf(
    SyncGroupInfo("dictionary", "Dictionary", "Spoken terms and preferred spellings."),
    SyncGroupInfo("replacements", "Replacements", "Text replacements applied after transcription."),
    SyncGroupInfo("chat", "Chat", "Assistant messages. This group stays off until you enable it."),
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

        MvInlineNote("Dictionary and replacements work in both directions. Chat is opt-in and reaches the desktop sync store, but desktop chat does not open it yet. Profile, providers, styles, history, usage, targets and agent records stay on the desktop.")
        MvInlineNote("A phone and desktop can both edit the same record. The newer edit wins by stored timestamp and device id, and a deletion wins an exact tie. Every record carries an origin id and sequence, so replaying a batch is a no-op.")
    }
}

private val syncTimeFormatter = DateTimeFormatter.ofPattern("MMM d, HH:mm")
    .withZone(ZoneId.systemDefault())

private fun syncTime(value: String): String = runCatching {
    syncTimeFormatter.format(Instant.parse(value))
}.getOrDefault(value)
