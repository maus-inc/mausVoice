package com.mausvoice.mobile.dictation

import java.io.File

/**
 * Retained WAVs live under one app-owned directory. Deletion is confined to
 * that directory so a stale or injected path cannot remove an unrelated file.
 */
object TranscriptAudio {
    private val ENTRY_ID_PATTERN = Regex("[A-Za-z0-9-]{1,64}")

    fun retain(source: File, root: File, entryId: String): File? {
        if (!source.isFile || !entryId.matches(ENTRY_ID_PATTERN)) return null
        root.mkdirs()
        val target = File(root, "$entryId.wav")
        return runCatching { source.copyTo(target, overwrite = true) }.getOrNull()
    }

    fun resolve(path: String?, root: File): File? {
        if (path.isNullOrBlank()) return null
        val canonicalRoot = runCatching { root.canonicalFile }.getOrNull() ?: return null
        val target = runCatching { File(path).canonicalFile }.getOrNull() ?: return null
        return target.takeIf {
            it.path.startsWith(canonicalRoot.path + File.separator) && it.isFile
        }
    }

    fun delete(path: String?, root: File) {
        resolve(path, root)?.let { runCatching { it.delete() } }
    }
}
