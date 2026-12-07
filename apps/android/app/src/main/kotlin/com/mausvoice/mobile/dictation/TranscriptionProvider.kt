package com.mausvoice.mobile.dictation

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.util.concurrent.TimeUnit

sealed interface TranscriptionResult {
    data class Success(val text: String) : TranscriptionResult
    data class Failure(
        val code: String,
        val message: String,
        val retryable: Boolean,
    ) : TranscriptionResult
}

data class TranscriptionRequest(
    val audioFile: File,
    val model: String,
    val language: String,
    val prompt: String,
)

/**
 * Provider contract. Android adapters talk HTTP directly instead of pulling a
 * desktop Node SDK into the app process. The OpenAI-compatible adapter covers
 * every provider that exposes the same audio and chat routes; a provider is
 * only listed as selectable when its adapter exists.
 */
interface TranscriptionProvider {
    suspend fun transcribe(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult
}

interface PostProcessor {
    suspend fun process(
        transcript: String,
        stylePrompt: String,
        model: String,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult
}

class OpenAiCompatibleProvider(
    private val client: OkHttpClient = defaultClient(),
) : TranscriptionProvider, PostProcessor {
    private val json = Json { ignoreUnknownKeys = true }

    override suspend fun transcribe(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) {
            return@withContext TranscriptionResult.Failure(
                code = "missing_credential",
                message = "Add an API key for this provider in Settings.",
                retryable = false,
            )
        }
        val body = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart("model", request.model)
            .addFormDataPart(
                "file",
                "dictation.wav",
                request.audioFile.asRequestBody("audio/wav".toMediaType()),
            )
            .addFormDataPart("response_format", "json")
            .apply {
                if (request.language.isNotBlank()) addFormDataPart("language", request.language)
                if (request.prompt.isNotBlank()) addFormDataPart("prompt", request.prompt)
            }
            .build()
        val httpRequest = Request.Builder()
            .url("${baseUrl.trimEnd('/')}/audio/transcriptions")
            .header("Authorization", "Bearer $apiKey")
            .post(body)
            .build()
        runCatching {
            client.newCall(httpRequest).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) return@use failure(response.code, text)
                val parsed = json.parseToJsonElement(text).jsonObject
                val transcript = parsed["text"]?.jsonPrimitive?.content
                    ?: return@use TranscriptionResult.Failure(
                        code = "invalid_response",
                        message = "The provider returned no transcript.",
                        retryable = true,
                    )
                TranscriptionResult.Success(transcript.trim())
            }
        }.getOrElse { error ->
            TranscriptionResult.Failure(
                code = "network_error",
                message = error.message ?: "Could not reach the provider.",
                retryable = true,
            )
        }
    }

    override suspend fun process(
        transcript: String,
        stylePrompt: String,
        model: String,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) {
            return@withContext TranscriptionResult.Failure(
                code = "missing_credential",
                message = "Add an API key for this provider in Settings.",
                retryable = false,
            )
        }
        val payload = JsonObject(
            mapOf(
                "model" to str(model),
                "messages" to JsonArray(
                    listOf(
                        JsonObject(
                            mapOf(
                                "role" to str("system"),
                                "content" to str(
                                    "Rewrite the dictated text. Preserve meaning. Return only the rewritten text.\n$stylePrompt",
                                ),
                            ),
                        ),
                        JsonObject(
                            mapOf(
                                "role" to str("user"),
                                "content" to str(transcript),
                            ),
                        ),
                    ),
                ),
            ),
        )
        val httpRequest = Request.Builder()
            .url("${baseUrl.trimEnd('/')}/chat/completions")
            .header("Authorization", "Bearer $apiKey")
            .post(payload.toString().toRequestBody("application/json".toMediaType()))
            .build()
        runCatching {
            client.newCall(httpRequest).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) return@use failure(response.code, text)
                val parsed = json.parseToJsonElement(text).jsonObject
                val content = parsed["choices"]?.jsonArray?.firstOrNull()
                    ?.jsonObject?.get("message")?.jsonObject?.get("content")?.jsonPrimitive?.content
                    ?: return@use TranscriptionResult.Failure(
                        code = "invalid_response",
                        message = "The provider returned no rewritten text.",
                        retryable = true,
                    )
                TranscriptionResult.Success(content.trim())
            }
        }.getOrElse { error ->
            TranscriptionResult.Failure(
                code = "network_error",
                message = error.message ?: "Could not reach the provider.",
                retryable = true,
            )
        }
    }

    suspend fun chat(
        turns: List<ChatTurn>,
        model: String,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) {
            return@withContext TranscriptionResult.Failure(
                code = "missing_credential",
                message = "Add an API key for this provider in Settings.",
                retryable = false,
            )
        }
        val payload = JsonObject(
            mapOf(
                "model" to str(model),
                "messages" to JsonArray(
                    turns.map { turn ->
                        JsonObject(
                            mapOf(
                                "role" to str(turn.role),
                                "content" to str(turn.content),
                            ),
                        )
                    },
                ),
            ),
        )
        val httpRequest = Request.Builder()
            .url("${baseUrl.trimEnd('/')}/chat/completions")
            .header("Authorization", "Bearer $apiKey")
            .post(payload.toString().toRequestBody("application/json".toMediaType()))
            .build()
        runCatching {
            client.newCall(httpRequest).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) return@use failure(response.code, text)
                val parsed = json.parseToJsonElement(text).jsonObject
                val content = parsed["choices"]?.jsonArray?.firstOrNull()
                    ?.jsonObject?.get("message")?.jsonObject?.get("content")?.jsonPrimitive?.content
                    ?: return@use TranscriptionResult.Failure(
                        code = "invalid_response",
                        message = "The provider returned no reply.",
                        retryable = true,
                    )
                TranscriptionResult.Success(content.trim())
            }
        }.getOrElse { error ->
            TranscriptionResult.Failure(
                code = "network_error",
                message = error.message ?: "Could not reach the provider.",
                retryable = true,
            )
        }
    }

    private fun failure(status: Int, body: String): TranscriptionResult.Failure {
        val code = when (status) {
            401, 403 -> "unauthorized"
            429 -> "rate_limited"
            in 500..599 -> "provider_unavailable"
            else -> "invalid_request"
        }
        return TranscriptionResult.Failure(
            code = code,
            message = "Provider request failed (HTTP $status). ${body.take(180)}".trim(),
            retryable = status == 429 || status >= 500,
        )
    }

    companion object {
        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .writeTimeout(120, TimeUnit.SECONDS)
            .build()
    }
}

data class ChatTurn(val role: String, val content: String)

private fun str(value: String): kotlinx.serialization.json.JsonPrimitive =
    kotlinx.serialization.json.JsonPrimitive(value)
