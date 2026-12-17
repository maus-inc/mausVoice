package com.mausvoice.mobile.ui.screens

import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mausvoice.mobile.link.LinkConnection
import com.mausvoice.mobile.ui.components.MvCard
import com.mausvoice.mobile.ui.components.MvDetailRow
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSection
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

@Composable
fun DiagnosticsScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val context = LocalContext.current
    val status by viewModel.linkStatus.collectAsStateWithLifecycle()

    MvScreen(
        title = "Diagnostics",
        subtitle = "What this phone stores and how it is connected",
        onBack = onBack,
    ) {
        MvSection("Device") {
            MvGroup {
                Column(
                    modifier = Modifier.padding(MvSpacing.lg),
                    verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                ) {
                    MvDetailRow("Name", viewModel.deviceName)
                    MvDetailRow("Device id", viewModel.deviceId)
                    MvDetailRow("Platform", "android")
                    MvDetailRow("App version", "0.1.0")
                }
            }
        }

        MvSection("Desktop link") {
            MvGroup {
                Column(
                    modifier = Modifier.padding(MvSpacing.lg),
                    verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                ) {
                    MvDetailRow(
                        "Connection",
                        when (val connection = status.connection) {
                            is LinkConnection.Connected -> "Connected"
                            is LinkConnection.Connecting -> "Connecting"
                            is LinkConnection.Failed -> connection.message
                            is LinkConnection.Disconnected -> "Not connected"
                        },
                    )
                    MvDetailRow("Desktop", status.pairing?.deviceName ?: "None")
                    MvDetailRow(
                        "Host",
                        status.pairing?.let { "${it.host}:${it.port}" } ?: "None",
                    )
                    MvDetailRow(
                        "Certificate pin",
                        status.pairing?.tlsFingerprintSha256
                            ?.chunked(4)?.take(4)?.joinToString(" ")
                            ?: "None",
                    )
                    MvDetailRow("Pending changes", status.pendingChanges.toString())
                    MvDetailRow("Last sync", status.lastSyncAt ?: "Never")
                }
            }
        }

        MvSection("Local data") {
            MvGroup {
                Column(
                    modifier = Modifier.padding(MvSpacing.lg),
                    verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                ) {
                    MvDetailRow("Transcripts", viewModel.historyCount().toString())
                    MvDetailRow("Dictionary entries", viewModel.dictionaryCount().toString())
                    MvDetailRow("Replacement rules", viewModel.replacementCount().toString())
                    MvDetailRow("Chat messages", viewModel.chatCount().toString())
                    MvDetailRow("Styles", viewModel.styleCount().toString())
                    MvDetailRow("Provider records", viewModel.providerProfileCount().toString())
                    MvDetailRow("Desktop app names", viewModel.targetCount().toString())
                    MvDetailRow("Words recorded", viewModel.usageWordCount().toString())
                    MvDetailRow("Sync records", viewModel.syncRecordCount().toString())
                }
            }
        }

        MvPrimaryButton(
            text = "Share diagnostics",
            onClick = {
                val summary = buildString {
                    appendLine("mausVoice diagnostics")
                    appendLine("Device: ${viewModel.deviceName} (${viewModel.deviceId})")
                    appendLine("Platform: android, app 0.1.0")
                    appendLine("Link: ${status.connection::class.simpleName}")
                    appendLine("Desktop: ${status.pairing?.deviceName ?: "none"}")
                    appendLine("Pending changes: ${status.pendingChanges}")
                    appendLine("Transcripts: ${viewModel.historyCount()}")
                    appendLine("Dictionary: ${viewModel.dictionaryCount()}")
                    appendLine("Chat messages: ${viewModel.chatCount()}")
                    appendLine("Styles: ${viewModel.styleCount()}")
                    appendLine("Provider records: ${viewModel.providerProfileCount()}")
                    appendLine("Desktop app names: ${viewModel.targetCount()}")
                    appendLine("Words recorded: ${viewModel.usageWordCount()}")
                    appendLine("Sync records: ${viewModel.syncRecordCount()}")
                }
                val send = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, summary)
                }
                context.startActivity(
                    Intent.createChooser(send, "Share diagnostics")
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            },
        )

        MvTextButton(text = "Clear chat history", onClick = { viewModel.clearChat() })

        MvCard {
            Text(
                "No telemetry",
                style = MaterialTheme.typography.titleMedium,
                color = colors.textPrimary,
            )
            Text(
                "This summary is built on the phone and shared only through the Android share sheet. It contains no API keys, pairing secrets or transcript text.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
            )
        }

    }
}
