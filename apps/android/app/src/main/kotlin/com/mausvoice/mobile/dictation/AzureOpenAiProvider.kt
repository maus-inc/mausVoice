package com.mausvoice.mobile.dictation

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody

private val deploymentPattern = Regex("[A-Za-z0-9._-]{1,64}")
private val azureOpenAiJson = Json { ignoreUnknownKeys = true }

/**
 * Azure OpenAI names the model in the deployment path and authenticates with
 * `api-key`, so it cannot share the OpenAI-compatible adapter.
 */
class AzureOpenAiProvider(
    private val client: OkHttpClient,
) : TranscriptionProvider, PostProcessor, ChatCompletionProvider {
    override suspend fun transcribe(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        val key = apiKey.trim()
        if (key.isBlank()) return@withContext missingCredential()
        val deployment = request.model.trim()
        if (!deployment.matches(deploymentPattern)) {
            return@withContext invalidDeployment()
        }
        val endpoint = azureOpenAiEndpoint(
            baseUrl = baseUrl,
            deployment = deployment,
            route = "audio/transcriptions",
            apiVersion = TRANSCRIPTION_API_VERSION,
        ) ?: return@withContext invalidBaseUrl()
        val body = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart(
                "file",
                "dictation.wav",
                request.audioFile.asRequestBody("audio/wav".toMediaType()),
            )
            .addFormDataPart("response_format", "json")
            .apply {
                if (request.language.isNotBlank() && request.language != "auto") {
                    addFormDataPart("language", request.language)
                }
                if (request.prompt.isNotBlank()) {
                    addFormDataPart("prompt", request.prompt)
                }
            }
            .build()
        val httpRequest = Request.Builder()
            .url(endpoint)
            .header("api-key", key)
            .post(body)
            .build()
        runCatching {
            client.newCall(httpRequest).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@use providerFailure(response.code, text)
                val transcript = azureOpenAiJson.parseToJsonElement(text).jsonObject["text"]
                    ?.jsonPrimitive?.content?.trim().orEmpty()
                if (transcript.isBlank()) {
                    TranscriptionResult.Failure(
                        code = "invalid_response",
                        message = "Azure OpenAI returned no transcript.",
                        retryable = true,
                    )
                } else {
                    TranscriptionResult.Success(transcript)
                }
            }
        }.getOrElse(::networkFailure)
    }

    override suspend fun process(
        transcript: String,
        stylePrompt: String,
        model: String,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = complete(
        messages = listOf(
            "system" to "Rewrite the dictated text. Preserve meaning. Return only the rewritten text.\n$stylePrompt",
            "user" to transcript,
        ),
        deployment = model,
        baseUrl = baseUrl,
        apiKey = apiKey,
        emptyMessage = "Azure OpenAI returned no rewritten text.",
    )

    override suspend fun chat(
        turns: List<ChatTurn>,
        model: String,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = complete(
        messages = turns.map { it.role to it.content },
        deployment = model,
        baseUrl = baseUrl,
        apiKey = apiKey,
        emptyMessage = "Azure OpenAI returned no reply.",
    )

    private suspend fun complete(
        messages: List<Pair<String, String>>,
        deployment: String,
        baseUrl: String,
        apiKey: String,
        emptyMessage: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        val key = apiKey.trim()
        if (key.isBlank()) return@withContext missingCredential()
        val name = deployment.trim()
        if (!name.matches(deploymentPattern)) {
            return@withContext invalidDeployment()
        }
        val endpoint = azureOpenAiEndpoint(
            baseUrl = baseUrl,
            deployment = name,
            route = "chat/completions",
            apiVersion = CHAT_API_VERSION,
        ) ?: return@withContext invalidBaseUrl()
        val payload = JsonObject(
            mapOf(
                "messages" to JsonArray(
                    messages.map { (role, content) ->
                        JsonObject(
                            mapOf(
                                "role" to JsonPrimitive(role),
                                "content" to JsonPrimitive(content),
                            ),
                        )
                    },
                ),
            ),
        )
        val httpRequest = Request.Builder()
            .url(endpoint)
            .header("api-key", key)
            .post(payload.toString().toRequestBody("application/json".toMediaType()))
            .build()
        runCatching {
            client.newCall(httpRequest).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@use providerFailure(response.code, text)
                val content = azureOpenAiJson.parseToJsonElement(text).jsonObject["choices"]
                    ?.jsonArray?.firstOrNull()?.jsonObject
                    ?.get("message")?.jsonObject
                    ?.get("content")?.jsonPrimitive?.content
                    ?.trim().orEmpty()
                if (content.isBlank()) {
                    TranscriptionResult.Failure(
                        code = "invalid_response",
                        message = emptyMessage,
                        retryable = true,
                    )
                } else {
                    TranscriptionResult.Success(content)
                }
            }
        }.getOrElse(::networkFailure)
    }

    private fun invalidDeployment() = TranscriptionResult.Failure(
        code = "invalid_configuration",
        message = "Enter an Azure OpenAI deployment name without slashes.",
        retryable = false,
    )

    private companion object {
        const val TRANSCRIPTION_API_VERSION = "2024-06-01"
        const val CHAT_API_VERSION = "2024-10-21"
    }
}

internal fun azureOpenAiEndpoint(
    baseUrl: String,
    deployment: String,
    route: String,
    apiVersion: String,
): HttpUrl? {
    val base = baseUrl.trim().trimEnd('/').toHttpUrlOrNull() ?: return null
    if (base.query != null) return null
    if (!base.allowsProviderTraffic()) return null
    val builder = base.newBuilder()
    val segments = base.pathSegments.filter { it.isNotEmpty() }
    val endsAtDeployments = segments.size >= 2 &&
        segments[segments.lastIndex - 1] == "openai" &&
        segments.last() == "deployments"
    when {
        endsAtDeployments -> Unit
        segments.lastOrNull() == "openai" -> builder.addPathSegment("deployments")
        segments.contains("deployments") -> return null
        else -> builder.addPathSegments("openai/deployments")
    }
    builder.addPathSegment(deployment)
    builder.addPathSegments(route)
    builder.addQueryParameter("api-version", apiVersion)
    return builder.build()
}
