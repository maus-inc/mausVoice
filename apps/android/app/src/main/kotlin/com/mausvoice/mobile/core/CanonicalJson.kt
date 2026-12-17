package com.mausvoice.mobile.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Canonical JSON matching the JavaScript `JSON.stringify` output used by the
 * TypeScript codec: object keys sorted ascending, no insignificant whitespace,
 * integral numbers without a decimal point, and only the mandatory escapes.
 *
 * The Kotlin, TypeScript and Rust codecs are all tested against
 * `packages/mobile-link/protocol/vectors.json`, so a divergence here fails a
 * unit test rather than corrupting a real session.
 */
object CanonicalJson {
    fun encode(element: JsonElement): String = buildString { appendElement(element) }

    private fun StringBuilder.appendElement(element: JsonElement) {
        when (element) {
            is JsonNull -> append("null")
            is JsonObject -> {
                append('{')
                val keys = element.keys.sorted()
                keys.forEachIndexed { index, key ->
                    if (index > 0) append(',')
                    appendString(key)
                    append(':')
                    appendElement(element.getValue(key))
                }
                append('}')
            }
            is JsonArray -> {
                append('[')
                element.forEachIndexed { index, child ->
                    if (index > 0) append(',')
                    appendElement(child)
                }
                append(']')
            }
            is JsonPrimitive -> appendPrimitive(element)
        }
    }

    private fun StringBuilder.appendPrimitive(primitive: JsonPrimitive) {
        if (primitive.isString) {
            appendString(primitive.content)
            return
        }
        if (primitive.content == "true" || primitive.content == "false") {
            append(primitive.content)
            return
        }
        append(normalizeNumber(primitive.content))
    }

    private fun normalizeNumber(raw: String): String {
        val asDouble = raw.toDoubleOrNull() ?: return raw
        if (asDouble.isFinite() && asDouble % 1.0 == 0.0 && !raw.contains('e', ignoreCase = true)) {
            return asDouble.toLong().toString()
        }
        return raw
    }

    private fun StringBuilder.appendString(value: String) {
        append('"')
        value.forEach { char ->
            when (char) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\b' -> append("\\b")
                '\u000C' -> append("\\f")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (char.code < 0x20) {
                    append("\\u")
                    append(char.code.toString(16).padStart(4, '0'))
                } else {
                    append(char)
                }
            }
        }
        append('"')
    }
}
