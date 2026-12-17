package com.mausvoice.mobile.dictation

import com.mausvoice.mobile.core.readBoundedText
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Response

internal fun HttpUrl.allowsProviderTraffic(): Boolean =
    scheme == "https" || host == "localhost" || host == "127.0.0.1"

internal fun providerFailure(status: Int, body: String): TranscriptionResult.Failure {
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

internal fun missingCredential(): TranscriptionResult.Failure = TranscriptionResult.Failure(
    code = "missing_credential",
    message = "Add an API key for this provider in Settings.",
    retryable = false,
)

internal fun invalidBaseUrl(): TranscriptionResult.Failure = TranscriptionResult.Failure(
    code = "invalid_configuration",
    message = "Set a valid provider URL in Settings.",
    retryable = false,
)

internal fun networkFailure(error: Throwable): TranscriptionResult.Failure =
    TranscriptionResult.Failure(
        code = "network_error",
        message = error.message ?: "Could not reach the provider.",
        retryable = true,
    )

internal fun responseText(response: Response): String = response.readBoundedText()

internal fun providerEndpoint(
    baseUrl: String,
    path: String,
    query: List<Pair<String, String>> = emptyList(),
): HttpUrl? {
    val base = baseUrl.trim().trimEnd('/').toHttpUrlOrNull() ?: return null
    if (!base.allowsProviderTraffic()) return null
    val builder = base.newBuilder().addPathSegments(path)
    for ((name, value) in query) {
        if (value.isNotBlank()) builder.addQueryParameter(name, value)
    }
    return builder.build()
}
