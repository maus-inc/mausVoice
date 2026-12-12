package com.mausvoice.mobile.dictation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProviderCatalogTest {
    @Test
    fun acceptsHttpsUrls() {
        assertNull(ProviderCatalog.baseUrlError("https://api.openai.com/v1"))
    }

    @Test
    fun acceptsLoopbackHttp() {
        assertNull(ProviderCatalog.baseUrlError("http://127.0.0.1:8000/v1"))
        assertNull(ProviderCatalog.baseUrlError("http://localhost:8000/v1"))
    }

    @Test
    fun rejectsCleartextToAnotherHost() {
        assertEquals(
            "Use HTTPS. Only 127.0.0.1 and localhost may use HTTP.",
            ProviderCatalog.baseUrlError("http://192.168.1.10:8000/v1"),
        )
        assertEquals(
            "Use HTTPS. Only 127.0.0.1 and localhost may use HTTP.",
            ProviderCatalog.baseUrlError("http://[::1]:8000/v1"),
        )
    }

    @Test
    fun rejectsCredentialsInTheUrl() {
        assertEquals(
            "Remove the username or password from the provider URL.",
            ProviderCatalog.baseUrlError("https://user:secret@api.example.com/v1"),
        )
    }

    @Test
    fun rejectsQueryAndFragment() {
        assertEquals(
            "Remove the query or fragment from the provider URL.",
            ProviderCatalog.baseUrlError("https://api.example.com/v1?key=abc"),
        )
    }

    @Test
    fun rejectsNonHttpSchemes() {
        assertEquals(
            "Enter a provider URL that starts with http:// or https://.",
            ProviderCatalog.baseUrlError("ftp://api.example.com/v1"),
        )
    }
}
