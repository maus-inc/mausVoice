package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.ui.components.MvEmptyState
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSectionLabel
import com.mausvoice.mobile.ui.components.MvTextField
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

@Composable
fun DictionaryScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    var term by remember { mutableStateOf("") }
    var replacement by remember { mutableStateOf("") }
    val entries = viewModel.dictionary

    MvScreen(
        title = "Personal dictionary",
        subtitle = "Names and terms the transcription should get right",
        onBack = onBack,
    ) {
        MvSectionLabel("Add an entry")
        MvGroup {
            Column(
                modifier = Modifier.padding(MvSpacing.lg),
                verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
            ) {
                MvTextField(
                    value = term,
                    onValueChange = { term = it },
                    label = "Spoken term",
                    placeholder = "mausVoice",
                )
                MvTextField(
                    value = replacement,
                    onValueChange = { replacement = it },
                    label = "Preferred spelling",
                    placeholder = "mausVoice",
                )
                MvPrimaryButton(
                    text = "Add entry",
                    enabled = term.isNotBlank(),
                    onClick = {
                        viewModel.addDictionaryEntry(term, replacement)
                        term = ""
                        replacement = ""
                    },
                )
            }
        }
        MvInlineNote("Entries are sent to the provider as a transcription prompt and sync to the desktop as metadata. Audio and transcripts never sync unless you enable it.")

        MvSectionLabel("${entries.size} entries")
        if (entries.isEmpty()) {
            MvEmptyState(
                title = "No entries yet",
                body = "Add the names, products and acronyms you say often. The transcription prompt uses them on the next take.",
            )
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                entries.forEach { entry ->
                    MvGroup {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = MvSpacing.lg, end = MvSpacing.sm, top = 12.dp, bottom = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = entry.term,
                                    style = MaterialTheme.typography.bodyLarge,
                                    fontWeight = FontWeight.Medium,
                                    color = colors.textPrimary,
                                )
                                Text(
                                    text = entry.replacement.ifBlank { "Keep the spoken form" },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textSecondary,
                                )
                            }
                            IconButton(onClick = { viewModel.removeDictionaryEntry(entry.id) }) {
                                Icon(
                                    imageVector = Icons.Outlined.Delete,
                                    contentDescription = "Delete ${entry.term}",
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
