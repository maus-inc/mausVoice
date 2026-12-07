package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.ui.components.MvCard
import com.mausvoice.mobile.ui.components.MvEmptyState
import com.mausvoice.mobile.ui.components.MvScaffold
import com.mausvoice.mobile.ui.components.MvTextField
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val historyFormatter = DateTimeFormatter.ofPattern("MMM d, HH:mm")
    .withZone(ZoneId.systemDefault())

@Composable
fun HistoryScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val clipboard = LocalClipboardManager.current
    var query by remember { mutableStateOf("") }
    val entries = viewModel.history.filter {
        query.isBlank() || it.text.contains(query, ignoreCase = true)
    }

    MvScaffold(title = "History", subtitle = "${viewModel.historyCount()} transcripts on this phone", onBack = onBack) { padding ->
        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(
                start = MvSpacing.lg,
                end = MvSpacing.lg,
                top = MvSpacing.sm,
                bottom = MvSpacing.xxl,
            ),
            verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
        ) {
            item {
                MvTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = "Search transcripts",
                    placeholder = "Search the words you said",
                )
            }
            if (entries.isEmpty()) {
                item {
                    MvEmptyState(
                        title = if (query.isBlank()) "No transcripts yet" else "No matches",
                        body = if (query.isBlank()) {
                            "Dictate once and the transcript appears here. Incognito takes are never stored."
                        } else {
                            "Try a different word or clear the search."
                        },
                    )
                }
            } else {
                items(entries, key = { it.id }) { entry ->
                    MvCard {
                        Text(
                            text = entry.text,
                            style = MaterialTheme.typography.bodyLarge,
                            color = colors.textPrimary,
                            maxLines = 6,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                        ) {
                            Column {
                                Text(
                                    text = historyFormatter.format(Instant.ofEpochMilli(entry.createdAtEpochMs)),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.textSecondary,
                                )
                                Text(
                                    text = "${entry.providerId} · ${entry.model}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.textDisabled,
                                    fontWeight = FontWeight.Normal,
                                )
                            }
                            Row {
                                IconButton(onClick = {
                                    clipboard.setText(AnnotatedString(entry.text))
                                }) {
                                    Icon(
                                        imageVector = Icons.Outlined.ContentCopy,
                                        contentDescription = "Copy transcript",
                                        tint = colors.textSecondary,
                                    )
                                }
                                IconButton(onClick = { viewModel.deleteHistoryEntry(entry.id) }) {
                                    Icon(
                                        imageVector = Icons.Outlined.Delete,
                                        contentDescription = "Delete transcript",
                                        tint = colors.textSecondary,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
