package com.mausvoice.mobile.core

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class HttpResponseTest {
    private fun response(body: String): Response = Response.Builder()
        .request(Request.Builder().url("https://example.com/v1").build())
        .protocol(Protocol.HTTP_1_1)
        .code(200)
        .message("OK")
        .body(body.toResponseBody("text/plain".toMediaType()))
        .build()

    @Test
    fun readsABodyWithinTheLimit() {
        response("""{"text":"hello"}""").use {
            assertEquals("""{"text":"hello"}""", it.readBoundedText(maxBytes = 64))
        }
    }

    @Test
    fun rejectsABodyAboveTheLimit() {
        response("0123456789").use {
            assertFailsWith<IOException> { it.readBoundedText(maxBytes = 9) }
        }
    }
}
