package com.mausvoice.mobile.ui

fun providerLabel(id: String): String = when (id.lowercase()) {
    "openai" -> "OpenAI"
    "anthropic" -> "Anthropic"
    "groq" -> "Groq"
    "gemini" -> "Gemini"
    "deepgram" -> "Deepgram"
    "assemblyai" -> "AssemblyAI"
    "elevenlabs" -> "ElevenLabs"
    "azure" -> "Azure"
    "local" -> "On device"
    else -> id.replaceFirstChar(Char::uppercase).ifBlank { "Unknown" }
}
