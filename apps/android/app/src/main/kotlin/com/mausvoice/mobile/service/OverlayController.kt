package com.mausvoice.mobile.service

import android.accessibilityservice.AccessibilityService
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.util.Log
import android.view.Gravity
import android.view.WindowManager
import com.mausvoice.mobile.core.DictationState
import com.mausvoice.mobile.data.OverlayPreferences

/**
 * Owns the accessibility overlay window. It prefers the focused field's bounds
 * so the control sits beside the field and above the keyboard, and falls back
 * to the bottom-right corner when no bounds are available. A user drag becomes
 * the remembered position, so the control never fights a deliberate placement.
 */
class OverlayController(
    private val service: AccessibilityService,
    private val preferences: () -> OverlayPreferences,
) {
    private val windowManager = service.getSystemService(WindowManager::class.java)
    private val positionPrefs =
        service.getSharedPreferences("mausvoice_overlay_position", android.content.Context.MODE_PRIVATE)
    private var view: FloatingControlView? = null
    private var params: WindowManager.LayoutParams? = null
    private var customPosition = positionPrefs.getBoolean(KEY_CUSTOM, false)
    private var customX = positionPrefs.getInt(KEY_X, 0)
    private var customY = positionPrefs.getInt(KEY_Y, 0)

    var onTap: (() -> Unit)? = null

    fun setState(state: DictationState) {
        view?.state = state
    }

    fun show(bounds: Rect?, compact: Boolean) {
        val prefs = preferences()
        if (!prefs.enabled) {
            hide()
            return
        }
        val control = view ?: FloatingControlView(service).also {
            it.onTap = { onTap?.invoke() }
            it.onDrag = { x, y -> moveTo(x, y) }
            it.onDragEnd = { x, y -> commitPosition(x, y) }
            view = it
        }
        control.sizeDp = if (compact) (prefs.sizeDp - 8).coerceAtLeast(44) else prefs.sizeDp
        control.opacity = prefs.opacity
        control.showIdleDot = prefs.idleDotEnabled

        val screen = screenBounds()
        val size = (control.sizeDp * service.resources.displayMetrics.density).toInt()
        val target = if (customPosition) {
            clamp(customX, customY, size, screen)
        } else {
            positionFor(bounds, size, screen)
        }
        val layoutParams = params ?: WindowManager.LayoutParams(
            size,
            size,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
        }
        layoutParams.width = size
        layoutParams.height = size
        layoutParams.x = target.first
        layoutParams.y = target.second
        if (params == null) {
            val attached = runCatching { windowManager.addView(control, layoutParams) }
            if (attached.isFailure) {
                Log.w(TAG, "Unable to attach the floating control", attached.exceptionOrNull())
                view = null
                return
            }
            params = layoutParams
        } else {
            val updated = runCatching { windowManager.updateViewLayout(control, layoutParams) }
            if (updated.isFailure) {
                Log.w(TAG, "Unable to move the floating control, reattaching", updated.exceptionOrNull())
                runCatching { windowManager.removeView(control) }
                view = null
                params = null
            }
        }
    }

    fun hide() {
        val control = view ?: return
        runCatching { windowManager.removeView(control) }
        view = null
        params = null
    }

    fun destroy() {
        hide()
    }

    private fun moveTo(rawX: Float, rawY: Float) {
        val control = view ?: return
        val size = (control.sizeDp * service.resources.displayMetrics.density).toInt()
        val screen = screenBounds()
        val target = clamp(
            (rawX - size / 2f).toInt(),
            (rawY - size / 2f).toInt(),
            size,
            screen,
        )
        params?.let {
            it.x = target.first
            it.y = target.second
            runCatching { windowManager.updateViewLayout(control, it) }
        }
    }

    private fun commitPosition(rawX: Float, rawY: Float) {
        val control = view ?: return
        val size = (control.sizeDp * service.resources.displayMetrics.density).toInt()
        val screen = screenBounds()
        val target = clamp(
            (rawX - size / 2f).toInt(),
            (rawY - size / 2f).toInt(),
            size,
            screen,
        )
        customPosition = true
        customX = target.first
        customY = target.second
        positionPrefs.edit()
            .putBoolean(KEY_CUSTOM, true)
            .putInt(KEY_X, customX)
            .putInt(KEY_Y, customY)
            .apply()
    }

    private fun positionFor(bounds: Rect?, size: Int, screen: Rect): Pair<Int, Int> {
        val margin = (8 * service.resources.displayMetrics.density).toInt()
        if (bounds == null) {
            return clamp(screen.right - size - margin, (screen.height() * 0.62f).toInt(), size, screen)
        }
        var y = bounds.bottom + margin
        if (y + size > screen.bottom - margin * 4) {
            y = bounds.top - size - margin
        }
        var x = bounds.right - size
        if (x < screen.left + margin) x = screen.left + margin
        return clamp(x, y, size, screen)
    }

    private fun clamp(x: Int, y: Int, size: Int, screen: Rect): Pair<Int, Int> {
        val margin = (4 * service.resources.displayMetrics.density).toInt()
        val maxX = (screen.right - size - margin).coerceAtLeast(screen.left + margin)
        val maxY = (screen.bottom - size - margin).coerceAtLeast(screen.top + margin)
        return x.coerceIn(screen.left + margin, maxX) to y.coerceIn(screen.top + margin, maxY)
    }

    private fun screenBounds(): Rect {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            windowManager.currentWindowMetrics.bounds
        } else {
            @Suppress("DEPRECATION")
            val display = windowManager.defaultDisplay
            val point = android.graphics.Point()
            @Suppress("DEPRECATION")
            display.getRealSize(point)
            Rect(0, 0, point.x, point.y)
        }
    }

    private companion object {
        const val TAG = "MausVoiceOverlay"
        const val KEY_CUSTOM = "custom"
        const val KEY_X = "x"
        const val KEY_Y = "y"
    }
}
