package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.dictation.ProviderCatalog
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvSaveFooter
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSection
import com.mausvoice.mobile.ui.components.MvSelectField
import com.mausvoice.mobile.ui.components.MvSelectOption
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.components.MvTextField
import com.mausvoice.mobile.ui.components.MvToggleRow
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

private val providerPresets = ProviderCatalog.specs
private val rewriteProviders = providerPresets.filter { it.supportsRewrite }.joinToString(", ") { it.label }
private val plainProviders = providerPresets.filterNot { it.supportsRewrite }.joinToString(", ") { it.label }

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
    val rewriteAvailable = ProviderCatalog.specFor(providerId)?.supportsRewrite == true
    var incognito by remember { mutableStateOf(initial.incognito) }
    var review by remember { mutableStateOf(initial.reviewBeforeInsert) }
    var apiKey by remember { mutableStateOf(viewModel.apiKey(providerId)) }
    var showKey by remember { mutableStateOf(false) }
    var saved by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(providerId) {
        apiKey = viewModel.apiKey(providerId)
        showKey = false
        saved = false
        saveError = null
    }
    LaunchedEffect(baseUrl, apiKey, model, postModel, stylePrompt, language, postProcessing, incognito, review) {
        saved = false
        saveError = null
    }

    val save = {
        val url = baseUrl.trim()
        val urlError = ProviderCatalog.baseUrlError(url)
        saveError = when {
            urlError != null -> urlError
            model.isBlank() -> "Enter a transcription model."
            postProcessing && rewriteAvailable && postModel.isBlank() ->
                "Enter a rewrite model."
            postProcessing && rewriteAvailable && stylePrompt.isBlank() ->
                "Enter a style prompt."
            else -> null
        }
        if (saveError == null) {
            viewModel.saveApiKey(providerId, apiKey.trim())
            viewModel.saveDictation(
                viewModel.dictationPrefs.copy(
                    providerId = providerId,
                    baseUrl = url,
                    transcriptionModel = model.trim(),
                    postProcessingEnabled = postProcessing && rewriteAvailable,
                    postProcessingModel = postModel.trim(),
                    stylePrompt = stylePrompt,
                    language = language.trim(),
                    incognito = incognito,
                    reviewBeforeInsert = review,
                ),
            )
            saved = true
        } else {
            saved = false
        }
    }

    MvScreen(
        title = "Provider",
        footer = {
            MvSaveFooter(
                label = "Save provider settings",
                saved = saved,
                error = saveError,
                onSave = save,
            )
        },
        subtitle = "Bring your own transcription and rewrite provider",
        onBack = onBack,
    ) {
        MvSection("Service") {
            MvGroup {
                Column(modifier = Modifier.padding(MvSpacing.lg), verticalArrangement = Arrangement.spacedBy(MvSpacing.md)) {
                    MvSelectField(
                        label = "Provider",
                        selectedId = providerId,
                        options = providerPresets.map { preset ->
                            MvSelectOption(
                                id = preset.id,
                                label = preset.label,
                                detail = preset.baseUrl.ifBlank { null },
                            )
                        },
                        onSelect = { id ->
                            val preset = providerPresets.first { it.id == id }
                            providerId = preset.id
                            baseUrl = preset.baseUrl
                            model = preset.transcriptionModel
                            postModel = preset.chatModel
                            if (!preset.supportsRewrite) postProcessing = false
                        },
                    )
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
                    if (apiKey.isNotBlank()) {
                        MvTextButton(
                            text = if (showKey) "Hide key" else "Show key",
                            onClick = { showKey = !showKey },
                            modifier = Modifier.align(Alignment.End),
                        )
                    }
                    MvInlineNote("Keys stay in Android Keystore on this phone and are never synced to the desktop.")
                    MvInlineNote("Provider URLs use HTTPS. Loopback servers on 127.0.0.1 or localhost may use HTTP.")
                    MvInlineNote(
                        "Style rewrite: $rewriteProviders. Transcription only: $plainProviders.",
                    )
                }
            }
        }

        MvSection("Models") {
            MvGroup {
                Column(modifier = Modifier.padding(MvSpacing.lg), verticalArrangement = Arrangement.spacedBy(MvSpacing.md)) {
                    MvTextField(
                        value = model,
                        onValueChange = { model = it },
                        label = when (providerId) {
                            "azure" -> "Recognition language"
                            "azure-openai" -> "Transcription deployment"
                            else -> "Transcription model"
                        },
                        placeholder = when (providerId) {
                            "azure" -> "en-US"
                            "azure-openai" -> "whisper"
                            else -> "whisper-1"
                        },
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
                    subtitle = if (rewriteAvailable) {
                        "Send the transcript through the chat model with your style prompt"
                    } else {
                        "Not available for this provider. The raw transcript is inserted."
                    },
                    checked = postProcessing && rewriteAvailable,
                    onCheckedChange = { postProcessing = it },
                    enabled = rewriteAvailable,
                )
                if (postProcessing && rewriteAvailable) {
                    Column(modifier = Modifier.padding(horizontal = MvSpacing.lg, vertical = MvSpacing.sm)) {
                        MvTextField(
                            value = postModel,
                            onValueChange = { postModel = it },
                            label = if (providerId == "azure-openai") "Rewrite deployment" else "Rewrite model",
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
        }

        MvSection("Privacy") {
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
        }

        if (viewModel.providerProfiles.isNotEmpty()) {
            MvSection("From desktop") {
                MvGroup {
                    viewModel.providerProfiles.forEachIndexed { index, profile ->
                        if (index > 0) MvDivider()
                        Column(
                            modifier = Modifier.padding(MvSpacing.lg),
                            verticalArrangement = Arrangement.spacedBy(MvSpacing.xs),
                        ) {
                            Text(
                                text = profile.name,
                                style = MaterialTheme.typography.bodyLarge,
                                color = colors.textPrimary,
                            )
                            Text(
                                text = "${profile.provider} · ${profile.transcriptionModel.ifBlank { "default model" }}",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                            )
                        }
                    }
                }
                MvInlineNote("These provider records came from the desktop. Their API keys stay on the desktop and are never sent to this phone.")
            }
        }
    }
}
