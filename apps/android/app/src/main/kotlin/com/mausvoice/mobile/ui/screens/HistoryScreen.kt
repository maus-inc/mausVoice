package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.data.TranscriptEntry
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvEmptyState
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvScaffold
import com.mausvoice.mobile.ui.components.MvSection
import com.mausvoice.mobile.ui.components.MvSegmentedControl
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.components.MvTextField
import com.mausvoice.mobile.ui.providerLabel
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val timeFormatter = DateTimeFormatter.ofPattern("HH:mm")
private val dateFormatter = DateTimeFormatter.ofPattern("MMM d")
private val filters = listOf("All", "Today", "This week")

@Composable
fun HistoryScreen(
    viewModel: AppViewModel,
    onOpenVoice: () -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var filter by remember { mutableIntStateOf(0) }
    val allEntries = viewModel.history
    val now = LocalDate.now()
    val zone = ZoneId.systemDefault()
    val filtered = allEntries.filter { entry ->
        val date = Instant.ofEpochMilli(entry.createdAtEpochMs).atZone(zone).toLocalDate()
        val matchesTime = when (filter) {
            1 -> date == now
            2 -> !date.isBefore(now.minusDays(6))
            else -> true
        }
        matchesTime && (query.isBlank() || entry.text.contains(query, ignoreCase = true))
    }
    val grouped = filtered.groupBy { dateLabel(it.createdAtEpochMs) }
    val totalWords = allEntries.sumOf { wordCount(it.text) }

    MvScaffold(
        title = "History",
        subtitle = "${allEntries.size} transcripts · ${formatCount(totalWords)} words",
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            MvTextField(
                value = query,
                onValueChange = { query = it },
                label = "Search transcripts",
                placeholder = "Search the words you said",
                modifier = Modifier.padding(horizontal = MvSpacing.gutter),
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Outlined.Search,
                        contentDescription = null,
                        tint = mvColors().textSecondary,
                        modifier = Modifier.size(20.dp),
                    )
                },
            )
            MvSegmentedControl(
                options = filters,
                selectedIndex = filter,
                onSelect = { filter = it },
                modifier = Modifier.padding(horizontal = MvSpacing.gutter, vertical = MvSpacing.md),
            )
            if (filtered.isEmpty()) {
                Box(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                    ) {
                        MvEmptyState(
                            title = if (query.isBlank() && filter == 0) {
                                "No transcripts yet"
                            } else {
                                "No matches"
                            },
                            body = if (query.isBlank() && filter == 0) {
                                "Dictate once and the transcript appears here. Incognito takes are never stored."
                            } else {
                                "Try another filter or word, or clear the search."
                            },
                            icon = Icons.Outlined.History,
                        )
                        if (query.isBlank() && filter == 0) {
                            MvTextButton(text = "Start a take", onClick = onOpenVoice)
                        }
                    }
                }
            } else {
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(
                        start = MvSpacing.gutter,
                        end = MvSpacing.gutter,
                        top = MvSpacing.xs,
                        bottom = 40.dp,
                    ),
                    verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                ) {
                    grouped.forEach { (label, dayEntries) ->
                        item(key = "group-$label") {
                            MvSection(label, modifier = Modifier.padding(top = MvSpacing.md)) {
                                MvGroup {
                                    dayEntries.forEachIndexed { index, entry ->
                                        if (index > 0) MvDivider()
                                        HistoryRow(
                                            entry = entry,
                                            onCopy = {
                                                clipboard.setText(AnnotatedString(entry.text))
                                                scope.launch { snackbar.showSnackbar("Copied transcript") }
                                            },
                                            onRetranscribe = {
                                                viewModel.retranscribe(entry) { message ->
                                                    scope.launch { snackbar.showSnackbar(message) }
                                                }
                                            },
                                            retranscribing = viewModel.retranscribingId == entry.id,
                                            onDelete = {
                                                viewModel.deleteHistoryEntry(entry.id)
                                                scope.launch {
                                                    val result = snackbar.showSnackbar(
                                                        message = "Transcript deleted",
                                                        actionLabel = "Undo",
                                                        withDismissAction = true,
                                                        duration = SnackbarDuration.Long,
                                                    )
                                                    if (result == SnackbarResult.ActionPerformed) {
                                                        viewModel.restoreHistoryEntry(entry)
                                                    } else {
                                                        viewModel.discardHistoryAudio(entry.audioPath)
                                                    }
                                                }
                                            },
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
}

@Composable
private fun HistoryRow(
    entry: TranscriptEntry,
    onCopy: () -> Unit,
    onRetranscribe: () -> Unit,
    retranscribing: Boolean,
    onDelete: () -> Unit,
) {
    val colors = mvColors()
    var menuOpen by remember { mutableStateOf(false) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = MvSpacing.lg, end = MvSpacing.xs, top = 12.dp, bottom = 12.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Text(
                text = entry.text,
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary,
                maxLines = 4,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "${timeLabel(entry.createdAtEpochMs)} · ${wordCount(entry.text)} words · ${providerLabel(entry.providerId)}",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Box {
            if (retranscribing) {
                CircularProgressIndicator(
                    modifier = Modifier.size(48.dp).padding(13.dp),
                    color = colors.textSecondary,
                    strokeWidth = 2.dp,
                )
            } else {
                IconButton(onClick = { menuOpen = true }) {
                    Icon(
                        imageVector = Icons.Outlined.MoreVert,
                        contentDescription = "Transcript actions",
                        tint = colors.textSecondary,
                    )
                }
            }
            DropdownMenu(
                expanded = menuOpen,
                onDismissRequest = { menuOpen = false },
                containerColor = colors.level1,
            ) {
                DropdownMenuItem(
                    text = { Text("Copy") },
                    leadingIcon = {
                        Icon(Icons.Outlined.ContentCopy, contentDescription = null)
                    },
                    onClick = {
                        menuOpen = false
                        onCopy()
                    },
                )
                if (entry.audioPath != null) {
                    DropdownMenuItem(
                        text = { Text("Transcribe again") },
                        leadingIcon = {
                            Icon(Icons.Outlined.Refresh, contentDescription = null)
                        },
                        onClick = {
                            menuOpen = false
                            onRetranscribe()
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text("Delete", color = colors.destructive) },
                    leadingIcon = {
                        Icon(
                            Icons.Outlined.Delete,
                            contentDescription = null,
                            tint = colors.destructive,
                        )
                    },
                    onClick = {
                        menuOpen = false
                        onDelete()
                    },
                )
            }
        }
    }
}

private fun wordCount(text: String): Int =
    text.trim().split(Regex("\\s+")).count { it.isNotBlank() }

private fun formatCount(value: Int): String =
    if (value >= 1000) "%.1fk".format(value / 1000f) else value.toString()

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
