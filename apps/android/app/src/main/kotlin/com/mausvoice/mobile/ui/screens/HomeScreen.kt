package com.mausvoice.mobile.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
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
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mausvoice.mobile.core.DictationState
import com.mausvoice.mobile.data.TranscriptEntry
import com.mausvoice.mobile.dictation.DictationBus
import com.mausvoice.mobile.dictation.DictationSnapshot
import com.mausvoice.mobile.service.DictationService
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvEmptyState
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvMetric
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvSectionHeader
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.components.MvTransportButton
import com.mausvoice.mobile.ui.components.MvWaveform
import com.mausvoice.mobile.ui.components.rememberResumeTick
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

@Composable
fun HomeScreen(
    viewModel: AppViewModel,
    onStartDictation: () -> Unit,
    onStopDictation: () -> Unit,
    onOpenHistory: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenPermissions: () -> Unit,
) {
    val colors = mvColors()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val snapshot by viewModel.dictation.collectAsStateWithLifecycle()
    val recording = snapshot.state is DictationState.Recording
    val busy = snapshot.state is DictationState.Transcribing ||
        snapshot.state is DictationState.PostProcessing ||
        snapshot.state is DictationState.Inserting
    val elapsed = rememberElapsedSeconds(recording)

    val resumeTick = rememberResumeTick()
    val microphoneGranted = remember(resumeTick) {
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
    }
    val accessibilityGranted = remember(resumeTick) { viewModel.accessibilityEnabled() }
    val providerReady = viewModel.apiKey(viewModel.dictationPrefs.providerId).isNotBlank() ||
        viewModel.dictationPrefs.providerId == "speaches"
    val readyCount = listOf(microphoneGranted, accessibilityGranted, providerReady).count { it }
    val recent = viewModel.history.take(2)
    val firstName = viewModel.profile.name.trim().split(" ").firstOrNull().orEmpty()
    val welcome = if (firstName.isBlank() || firstName.equals("you", ignoreCase = true)) {
        "Welcome back"
    } else {
        "Welcome back, $firstName"
    }

    Scaffold(
        containerColor = colors.level0,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = MvSpacing.gutter)
                .padding(top = MvSpacing.lg, bottom = MvSpacing.xxl),
            verticalArrangement = Arrangement.spacedBy(MvSpacing.lg),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = welcome,
                    style = MaterialTheme.typography.displayMedium,
                    color = colors.textPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "Dictate into any field. The transcript lands where you were typing.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary,
                )
            }

            TransportSurface(
                state = snapshot.state,
                recording = recording,
                busy = busy,
                elapsedSeconds = elapsed,
                onToggle = {
                    if (recording) onStopDictation() else onStartDictation()
                },
            )

            snapshot.interimText?.takeIf { it.isNotBlank() && recording }?.let { interim ->
                MvGroup {
                    Column(
                        modifier = Modifier.padding(MvSpacing.lg),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "Live transcript",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.textSecondary,
                        )
                        Text(
                            text = interim,
                            style = MaterialTheme.typography.bodyLarge,
                            color = colors.textPrimary,
                            maxLines = 4,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            val notice = snapshot.errorMessage ?: snapshot.notice
            if (notice != null) {
                MvInlineNote(notice)
            }

            if (snapshot.awaitingReview && snapshot.finalText != null) {
                ReviewCard(
                    pending = snapshot.finalText.orEmpty(),
                    onInsert = {
                        val pending = snapshot.finalText.orEmpty()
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
                    onCopy = {
                        val pending = snapshot.finalText.orEmpty()
                        clipboard.setText(AnnotatedString(pending))
                        DictationService.clearReviewNotification(context)
                        DictationBus.publish(
                            snapshot.copy(
                                awaitingReview = false,
                                notice = "Copied to the clipboard.",
                            ),
                        )
                    },
                    onDiscard = {
                        DictationService.clearReviewNotification(context)
                        DictationBus.publish(DictationSnapshot())
                    },
                )
            }

            StatsRow(entries = viewModel.history)

            if (readyCount < 3) {
                SetupCard(
                    readyCount = readyCount,
                    microphoneGranted = microphoneGranted,
                    accessibilityGranted = accessibilityGranted,
                    providerReady = providerReady,
                    onFinish = onOpenPermissions,
                    onOpenSettings = onOpenSettings,
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                MvSectionHeader(
                    title = "Recent transcriptions",
                    actionLabel = if (viewModel.history.isEmpty()) null else "View all",
                    onAction = onOpenHistory,
                )
                if (recent.isEmpty()) {
                    MvGroup {
                        MvEmptyState(
                            title = "No takes yet",
                            body = "Your first transcript lands here. Incognito takes stay out of history.",
                        )
                    }
                } else {
                    MvGroup {
                        recent.forEachIndexed { index, entry ->
                            if (index > 0) MvDivider()
                            RecentRow(
                                entry = entry,
                                onClick = onOpenHistory,
                                onCopy = {
                                    clipboard.setText(AnnotatedString(entry.text))
                                    scope.launch { snackbar.showSnackbar("Copied transcript") }
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TransportSurface(
    state: DictationState,
    recording: Boolean,
    busy: Boolean,
    elapsedSeconds: Int,
    onToggle: () -> Unit,
) {
    val colors = mvColors()
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = colors.level1,
        shape = MaterialTheme.shapes.extraLarge,
        border = androidx.compose.foundation.BorderStroke(1.dp, colors.hairline),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = MvSpacing.lg, vertical = MvSpacing.lg),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(MvSpacing.lg),
        ) {
            MvTransportButton(
                recording = recording,
                busy = busy,
                onClick = onToggle,
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = statusTitle(state),
                        style = MaterialTheme.typography.titleLarge,
                        color = colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (recording) {
                        Text(
                            text = formatElapsed(elapsedSeconds),
                            style = MaterialTheme.typography.labelLarge.copy(
                                fontFeatureSettings = "tnum",
                            ),
                            color = colors.textSecondary,
                        )
                    }
                }
                Text(
                    text = statusBody(state),
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                MvWaveform(
                    active = recording,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(24.dp)
                        .padding(top = 4.dp),
                    bars = 56,
                )
            }
        }
    }
}

@Composable
private fun ReviewCard(
    pending: String,
    onInsert: () -> Unit,
    onCopy: () -> Unit,
    onDiscard: () -> Unit,
) {
    val colors = mvColors()
    MvGroup {
        Column(
            modifier = Modifier.padding(MvSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
        ) {
            Text(
                text = "Review before insert",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary,
            )
            Text(
                text = pending,
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary,
            )
            MvPrimaryButton(text = "Insert into the field", onClick = onInsert)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                MvTextButton(text = "Copy", onClick = onCopy)
                MvTextButton(text = "Discard", onClick = onDiscard)
            }
        }
    }
}

@Composable
private fun StatsRow(entries: List<TranscriptEntry>) {
    val today = LocalDate.now()
    val zone = ZoneId.systemDefault()
    val todayCount = entries.count {
        Instant.ofEpochMilli(it.createdAtEpochMs).atZone(zone).toLocalDate() == today
    }
    val words = entries.sumOf { wordCount(it.text) }
    val streak = dayStreak(entries, today, zone)
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
    ) {
        MvMetric(value = todayCount.toString(), label = "Takes today", modifier = Modifier.weight(1f))
        MvMetric(value = formatCount(words), label = "Words", modifier = Modifier.weight(1f))
        MvMetric(value = streak.toString(), label = "Day streak", modifier = Modifier.weight(1f))
    }
}

@Composable
private fun SetupCard(
    readyCount: Int,
    microphoneGranted: Boolean,
    accessibilityGranted: Boolean,
    providerReady: Boolean,
    onFinish: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val colors = mvColors()
    MvGroup {
        Column(
            modifier = Modifier.padding(MvSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Finish setup",
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.textPrimary,
                )
                Text(
                    text = "$readyCount of 3",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                repeat(3) { index ->
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(3.dp)
                            .clip(CircleShape)
                            .background(if (index < readyCount) colors.textPrimary else colors.level3),
                    )
                }
            }
            SetupLine("Microphone", microphoneGranted)
            SetupLine("Floating control", accessibilityGranted)
            SetupLine("Provider key", providerReady)
            MvTextButton(
                text = if (!microphoneGranted || !accessibilityGranted) {
                    "Open permissions"
                } else {
                    "Add a provider key"
                },
                onClick = if (!microphoneGranted || !accessibilityGranted) onFinish else onOpenSettings,
            )
        }
    }
}

@Composable
private fun SetupLine(label: String, ready: Boolean) {
    val colors = mvColors()
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (ready) {
            Icon(
                imageVector = Icons.Outlined.CheckCircle,
                contentDescription = null,
                tint = colors.textPrimary,
                modifier = Modifier.size(17.dp),
            )
        } else {
            Box(
                modifier = Modifier
                    .size(17.dp)
                    .clip(CircleShape)
                    .border(1.5.dp, colors.textDisabled, CircleShape),
            )
        }
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = if (ready) colors.textPrimary else colors.textSecondary,
            fontWeight = if (ready) FontWeight.Medium else FontWeight.Normal,
        )
    }
}

@Composable
private fun RecentRow(
    entry: TranscriptEntry,
    onClick: () -> Unit,
    onCopy: () -> Unit,
) {
    val colors = mvColors()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(start = MvSpacing.lg, end = MvSpacing.xs, top = 14.dp, bottom = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
        verticalAlignment = Alignment.Top,
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Text(
                text = entry.text,
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "${relativeDay(entry.createdAtEpochMs)} · ${wordCount(entry.text)} words",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textSecondary,
            )
        }
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(MaterialTheme.shapes.small)
                .clickable(role = Role.Button, onClick = onCopy),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = Icons.Outlined.ContentCopy,
                contentDescription = "Copy transcript",
                tint = colors.textSecondary,
                modifier = Modifier.size(19.dp),
            )
        }
    }
}

@Composable
private fun rememberElapsedSeconds(recording: Boolean): Int {
    var seconds by remember { mutableIntStateOf(0) }
    LaunchedEffect(recording) {
        if (!recording) {
            seconds = 0
            return@LaunchedEffect
        }
        while (true) {
            delay(1000)
            seconds += 1
        }
    }
    return seconds
}

private fun formatElapsed(seconds: Int): String =
    "%02d:%02d".format(seconds / 60, seconds % 60)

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
    is DictationState.Idle -> "Speak naturally. Tap the control to start."
    is DictationState.Recording -> "Tap the control when you are finished."
    is DictationState.Transcribing -> "Sending the take to your configured provider."
    is DictationState.PostProcessing -> "Rewriting the transcript with your style prompt."
    is DictationState.Inserting -> "Placing the text in the field you were editing."
    is DictationState.Done -> "Saved to history and inserted when a field was active."
    is DictationState.Cancelled -> "Nothing was inserted. The recording was discarded."
    is DictationState.Error -> "The last take did not finish. Check the provider and permissions."
}

private fun wordCount(text: String): Int =
    text.trim().split(Regex("\\s+")).count { it.isNotBlank() }

private fun formatCount(value: Int): String =
    if (value >= 1000) "%.1fk".format(value / 1000f) else value.toString()

private fun relativeDay(epochMs: Long): String {
    val zone = ZoneId.systemDefault()
    val date = Instant.ofEpochMilli(epochMs).atZone(zone).toLocalDate()
    return when (date) {
        LocalDate.now(zone) -> "Today"
        LocalDate.now(zone).minusDays(1) -> "Yesterday"
        else -> "${date.month.name.lowercase().replaceFirstChar(Char::uppercase)} ${date.dayOfMonth}"
    }
}

private fun dayStreak(
    entries: List<TranscriptEntry>,
    today: LocalDate,
    zone: ZoneId,
): Int {
    if (entries.isEmpty()) return 0
    val days = entries.map {
        Instant.ofEpochMilli(it.createdAtEpochMs).atZone(zone).toLocalDate()
    }.toSet()
    var cursor = today
    if (today !in days) cursor = today.minusDays(1)
    var streak = 0
    while (cursor in days) {
        streak += 1
        cursor = cursor.minusDays(1)
    }
    return streak
}
