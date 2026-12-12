package com.mausvoice.mobile.service

import android.accessibilityservice.AccessibilityService
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.util.Log
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityWindowInfo
import com.mausvoice.mobile.core.DictationState
import com.mausvoice.mobile.data.OverlayPreferences

/**
 * Owns the accessibility overlay window. The pill sits in the band between the
 * upper third of the display and the top edge of the keyboard. A drag moves it
 * inside that band and the position is remembered. It never covers the
 * keyboard, and it is never clamped to a keyboard that is still animating in.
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
        val width = control.preferredWidth()
        val height = control.preferredHeight()
        val target = if (customPosition) {
            clamp(customX, customY, width, height, screen)
        } else {
            positionFor(bounds, width, height, screen)
        }
        val layoutParams = params ?: WindowManager.LayoutParams(
            width,
            height,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
        }
        layoutParams.width = width
        layoutParams.height = height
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
        val width = control.preferredWidth()
        val height = control.preferredHeight()
        val screen = screenBounds()
        val target = clamp(
            (rawX - width / 2f).toInt(),
            (rawY - height / 2f).toInt(),
            width,
            height,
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
        val width = control.preferredWidth()
        val height = control.preferredHeight()
        val screen = screenBounds()
        val target = clamp(
            (rawX - width / 2f).toInt(),
            (rawY - height / 2f).toInt(),
            width,
            height,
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

    private fun positionFor(bounds: Rect?, width: Int, height: Int, screen: Rect): Pair<Int, Int> {
        val margin = (10 * service.resources.displayMetrics.density).toInt()
        val band = band(width, height, screen)
        val x = ((screen.width() - width) / 2).coerceIn(screen.left + margin, screen.right - width - margin)
        // Anchor just above the keyboard, not under the field. The field can
        // sit anywhere, and a pill below it would land on the keys.
        return x to band.second
    }

    private fun clamp(x: Int, y: Int, width: Int, height: Int, screen: Rect): Pair<Int, Int> {
        val margin = (6 * service.resources.displayMetrics.density).toInt()
        val band = band(width, height, screen)
        val maxX = (screen.right - width - margin).coerceAtLeast(screen.left + margin)
        return x.coerceIn(screen.left + margin, maxX) to y.coerceIn(band.first, band.second)
    }

    /**
     * The allowed vertical band. The top is the upper third of the display, so
     * the pill cannot float over the status area. The bottom is the top of the
     * keyboard minus the pill height, so it cannot cover a single key.
     */
    private fun band(width: Int, height: Int, screen: Rect): Pair<Int, Int> {
        val margin = (6 * service.resources.displayMetrics.density).toInt()
        val keyboardTop = keyboardTop() ?: screen.bottom
        val top = maxOf(screen.top + margin, (screen.height() * 0.33f).toInt())
        val bottom = (keyboardTop - height - margin).coerceAtMost(screen.bottom - height - margin)
        return if (bottom >= top) top to bottom else top to top
    }

    private fun keyboardTop(): Int? {
        val bounds = Rect()
        return runCatching {
            service.windows
                .filter { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
                .mapNotNull { window ->
                    window.getBoundsInScreen(bounds)
                    bounds.top.takeIf { it in 0 until screenBounds().bottom }
                }
                .minOrNull()
        }.getOrNull()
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
