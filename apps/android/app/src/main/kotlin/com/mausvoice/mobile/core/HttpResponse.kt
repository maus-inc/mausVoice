package com.mausvoice.mobile.core

import okhttp3.Response
import java.io.IOException

internal const val DEFAULT_MAX_RESPONSE_BYTES = 4L * 1024 * 1024

/**
 * Reads at most [maxBytes] from the response. A provider that returns a larger
 * body is treated as a transport failure instead of being buffered without a
 * limit.
 */
internal fun Response.readBoundedText(maxBytes: Long = DEFAULT_MAX_RESPONSE_BYTES): String {
    val source = body?.source() ?: return ""
    if (source.request(maxBytes + 1)) {
        throw IOException("Response body exceeds $maxBytes bytes")
    }
    return source.readUtf8()
}
