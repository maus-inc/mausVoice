package com.mausvoice.mobile.core

/**
 * A deliberately small, deterministic spoken-command set. Commands are applied
 * after the provider returns text and before insertion, so they work with every
 * provider. Anything not listed here is left to the model or the user.
 */
object SpokenCommands {
    private val newParagraph = Regex("(?i)\\bnew paragraph\\b")
    private val newLine = Regex("(?i)\\bnew line\\b")
    private val period = Regex("(?i)\\binsert (full stop|period)\\b")
    private val comma = Regex("(?i)\\binsert comma\\b")
    private val questionMark = Regex("(?i)\\binsert question mark\\b")
    private val exclamationMark = Regex("(?i)\\binsert exclamation (mark|point)\\b")
    private val spaceBeforePunctuation = Regex("\\s+([.,!?])")
    private val trailingSpaceBeforeNewline = Regex("[ \\t]+\\n")
    private val spacesAroundNewline = Regex("[ \\t]*\\n[ \\t]*")

    fun apply(text: String): String {
        var result = text
        result = newParagraph.replace(result, "\n\n")
        result = newLine.replace(result, "\n")
        result = spacesAroundNewline.replace(result, "\n")
        result = period.replace(result, ".")
        result = comma.replace(result, ",")
        result = questionMark.replace(result, "?")
        result = exclamationMark.replace(result, "!")
        result = spaceBeforePunctuation.replace(result, "$1")
        result = trailingSpaceBeforeNewline.replace(result, "\n")
        return result.trim()
    }
}
