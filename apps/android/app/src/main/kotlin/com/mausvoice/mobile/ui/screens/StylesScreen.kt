package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.RadioButtonChecked
import androidx.compose.material.icons.outlined.RadioButtonUnchecked
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.layout.size
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvSaveFooter
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSection
import com.mausvoice.mobile.ui.components.MvTextField
import com.mausvoice.mobile.ui.components.MvToggleRow
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

@Composable
fun StylesScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val initial = viewModel.dictationPrefs
    val tones = viewModel.styles
    var selected by remember {
        mutableStateOf(
            tones.firstOrNull { it.promptTemplate == initial.stylePrompt }?.id ?: "custom",
        )
    }
    var prompt by remember { mutableStateOf(initial.stylePrompt) }
    var enabled by remember { mutableStateOf(initial.postProcessingEnabled) }
    var saved by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }

    fun save() {
        if (enabled && prompt.isBlank()) {
            saveError = "Enter a style prompt or turn off Apply this style."
            saved = false
            return
        }
        saveError = null
        val tone = tones.firstOrNull { it.id == selected }
        if (tone != null) {
            viewModel.selectStyle(tone)
        } else if (selected == "custom" && prompt.isNotBlank()) {
            viewModel.selectStyle(viewModel.saveStyle("Custom", prompt))
        }
        viewModel.saveDictation(
            viewModel.dictationPrefs.copy(
                stylePrompt = prompt,
                postProcessingEnabled = enabled,
            ),
        )
        saved = true
    }

    MvScreen(
        title = "Writing styles",
        subtitle = "One prompt the rewrite model follows",
        onBack = onBack,
        footer = {
            MvSaveFooter(
                label = "Save style",
                saved = saved,
                error = saveError,
                onSave = { save() },
            )
        },
    ) {
        MvSection("Styles") {
            MvGroup {
                tones.forEachIndexed { index, tone ->
                    if (index > 0) MvDivider()
                    val active = selected == tone.id
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .selectable(
                                selected = active,
                                role = Role.RadioButton,
                                onClick = {
                                    selected = tone.id
                                    prompt = tone.promptTemplate
                                    enabled = true
                                    saved = false
                                    saveError = null
                                },
                            )
                            .padding(horizontal = MvSpacing.lg, vertical = MvSpacing.md),
                        horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
                        verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = tone.name,
                                style = MaterialTheme.typography.bodyLarge,
                                fontWeight = FontWeight.Medium,
                                color = colors.textPrimary,
                            )
                            Text(
                                text = tone.category.ifBlank {
                                    if (tone.isBuiltIn) "Built-in style" else "Synced style"
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                            )
                        }
                        Icon(
                            imageVector = if (active) {
                                Icons.Outlined.RadioButtonChecked
                            } else {
                                Icons.Outlined.RadioButtonUnchecked
                            },
                            contentDescription = null,
                            tint = if (active) colors.textPrimary else colors.textDisabled,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
                if (tones.none { it.name.equals("Custom", ignoreCase = true) }) {
                    MvDivider()
                    val active = selected == "custom"
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .selectable(
                                selected = active,
                                role = Role.RadioButton,
                                onClick = {
                                    selected = "custom"
                                    enabled = true
                                    saved = false
                                    saveError = null
                                },
                            )
                            .padding(horizontal = MvSpacing.lg, vertical = MvSpacing.md),
                        horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
                        verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Custom",
                                style = MaterialTheme.typography.bodyLarge,
                                fontWeight = FontWeight.Medium,
                                color = colors.textPrimary,
                            )
                            Text(
                                text = "Your own prompt",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                            )
                        }
                        Icon(
                            imageVector = if (active) {
                                Icons.Outlined.RadioButtonChecked
                            } else {
                                Icons.Outlined.RadioButtonUnchecked
                            },
                            contentDescription = null,
                            tint = if (active) colors.textPrimary else colors.textDisabled,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }
        }

        MvSection("Prompt") {
            MvTextField(
                value = prompt,
                onValueChange = {
                    prompt = it
                    selected = "custom"
                    saved = false
                    saveError = null
                },
                label = "Style prompt",
                placeholder = "Describe how the rewrite should sound.",
                singleLine = false,
                minLines = 5,
                containerColor = mvColors().level0,
            )
            MvGroup {
                MvToggleRow(
                    title = "Apply this style",
                    subtitle = "The transcript is rewritten before insertion",
                    checked = enabled,
                    onCheckedChange = {
                        enabled = it
                        saved = false
                    },
                )
            }
            MvInlineNote("Styles sync with the desktop. The rewrite uses the chat model in Provider and model. If the rewrite fails, mausVoice inserts the raw transcript and tells you.")
        }
    }
}
