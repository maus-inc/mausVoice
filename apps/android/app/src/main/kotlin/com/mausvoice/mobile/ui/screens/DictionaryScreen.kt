package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Book
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvEmptyState
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSection
import com.mausvoice.mobile.ui.components.MvSegmentedControl
import com.mausvoice.mobile.ui.components.MvTextField
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

private data class DictionaryRow(
    val id: String,
    val primary: String,
    val secondary: String,
)

@Composable
fun DictionaryScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    var mode by remember { mutableIntStateOf(0) }
    var source by remember { mutableStateOf("") }
    var destination by remember { mutableStateOf("") }

    LaunchedEffect(mode) {
        source = ""
        destination = ""
    }

    val rows = if (mode == 0) {
        viewModel.dictionary.map {
            DictionaryRow(it.id, it.term, it.replacement.ifBlank { "Keep the spoken form" })
        }
    } else {
        viewModel.replacements.map {
            DictionaryRow(it.id, it.source, it.destination.ifBlank { "Remove the phrase" })
        }
    }

    MvScreen(
        title = "Dictionary",
        subtitle = "Words and replacements used after transcription",
        onBack = onBack,
    ) {
        MvSegmentedControl(
            options = listOf("Words", "Replacements"),
            selectedIndex = mode,
            onSelect = { mode = it },
        )

        MvSection(if (mode == 0) "Add a word" else "Add a replacement") {
            MvGroup {
                Column(
                    modifier = Modifier.padding(MvSpacing.lg),
                    verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
                ) {
                    MvTextField(
                        value = source,
                        onValueChange = { source = it },
                        label = if (mode == 0) "Spoken term" else "Text to replace",
                        placeholder = if (mode == 0) "mausVoice" else "on my way",
                    )
                    MvTextField(
                        value = destination,
                        onValueChange = { destination = it },
                        label = if (mode == 0) "Preferred spelling" else "Replace with",
                        placeholder = if (mode == 0) "mausVoice" else "I am on my way",
                    )
                    MvPrimaryButton(
                        text = if (mode == 0) "Add word" else "Add rule",
                        enabled = source.isNotBlank(),
                        onClick = {
                            if (mode == 0) {
                                viewModel.addDictionaryEntry(source, destination)
                            } else {
                                viewModel.addReplacement(source, destination)
                            }
                            source = ""
                            destination = ""
                        },
                    )
                }
            }
            MvInlineNote(
                if (mode == 0) {
                    "Words are sent to the provider as a transcription prompt and sync to the desktop as metadata."
                } else {
                    "Rules run in insertion order and are case-sensitive. They apply after transcription and before insertion."
                },
            )
        }

        MvSection(
            title = if (mode == 0) "Words" else "Rules",
            trailing = {
                Text(
                    text = "${rows.size}",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.textSecondary,
                )
            },
        ) {
            if (rows.isEmpty()) {
                MvEmptyState(
                    title = if (mode == 0) "No words yet" else "No replacements yet",
                    body = if (mode == 0) {
                        "Add the names, products and acronyms you say often."
                    } else {
                        "Add a phrase you say often and the text that should replace it."
                    },
                    icon = Icons.Outlined.Book,
                )
            } else {
                MvGroup {
                    rows.forEachIndexed { index, row ->
                        if (index > 0) MvDivider()
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = MvSpacing.lg, end = MvSpacing.sm, top = 12.dp, bottom = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = row.primary,
                                    style = MaterialTheme.typography.bodyLarge,
                                    fontWeight = FontWeight.Medium,
                                    color = colors.textPrimary,
                                )
                                Text(
                                    text = row.secondary,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textSecondary,
                                )
                            }
                            IconButton(
                                onClick = {
                                    if (mode == 0) {
                                        viewModel.removeDictionaryEntry(row.id)
                                    } else {
                                        viewModel.removeReplacement(row.id)
                                    }
                                },
                            ) {
                                Icon(
                                    imageVector = Icons.Outlined.Delete,
                                    contentDescription = if (mode == 0) {
                                        "Delete ${row.primary}"
                                    } else {
                                        "Delete replacement ${row.primary}"
                                    },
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
