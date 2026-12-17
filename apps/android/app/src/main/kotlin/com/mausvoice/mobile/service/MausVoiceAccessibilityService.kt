package com.mausvoice.mobile.service

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Rect
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.core.content.ContextCompat
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.mausvoice.mobile.container
import com.mausvoice.mobile.core.DictationState
import com.mausvoice.mobile.core.Eligibility
import com.mausvoice.mobile.core.FieldEligibility
import com.mausvoice.mobile.core.FieldSignals
import com.mausvoice.mobile.core.InsertionPlan
import com.mausvoice.mobile.core.TextInsertionPlanner
import com.mausvoice.mobile.dictation.DictationBus
import com.mausvoice.mobile.ui.DictationLaunchActivity
import com.mausvoice.mobile.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Observes focus, selection and window state. It never captures keystrokes,
 * never reads the screen outside the focused field, and never replaces the
 * system keyboard.
 * The control is an accessibility overlay, and insertion goes through the
 * field's own accessibility actions so the user's keyboard keeps working.
 */
class MausVoiceAccessibilityService : AccessibilityService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var overlay: OverlayController
    private var targetNode: AccessibilityNodeInfo? = null
    private var targetIdentity: TargetIdentity? = null
    private var frozenTarget: AccessibilityNodeInfo? = null
    private var frozenIdentity: TargetIdentity? = null
    private var lastBounds: Rect? = null
    private val handler = Handler(Looper.getMainLooper())
    private var imeHideScheduled = false
    private val hideForIme = Runnable {
        imeHideScheduled = false
        if (!isImeVisible() && !isActiveState(DictationBus.state.value.state)) {
            overlay.hide()
            clearTarget()
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        serviceInfo = serviceInfo?.apply {
            eventTypes = AccessibilityEvent.TYPE_VIEW_FOCUSED or
                AccessibilityEvent.TYPE_VIEW_TEXT_SELECTION_CHANGED or
                AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or
                AccessibilityEvent.TYPE_WINDOWS_CHANGED
            flags = flags or AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
                AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
        }
        overlay = OverlayController(this) { container().preferences.overlay() }
        overlay.onTap = { onOverlayTap() }
        DictationBus.deliverTranscript = { text -> insertText(text) }
        container().linkManager.remoteTextSink = { text -> insertText(text) }
        scope.launch {
            DictationBus.state.collect { snapshot ->
                overlay.setState(snapshot.state)
                when (snapshot.state) {
                    is DictationState.Recording -> {
                        if (frozenTarget == null) freezeTarget()
                        showRecording()
                    }
                    is DictationState.Done,
                    is DictationState.Cancelled,
                    is DictationState.Error,
                    -> {
                        clearFrozen()
                        refreshFocus()
                    }
                    else -> Unit
                }
            }
        }
        refreshFocus()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val type = event?.eventType ?: return
        when (type) {
            AccessibilityEvent.TYPE_VIEW_FOCUSED,
            AccessibilityEvent.TYPE_VIEW_TEXT_SELECTION_CHANGED,
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED,
            AccessibilityEvent.TYPE_WINDOWS_CHANGED,
            -> refreshFocus()
        }
    }

    override fun onInterrupt() {
        overlay.hide()
        clearTarget()
        clearFrozen()
    }

    override fun onDestroy() {
        DictationBus.deliverTranscript = null
        container().linkManager.remoteTextSink = null
        scope.cancel()
        handler.removeCallbacks(hideForIme)
        if (::overlay.isInitialized) overlay.destroy()
        clearTarget()
        clearFrozen()
        super.onDestroy()
    }

    private fun refreshFocus() {
        val state = DictationBus.state.value.state
        if (isActiveState(state)) {
            showRecording()
            return
        }
        val prefs = container().preferences.overlay()
        if (!prefs.enabled) {
            overlay.hide()
            clearTarget()
            return
        }
        val imeVisible = isImeVisible()
        if (prefs.hideWhenKeyboardClosed && !imeVisible) {
            if (!imeHideScheduled) {
                imeHideScheduled = true
                handler.postDelayed(hideForIme, IME_SETTLE_MS)
            }
        } else {
            handler.removeCallbacks(hideForIme)
            imeHideScheduled = false
        }
        val node = focusedNode()
        if (node == null) {
            if (!imeVisible) {
                overlay.hide()
                clearTarget()
            }
            return
        }
        val eligibility = FieldEligibility.evaluate(signals(node))
        if (eligibility !is Eligibility.Eligible) {
            overlay.hide()
            clearTarget()
            return
        }
        rememberTarget(node)
        val bounds = Rect().also { node.getBoundsInScreen(it) }
        lastBounds = bounds
        overlay.show(bounds, compact = eligibility.compact)
    }

    private fun isActiveState(state: DictationState): Boolean =
        state is DictationState.Recording ||
            state is DictationState.Transcribing ||
            state is DictationState.PostProcessing ||
            state is DictationState.Inserting

    private fun showRecording() {
        val held = frozenTarget
        val bounds = if (held != null && held.refresh()) {
            Rect().also { held.getBoundsInScreen(it) }
        } else {
            lastBounds
        }
        overlay.show(bounds, compact = false)
    }

    private fun insertText(text: String): Boolean {
        if (text.isBlank()) return false
        val node = insertionTarget() ?: return false
        if (FieldEligibility.evaluate(signals(node)) !is Eligibility.Eligible) return false
        node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val existing = node.text?.toString().orEmpty()
        val start = node.textSelectionStart.takeIf { it >= 0 } ?: existing.length
        val end = node.textSelectionEnd.takeIf { it >= 0 } ?: existing.length
        val plan = TextInsertionPlanner.plan(existing, start, end, text) as? InsertionPlan.Replace
            ?: return false
        val setArgs = Bundle().apply {
            putCharSequence(
                AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                plan.newText,
            )
        }
        val supportsSetText = node.actionList.any { it.id == AccessibilityNodeInfo.ACTION_SET_TEXT }
        if (supportsSetText &&
            node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, setArgs)
        ) {
            val refreshed = focusedNode()
            if (refreshed != null) {
                val selectionArgs = Bundle().apply {
                    putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, plan.selectionStart)
                    putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, plan.selectionEnd)
                }
                refreshed.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selectionArgs)
            }
            return true
        }
        val clipboard = getSystemService(ClipboardManager::class.java)
        clipboard?.setPrimaryClip(ClipData.newPlainText("mausVoice", text))
        return node.performAction(AccessibilityNodeInfo.ACTION_PASTE)
    }

    private fun onOverlayTap() {
        when (DictationBus.state.value.state) {
            is DictationState.Recording -> {
                DictationService.stop(this)
                return
            }
            is DictationState.Transcribing,
            is DictationState.PostProcessing,
            is DictationState.Inserting,
            -> {
                Toast.makeText(this, "Finishing the last take.", Toast.LENGTH_SHORT).show()
                return
            }
            else -> Unit
        }
        freezeTarget()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            val started = runCatching { DictationService.start(this) }
            if (started.isSuccess) return
            startFromForegroundActivity()
        } else {
            openMainActivityForPermission()
        }
    }

    private fun startFromForegroundActivity() {
        startActivity(
            Intent(this, DictationLaunchActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    private fun openMainActivityForPermission() {
        Toast.makeText(
            this,
            "Microphone permission is required. Open Permissions to enable it.",
            Toast.LENGTH_LONG,
        ).show()
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    private fun focusedNode(): AccessibilityNodeInfo? =
        rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)

    /**
     * Reuses the node captured when the control appeared, so a take returns to
     * the field the user was editing. If that node is stale, the current focus
     * is accepted only when its identity matches. A mismatch returns null and
     * the caller falls back to the clipboard.
     */
    private fun insertionTarget(): AccessibilityNodeInfo? {
        val frozen = frozenTarget
        if (frozen != null) {
            val expected = frozenIdentity
            if (expected != null && frozen.refresh() && identityOf(frozen) == expected) return frozen
            return null
        }
        val held = targetNode
        val expected = targetIdentity
        if (held != null) {
            if (expected != null && held.refresh() && identityOf(held) == expected) return held
            clearTarget()
            return null
        }
        return focusedNode()
    }

    private fun freezeTarget() {
        if (frozenTarget != null) return
        val node = targetNode ?: focusedNode() ?: return
        if (FieldEligibility.evaluate(signals(node)) !is Eligibility.Eligible) return
        frozenIdentity = identityOf(node)
        lastBounds = Rect().also { node.getBoundsInScreen(it) }
        @Suppress("DEPRECATION")
        frozenTarget = AccessibilityNodeInfo.obtain(node)
    }

    private fun clearFrozen() {
        frozenTarget?.recycle()
        frozenTarget = null
        frozenIdentity = null
    }

    private fun rememberTarget(node: AccessibilityNodeInfo) {
        if (DictationBus.state.value.state is DictationState.Recording) return
        val identity = identityOf(node)
        if (identity == targetIdentity && targetNode != null) return
        clearTarget()
        targetIdentity = identity
        @Suppress("DEPRECATION")
        targetNode = AccessibilityNodeInfo.obtain(node)
    }

    private fun clearTarget() {
        targetNode?.recycle()
        targetNode = null
        targetIdentity = null
    }

    private fun identityOf(node: AccessibilityNodeInfo): TargetIdentity = TargetIdentity(
        packageName = node.packageName?.toString().orEmpty(),
        className = node.className?.toString().orEmpty(),
        viewId = node.viewIdResourceName.orEmpty(),
        windowId = node.windowId,
        nodeHash = node.hashCode(),
    )

    private fun isImeVisible(): Boolean = runCatching {
        windows.any { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
    }.getOrDefault(false)

    private fun signals(node: AccessibilityNodeInfo): FieldSignals = FieldSignals(
        isEditable = node.isEditable,
        isPassword = node.isPassword,
        isVisible = node.isVisibleToUser,
        isEnabled = node.isEnabled,
        inputType = node.inputType,
        packageName = node.packageName?.toString().orEmpty(),
        className = node.className?.toString().orEmpty(),
        isSearchField = node.viewIdResourceName?.contains("search", ignoreCase = true) == true,
        ownPackageName = packageName,
    )

    private companion object {
        const val IME_SETTLE_MS = 180L
    }

    private data class TargetIdentity(
        val packageName: String,
        val className: String,
        val viewId: String,
        val windowId: Int,
        val nodeHash: Int,
    )
}
