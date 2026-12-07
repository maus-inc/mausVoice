package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSectionLabel
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.components.MvTextField
import com.mausvoice.mobile.ui.components.MvToggleRow
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

private data class ProviderPreset(
    val id: String,
    val label: String,
    val baseUrl: String,
    val transcriptionModel: String,
    val chatModel: String,
)

private val providerPresets = listOf(
    ProviderPreset("openai", "OpenAI", "https://api.openai.com/v1", "whisper-1", "gpt-4o-mini"),
    ProviderPreset("groq", "Groq", "https://api.groq.com/openai/v1", "whisper-large-v3-turbo", "llama-3.3-70b-versatile"),
    ProviderPreset("custom", "Compatible", "", "", ""),
)

@Composable
fun ProviderScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val initial = viewModel.dictationPrefs
    var providerId by remember { mutableStateOf(initial.providerId) }
    var baseUrl by remember { mutableStateOf(initial.baseUrl) }
    var model by remember { mutableStateOf(initial.transcriptionModel) }
    var postModel by remember { mutableStateOf(initial.postProcessingModel) }
    var stylePrompt by remember { mutableStateOf(initial.stylePrompt) }
    var language by remember { mutableStateOf(initial.language) }
    var postProcessing by remember { mutableStateOf(initial.postProcessingEnabled) }
    var incognito by remember { mutableStateOf(initial.incognito) }
    var review by remember { mutableStateOf(initial.reviewBeforeInsert) }
    var apiKey by remember { mutableStateOf(viewModel.apiKey(providerId)) }
    var showKey by remember { mutableStateOf(false) }
    var saved by remember { mutableStateOf(false) }

    LaunchedEffect(providerId) {
        apiKey = viewModel.apiKey(providerId)
        saved = false
    }

    MvScreen(
        title = "Provider and model",
        subtitle = "Bring your own transcription and rewrite provider",
        onBack = onBack,
    ) {
        MvSectionLabel("Provider")
        MvGroup {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = MvSpacing.lg, vertical = MvSpacing.sm),
                horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
            ) {
                providerPresets.forEach { preset ->
                    FilterChip(
                        selected = providerId == preset.id,
                        onClick = {
                            providerId = preset.id
                            if (preset.baseUrl.isNotBlank()) {
                                baseUrl = preset.baseUrl
                                model = preset.transcriptionModel
                                postModel = preset.chatModel
                            }
                        },
                        label = { Text(preset.label) },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = colors.level2,
                            selectedLabelColor = colors.textPrimary,
                            labelColor = colors.textSecondary,
                        ),
                    )
                }
            }
            MvDivider()
            Column(modifier = Modifier.padding(MvSpacing.lg), verticalArrangement = Arrangement.spacedBy(MvSpacing.md)) {
                MvTextField(
                    value = baseUrl,
                    onValueChange = { baseUrl = it },
                    label = "Base URL",
                    placeholder = "https://api.example.com/v1",
                    keyboardType = KeyboardType.Uri,
                )
                MvTextField(
                    value = apiKey,
                    onValueChange = { apiKey = it },
                    label = "API key",
                    placeholder = "Stored in Android Keystore",
                    visualTransformation = if (showKey) {
                        VisualTransformation.None
                    } else {
                        PasswordVisualTransformation()
                    },
                )
                MvTextButton(
                    text = if (showKey) "Hide key" else "Show key",
                    onClick = { showKey = !showKey },
                )
                MvInlineNote("Keys stay in Android Keystore on this phone and are never synced to the desktop.")
            }
        }

        MvSectionLabel("Models")
        MvGroup {
            Column(modifier = Modifier.padding(MvSpacing.lg), verticalArrangement = Arrangement.spacedBy(MvSpacing.md)) {
                MvTextField(
                    value = model,
                    onValueChange = { model = it },
                    label = "Transcription model",
                    placeholder = "whisper-1",
                )
                MvTextField(
                    value = language,
                    onValueChange = { language = it },
                    label = "Language (optional)",
                    placeholder = "en, de, fr",
                )
            }
            MvDivider()
            MvToggleRow(
                title = "Rewrite with a style",
                subtitle = "Send the transcript through the chat model with your style prompt",
                checked = postProcessing,
                onCheckedChange = { postProcessing = it },
            )
            if (postProcessing) {
                Column(modifier = Modifier.padding(horizontal = MvSpacing.lg, vertical = MvSpacing.sm)) {
                    MvTextField(
                        value = postModel,
                        onValueChange = { postModel = it },
                        label = "Rewrite model",
                        placeholder = "gpt-4o-mini",
                    )
                }
                Column(modifier = Modifier.padding(horizontal = MvSpacing.lg, vertical = MvSpacing.sm)) {
                    MvTextField(
                        value = stylePrompt,
                        onValueChange = { stylePrompt = it },
                        label = "Style prompt",
                        placeholder = "Keep the speaker's words. Remove filler. Use short sentences.",
                        singleLine = false,
                        minLines = 4,
                    )
                }
            }
        }

        MvSectionLabel("Privacy")
        MvGroup {
            MvToggleRow(
                title = "Incognito",
                subtitle = "New transcripts are not stored or synced",
                checked = incognito,
                onCheckedChange = { incognito = it },
            )
            MvDivider()
            MvToggleRow(
                title = "Review before insert",
                subtitle = "Show the transcript and insert only when you confirm",
                checked = review,
                onCheckedChange = { review = it },
            )
        }

        if (saved) {
            MvInlineNote("Provider settings saved.")
        }
        MvPrimaryButton(
            text = "Save provider settings",
            onClick = {
                viewModel.saveApiKey(providerId, apiKey)
                viewModel.saveDictation(
                    viewModel.dictationPrefs.copy(
                        providerId = providerId,
                        baseUrl = baseUrl.trim(),
                        transcriptionModel = model.trim(),
                        postProcessingEnabled = postProcessing,
                        postProcessingModel = postModel.trim(),
                        stylePrompt = stylePrompt,
                        language = language.trim(),
                        incognito = incognito,
                        reviewBeforeInsert = review,
                    ),
                )
                saved = true
            },
        )
    }
}
