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
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.RadioButtonUnchecked
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mausvoice.mobile.core.DictationState
import com.mausvoice.mobile.data.TranscriptEntry
import com.mausvoice.mobile.dictation.DictationBus
import com.mausvoice.mobile.dictation.DictationSnapshot
import com.mausvoice.mobile.link.LinkConnection
import com.mausvoice.mobile.service.DictationService
import com.mausvoice.mobile.ui.components.MvBrandLockup
import com.mausvoice.mobile.ui.components.MvBrandMark
import com.mausvoice.mobile.ui.components.MvCard
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvSectionHeader
import com.mausvoice.mobile.ui.components.MvStat
import com.mausvoice.mobile.ui.components.MvStatusPill
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.components.MvWaveform
import com.mausvoice.mobile.ui.components.rememberResumeTick
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel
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
    onOpenLink: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenPermissions: () -> Unit,
) {
    val colors = mvColors()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val snapshot by viewModel.dictation.collectAsStateWithLifecycle()
    val link by viewModel.linkStatus.collectAsStateWithLifecycle()
    val recording = snapshot.state is DictationState.Recording
    val busy = snapshot.state is DictationState.Transcribing ||
        snapshot.state is DictationState.PostProcessing ||
        snapshot.state is DictationState.Inserting

    val resumeTick = rememberResumeTick()
    val microphoneGranted = remember(resumeTick) {
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
    }
    val accessibilityGranted = remember(resumeTick) { viewModel.accessibilityEnabled() }
    val providerReady = viewModel.apiKey(viewModel.dictationPrefs.providerId).isNotBlank()
    val readyCount = listOf(microphoneGranted, accessibilityGranted, providerReady).count { it }
    val connection = link.connection
    val linkLabel = when (connection) {
        is LinkConnection.Connected -> "Linked"
        is LinkConnection.Connecting -> "Linking"
        is LinkConnection.Failed -> "Offline"
        is LinkConnection.Disconnected -> "Not linked"
    }
    val connected = connection is LinkConnection.Connected
    val recent = viewModel.history.take(2)

    Scaffold(
        containerColor = colors.level0,
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = MvSpacing.lg)
                .padding(top = MvSpacing.xs, bottom = MvSpacing.xl),
            verticalArrangement = Arrangement.spacedBy(MvSpacing.lg),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                MvBrandLockup()
                MvStatusPill(
                    text = linkLabel,
                    active = connected,
                    modifier = Modifier
                        .minimumInteractiveComponentSize()
                        .clip(CircleShape)
                        .semantics { contentDescription = "Desktop link, $linkLabel" }
                        .clickable(role = Role.Button, onClick = onOpenLink),
                )
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(MaterialTheme.shapes.extraLarge)
                    .background(colors.level1)
                    .border(1.dp, colors.hairline, MaterialTheme.shapes.extraLarge)
                    .padding(horizontal = MvSpacing.lg, vertical = MvSpacing.xl),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
            ) {
                Text(
                    text = statusTitle(snapshot.state),
                    style = MaterialTheme.typography.displayMedium,
                    color = colors.textPrimary,
                    textAlign = TextAlign.Center,
                )
                Text(
                    text = statusBody(snapshot.state),
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary,
                    textAlign = TextAlign.Center,
                )
                Box(
                    modifier = Modifier
                        .padding(top = MvSpacing.sm)
                        .size(148.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    if (recording) {
                        Box(
                            modifier = Modifier
                                .size(148.dp)
                                .border(1.dp, colors.accent, CircleShape),
                        )
                    }
                    MvBrandMark(
                        size = 112.dp,
                        modifier = Modifier
                            .semantics {
                                contentDescription = when {
                                    recording -> "Stop dictation"
                                    busy -> "Working"
                                    else -> "Start dictation"
                                }
                            }
                            .clickable(
                                role = Role.Button,
                                enabled = !busy,
                                onClick = {
                                    if (recording) onStopDictation() else onStartDictation()
                                },
                            ),
                    )
                    if (busy) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(132.dp),
                            color = colors.accent,
                            trackColor = colors.level3,
                            strokeWidth = 2.dp,
                        )
                    }
                }
                Text(
                    text = when {
                        recording -> "Tap to stop"
                        busy -> "Working"
                        else -> "Tap to dictate"
                    },
                    style = MaterialTheme.typography.labelLarge,
                    color = colors.textSecondary,
                )
                MvWaveform(
                    active = recording,
                    modifier = Modifier.height(32.dp),
                    bars = 28,
                )
                if (snapshot.errorMessage != null) {
                    MvInlineNote(snapshot.errorMessage ?: "")
                } else if (snapshot.notice != null) {
                    MvInlineNote(snapshot.notice ?: "")
                }
            }

            if (snapshot.awaitingReview && snapshot.finalText != null) {
                val pending = snapshot.finalText ?: ""
                MvCard {
                    Text(
                        text = "Review before insert",
                        style = MaterialTheme.typography.titleLarge,
                        color = colors.textPrimary,
                    )
                    Spacer(modifier = Modifier.height(MvSpacing.sm))
                    Text(
                        text = pending,
                        style = MaterialTheme.typography.bodyLarge,
                        color = colors.textPrimary,
                    )
                    Spacer(modifier = Modifier.height(MvSpacing.md))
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

            StatsStrip(entries = viewModel.history)

            Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                MvSectionHeader(
                    title = "Recent",
                    actionLabel = if (viewModel.history.isEmpty()) null else "View all",
                    onAction = onOpenHistory,
                )
                if (recent.isEmpty()) {
                    MvCard {
                        Text(
                            text = "Nothing here yet",
                            style = MaterialTheme.typography.titleLarge,
                            color = colors.textPrimary,
                        )
                        Text(
                            text = "Your first transcript lands here. Incognito takes stay out of history.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary,
                        )
                    }
                } else {
                    MvCard(contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) {
                        recent.forEachIndexed { index, entry ->
                            if (index > 0) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = MvSpacing.lg)
                                        .height(1.dp)
                                        .background(colors.hairline),
                                )
                            }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(role = Role.Button, onClick = onOpenHistory)
                                    .padding(start = MvSpacing.lg, end = MvSpacing.xs, top = 14.dp, bottom = 14.dp),
                                horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                                verticalAlignment = Alignment.Top,
                            ) {
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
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
                                        .clickable(role = Role.Button) {
                                            clipboard.setText(AnnotatedString(entry.text))
                                            scope.launch { snackbar.showSnackbar("Copied transcript") }
                                        },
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
                    }
                }
            }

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

            if (!connected) {
                MvCard {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Link,
                            contentDescription = null,
                            tint = colors.textSecondary,
                            modifier = Modifier.size(22.dp),
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Use it with your desktop",
                                style = MaterialTheme.typography.titleLarge,
                                color = colors.textPrimary,
                            )
                            Text(
                                text = "Pair once and this phone follows the same dictionary and styles.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(MvSpacing.sm))
                    MvTextButton(text = "Open desktop link", onClick = onOpenLink)
                }
            }

            Text(
                text = "Your keyboard stays yours.",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textDisabled,
                modifier = Modifier.fillMaxWidth(),
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun StatsStrip(entries: List<TranscriptEntry>) {
    val colors = mvColors()
    val today = LocalDate.now()
    val zone = ZoneId.systemDefault()
    val todayCount = entries.count {
        Instant.ofEpochMilli(it.createdAtEpochMs).atZone(zone).toLocalDate() == today
    }
    val words = entries.sumOf { wordCount(it.text) }
    val streak = dayStreak(entries, today, zone)
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = colors.level1,
        shape = MaterialTheme.shapes.large,
        border = androidx.compose.foundation.BorderStroke(1.dp, colors.hairline),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = MvSpacing.lg, vertical = MvSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            MvStat(value = todayCount.toString(), label = "Today", modifier = Modifier.weight(1f))
            StatDivider()
            MvStat(value = formatCount(words), label = "Words", modifier = Modifier.weight(1f))
            StatDivider()
            MvStat(value = streak.toString(), label = "Day streak", modifier = Modifier.weight(1f))
        }
    }
}

@Composable
private fun StatDivider() {
    Box(
        modifier = Modifier
            .padding(horizontal = MvSpacing.xs)
            .size(width = 1.dp, height = 30.dp)
            .background(mvColors().hairline),
    )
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
    MvCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "Finish setup",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary,
            )
            Text(
                text = "$readyCount of 3",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textSecondary,
            )
        }
        Spacer(modifier = Modifier.height(MvSpacing.sm))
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
        Spacer(modifier = Modifier.height(MvSpacing.md))
        SetupLine("Microphone", microphoneGranted)
        SetupLine("Floating control", accessibilityGranted)
        SetupLine("Provider key", providerReady)
        Spacer(modifier = Modifier.height(MvSpacing.sm))
        if (!microphoneGranted || !accessibilityGranted) {
            MvPrimaryButton(text = "Open permissions", onClick = onFinish)
        } else {
            MvPrimaryButton(text = "Add a provider key", onClick = onOpenSettings)
        }
    }
}

@Composable
private fun SetupLine(label: String, ready: Boolean) {
    val colors = mvColors()
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = if (ready) Icons.Outlined.CheckCircle else Icons.Outlined.RadioButtonUnchecked,
            contentDescription = null,
            tint = if (ready) colors.textPrimary else colors.textDisabled,
            modifier = Modifier.size(17.dp),
        )
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = if (ready) colors.textPrimary else colors.textSecondary,
            fontWeight = if (ready) FontWeight.Medium else FontWeight.Normal,
        )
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
    is DictationState.Idle -> "Speak naturally. mausVoice writes it where you were typing."
    is DictationState.Recording -> "Speak naturally. Tap when you are finished."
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
    val days = entries.map {
        Instant.ofEpochMilli(it.createdAtEpochMs).atZone(zone).toLocalDate()
    }.toSet()
    if (days.isEmpty()) return 0
    var cursor = if (today in days) today else today.minusDays(1)
    var streak = 0
    while (cursor in days) {
        streak += 1
        cursor = cursor.minusDays(1)
    }
    return streak
}
