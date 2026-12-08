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
import androidx.compose.material.icons.outlined.History
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvEmptyState
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvScaffold
import com.mausvoice.mobile.ui.components.MvSectionLabel
import com.mausvoice.mobile.ui.components.MvTextField
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val timeFormatter = DateTimeFormatter.ofPattern("HH:mm")
private val dateFormatter = DateTimeFormatter.ofPattern("MMM d")

@Composable
fun HistoryScreen(viewModel: AppViewModel, onBack: (() -> Unit)? = null) {
    val colors = mvColors()
    val clipboard = LocalClipboardManager.current
    var query by remember { mutableStateOf("") }
    val entries = viewModel.history.filter {
        query.isBlank() || it.text.contains(query, ignoreCase = true)
    }
    val grouped = entries.groupBy { dateLabel(it.createdAtEpochMs) }

    MvScaffold(
        title = "History",
        subtitle = "${viewModel.historyCount()} transcripts on this phone",
        onBack = onBack,
    ) { padding ->
        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(
                start = MvSpacing.lg,
                end = MvSpacing.lg,
                top = MvSpacing.xs,
                bottom = 40.dp,
            ),
            verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
        ) {
            item(key = "search") {
                MvTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = "Search transcripts",
                    placeholder = "Search the words you said",
                )
            }
            if (entries.isEmpty()) {
                item(key = "empty") {
                    MvEmptyState(
                        title = if (query.isBlank()) "No transcripts yet" else "No matches",
                        body = if (query.isBlank()) {
                            "Dictate once and the transcript appears here. Incognito takes are never stored."
                        } else {
                            "Try a different word or clear the search."
                        },
                        icon = Icons.Outlined.History,
                    )
                }
            } else {
                grouped.forEach { (label, dayEntries) ->
                    item(key = "header-$label") {
                        MvSectionLabel(label, modifier = Modifier.padding(top = MvSpacing.md))
                    }
                    item(key = "group-$label") {
                        MvGroup {
                            dayEntries.forEachIndexed { index, entry ->
                                if (index > 0) MvDivider()
                                HistoryRow(
                                    text = entry.text,
                                    time = timeLabel(entry.createdAtEpochMs),
                                    source = "${entry.providerId} · ${entry.model}",
                                    onCopy = { clipboard.setText(AnnotatedString(entry.text)) },
                                    onDelete = { viewModel.deleteHistoryEntry(entry.id) },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HistoryRow(
    text: String,
    time: String,
    source: String,
    onCopy: () -> Unit,
    onDelete: () -> Unit,
) {
    val colors = mvColors()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = MvSpacing.lg, end = MvSpacing.xs, top = 14.dp, bottom = 14.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = text,
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "$time · $source",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row {
            IconButton(onClick = onCopy) {
                Icon(
                    imageVector = Icons.Outlined.ContentCopy,
                    contentDescription = "Copy transcript",
                    tint = colors.textSecondary,
                )
            }
            IconButton(onClick = onDelete) {
                Icon(
                    imageVector = Icons.Outlined.Delete,
                    contentDescription = "Delete transcript",
                    tint = colors.textSecondary,
                )
            }
        }
    }
}

private fun dateLabel(epochMs: Long): String {
    val zone = ZoneId.systemDefault()
    val date = Instant.ofEpochMilli(epochMs).atZone(zone).toLocalDate()
    val today = LocalDate.now(zone)
    return when (date) {
        today -> "Today"
        today.minusDays(1) -> "Yesterday"
        else -> date.format(dateFormatter)
    }
}

private fun timeLabel(epochMs: Long): String =
    timeFormatter.format(Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault()))
