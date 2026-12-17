package com.mausvoice.mobile.core

sealed interface DictationState {
    data object Idle : DictationState
    data object Recording : DictationState
    data class Transcribing(val finalText: String?) : DictationState
    data object PostProcessing : DictationState
    data object Inserting : DictationState
    data object Done : DictationState
    data object Cancelled : DictationState
    data class Error(val code: LinkErrorCode, val message: String) : DictationState
}

sealed interface DictationEvent {
    data object Start : DictationEvent
    data object StopRequested : DictationEvent
    data class TranscriptReady(val text: String, val postProcessing: Boolean) : DictationEvent
    data object PostProcessed : DictationEvent
    data object Inserted : DictationEvent
    data object Cancel : DictationEvent
    data class Failed(val code: LinkErrorCode, val message: String) : DictationEvent
}

/**
 * The dictation lifecycle. Only a user action moves the machine out of
 * [DictationState.Idle], and a cancel or failure releases capture from every
 * active state, so an interrupted take cannot leave a recorder running.
 */
class DictationStateMachine(initial: DictationState = DictationState.Idle) {
    var state: DictationState = initial
        private set

    fun on(event: DictationEvent): DictationState {
        state = when (event) {
            is DictationEvent.Start -> when (state) {
                is DictationState.Idle, is DictationState.Done,
                is DictationState.Cancelled, is DictationState.Error,
                -> DictationState.Recording
                else -> state
            }
            is DictationEvent.StopRequested -> when (state) {
                is DictationState.Recording -> DictationState.Transcribing(null)
                else -> state
            }
            is DictationEvent.TranscriptReady -> when (state) {
                is DictationState.Transcribing ->
                    if (event.postProcessing) DictationState.PostProcessing
                    else DictationState.Inserting
                else -> state
            }
            is DictationEvent.PostProcessed -> when (state) {
                is DictationState.PostProcessing -> DictationState.Inserting
                else -> state
            }
            is DictationEvent.Inserted -> when (state) {
                is DictationState.Inserting -> DictationState.Done
                else -> state
            }
            is DictationEvent.Cancel -> when (state) {
                is DictationState.Idle, is DictationState.Done,
                is DictationState.Cancelled, is DictationState.Error,
                -> state
                else -> DictationState.Cancelled
            }
            is DictationEvent.Failed -> when (state) {
                is DictationState.Idle, is DictationState.Done,
                is DictationState.Cancelled,
                -> state
                else -> DictationState.Error(event.code, event.message)
            }
        }
        return state
    }

    fun reset() {
        state = DictationState.Idle
    }
}
