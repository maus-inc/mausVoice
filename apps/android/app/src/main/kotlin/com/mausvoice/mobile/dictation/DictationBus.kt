package com.mausvoice.mobile.dictation

import com.mausvoice.mobile.core.DictationState
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class DictationSnapshot(
    val state: DictationState = DictationState.Idle,
    val interimText: String? = null,
    val finalText: String? = null,
    val errorMessage: String? = null,
    val notice: String? = null,
    val awaitingReview: Boolean = false,
)

/**
 * Process-wide dictation state so the activity, the foreground service and
 * the floating control observe one lifecycle. The insert callback is supplied
 * by whichever component owns a valid target field.
 */
object DictationBus {
    private val mutableState = MutableStateFlow(DictationSnapshot())
    val state: StateFlow<DictationSnapshot> = mutableState.asStateFlow()

    @Volatile
    var deliverTranscript: ((String) -> Boolean)? = null

    fun publish(snapshot: DictationSnapshot) {
        mutableState.value = snapshot
    }

    fun reset() {
        mutableState.value = DictationSnapshot()
    }
}
