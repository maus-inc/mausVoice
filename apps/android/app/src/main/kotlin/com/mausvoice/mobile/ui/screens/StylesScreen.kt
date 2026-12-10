package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.size
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSectionLabel
import com.mausvoice.mobile.ui.components.MvTextField
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.components.MvToggleRow
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

private data class StylePreset(
    val id: String,
    val label: String,
    val description: String,
    val prompt: String,
)

private val stylePresets = listOf(
    StylePreset(
        id = "neutral",
        label = "Neutral",
        description = "Clear prose that keeps the speaker's wording.",
        prompt = "Rewrite the dictated text in clear, plain prose. Keep the speaker's meaning and wording where possible. Remove filler words and false starts. Return only the rewritten text.",
    ),
    StylePreset(
        id = "concise",
        label = "Concise",
        description = "Shorter sentences, no filler, same meaning.",
        prompt = "Rewrite the dictated text concisely. Keep every fact and commitment. Remove filler and repetition. Prefer short sentences. Return only the rewritten text.",
    ),
    StylePreset(
        id = "formal",
        label = "Formal",
        description = "Professional register for work messages.",
        prompt = "Rewrite the dictated text in a professional, formal register. Keep the meaning. Avoid slang and contractions. Return only the rewritten text.",
    ),
    StylePreset(
        id = "casual",
        label = "Casual",
        description = "Conversational and direct.",
        prompt = "Rewrite the dictated text in a warm, conversational tone. Keep it direct and natural. Return only the rewritten text.",
    ),
    StylePreset(
        id = "email",
        label = "Email",
        description = "A short message with a greeting and sign-off.",
        prompt = "Rewrite the dictated text as a short email. Add a neutral greeting and a brief sign-off. Keep the facts. Return only the email body.",
    ),
)

@Composable
fun StylesScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val initial = viewModel.dictationPrefs
    var selected by remember {
        mutableStateOf(
            stylePresets.firstOrNull { it.prompt == initial.stylePrompt }?.id ?: "custom",
        )
    }
    var prompt by remember { mutableStateOf(initial.stylePrompt) }
    var enabled by remember { mutableStateOf(initial.postProcessingEnabled) }
    var saved by remember { mutableStateOf(false) }

    fun save() {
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
        eyebrow = "Voice",
        subtitle = "One prompt the rewrite model follows",
        onBack = onBack,
        actions = {
            MvTextButton(
                text = "Save",
                onClick = {
                    viewModel.saveDictation(
                        viewModel.dictationPrefs.copy(
                            stylePrompt = prompt,
                            postProcessingEnabled = enabled,
                        ),
                    )
                    saved = true
                },
            )
        },
    ) {
        MvSectionLabel("Presets")
        MvGroup {
            stylePresets.forEachIndexed { index, preset ->
                if (index > 0) MvDivider()
                val active = selected == preset.id
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            selected = preset.id
                            prompt = preset.prompt
                            enabled = true
                            saved = false
                        }
                        .padding(horizontal = MvSpacing.lg, vertical = MvSpacing.md),
                    horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
                    verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = preset.label,
                            style = MaterialTheme.typography.bodyLarge,
                            fontWeight = FontWeight.Medium,
                            color = colors.textPrimary,
                        )
                        Text(
                            text = preset.description,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary,
                        )
                    }
                    Icon(
                        imageVector = if (active) {
                            Icons.Outlined.CheckCircle
                        } else {
                            Icons.Outlined.RadioButtonUnchecked
                        },
                        contentDescription = if (active) "Selected" else "Not selected",
                        tint = if (active) colors.textPrimary else colors.textDisabled,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }
        }

        MvSectionLabel("Prompt")
        MvTextField(
            value = prompt,
            onValueChange = {
                prompt = it
                selected = "custom"
                saved = false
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
        MvInlineNote("The rewrite uses the chat model in Provider and model. If the rewrite fails, mausVoice inserts the raw transcript and tells you.")
        if (saved) {
            MvInlineNote("Style saved.")
        }
    }
}
