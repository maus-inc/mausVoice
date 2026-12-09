package com.mausvoice.mobile.dictation

import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody

private val json = Json { ignoreUnknownKeys = true }
private val transcriptIdPattern = Regex("[A-Za-z0-9_-]{1,64}")

class DeepgramProvider(
    private val client: OkHttpClient,
) : TranscriptionProvider {
    override suspend fun transcribe(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext missingCredential()
        val model = request.model.ifBlank { "nova-3" }
        val language = request.language.trim()
        val query = buildList {
            add("model" to model)
            add("punctuate" to "true")
            add("smart_format" to "true")
            if (language.isNotBlank() && language != "auto") {
                add("language" to language)
            } else {
                add("detect_language" to "true")
            }
        }
        val httpRequest = Request.Builder()
            .url(providerEndpoint(baseUrl, "v1/listen", query) ?: return@withContext invalidBaseUrl())
            .header("Authorization", "Token ${apiKey.trim()}")
            .post(request.audioFile.asRequestBody("audio/wav".toMediaType()))
            .build()
        runCatching {
            client.newCall(httpRequest).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@use providerFailure(response.code, text)
                val parsed = json.parseToJsonElement(text).jsonObject
                val transcript = parsed["results"]?.jsonObject
                    ?.get("channels")?.jsonArray?.firstOrNull()?.jsonObject
                    ?.get("alternatives")?.jsonArray?.firstOrNull()?.jsonObject
                    ?.get("transcript")?.jsonPrimitive?.content?.trim().orEmpty()
                if (transcript.isBlank()) {
                    TranscriptionResult.Failure("invalid_response", "Deepgram returned no transcript.", true)
                } else {
                    TranscriptionResult.Success(transcript)
                }
            }
        }.getOrElse(::networkFailure)
    }
}

class ElevenLabsProvider(
    private val client: OkHttpClient,
) : TranscriptionProvider {
    override suspend fun transcribe(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext missingCredential()
        val body = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart("model_id", request.model.ifBlank { "scribe_v2" })
            .addFormDataPart(
                "file",
                "dictation.wav",
                request.audioFile.asRequestBody("audio/wav".toMediaType()),
            )
            .apply {
                if (request.language.isNotBlank() && request.language != "auto") {
                    addFormDataPart("language_code", request.language)
                }
            }
            .build()
        val httpRequest = Request.Builder()
            .url(providerEndpoint(baseUrl, "v1/speech-to-text") ?: return@withContext invalidBaseUrl())
            .header("xi-api-key", apiKey.trim())
            .post(body)
            .build()
        runCatching {
            client.newCall(httpRequest).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@use providerFailure(response.code, text)
                val transcript = json.parseToJsonElement(text).jsonObject["text"]
                    ?.jsonPrimitive?.content?.trim().orEmpty()
                if (transcript.isBlank()) {
                    TranscriptionResult.Failure("invalid_response", "ElevenLabs returned no transcript.", true)
                } else {
                    TranscriptionResult.Success(transcript)
                }
            }
        }.getOrElse(::networkFailure)
    }
}

class AzureSpeechProvider(
    private val client: OkHttpClient,
) : TranscriptionProvider {
    override suspend fun transcribe(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext missingCredential()
        val language = request.model.ifBlank { request.language.ifBlank { "en-US" } }
        val base = baseUrl.trim().trimEnd('/').toHttpUrlOrNull() ?: return@withContext invalidBaseUrl()
        val endpoint = if (base.encodedPath.contains("/speech/recognition")) {
            base
        } else {
            providerEndpoint(
                baseUrl,
                "speech/recognition/conversation/cognitiveservices/v1",
                listOf("language" to language),
            ) ?: return@withContext invalidBaseUrl()
        }
        val httpRequest = Request.Builder()
            .url(endpoint)
            .header("Ocp-Apim-Subscription-Key", apiKey.trim())
            .header("Accept", "application/json")
            .post(
                request.audioFile.asRequestBody(
                    "audio/wav; codecs=\"audio/pcm\"; samplerate=16000".toMediaType(),
                ),
            )
            .build()
        runCatching {
            client.newCall(httpRequest).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@use providerFailure(response.code, text)
                val parsed = json.parseToJsonElement(text).jsonObject
                val status = parsed["RecognitionStatus"]?.jsonPrimitive?.content.orEmpty()
                if (status != "Success") {
                    return@use TranscriptionResult.Failure(
                        "invalid_response",
                        "Azure did not recognize speech (${status.ifBlank { "unknown" }}).",
                        true,
                    )
                }
                val transcript = parsed["DisplayText"]?.jsonPrimitive?.content
                    ?: parsed["NBest"]?.jsonArray?.firstOrNull()?.jsonObject
                        ?.get("Display")?.jsonPrimitive?.content
                    ?: ""
                if (transcript.isBlank()) {
                    TranscriptionResult.Failure("invalid_response", "Azure returned no transcript.", true)
                } else {
                    TranscriptionResult.Success(transcript.trim())
                }
            }
        }.getOrElse(::networkFailure)
    }
}

class AssemblyAiProvider(
    private val client: OkHttpClient,
) : TranscriptionProvider {
    override suspend fun transcribe(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext missingCredential()
        val upload = Request.Builder()
            .url(providerEndpoint(baseUrl, "v2/upload") ?: return@withContext invalidBaseUrl())
            .header("Authorization", apiKey.trim())
            .post(request.audioFile.asRequestBody("application/octet-stream".toMediaType()))
            .build()
        val uploadUrl = try {
            client.newCall(upload).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@withContext providerFailure(response.code, text)
                json.parseToJsonElement(text).jsonObject["upload_url"]?.jsonPrimitive?.content.orEmpty()
            }
        } catch (error: Exception) {
            return@withContext networkFailure(error)
        }
        if (uploadUrl.isBlank()) {
            return@withContext TranscriptionResult.Failure(
                "invalid_response",
                "AssemblyAI did not return an upload URL.",
                true,
            )
        }
        val payload = buildJsonObject {
            put("audio_url", uploadUrl)
            put("speech_models", buildJsonArray {
                add(JsonPrimitive(request.model.ifBlank { "universal-3-5-pro" }))
            })
            if (request.language.isNotBlank() && request.language != "auto") {
                put("language_code", request.language)
            }
        }
        val create = Request.Builder()
            .url(providerEndpoint(baseUrl, "v2/transcript") ?: return@withContext invalidBaseUrl())
            .header("Authorization", apiKey.trim())
            .post(payload.toString().toRequestBody("application/json".toMediaType()))
            .build()
        val transcriptId = try {
            client.newCall(create).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@withContext providerFailure(response.code, text)
                json.parseToJsonElement(text).jsonObject["id"]?.jsonPrimitive?.content.orEmpty()
            }
        } catch (error: Exception) {
            return@withContext networkFailure(error)
        }
        if (!transcriptId.matches(transcriptIdPattern)) {
            return@withContext TranscriptionResult.Failure(
                "invalid_response",
                "AssemblyAI did not return a usable transcript id.",
                true,
            )
        }
        val pollPath = "v2/transcript/$transcriptId"
        repeat(120) {
            delay(1_000)
            val poll = Request.Builder()
                .url(providerEndpoint(baseUrl, pollPath) ?: return@withContext invalidBaseUrl())
                .header("Authorization", apiKey.trim())
                .get()
                .build()
            val result = runCatching {
                client.newCall(poll).execute().use { response ->
                    val text = responseText(response)
                    if (!response.isSuccessful) return@use providerFailure(response.code, text)
                    val parsed = json.parseToJsonElement(text).jsonObject
                    when (parsed["status"]?.jsonPrimitive?.content) {
                        "completed" -> TranscriptionResult.Success(
                            parsed["text"]?.jsonPrimitive?.content?.trim().orEmpty(),
                        )
                        "error" -> TranscriptionResult.Failure(
                            "invalid_response",
                            parsed["error"]?.jsonPrimitive?.content ?: "AssemblyAI failed.",
                            false,
                        )
                        else -> null
                    }
                }
            }.getOrElse { return@withContext networkFailure(it) }
            if (result is TranscriptionResult.Success && result.text.isBlank()) {
                return@withContext TranscriptionResult.Failure(
                    "invalid_response",
                    "AssemblyAI returned no transcript.",
                    true,
                )
            }
            if (result != null) return@withContext result
        }
        TranscriptionResult.Failure("timeout", "AssemblyAI timed out.", true)
    }
}

class GeminiProvider(
    private val client: OkHttpClient,
) : TranscriptionProvider {
    override suspend fun transcribe(
        request: TranscriptionRequest,
        baseUrl: String,
        apiKey: String,
    ): TranscriptionResult = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext missingCredential()
        val bytes = runCatching { request.audioFile.readBytes() }.getOrElse { return@withContext networkFailure(it) }
        if (bytes.size > MAX_INLINE_BYTES) {
            return@withContext TranscriptionResult.Failure(
                "invalid_request",
                "This recording is too long for Gemini. Keep it under two minutes.",
                false,
            )
        }
        val audio = Base64.encodeToString(bytes, Base64.NO_WRAP)
        val prompt = buildString {
            append("Transcribe this audio accurately. Return only the transcript.")
            if (request.language.isNotBlank() && request.language != "auto") {
                append(" The audio is in ").append(request.language).append('.')
            }
            if (request.prompt.isNotBlank()) append(" Context: ").append(request.prompt)
        }
        val payload = buildJsonObject {
            put("contents", buildJsonArray {
                add(buildJsonObject {
                    put("role", "user")
                    put("parts", buildJsonArray {
                        add(buildJsonObject {
                            put("inlineData", buildJsonObject {
                                put("mimeType", "audio/wav")
                                put("data", audio)
                            })
                        })
                        add(buildJsonObject { put("text", prompt) })
                    })
                })
            })
        }
        val model = request.model.ifBlank { "gemini-2.5-flash" }
        val endpoint = providerEndpoint(
            baseUrl,
            "models/$model:generateContent",
            listOf("key" to apiKey.trim()),
        ) ?: return@withContext invalidBaseUrl()
        val httpRequest = Request.Builder()
            .url(endpoint)
            .post(payload.toString().toRequestBody("application/json".toMediaType()))
            .build()
        runCatching {
            client.newCall(httpRequest).execute().use { response ->
                val text = responseText(response)
                if (!response.isSuccessful) return@use providerFailure(response.code, text)
                val parsed = json.parseToJsonElement(text).jsonObject
                val transcript = parsed["candidates"]?.jsonArray?.firstOrNull()?.jsonObject
                    ?.get("content")?.jsonObject?.get("parts")?.jsonArray
                    ?.mapNotNull { part ->
                        part.jsonObject["text"]?.jsonPrimitive?.content
                            ?: part.jsonObject["audioTranscription"]?.jsonObject
                                ?.get("text")?.jsonPrimitive?.content
                    }
                    ?.joinToString(" ")?.trim().orEmpty()
                if (transcript.isBlank()) {
                    TranscriptionResult.Failure("invalid_response", "Gemini returned no transcript.", true)
                } else {
                    TranscriptionResult.Success(transcript)
                }
            }
        }.getOrElse(::networkFailure)
    }

    private companion object {
        const val MAX_INLINE_BYTES = 10 * 1024 * 1024
    }
}

