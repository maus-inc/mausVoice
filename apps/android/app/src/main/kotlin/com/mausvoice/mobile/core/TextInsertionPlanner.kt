package com.mausvoice.mobile.core

sealed interface InsertionPlan {
    data class Replace(
        val newText: String,
        val selectionStart: Int,
        val selectionEnd: Int,
    ) : InsertionPlan

    data object Unsupported : InsertionPlan
}

/**
 * Computes the text and selection for an insertion at the current selection.
 *
 * `AccessibilityNodeInfo.ACTION_SET_TEXT` replaces the whole field and leaves
 * the cursor at the end, so the caller must set this computed text and then
 * restore [InsertionPlan.Replace.selectionStart]. When the selection is not
 * valid for the reported text the plan is [InsertionPlan.Unsupported] and the
 * caller keeps the transcript on the clipboard instead of overwriting a field.
 *
 * Offsets are UTF-16 indices, matching Android's `Selection` and Kotlin String
 * indexing, so emoji and surrogate pairs stay intact.
 */
object TextInsertionPlanner {
    fun plan(
        existing: String,
        selectionStart: Int,
        selectionEnd: Int,
        insertion: String,
    ): InsertionPlan {
        if (selectionStart < 0 || selectionEnd < 0) return InsertionPlan.Unsupported
        if (selectionStart > selectionEnd) return InsertionPlan.Unsupported
        if (selectionEnd > existing.length) return InsertionPlan.Unsupported
        val newText = existing.substring(0, selectionStart) + insertion + existing.substring(selectionEnd)
        val cursor = selectionStart + insertion.length
        return InsertionPlan.Replace(newText = newText, selectionStart = cursor, selectionEnd = cursor)
    }
}
